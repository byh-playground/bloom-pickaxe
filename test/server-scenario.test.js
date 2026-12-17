import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { startLocalMine } from '../server/local.js';
import { encodeHeldInput } from '../src/online/input-codec.js';
import { MINE_COMPATIBILITY, MINE_TICK_RATE } from '../src/online/network-settings.js';
import { createMineReplica } from '../src/online/replica.js';
import {
    createRegionCommandInbox,
    createRegionInputClient,
} from '../src/vendor/gamekit/multiplayer.js';
import { CHANNEL_JOIN_CLOSE_CODES } from '../src/vendor/gamekit/transport.js';

const guestA = { nickname: '광부 갑', displayId: 'AAAA' };
const guestB = { nickname: '광부 을', displayId: 'BBBB' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A browser-shaped client over a real socket: hello, welcome, start, then
// binary sealed batches into a replica session, exactly like
// src/online/client.js but without rendering.
function connect(url, guest, extra = {}) {
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    const client = {
        socket,
        session: null,
        input: null,
        sequence: 0,
        playerId: null,
        channel: null,
        ticket: null,
        emotes: [],
        listeners: new Set(),
        closed: new Promise((resolve) => socket.once('close', (code) => resolve({ code }))),
        send(frame) {
            socket.send(JSON.stringify(frame));
        },
        submitHeld(x, y) {
            const next = client.sequence + 1;
            if (!client.session?.submitLocal(next, encodeHeldInput(x, y), client.input.submit))
                return false;
            client.sequence = next;
            return true;
        },
    };
    socket.on('message', (data, isBinary) => {
        if (isBinary) {
            const bytes = new Uint8Array(data);
            if (!client.inbox?.receive(bytes)) {
                for (const listener of client.listeners) listener(bytes);
            }
            return;
        }
        const message = JSON.parse(data.toString());
        if (message.type === 'welcome') {
            client.playerId = message.playerId;
            client.channel = message.channel;
            client.ticket = message.ticket;
            client.tickRate = message.tickRate;
        } else if (message.type === 'start') {
            client.session = createMineReplica({
                playerId: client.playerId,
                onHash: (report) => client.send({ type: 'hash', ...report }),
            });
            const rollback = client.session.start(message);
            client.sequence = message.sequenceBase;
            client.inbox = createRegionCommandInbox({
                replica: rollback.replica,
                onCommand(command) {
                    client.session.receiveAcceptedCommand(command);
                },
            });
            client.input = createRegionInputClient({
                replica: rollback.replica,
                localPlayerId: client.playerId,
                observer: true,
                transport: {
                    send: (bytes) => {
                        socket.send(bytes);
                        return true;
                    },
                    subscribe: (listener) => {
                        client.listeners.add(listener);
                        return () => client.listeners.delete(listener);
                    },
                },
                onReservation(receipt) {
                    client.session.rejectReservation(receipt);
                },
            });
        } else if (message.type === 'membership') {
            client.session?.scheduleEvent(message.event);
        } else if (message.type === 'checkpoint-request') {
            const checkpoint = client.session?.checkpoint();
            if (checkpoint) client.send({ type: 'checkpoint', id: message.id, ...checkpoint });
        } else if (message.type === 'emote') {
            client.emotes.push(message);
        }
    });
    socket.once('open', () =>
        socket.send(JSON.stringify({ type: 'hello', ...MINE_COMPATIBILITY, guest, ...extra })),
    );
    client.waitReady = async (label) => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
            client.session?.advance(performance.now());
            if (client.session?.ready) return;
            await sleep(20);
        }
        throw Error('Timed out waiting for ' + label);
    };
    client.advanceFor = async (ms) => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
            client.session?.advance(performance.now());
            await sleep(16);
        }
        client.session?.advance(performance.now());
    };
    return client;
}

