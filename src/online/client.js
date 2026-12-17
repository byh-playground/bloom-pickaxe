import {
    createRegionCommandInbox,
    createRegionInputClient,
} from '../vendor/gamekit/multiplayer.js';
import { classifyChannelClose } from '../vendor/gamekit/transport.js';
import { encodeDashInput, encodeHeldInput } from './input-codec.js';
import { MINE_TICK_RATE } from './network-settings.js';
import { createMineReplica } from './replica.js';

// ---------------------------------------------------------------------------
// Online client for the deterministic input relay.
//
// Wire contract (docs/PRD.md, server/room-core.js):
//   -> { type: 'hello', protocol, version, guest, resume?: { channel, ticket } }
//   <- { type: 'welcome', protocol, version, playerId, channel, ticket, tickRate }
//   <- { type: 'start', group, seed, tick, admissions, events, roster,
//          snapshot, sequenceBase, activation }   (checkpoint or fresh world)
//   <-> binary region-sync frames (input submissions up, sealed batches down)
//   <- { type: 'membership', event }   join/offline/online/leave at a tick
//   <- { type: 'checkpoint-request', id }
//   -> { type: 'checkpoint', id, tick, snapshot }  (donated world state)
//   -> { type: 'hash', tick, hash }    <- { type: 'desync', tick }
//   -> { type: 'emote', id }           <- { type: 'emote', playerId, id }
//   -> { type: 'leave' }               (intentional exit; seat returns now)
//
// The server never simulates: this client runs the same deterministic
// world as every other replica from the channel seed and the sealed input
// batches, predicting ahead of the seal with GameKit star-command
// rollback so local input applies on the next frame. Rendering reads the
// predicted head through the short playback interpolation above. Close
// codes follow GameKit
// CHANNEL_JOIN_CLOSE_CODES: 4409 version mismatch, 4410 invalid session,
// 1013 retry later (full / backpressure / checkpoint too old).
//
// Phases: idle -> connecting -> online; on an unexpected drop the client
// reconnects with backoff (phase 'reconnecting', resume ticket replayed so
// the same player/channel is restored inside the server grace window, via
// a fresh donated checkpoint). An invalid-session close discards the
// stored resume and retries exactly once as a fresh join. A version
// mismatch never retries and never falls back to offline play on its own.
// A desync notice triggers the same resume path so the replica is rebuilt
// from a majority checkpoint instead of drifting.
const joinTimeoutMs = 20_000;
const reconnectBaseMs = 800;
const reconnectCapMs = 12_000;
const maxDesyncResyncs = 3;
// Browser WebSocket.close permits 1000 or app codes (3000–4999), not 1002/1012.
const syncCloseCode = 4412;

