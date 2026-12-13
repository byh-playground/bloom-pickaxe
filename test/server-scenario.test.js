import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { startLocalMine } from '../server/local.js';
import { MINE_COMPATIBILITY, MINE_TICK_RATE } from '../src/online/network-settings.js';
import { CHANNEL_JOIN_CLOSE_CODES } from '../src/vendor/gamekit/transport.js';

const guestA = { nickname: '광부 갑', displayId: 'AAAA' };
const guestB = { nickname: '광부 을', displayId: 'BBBB' };

function connect(url, hello) {
    const socket = new WebSocket(url);
    const messages = [];
    const waiters = [];
    const closed = new Promise((resolve) =>
        socket.once('close', (code, reason) => resolve({ code, reason: reason.toString() })),
    );
    socket.on('message', (data) => {
        const message = JSON.parse(data.toString());
        messages.push(message);
        for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].predicate(message)) {
                waiters[i].resolve(message);
                waiters.splice(i, 1);
            }
        }
    });
    socket.once('open', () => socket.send(JSON.stringify(hello)));
    const waitFor = (predicate, label, timeoutMs = 8000) => {
        const found = messages.find(predicate);
        if (found) return found;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(
                () => reject(Error(`Timed out waiting for ${label}`)),
                timeoutMs,
            );
            waiters.push({
                predicate,
                resolve: (message) => {
                    clearTimeout(timer);
                    resolve(message);
                },
            });
            closed.then(({ code }) => {
                clearTimeout(timer);
                reject(Error(`Socket closed (${code}) while waiting for ${label}`));
            });
        });
    };
    const latestState = () => messages.filter((message) => message.type === 'state').at(-1);
    return { socket, messages, closed, waitFor, latestState };
}

const hello = (guest, extra = {}) => ({ type: 'hello', ...MINE_COMPATIBILITY, guest, ...extra });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('local mine server scenario', { timeout: 30000 }, async (t) => {
    const server = await startLocalMine({ port: 0, channelCount: 2 });
    t.after(() => server.close());
    const socketUrl = server.url.replace('http:', 'ws:') + '/multiplayer';

    const health = await (await fetch(server.url + '/health')).json();
    assert.deepEqual(
        { protocol: health.protocol, version: health.version, available: health.available },
        { ...MINE_COMPATIBILITY, available: true },
    );

    // Two players pack into the same (fullest) channel and see each other.
    const a = connect(socketUrl, hello(guestA));
    const welcomeA = await a.waitFor((message) => message.type === 'welcome', 'welcome A');
    assert.equal(welcomeA.tickRate, MINE_TICK_RATE);
    assert.ok(welcomeA.playerId && welcomeA.channel && welcomeA.ticket);
    const b = connect(socketUrl, hello(guestB));
    const welcomeB = await b.waitFor((message) => message.type === 'welcome', 'welcome B');
    assert.equal(welcomeB.channel, welcomeA.channel);
    assert.notEqual(welcomeB.playerId, welcomeA.playerId);

    const seenByA = await a.waitFor(
        (message) =>
            message.type === 'state' &&
            message.state.others.some((other) => other.id === welcomeB.playerId),
        'A sees B',
    );
    assert.equal(seenByA.state.player.name, guestA.nickname);
    assert.equal(
        seenByA.state.others.find((other) => other.id === welcomeB.playerId).name,
        guestB.nickname,
    );
    assert.ok(seenByA.state.ranking.every((entry) => typeof entry.name === 'string'));
    await b.waitFor(
        (message) =>
            message.type === 'state' &&
            message.state.others.some((other) => other.id === welcomeA.playerId),
        'B sees A',
    );

    // Geometry deltas: unchanged rocks stop carrying their polygon.
    await a.waitFor(
        (message) =>
            message.type === 'state' &&
            message.state.rocks.length > 0 &&
            message.state.rocks.some((rock) => !('polygon' in rock)),
        'geometry delta',
    );

    // Movement input moves the authoritative player. Try each direction so
    // a rock beside the spawn point cannot fail the scenario.
    const start = a.latestState().state.player;
    let seq = 0;
    let moved = 0;
    for (const [x, y] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
    ]) {
        const until = Date.now() + 450;
        while (Date.now() < until) {
            a.socket.send(JSON.stringify({ type: 'input', seq: ++seq, x, y, attack: false }));
            await sleep(50);
        }
        const player = a.latestState().state.player;
        moved = Math.max(moved, Math.hypot(player.x - start.x, player.y - start.y));
        if (moved > 30) break;
    }
    assert.ok(moved > 30, `player should move under input (moved ${moved})`);
    assert.ok(a.latestState().ackSeq >= seq - 2, 'server acks consumed input');

    // Emotes broadcast to the other player only.
    a.socket.send(JSON.stringify({ type: 'emote', id: 1 }));
    const emote = await b.waitFor((message) => message.type === 'emote', 'emote at B');
    assert.deepEqual(
        { playerId: emote.playerId, id: emote.id },
        { playerId: welcomeA.playerId, id: 1 },
    );
    await sleep(150);
    assert.ok(!a.messages.some((message) => message.type === 'emote'));

    // Abrupt disconnect holds the seat; resume returns the same player.
    b.socket.terminate();
    await b.closed;
    await sleep(150);
    const resumed = connect(
        socketUrl,
        hello(guestB, { resume: { channel: welcomeB.channel, ticket: welcomeB.ticket } }),
    );
    const welcomeResumed = await resumed.waitFor(
        (message) => message.type === 'welcome',
        'resume welcome',
    );
    assert.equal(welcomeResumed.playerId, welcomeB.playerId);
    assert.equal(welcomeResumed.channel, welcomeB.channel);
    await resumed.waitFor((message) => message.type === 'state', 'resume state');

    // A bogus resume ticket is an invalid session, not a fresh admission.
    const bogus = connect(
        socketUrl,
        hello(guestB, { resume: { channel: welcomeB.channel, ticket: 'no-such-ticket' } }),
    );
    assert.equal((await bogus.closed).code, CHANNEL_JOIN_CLOSE_CODES.invalidSession);

    // Version mismatch is rejected before assignment.
    const stale = connect(socketUrl, hello(guestA, { version: '0.0.0-stale' }));
    assert.equal((await stale.closed).code, CHANNEL_JOIN_CLOSE_CODES.versionMismatch);

    // Explicit leave closes cleanly and frees the seat immediately.
    a.socket.send(JSON.stringify({ type: 'leave' }));
    assert.equal((await a.closed).code, 1000);
    resumed.socket.send(JSON.stringify({ type: 'leave' }));
    assert.equal((await resumed.closed).code, 1000);
});
