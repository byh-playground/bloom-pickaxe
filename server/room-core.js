import {
    MultiplayerController,
    createRegionBatchJournal,
    createRegionInputRelay,
    encodeRegionCommands,
    encodeRegionCommandSeal,
} from '../src/vendor/gamekit/multiplayer.js';
import { tickTime } from '../src/vendor/gamekit/deterministic.js';
import { DEFAULT_EMOTES } from '../src/vendor/gamekit/emotes.js';
import { createChannelSeats } from '../src/vendor/gamekit/game-server.js';
import {
    CHANNEL_JOIN_CLOSE_CODES,
    matchesMultiplayerVersion,
    parseGuestProfile,
} from '../src/vendor/gamekit/transport.js';
import {
    MINE_CHANNELS,
    MINE_COMPATIBILITY,
    MINE_HASH_INTERVAL_TICKS,
    MINE_INPUT_LIMITS,
    MINE_NETWORK_SETTINGS,
    MINE_JOIN_LEAD_TICKS,
    MINE_RESPONSE_HZ,
    MINE_SEAL_MS,
    MINE_TICK_RATE,
    nextMineSealTick,
} from '../src/online/network-settings.js';

const responseTime = tickTime({ tickRate: MINE_RESPONSE_HZ });
const EMOTE_IDS = new Set(DEFAULT_EMOTES.map((emote) => emote.id));
const EMOTE_COOLDOWN_MS = 500;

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

