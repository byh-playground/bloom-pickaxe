import assert from 'node:assert/strict';
import { MINE_COMPATIBILITY, MINE_TICK_RATE } from '../src/online/network-settings.js';
import {
    CHANNEL_JOIN_CLOSE_CODES,
    matchesMultiplayerVersion,
    parseGuestProfile,
} from '../src/vendor/gamekit/transport.js';

// Post-deploy relay smoke: point RELAY_HEALTH_URL at the deployed worker's
// /health endpoint. Verifies the health contract, version-mismatch
// rejection (4409), a normal admission (welcome + state + input ack), and
// a clean leave (1000).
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

function connect(hello) {
    const socket = new WebSocket(socketUrl);
    const messages = [];
    const waiters = [];
    const closed = new Promise((resolve) => {
        socket.addEventListener('close', (event) => resolve(event), { once: true });
    });
    socket.addEventListener('message', (event) => {
        const message = JSON.parse(event.data);
        messages.push(message);
        for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].predicate(message)) {
                waiters[i].resolve(message);
                waiters.splice(i, 1);
            }
        }
    });
    socket.addEventListener('open', () => socket.send(JSON.stringify(hello)), { once: true });
    const waitFor = (predicate, label) => {
        const found = messages.find(predicate);
        if (found) return found;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error(`Timed out waiting for ${label}`)), 15000);
            waiters.push({
                predicate,
                resolve: (message) => {
                    clearTimeout(timer);
                    resolve(message);
                },
            });
            closed.then((event) => {
                clearTimeout(timer);
                reject(Error(`Socket closed (${event.code}) while waiting for ${label}`));
            });
        });
    };
    return { socket, messages, closed, waitFor };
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
    const { socket, closed } = connect({
        type: 'hello',
        ...MINE_COMPATIBILITY,
        version: 'invalid-' + MINE_COMPATIBILITY.version,
        guest,
    });
    try {
        const event = await withTimeout(closed, 'version rejection');
        assert.equal(event.code, CHANNEL_JOIN_CLOSE_CODES.versionMismatch);
    } finally {
        socket.close();
    }
}

async function checkAdmission() {
    const { socket, closed, waitFor } = connect({
        type: 'hello',
        ...MINE_COMPATIBILITY,
        guest,
    });
    try {
        const welcome = await waitFor((message) => message.type === 'welcome', 'welcome');
        assert.ok(matchesMultiplayerVersion(MINE_COMPATIBILITY, welcome));
        assert.ok(welcome.playerId && welcome.channel && welcome.ticket);
        assert.equal(welcome.tickRate, MINE_TICK_RATE);
        const first = await waitFor((message) => message.type === 'state', 'state');
        assert.ok(Number.isSafeInteger(first.ackSeq));
        assert.equal(first.state.player.name, guest.nickname);
        socket.send(JSON.stringify({ type: 'input', seq: 1, x: 0, y: 0, attack: false }));
        await waitFor((message) => message.type === 'state' && message.ackSeq >= 1, 'input ack');
        socket.send(JSON.stringify({ type: 'emote', id: 1 }));
        socket.send(JSON.stringify({ type: 'leave' }));
        const event = await withTimeout(closed, 'clean leave');
        assert.equal(event.code, 1000);
    } finally {
        socket.close();
    }
}

await checkVersionMismatch();
await checkAdmission();
console.log('Mine relay smoke passed: health, version rejection, admission, state, clean leave');