async function assertSameCheckpoint(x, y) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        x.session.advance(performance.now());
        y.session.advance(performance.now());
        // An authoritative boundary is not necessarily the retained rollback base.
        // Compare exactly the same donated tick; never compare two different worlds
        // merely because both replicas have applied the same number of sealed ticks.
        if (x.session.rollback.rollbackBaseTick === y.session.rollback.rollbackBaseTick) {
            const left = x.session.checkpoint();
            const right = y.session.checkpoint();
            if (left && right) {
                assert.equal(left.tick, right.tick);
                assert.ok(
                    left.snapshot === right.snapshot,
                    `checkpoint mismatch at tick ${left.tick}`,
                );
                return;
            }
        }
        await sleep(10);
    }
    throw Error(
        `checkpoint ticks did not converge: ${x.session.rollback.rollbackBaseTick} vs ${y.session.rollback.rollbackBaseTick}`,
    );
}

test('local mine relay server scenario', { timeout: 40000 }, async (t) => {
    const server = await startLocalMine({ port: 0, channelCount: 2 });
    t.after(() => server.close());
    const socketUrl = server.url.replace('http:', 'ws:') + '/multiplayer';

    const health = await (await fetch(server.url + '/health')).json();
    assert.deepEqual(
        { protocol: health.protocol, version: health.version, available: health.available },
        { ...MINE_COMPATIBILITY, available: true },
    );

    // Two players pack into the same (fullest) channel and see each other
    // through their own replicas; the server only relays sealed inputs.
    const a = connect(socketUrl, guestA);
    await a.waitReady('A ready');
    assert.equal(a.tickRate, MINE_TICK_RATE);
    assert.ok(a.playerId && a.channel && a.ticket);
    const b = connect(socketUrl, guestB);
    await b.waitReady('B ready');
    assert.equal(b.channel, a.channel);
    assert.notEqual(b.playerId, a.playerId);
    await a.advanceFor(300);
    assert.equal(a.session.snapshot().others[0]?.name, guestB.nickname);
    assert.equal(b.session.snapshot().others[0]?.name, guestA.nickname);
    assert.ok(a.session.snapshot().ranking.every((entry) => typeof entry.name === 'string'));

    // Held movement input moves the player on both replicas identically.
    const start = a.session.snapshot().player;
    a.submitHeld(1, 0);
    await Promise.all([a.advanceFor(900), b.advanceFor(900)]);
    const moved = Math.hypot(
        a.session.snapshot().player.x - start.x,
        a.session.snapshot().player.y - start.y,
    );
    assert.ok(moved > 30, `player should move under input (moved ${moved})`);
    a.submitHeld(0, 0);
    await Promise.all([a.advanceFor(400), b.advanceFor(400)]);
    await assertSameCheckpoint(a, b);

    // Emotes broadcast to the other player only.
    a.send({ type: 'emote', id: 1 });
    await sleep(200);
    assert.equal(b.emotes.length, 1);
    assert.deepEqual(
        { playerId: b.emotes[0].playerId, id: b.emotes[0].id },
        { playerId: a.playerId, id: 1 },
    );
    assert.equal(a.emotes.length, 0);

    // Abrupt disconnect holds the seat; resume returns the same player
    // through a donated checkpoint.
    b.socket.terminate();
    await b.closed;
    await sleep(200);
    const resumed = connect(socketUrl, guestB, {
        resume: { channel: b.channel, ticket: b.ticket },
    });
    await resumed.waitReady('resume ready');
    assert.equal(resumed.playerId, b.playerId);
    assert.equal(resumed.channel, b.channel);
    await Promise.all([a.advanceFor(400), resumed.advanceFor(400)]);
    await assertSameCheckpoint(a, resumed);

    // A bogus resume ticket is an invalid session, not a fresh admission.
    const bogus = connect(socketUrl, guestB, {
        resume: { channel: b.channel, ticket: 'no-such-ticket' },
    });
    assert.equal((await bogus.closed).code, CHANNEL_JOIN_CLOSE_CODES.invalidSession);

    // Version mismatch is rejected before assignment.
    const stale = connect(socketUrl, guestA, { version: '0.0.0-stale' });
    assert.equal((await stale.closed).code, CHANNEL_JOIN_CLOSE_CODES.versionMismatch);

    // Explicit leave closes cleanly and frees the seat immediately.
    a.send({ type: 'leave' });
    assert.equal((await a.closed).code, 1000);
    resumed.send({ type: 'leave' });
    assert.equal((await resumed.closed).code, 1000);
});