// One input-relay channel, following the GameKit region-sync server-host
// pattern soulmori uses: the relay owns seats, ordered membership events,
// and sealed input batches. It never simulates the world and never reads
// checkpoint contents; checkpoints are opaque client JSON donated by a
// live replica for late joiners and reconnects. Every client runs the
// deterministic world from the channel seed plus the sealed inputs.
//
// Sockets are WebSocket-shaped (addEventListener/send/close, binary frames
// as Uint8Array or ArrayBuffer), so the same core runs under the local
// `ws` server and Cloudflare Durable Objects. Admission (ticket
// reservation or resume routing) happens outside; connect(socket,
// admission) claims the seat, then the hello frame — replayed via
// admission.hello or received as the first message — starts the join.
export function createMineRoom({
    channel = null,
    now = Date.now,
    uuid = () => crypto.randomUUID(),
    onDiagnostic = () => {},
} = {}) {
    const makeSeats = () =>
        createChannelSeats({
            capacity: MINE_CHANNELS.capacity,
            reservationMs: MINE_CHANNELS.reservationMs,
            reconnectMs: MINE_CHANNELS.reconnectMs,
            now,
            token: uuid,
        });
    let seats = makeSeats();
    const peers = new Map(); // ticket -> peer
    const admissions = [];
    const events = [];
    const hashes = new Map(); // tick -> Map(hash -> Set(playerId))
    const network = new MultiplayerController(MINE_NETWORK_SETTINGS);
    const commandsToSend = [];
    const sentOpenCommands = [];
    let host = null;
    let relay = null;
    let journal = null;
    let seed = 0;
    let generation = 0;
    let sealClock = 0;
    let closed = false;

    function send(peer, data) {
        const socket = peer.socket;
        if (!socket || socket.readyState !== 1) return false;
        try {
            if ((socket.bufferedAmount ?? 0) > MINE_CHANNELS.maxBufferedBytes) {
                socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Backpressure');
                return false;
            }
            socket.send(
                typeof data === 'string' || data instanceof Uint8Array
                    ? data
                    : JSON.stringify(data),
            );
            return true;
        } catch {
            return false;
        }
    }

    function broadcast(message) {
        for (const peer of peers.values()) if (peer.streaming) send(peer, message);
    }

    // Accepted (reserved) commands stream to every replica immediately so
    // rollback prediction can use remote inputs before the seal; the seal
    // itself is then a compact frame because clients already hold them.
    function flushCommands() {
        if (!commandsToSend.length) return;
        const bytes = encodeRegionCommands(host.group.epoch, commandsToSend);
        for (const peer of peers.values()) {
            if (peer.streaming && !send(peer, bytes))
                peer.socket?.close(1011, 'Input stream unavailable');
        }
        for (const command of commandsToSend) sentOpenCommands.push(command);
        commandsToSend.length = 0;
    }

    function seal() {
        const { packet, bytes } = relay.publish(nextMineSealTick(host.nextTick), {
            broadcast: false,
        });
        journal.append(packet, bytes);
        const sealBytes = encodeRegionCommandSeal(
            packet.epoch,
            packet.fromTick,
            packet.toTick,
            packet.commands.length,
        );
        for (const peer of peers.values()) {
            if (!peer.streaming) continue;
            if (!send(peer, sealBytes)) peer.socket?.close(1011, 'Input stream unavailable');
        }
        let remaining = 0;
        for (const command of sentOpenCommands) {
            if (command.tick >= packet.toTick) sentOpenCommands[remaining++] = command;
        }
        sentOpenCommands.length = remaining;
        const oldest = journal.oldestTick ?? host.nextTick;
        while (events.length && events[0].tick < oldest) events.shift();
        for (const tick of hashes.keys()) if (tick < oldest) hashes.delete(tick);
    }

    function membership(type, peer, tick = host.nextTick) {
        const event = { type, playerId: peer.id, tick };
        if (type === 'join') event.meta = peer.meta;
        events.push(event);
        broadcast({ type: 'membership', event });
        return event;
    }

    function rejectPending(peer) {
        peer.waiting = null;
        peer.socket?.close(
            peer.admitted
                ? CHANNEL_JOIN_CLOSE_CODES.invalidSession
                : CHANNEL_JOIN_CLOSE_CODES.retryLater,
            'Channel reset',
        );
    }

    function reset() {
        relay?.close();
        host = relay = journal = null;
        commandsToSend.length = sentOpenCommands.length = 0;
        admissions.length = events.length = 0;
        hashes.clear();
        sealClock = 0;
        peers.clear();
        seats = makeSeats();
        onDiagnostic({ type: 'reset', channel });
    }

    // Detaches the current socket. Admitted peers keep their seat and world
    // participant for the reconnect grace period unless hold is false
    // (explicit leave, invalid hello, expiry).
    function remove(peer, hold) {
        if (!peer.socket) return;
        peer.detach?.();
        peer.detach = null;
        peer.streaming = false;
        peer.waiting = null;
        peer.socket = null;
        seats.disconnect(peer.ticket, peer.connection, { hold });
        if (host && peer.admitted) {
            membership(hold ? 'offline' : 'leave', peer, Math.max(host.nextTick, peer.activation));
        }
        peer.expiresAt = hold ? now() + MINE_CHANNELS.reconnectMs : 0;
        if (!hold) peers.delete(peer.ticket);
        if (host && ![...peers.values()].some((p) => p.socket && p.streaming)) {
            // No live replica can donate a checkpoint, so the channel
            // world cannot be handed to anyone. This is a non-persistent
            // room: reset and let held seats rejoin fresh elsewhere.
            for (const p of peers.values()) {
                rejectPending(p);
                p.socket = null;
            }
            reset();
        } else if (host) {
            for (const p of peers.values()) {
                if (p.waiting?.donor === peer.id) requestSnapshot(p);
            }
        }
    }

    function attach(peer) {
        if (!peer.socket || peer.detach || !host.isPlayerActive(peer.id)) return;
        peer.detach = relay.attach(peer.id, {
            send: (bytes) => send(peer, bytes),
            subscribe(listener) {
                peer.input = listener;
                return () => {
                    peer.input = null;
                };
            },
        });
    }

    function roster() {
        return [...peers.values()]
            .filter((peer) => peer.admitted)
            .map((peer) => ({ playerId: peer.id, meta: peer.meta }));
    }

    function startFrame(peer, tick, snapshot, held = []) {
        return {
            type: 'start',
            ...MINE_COMPATIBILITY,
            group: host.group,
            seed,
            tick,
            admissions,
            events: events.filter((item) => item.tick >= tick),
            roster: roster(),
            snapshot,
            held,
            sequenceBase: peer.sequenceBase,
            activation: peer.activation,
            tickRate: MINE_TICK_RATE,
        };
    }

    function begin(peer) {
        seed = crypto.getRandomValues(new Uint32Array(1))[0];
        const group = {
            id: uuid(),
            epoch: 0,
            hostId: 'relay',
            hostKind: 'server',
            players: [peer.id],
        };
        host = network.createHost({ group });
        relay = createRegionInputRelay({
            host,
            onReservedCommand(command) {
                commandsToSend.push(command);
            },
            onPeerError(_error, id) {
                const p = [...peers.values()].find((item) => item.id === id);
                p?.socket?.close(1011, 'Input relay error');
            },
        });
        journal = createRegionBatchJournal({
            group: host.group,
            maxTicks: MINE_CHANNELS.journalTicks,
            maxPackets: MINE_CHANNELS.journalTicks,
            maxBytes: MINE_CHANNELS.snapshotBytes,
        });
        onDiagnostic({ type: 'start', channel });
        peer.admitted = true;
        peer.activation = 0;
        const event = { type: 'join', playerId: peer.id, tick: 0, meta: peer.meta };
        events.push(event);
        send(peer, startFrame(peer, 0, null));
        peer.streaming = true;
        attach(peer);
    }

    function requestSnapshot(peer) {
        const donor = [...peers.values()].find(
            (p) => p !== peer && p.streaming && p.socket?.readyState === 1 && p.admitted,
        );
        if (!donor) {
            rejectPending(peer);
            return;
        }
        peer.waiting = {
            id: uuid(),
            donor: donor.id,
            deadline: now() + MINE_CHANNELS.joinTimeoutMs,
        };
        send(donor, { type: 'checkpoint-request', id: peer.waiting.id });
    }

    function acceptSnapshot(donor, message) {
        const peer = [...peers.values()].find(
            (p) => p.waiting?.id === message.id && p.waiting.donor === donor.id,
        );
        if (!peer || !host || !peer.socket) return;
        if (
            !Number.isSafeInteger(message.tick) ||
            message.tick < 0 ||
            message.tick > host.nextTick ||
            typeof message.snapshot !== 'string' ||
            new TextEncoder().encode(message.snapshot).length > MINE_CHANNELS.snapshotBytes
        ) {
            onDiagnostic({ type: 'checkpoint-invalid', channel, tick: message.tick });
            peer.socket.close(1011, 'Invalid checkpoint');
            return;
        }
        const tail = message.tick === host.nextTick ? [] : journal.readFrom(message.tick);
        onDiagnostic({
            type: 'checkpoint',
            channel,
            tick: message.tick,
            hostTick: host.nextTick,
            tail: tail?.length,
        });
        if (!tail) {
            peer.socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Checkpoint too old');
            return;
        }
        const reconnect = peer.admitted;
        const activation = host.nextTick + MINE_JOIN_LEAD_TICKS;
        if (!reconnect) {
            if (admissions.length + host.group.players.length >= MINE_INPUT_LIMITS.maxPlayers) {
                peer.socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Channel admission limit');
                return;
            }
            host.authorizePlayerAt(peer.id, activation);
            admissions.push({ playerId: peer.id, tick: activation });
        }
        peer.activation = activation;
        peer.admitted = true;
        membership(reconnect ? 'online' : 'join', peer, activation);
        peer.waiting = null;
        const held = (Array.isArray(message.held) ? message.held : [])
            .filter(
                (entry) =>
                    Array.isArray(entry) &&
                    typeof entry[0] === 'string' &&
                    Number.isFinite(entry[1]) &&
                    Number.isFinite(entry[2]),
            )
            .slice(0, MINE_CHANNELS.capacity)
            .map(([id, x, y]) => [id, Math.min(1, Math.max(-1, x)), Math.min(1, Math.max(-1, y))]);
        if (!send(peer, startFrame(peer, message.tick, message.snapshot, held))) {
            peer.socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Checkpoint delivery failed');
            return;
        }
        for (const bytes of tail) {
            if (!send(peer, bytes)) {
                peer.socket?.close(1011, 'Input stream unavailable');
                return;
            }
        }
        // Commands accepted but not yet sealed: the joiner's rollback
        // prediction needs them just like everyone else's.
        if (
            sentOpenCommands.length &&
            !send(peer, encodeRegionCommands(host.group.epoch, sentOpenCommands))
        ) {
            peer.socket?.close(1011, 'Input stream unavailable');
            return;
        }
        peer.streaming = true;
    }

    // Desync detection: replicas report a canonical world hash every
    // MINE_HASH_INTERVAL_TICKS. The majority hash at a tick wins; a peer
    // outside it is told to resync from a fresh checkpoint. With no
    // majority (a 1-1 split) the later reporter resyncs, so the first
    // reporter stays as the checkpoint donor of record.
    function acceptHash(peer, message) {
        const { tick, hash } = message;
        if (
            !peer.streaming ||
            !Number.isSafeInteger(tick) ||
            tick <= 0 ||
            tick % MINE_HASH_INTERVAL_TICKS !== 0 ||
            tick > host.nextTick ||
            typeof hash !== 'string' ||
            !/^[0-9a-f]{8}$/.test(hash)
        )
            return;
        let byHash = hashes.get(tick);
        if (!byHash) hashes.set(tick, (byHash = new Map()));
        for (const reporters of byHash.values()) if (reporters.has(peer.id)) return;
        if (!byHash.has(hash)) byHash.set(hash, new Set());
        byHash.get(hash).add(peer.id);
        if (byHash.size < 2) return;
        const ranked = [...byHash.entries()].sort((a, b) => b[1].size - a[1].size);
        const [majorityHash, majority] = ranked[0];
        const streaming = [...peers.values()].filter((p) => p.streaming && p.admitted).length;
        const reported = ranked.reduce((sum, [, reporters]) => sum + reporters.size, 0);
        const decided =
            majority.size > streaming / 2 ||
            (reported >= streaming && ranked[1][1].size < majority.size);
        onDiagnostic({ type: 'desync', channel, tick, decided });
        if (!decided) {
            if (hash !== majorityHash) send(peer, { type: 'desync', tick });
            return;
        }
        for (const [otherHash, reporters] of ranked.slice(1)) {
            void otherHash;
            for (const id of reporters) {
                const diverged = [...peers.values()].find((p) => p.id === id);
                if (diverged?.socket) send(diverged, { type: 'desync', tick });
            }
        }
    }

    function handleHello(peer, message) {
        if (!peer.awaitingHello) return;
        peer.awaitingHello = false;
        const verdict = validateHello(message);
        if (!verdict.ok) {
            const socket = peer.socket;
            remove(peer, false);
            socket?.close(verdict.code, verdict.reason);
            return;
        }
        peer.guest = verdict.guest;
        peer.meta = { name: guestName(verdict.guest) };
        send(peer, {
            type: 'welcome',
            ...MINE_COMPATIBILITY,
            playerId: peer.id,
            channel: peer.channel,
            ticket: peer.ticket,
            tickRate: MINE_TICK_RATE,
        });
        if (peer.streaming || peer.waiting) return;
        if (!host) {
            if (peer.admitted) {
                // The channel reset while this seat was held; the world it
                // belonged to is gone.
                const socket = peer.socket;
                remove(peer, false);
                socket?.close(CHANNEL_JOIN_CLOSE_CODES.invalidSession, 'Session expired');
                return;
            }
            begin(peer);
        } else {
            requestSnapshot(peer);
        }
    }

    function receive(peer, data) {
        if (typeof data !== 'string') {
            if (peer.input && peer.streaming)
                peer.input(data instanceof Uint8Array ? data : new Uint8Array(data));
            return;
        }
        if (data.length > MINE_CHANNELS.snapshotBytes * 2) {
            const socket = peer.socket;
            remove(peer, false);
            socket?.close(1008, 'Frame too large');
            return;
        }
        let message;
        try {
            message = JSON.parse(data);
        } catch {
            const socket = peer.socket;
            remove(peer, false);
            socket?.close(1008, 'Invalid frame');
            return;
        }
        if (message?.type === 'hello') {
            handleHello(peer, message);
        } else if (peer.awaitingHello) {
            const socket = peer.socket;
            remove(peer, false);
            socket?.close(1008, 'Hello required');
        } else if (message.type === 'checkpoint' && peer.streaming) {
            acceptSnapshot(peer, message);
        } else if (message.type === 'hash') {
            acceptHash(peer, message);
        } else if (message.type === 'emote') {
            if (!peer.streaming || !EMOTE_IDS.has(message.id)) return;
            const at = now();
            if (at < peer.nextEmoteAt) return;
            peer.nextEmoteAt = at + EMOTE_COOLDOWN_MS;
            const frame = { type: 'emote', playerId: peer.id, id: message.id };
            for (const other of peers.values()) {
                if (other !== peer && other.streaming && other.socket) send(other, frame);
            }
        } else if (message.type === 'leave') {
            const socket = peer.socket;
            remove(peer, false);
            socket?.close(1000, 'Left');
        }
        // Unknown frame types are ignored for forward compatibility.
    }

    return {
        get size() {
            return [...peers.values()].filter((p) => p.socket).length;
        },
        occupancy() {
            const playing = [...peers.values()].filter(
                (p) => p.streaming && p.socket?.readyState === 1,
            ).length;
            return { playing, occupied: seats.size, capacity: MINE_CHANNELS.capacity };
        },
        reserve() {
            if (closed) return null;
            // Cumulative admissions per epoch are capped by region-sync;
            // a channel near the cap stops taking new seats so the
            // directory packs newcomers into a fresher channel while this
            // one drains naturally.
            if (
                host &&
                admissions.length + host.group.players.length >= MINE_INPUT_LIMITS.maxPlayers - 1
            )
                return null;
            return seats.reserve();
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
            if (resume && (!peer?.admitted || !host)) {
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
                    meta: null,
                    admitted: false,
                    activation: 0,
                    streaming: false,
                    waiting: null,
                    socket: null,
                    connection: null,
                    detach: null,
                    input: null,
                    expiresAt: Infinity,
                    nextEmoteAt: -Infinity,
                };
                peers.set(ticket, peer);
            }
            peer.channel = admission.channel ?? peer.channel ?? channel;
            peer.socket = socket;
            peer.connection = seat.connection;
            peer.awaitingHello = true;
            peer.expiresAt = now() + MINE_CHANNELS.joinTimeoutMs;
            // New client instances restart their input sequence; keep each
            // connection generation in its own sequence space.
            peer.sequenceBase = ++generation * 1000000000;
            const connection = seat.connection;
            socket.addEventListener('message', (event) => {
                if (peer.connection !== connection || peer.socket !== socket) return;
                try {
                    receive(peer, event.data);
                } catch (error) {
                    onDiagnostic({ type: 'invalid', channel, message: error.message });
                    const current = peer.socket;
                    remove(peer, false);
                    current?.close(1008, 'Invalid message');
                }
            });
            socket.addEventListener('close', (event) => {
                if (peer.connection !== connection || peer.socket !== socket) return;
                onDiagnostic({ type: 'close', channel, code: event.code, playerId: peer.id });
                remove(peer, peer.admitted);
            });
            socket.addEventListener('error', () => {
                try {
                    socket.close(1011, 'Connection error');
                } catch {}
            });
            if (admission.hello !== undefined) {
                handleHello(peer, admission.hello);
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
                if (
                    peer.socket &&
                    !peer.streaming &&
                    (peer.waiting?.deadline ?? peer.expiresAt) <= at
                ) {
                    peer.socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Join timeout');
                }
                if (!peer.socket && peer.expiresAt <= at) {
                    if (host && peer.admitted)
                        membership('leave', peer, Math.max(host.nextTick, peer.activation));
                    peers.delete(peer.ticket);
                }
            }
            if (!host) return;
            for (const peer of peers.values()) {
                if (peer.streaming && peer.activation <= host.nextTick) attach(peer);
            }
            flushCommands();
            for (let i = 0; i < due; i++) {
                sealClock = responseTime.every(sealClock, MINE_SEAL_MS, seal);
            }
        },
        close() {
            closed = true;
            for (const peer of peers.values()) {
                try {
                    peer.socket?.close(1012, 'Room closed');
                } catch {}
            }
            reset();
        },
    };
}
