import {
    createAuthoritativeSession,
    createChannelSeats,
} from '../src/vendor/gamekit/game-server.js';
import { DEFAULT_EMOTES } from '../src/vendor/gamekit/emotes.js';
import {
    CHANNEL_JOIN_CLOSE_CODES,
    matchesMultiplayerVersion,
    parseGuestProfile,
} from '../src/vendor/gamekit/transport.js';
import {
    MINE_CHANNELS,
    MINE_COMPATIBILITY,
    MINE_SNAPSHOT_EVERY_TICKS,
    MINE_TICK_RATE,
} from '../src/online/network-settings.js';
import { createMineWorld } from '../src/world/world.js';

const EMOTE_IDS = new Set(DEFAULT_EMOTES.map((emote) => emote.id));
const EMOTE_COOLDOWN_MS = 500;
const INPUT_TIMEOUT_MS = 500;

const clampAxis = (value) => Math.min(1, Math.max(-1, value));

// Validates the first frame on a socket. The local server and the Cloudflare
// directory run this before channel assignment (the resume target decides
// routing); the room core runs it again before admitting the peer.
export function validateHello(message) {
    if (!message || typeof message !== 'object' || message.type !== 'hello') {
        return { ok: false, code: 1008, reason: 'Hello required' };
    }
    if (!matchesMultiplayerVersion(MINE_COMPATIBILITY, message)) {
        return {
            ok: false,
            code: CHANNEL_JOIN_CLOSE_CODES.versionMismatch,
            reason: 'Version mismatch',
        };
    }
    const guest = parseGuestProfile(message.guest);
    if (!guest) return { ok: false, code: 1008, reason: 'Invalid guest profile' };
    let resume = null;
    if (message.resume !== undefined && message.resume !== null) {
        const { channel, ticket } = message.resume ?? {};
        if (
            typeof channel !== 'string' ||
            !channel ||
            channel.length > 64 ||
            typeof ticket !== 'string' ||
            !ticket ||
            ticket.length > 128
        ) {
            return {
                ok: false,
                code: CHANNEL_JOIN_CLOSE_CODES.invalidSession,
                reason: 'Invalid session',
            };
        }
        resume = { channel, ticket };
    }
    return { ok: true, guest, resume };
}

export function guestName(guest) {
    return guest.nickname || `#${guest.displayId}`;
}

