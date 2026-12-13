import assert from 'node:assert/strict';
import { encodeHeldInput } from '../src/online/input-codec.js';
import { MINE_COMPATIBILITY, MINE_TICK_RATE } from '../src/online/network-settings.js';
import { createMineReplica } from '../src/online/replica.js';
import {
    createRegionCommandInbox,
    createRegionInputClient,
} from '../src/vendor/gamekit/multiplayer.js';
import {
    CHANNEL_JOIN_CLOSE_CODES,
    matchesMultiplayerVersion,
    parseGuestProfile,
} from '../src/vendor/gamekit/transport.js';

// Post-deploy relay smoke: point RELAY_HEALTH_URL at the deployed worker's
// /health endpoint. Verifies the health contract, version-mismatch
// rejection (4409), a normal admission (welcome + start + sealed batches
// advancing a local replica), and a clean leave (1000). The server only
// relays inputs; this script runs the deterministic world itself.
const healthUrl = new URL(process.env.RELAY_HEALTH_URL);
assert.ok(
    ['https:', 'http:'].includes(healthUrl.protocol) && /\/health\/?$/.test(healthUrl.pathname),
    'RELAY_HEALTH_URL must be an http(s) URL ending in /health',
);
const socketUrl = new URL(healthUrl);
socketUrl.protocol = healthUrl.protocol === 'https:' ? 'wss:' : 'ws:';
socketUrl.pathname = healthUrl.pathname.replace(/\/health\/?$/, '/multiplayer');
socketUrl.search = '';

const guest = parseGuestProfile({ nickname: '배포 확인', displayId: 'TEST' });
assert.ok(guest);

const healthResponse = await fetch(healthUrl, {
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
});
assert.ok(healthResponse.ok, 'health endpoint must answer 200');
const health = await healthResponse.json();
assert.ok(matchesMultiplayerVersion(MINE_COMPATIBILITY, health), 'health version mismatch');
assert.equal(health.available, true, 'relay must report available');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connect(hello) {
    const socket = new WebSocket(socketUrl);
    socket.binaryType = 'arraybuffer';
    const client = {
        socket,
        session: null,
        input: null,
        sequence: 0,
        playerId: null,
        listeners: new Set(),
        closed: new Promise((resolve) =>
            socket.addEventListener('close', (event) => resolve(event), { once: true }),
        ),
        send(frame) {
            socket.send(JSON.stringify(frame));
        },
    };
    socket.addEventListener('message', ({ data }) => {
        if (typeof data !== 'string') {
            const bytes = new Uint8Array(data);
            if (!client.inbox?.receive(bytes)) {
                for (const listener of client.listeners) listener(bytes);
            }
            return;
        }
        const message = JSON.parse(data);
        if (message.type === 'welcome') {
            assert.ok(matchesMultiplayerVersion(MINE_COMPATIBILITY, message));
            assert.equal(message.tickRate, MINE_TICK_RATE);
            assert.ok(message.playerId && message.channel && message.ticket);
            client.playerId = message.playerId;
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
        }
    });
    socket.addEventListener('open', () => socket.send(JSON.stringify(hello)), { once: true });
    return client;
}

function withTimeout(promise, label) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error(`Timed out waiting for ${label}`)), 15000);
        }),
    ]).finally(() => clearTimeout(timer));
}

async function checkVersionMismatch() {
    const client = connect({
        type: 'hello',
        ...MINE_COMPATIBILITY,
        version: 'invalid-' + MINE_COMPATIBILITY.version,
        guest,
    });
    try {
        const event = await withTimeout(client.closed, 'version rejection');
        assert.equal(event.code, CHANNEL_JOIN_CLOSE_CODES.versionMismatch);
    } finally {
        client.socket.close();
    }
}

async function checkAdmission() {
    const client = connect({ type: 'hello', ...MINE_COMPATIBILITY, guest });
    try {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
            client.session?.advance(performance.now());
            if (client.session?.ready) break;
            await sleep(20);
        }
        assert.ok(client.session?.ready, 'replica must become ready from sealed batches');
        const startTick = client.session.tick;
        assert.ok(
            client.session.submitLocal(
                ++client.sequence,
                encodeHeldInput(1, 0),
                client.input.submit,
            ),
        );
        while (Date.now() < deadline && client.session.tick < startTick + 15) {
            client.session.advance(performance.now());
            await sleep(20);
        }
        assert.ok(client.session.tick >= startTick + 15, 'sealed ticks must keep advancing');
        assert.equal(client.session.snapshot().player.name, guest.nickname);
        client.send({ type: 'emote', id: 1 });
        client.send({ type: 'leave' });
        const event = await withTimeout(client.closed, 'clean leave');
        assert.equal(event.code, 1000);
    } finally {
        client.socket.close();
    }
}

await checkVersionMismatch();
await checkAdmission();
console.log(
    'Mine relay smoke passed: health, version rejection, admission, sealed ticks, clean leave',
);