export function createOnlineClient({
    url,
    guest,
    protocol,
    version,
    onChange = () => {},
    onEmote = () => {},
    onResume = () => {},
    initialResume = null,
    onBoundary = () => {},
} = {}) {
    let socket = null;
    let phase = 'idle';
    let reason = null;
    let channel = '';
    let playerId = '';
    let attempt = 0;
    let wanted = false;
    let welcomed = false;
    let invalidSessionRetried = false;
    let desyncResyncs = 0;
    let reconnectTimer = null;
    let joinTimer = null;
    let resume = initialResume;
    let session = null;
    let input = null;
    let state = null;
    let sequence = 0;
    let lastHeldBytes = null;
    let lastHeldAt = -Infinity;
    let heldAxes = { x: 0, y: 0 };
    let inbox = null;
    let retryHeld = false;
    let lastHeldSequence = -1;
    let lastHeldAttempt = -1;
    let lastPushedTick = -1;
    let pendingHash = null;
    const inputListeners = new Set();

    const info = () => ({ phase, reason, channel, playerId, attempt, tickRate: MINE_TICK_RATE });
    const notify = () => onChange(info());

    function setPhase(next, nextReason = null) {
        phase = next;
        reason = nextReason;
        notify();
    }

    function startWorld(message) {
        input?.close();
        inputListeners.clear();
        sequence = message.sequenceBase ?? 0;
        lastHeldBytes = null;
        lastHeldAt = -Infinity;
        lastPushedTick = -1;
        state = null;
        retryHeld = false;
        session?.dispose();
        session = createMineReplica({
            playerId,
            onHash: (report) => {
                pendingHash = report;
            },
            onCorrection: () => {
                lastPushedTick = -1;
                onBoundary(false);
            },
        });
        const connection = socket;
        const rollback = session.start(message);
        onBoundary(true);
        inbox = createRegionCommandInbox({
            replica: rollback.replica,
            onCommand(command) {
                session.receiveAcceptedCommand(command);
            },
        });
        input = createRegionInputClient({
            replica: rollback.replica,
            localPlayerId: playerId,
            observer: true,
            transport: {
                send(bytes) {
                    if (socket !== connection || connection.readyState !== WebSocket.OPEN)
                        return false;
                    connection.send(bytes);
                    return true;
                },
                subscribe(listener) {
                    inputListeners.add(listener);
                    return () => inputListeners.delete(listener);
                },
            },
            onReservation(receipt) {
                if (receipt.status === 'disabled') {
                    connection.close(syncCloseCode, 'Reservation unsupported');
                    return;
                }
                session.rejectReservation(receipt);
                if (receipt.sequence === lastHeldSequence && receipt.status !== 'accepted')
                    retryHeld = true;
            },
            onError: () => connection.close(syncCloseCode, 'Input continuity lost'),
        });
    }

    function takeSnapshot() {
        if (!session) return;
        if (session.tick === lastPushedTick && state) return;
        const snapshot = session.snapshot();
        if (!snapshot) return;
        lastPushedTick = session.tick;
        state = snapshot;
        if (phase !== 'online' && session.ready) {
            attempt = 0;
            setPhase('online');
        }
        return snapshot;
    }

    function clearTimers() {
        if (reconnectTimer !== null) clearTimeout(reconnectTimer);
        if (joinTimer !== null) clearTimeout(joinTimer);
        reconnectTimer = null;
        joinTimer = null;
    }

    function scheduleReconnect(nextReason) {
        const delay = Math.min(reconnectCapMs, reconnectBaseMs * 2 ** attempt);
        const jitter = delay * 0.2 * Math.random();
        attempt++;
        setPhase('reconnecting', nextReason);
        reconnectTimer = setTimeout(
            () => {
                reconnectTimer = null;
                if (wanted) openSocket();
            },
            Math.round(delay + jitter),
        );
    }

    function handleClose(connection, event) {
        if (socket !== connection) return;
        socket = null;
        clearTimers();
        const wasOnline = phase === 'online';
        welcomed = false;
        input?.close();
        input = null;
        if (!wanted) {
            setPhase('idle');
            return;
        }
        const kind = classifyChannelClose(event?.code);
        if (kind === 'version-mismatch') {
            // Never retry, never silently fall back to offline (PRD).
            wanted = false;
            resume = null;
            onResume(null);
            setPhase('incompatible', 'version-mismatch');
            return;
        }
        if (kind === 'invalid-session') {
            resume = null;
            onResume(null);
            if (!invalidSessionRetried) {
                invalidSessionRetried = true;
                attempt = 0;
                setPhase('connecting', 'invalid-session');
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    if (wanted) openSocket();
                }, 250);
                return;
            }
            scheduleReconnect('invalid-session');
            return;
        }
        scheduleReconnect(
            kind === 'retry-later' ? 'retry-later' : wasOnline ? 'lost' : 'unreachable',
        );
    }

    function openSocket() {
        clearTimers();
        const previous = socket;
        socket = null;
        previous?.close();
        welcomed = false;
        state = null;
        if (phase !== 'reconnecting') setPhase('connecting', reason);
        else notify();

        let connection;
        try {
            connection = new WebSocket(url);
        } catch {
            scheduleReconnect('unreachable');
            return;
        }
        connection.binaryType = 'arraybuffer';
        socket = connection;
        joinTimer = setTimeout(() => {
            if (socket === connection && phase !== 'online') connection.close();
        }, joinTimeoutMs);

        connection.addEventListener('open', () => {
            if (socket !== connection) return;
            const hello = { type: 'hello', protocol, version, guest };
            if (resume) hello.resume = resume;
            connection.send(JSON.stringify(hello));
        });
        connection.addEventListener('close', (event) => handleClose(connection, event));
        connection.addEventListener('error', () => {
            // The close event that follows carries the classification.
        });
        connection.addEventListener('message', ({ data }) => {
            if (socket !== connection) return;
            if (typeof data !== 'string') {
                const bytes = new Uint8Array(data);
                try {
                    // Command/seal frames go to the rollback inbox; anything
                    // else (reservation receipts) goes to the input client.
                    if (!inbox?.receive(bytes)) {
                        for (const listener of inputListeners) listener(bytes);
                    }
                } catch {
                    connection.close(syncCloseCode, 'Input continuity lost');
                }
                return;
            }
            let packet;
            try {
                packet = JSON.parse(data);
            } catch {
                connection.close(syncCloseCode, 'Invalid relay message');
                return;
            }
            try {
                if (packet.type === 'welcome') {
                    playerId = typeof packet.playerId === 'string' ? packet.playerId : '';
                    channel = typeof packet.channel === 'string' ? packet.channel : '';
                    if (typeof packet.ticket === 'string' && packet.ticket && channel) {
                        resume = { channel, ticket: packet.ticket };
                        onResume(resume);
                    }
                    welcomed = true;
                    notify();
                } else if (packet.type === 'start' && welcomed) {
                    startWorld(packet);
                } else if (packet.type === 'membership' && session) {
                    session.scheduleEvent(packet.event);
                } else if (packet.type === 'checkpoint-request' && session) {
                    const checkpoint = session.checkpoint();
                    if (checkpoint)
                        connection.send(
                            JSON.stringify({ type: 'checkpoint', id: packet.id, ...checkpoint }),
                        );
                } else if (packet.type === 'desync') {
                    if (desyncResyncs >= maxDesyncResyncs) {
                        wanted = false;
                        setPhase('incompatible', 'desync');
                        connection.close(syncCloseCode, 'Desync');
                        return;
                    }
                    desyncResyncs++;
                    // Rebuild from a majority checkpoint through the normal
                    // resume path; the seat and player survive.
                    connection.close(syncCloseCode, 'Desync resync');
                } else if (packet.type === 'emote') {
                    const from = packet.playerId;
                    const id = packet.id;
                    if (typeof from === 'string' && Number.isInteger(id)) {
                        onEmote(from, id);
                    }
                }
            } catch {
                connection.close(syncCloseCode, 'Sync error');
            }
            // Unknown frame types are ignored for forward compatibility.
        });
    }

    function submit(payload) {
        if (!input || !session || phase !== 'online') return false;
        const next = sequence + 1;
        if (!session.submitLocal(next, payload, input.submit)) return false;
        sequence = next;
        if (payload.length > 1) {
            lastHeldSequence = next;
            retryHeld = false;
            lastHeldAttempt = session.sealedThrough;
        }
        return true;
    }

    return {
        info,
        connect() {
            wanted = true;
            attempt = 0;
            invalidSessionRetried = false;
            desyncResyncs = 0;
            reason = null;
            openSocket();
        },
        // Intentional exit: tell the server so the seat returns immediately
        // instead of being held for the reconnect grace window.
        leave() {
            wanted = false;
            clearTimers();
            resume = null;
            onResume(null);
            const connection = socket;
            socket = null;
            if (connection && connection.readyState === WebSocket.OPEN) {
                try {
                    connection.send(JSON.stringify({ type: 'leave' }));
                } catch {
                    // Closing anyway below.
                }
            }
            connection?.close(1000, 'Left');
            welcomed = false;
            input?.close();
            input = null;
            setPhase('idle');
        },
        // Drop the socket but keep the resume ticket (page hide, menu
        // preview). The next connect() rejoins the same player if the
        // server grace window is still open.
        disconnect() {
            wanted = false;
            clearTimers();
            const connection = socket;
            socket = null;
            connection?.close();
            welcomed = false;
            input?.close();
            input = null;
            setPhase('idle');
        },
        send(inputAxes) {
            if (socket?.readyState !== WebSocket.OPEN || phase !== 'online') return false;
            heldAxes = { x: inputAxes.x, y: inputAxes.y };
            const held = encodeHeldInput(inputAxes.x, inputAxes.y);
            // Resubmit held state periodically as well as on change: a
            // replica that missed the original command (late join before
            // checkpoint held transfer, dropped frame) self-heals.
            const now = performance.now();
            const changed =
                !lastHeldBytes ||
                held[0] !== lastHeldBytes[0] ||
                held[1] !== lastHeldBytes[1] ||
                now - lastHeldAt > 2000;
            if (changed) {
                if (!submit(held)) return false;
                lastHeldBytes = held;
                lastHeldAt = now;
            }
            if (inputAxes.dash) {
                if (!submit(encodeDashInput())) return false;
            }
            return true;
        },
        sendEmote(id) {
            if (socket?.readyState !== WebSocket.OPEN || phase !== 'online') return false;
            socket.send(JSON.stringify({ type: 'emote', id }));
            return true;
        },
        close({ leave = false } = {}) {
            if (leave) this.leave();
            else this.disconnect();
            session?.dispose();
            session = null;
        },
        sample(now) {
            if (session) {
                try {
                    session.advance(now);
                } catch {
                    socket?.close(syncCloseCode, 'Sync error');
                }
                if (retryHeld && phase === 'online' && session.sealedThrough > lastHeldAttempt) {
                    retryHeld = false;
                    lastHeldBytes = null;
                    // Resubmit the held axes under a fresh sequence.
                    const held = encodeHeldInput(heldAxes.x, heldAxes.y);
                    if (submit(held)) {
                        lastHeldBytes = held;
                        lastHeldAt = now;
                    }
                }
                if (pendingHash && socket?.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify({ type: 'hash', ...pendingHash }));
                    pendingHash = null;
                }
                return takeSnapshot();
            }
            return null;
        },
    };
}