// One authoritative channel: seats/reconnect, the shared mine world behind a
// GameKit authoritative session, per-socket geometry deltas, and name
// overlays. Sockets are WebSocket-shaped (addEventListener/send/close), so
// the same core runs under the local `ws` server and Cloudflare Durable
// Objects. Admission (ticket reservation or resume routing) happens outside;
// connect(socket, admission) claims the seat, then the hello frame — either
// replayed via admission.hello or received as the first message — admits
// the peer into the world and triggers the welcome frame.
export function createMineRoom({
    channel = null,
    seed = crypto.getRandomValues(new Uint32Array(1))[0],
    now = Date.now,
    uuid = () => crypto.randomUUID(),
    createWorld = (worldSeed) => createMineWorld(worldSeed, { online: true }),
    onDiagnostic = () => {},
} = {}) {
    const seats = createChannelSeats({
        capacity: MINE_CHANNELS.capacity,
        reservationMs: MINE_CHANNELS.reservationMs,
        reconnectMs: MINE_CHANNELS.reconnectMs,
        now,
        token: uuid,
    });
    const peers = new Map(); // ticket -> peer (connected, joining, or held)
    let session = null;
    let tickCount = 0;
    let closed = false;

    function ensureSession() {
        session ??= createAuthoritativeSession({
            world: createWorld(seed),
            createInput: () => ({ x: 0, y: 0, attack: false }),
            mergeInput(input, packet) {
                input.x = packet.x;
                input.y = packet.y;
                // Attack latches until the next tick consumes it, so a tap
                // between ticks is never lost.
                input.attack = input.attack || packet.attack;
            },
            resetInput(input) {
                input.x = 0;
                input.y = 0;
                input.attack = false;
            },
            consumeInput(input) {
                input.attack = false;
            },
            inputTimeoutMs: INPUT_TIMEOUT_MS,
        });
        return session;
    }

    function send(peer, frame) {
        const socket = peer.socket;
        if (!socket || socket.readyState !== 1) return false;
        try {
            if ((socket.bufferedAmount ?? 0) > MINE_CHANNELS.maxBufferedBytes) {
                socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Backpressure');
                return false;
            }
            socket.send(JSON.stringify(frame));
            return true;
        } catch {
            return false;
        }
    }

    // Detaches the current socket. Welcomed peers stay in the world for the
    // reconnect grace period unless hold is false (explicit leave, invalid
    // hello, expiry); everyone else is removed outright.
    function detach(peer, hold) {
        peer.socket = null;
        if (!peer.welcomed || !hold) {
            seats.disconnect(peer.ticket, peer.connection, { hold: false });
            if (peer.welcomed) session?.leave(peer.id);
            peers.delete(peer.ticket);
            return;
        }
        seats.disconnect(peer.ticket, peer.connection, { hold: true });
        peer.expiresAt = now() + MINE_CHANNELS.reconnectMs;
        onDiagnostic({ type: 'held', playerId: peer.id, channel: peer.channel });
    }

    function fail(peer, code, reason) {
        const socket = peer.socket;
        detach(peer, false);
        try {
            socket?.close(code, reason);
        } catch {}
    }

    function sendState(peer) {
        const result = session?.snapshot(peer.id);
        if (!result) return;
        const { snapshot, ackSeq } = result;
        const names = new Map();
        for (const other of peers.values()) {
            if (other.welcomed) names.set(other.id, other.name);
        }
        // Geometry deltas: the client cache holds exactly the previous
        // snapshot's actors, so omit polygon/shape only when this socket was
        // already sent the same revision, and rebuild the tracking maps from
        // the current snapshot on every successful send.
        const nextRocks = new Map();
        const rocks = (snapshot.rocks ?? []).map((rock) => {
            nextRocks.set(rock.uid, rock.geometryRevision);
            if (peer.rockGeometry.get(rock.uid) === rock.geometryRevision) {
                const { polygon, ...rest } = rock;
                void polygon;
                return rest;
            }
            return rock;
        });
        const nextShards = new Set();
        const shards = (snapshot.shards ?? []).map((shard) => {
            nextShards.add(shard.id);
            if (peer.shardShapes.has(shard.id)) {
                const { shape, ...rest } = shard;
                void shape;
                return rest;
            }
            return shard;
        });
        const state = {
            ...snapshot,
            player: { ...snapshot.player, id: peer.id, name: peer.name },
            others: (snapshot.others ?? []).map((other) => ({
                ...other,
                name: names.get(other.id) ?? '',
            })),
            ranking: (snapshot.ranking ?? []).map((entry) => ({
                ...entry,
                name: names.get(entry.id) ?? '',
            })),
            rocks,
            shards,
        };
        if (send(peer, { type: 'state', ackSeq, state })) {
            peer.rockGeometry = nextRocks;
            peer.shardShapes = nextShards;
        } else if (peer.socket) {
            // Backpressure or a dead socket: hold the seat for reconnect.
            detach(peer, true);
        }
    }

    function handleHello(peer, message) {
        if (!peer.awaitingHello) return;
        peer.awaitingHello = false;
        const verdict = validateHello(message);
        if (!verdict.ok) {
            fail(peer, verdict.code, verdict.reason);
            return;
        }
        peer.guest = verdict.guest;
        peer.name = guestName(verdict.guest);
        // A fresh socket has an empty geometry cache, including on resume.
        peer.rockGeometry = new Map();
        peer.shardShapes = new Set();
        if (!peer.welcomed) ensureSession().join(peer.id, now());
        peer.welcomed = true;
        peer.expiresAt = Infinity;
        onDiagnostic({ type: 'join', playerId: peer.id, channel: peer.channel });
        send(peer, {
            type: 'welcome',
            ...MINE_COMPATIBILITY,
            playerId: peer.id,
            channel: peer.channel,
            ticket: peer.ticket,
            tickRate: MINE_TICK_RATE,
        });
        sendState(peer);
    }

    function receive(peer, data) {
        if (typeof data !== 'string' || data.length > MINE_CHANNELS.maxFrameBytes) {
            fail(peer, 1008, 'Invalid frame');
            return;
        }
        let message;
        try {
            message = JSON.parse(data);
        } catch {
            fail(peer, 1008, 'Invalid frame');
            return;
        }
        if (message?.type === 'hello') {
            handleHello(peer, message);
            return;
        }
        if (peer.awaitingHello || !peer.welcomed) {
            fail(peer, 1008, 'Hello required');
            return;
        }
        if (message.type === 'input') {
            const { seq, x, y, attack } = message;
            if (
                !Number.isSafeInteger(seq) ||
                seq < 0 ||
                !Number.isFinite(x) ||
                !Number.isFinite(y) ||
                typeof attack !== 'boolean'
            ) {
                return;
            }
            session.receive(peer.id, seq, { x: clampAxis(x), y: clampAxis(y), attack }, now());
        } else if (message.type === 'emote') {
            if (!EMOTE_IDS.has(message.id)) return;
            const at = now();
            if (at < peer.nextEmoteAt) return;
            peer.nextEmoteAt = at + EMOTE_COOLDOWN_MS;
            const frame = { type: 'emote', playerId: peer.id, id: message.id };
            for (const other of peers.values()) {
                if (other !== peer && other.welcomed && other.socket) send(other, frame);
            }
        } else if (message.type === 'leave') {
            const socket = peer.socket;
            detach(peer, false);
            try {
                socket?.close(1000, 'Left');
            } catch {}
        }
        // Unknown frame types are ignored for forward compatibility.
    }

    return {
        get size() {
            // Connected, joining, and held peers all keep the relay clock
            // running: held peers need ticks and grace-expiry sweeps.
            return peers.size;
        },
        occupancy() {
            let playing = 0;
            for (const peer of peers.values()) {
                if (peer.welcomed && peer.socket?.readyState === 1) playing++;
            }
            return { playing, occupied: seats.size, capacity: MINE_CHANNELS.capacity };
        },
        reserve() {
            return closed ? null : seats.reserve();
        },
        cancel(ticket) {
            return seats.cancel(ticket);
        },
        connect(socket, admission) {
            const { ticket, resume = false } = admission ?? {};
            if (closed || typeof ticket !== 'string' || !ticket) {
                socket.close(CHANNEL_JOIN_CLOSE_CODES.invalidSession, 'Invalid seat');
                return false;
            }
            const seat = resume ? seats.tryResume(ticket) : seats.claim(ticket);
            if (seat?.status === 'already-connected') {
                socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Seat still connected');
                return false;
            }
            if (!seat || seat.status === 'invalid-session') {
                socket.close(CHANNEL_JOIN_CLOSE_CODES.invalidSession, 'Invalid seat');
                return false;
            }
            let peer = resume ? peers.get(ticket) : null;
            if (resume && !peer?.welcomed) {
                seats.disconnect(ticket, seat.connection, { hold: false });
                socket.close(CHANNEL_JOIN_CLOSE_CODES.invalidSession, 'Session expired');
                return false;
            }
            if (!peer) {
                peer = {
                    id: uuid(),
                    ticket,
                    channel: admission.channel ?? channel,
                    guest: null,
                    name: '',
                    welcomed: false,
                    awaitingHello: true,
                    socket: null,
                    connection: null,
                    expiresAt: Infinity,
                    rockGeometry: new Map(),
                    shardShapes: new Set(),
                    nextEmoteAt: -Infinity,
                };
                peers.set(ticket, peer);
            }
            peer.channel = admission.channel ?? peer.channel ?? channel;
            peer.socket = socket;
            peer.connection = seat.connection;
            peer.awaitingHello = true;
            peer.expiresAt = now() + MINE_CHANNELS.joinTimeoutMs;
            const connection = seat.connection;
            socket.addEventListener('message', (event) => {
                if (peer.connection !== connection || peer.socket !== socket) return;
                try {
                    receive(peer, event.data);
                } catch (error) {
                    onDiagnostic({ type: 'invalid', message: error.message });
                    fail(peer, 1008, 'Invalid message');
                }
            });
            socket.addEventListener('close', (event) => {
                if (peer.connection !== connection || peer.socket !== socket) return;
                onDiagnostic({ type: 'close', code: event.code, playerId: peer.id });
                detach(peer, true);
            });
            socket.addEventListener('error', () => {
                try {
                    socket.close(1011, 'Connection error');
                } catch {}
            });
            if (admission.hello !== undefined) {
                handleHello(peer, admission.hello);
                // Frames that arrived while assignment was in flight.
                for (const frame of admission.messages ?? []) {
                    if (peer.socket !== socket) break;
                    receive(peer, frame);
                }
            }
            return peer.socket === socket;
        },
        pulse(due = 1) {
            const at = now();
            for (const peer of [...peers.values()]) {
                if (!peer.socket && peer.welcomed && peer.expiresAt <= at) {
                    onDiagnostic({ type: 'expired', playerId: peer.id, channel: peer.channel });
                    detach(peer, false);
                } else if (peer.socket && peer.awaitingHello && peer.expiresAt <= at) {
                    const socket = peer.socket;
                    detach(peer, true);
                    try {
                        socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Join timeout');
                    } catch {}
                }
            }
            if (!session || session.size === 0) return;
            for (let i = 0; i < due; i++) {
                session.step(now());
                tickCount++;
                if (tickCount % MINE_SNAPSHOT_EVERY_TICKS === 0) {
                    for (const peer of [...peers.values()]) {
                        if (peer.welcomed && peer.socket) sendState(peer);
                    }
                }
            }
        },
        close() {
            closed = true;
            for (const peer of peers.values()) {
                try {
                    peer.socket?.close(1012, 'Room closed');
                } catch {}
            }
            peers.clear();
            session?.dispose();
            session = null;
        },
    };
}
