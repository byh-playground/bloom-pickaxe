import {
    createRegionCommandInbox,
    createRegionInputClient,
    REGION_COMMAND_FRAME,
    REGION_WIDE_COMMAND_FRAME,
} from '../vendor/gamekit/multiplayer.js';
import { classifyChannelClose, createWorkerWebSocket } from '../vendor/gamekit/transport.js';
import { encodeAttackInput, encodeHeldInput } from './input-codec.js';
import { MINE_TICK_RATE } from './network-settings.js';
import { createMineReplica } from './replica.js';

// Snapshot playback: interpolate between confirmed world states on a
// jitter-absorbing clock, extrapolating briefly when packets stall. Used
// for online state and for the offline world alike so both render through
// the same smoothing path.

// One tick of render interpolation over the predicted head. The rollback
// replica already runs ahead of the seal, so the old 100 ms confirmed-tick
// playback delay would only add back the latency prediction removed.
const playbackDelayMs = 34;
const maximumSnapshots = 12;
const maximumDelayMs = 320;
const maxExtrapolationMs = 100;
const attackDrawMs = 65;
const attackPreviewHoldMs = 550;
const attackPreviewReleaseMs = 85;
const mix = (a, b, weight) => a + (b - a) * weight;

export function createPlayback(delayMs = playbackDelayMs, metrics) {
    const frames = [];
    const display = new Map();
    let time, lastFrameAt, firstFrameAt;
    let previous, lastArrival, lastSnapshotTime;
    let targetDelay = delayMs;
    let network = false;
    let started = false;

    function actors(first, second, timing, prefix, identity, visible) {
        const models = [];
        for (const actor of first.values()) {
            const key = identity(actor);
            const cacheKey = prefix + key;
            visible.add(cacheKey);
            const model = display.get(cacheKey) ?? {};
            display.set(cacheKey, model);
            Object.assign(model, actor);
            const next = second.get(key);
            // The next buffered packet can already contain a contact between the samples.
            const blink = next?.hitstopAt <= time && next.hitstopAt > timing.from ? next : actor;
            model.blinkAt = blink.hitstopAt;
            model.blinkUntil = blink.hitstopUntil;
            if (
                next &&
                actor.spawnRevision === next.spawnRevision &&
                Math.hypot(actor.x - next.x, actor.y - next.y) <= 350
            ) {
                const paused = actor.hitstopUntil > timing.from;
                const weight = !paused
                    ? timing.weight
                    : timing.to <= actor.hitstopUntil
                      ? 0
                      : Math.max(0, (time - actor.hitstopUntil) / (timing.to - actor.hitstopUntil));
                model.x = mix(actor.x, next.x, weight);
                model.y = mix(actor.y, next.y, weight);
                if (
                    next.impact?.origin &&
                    next.impact.at > timing.from &&
                    actor.hitstopUntil > timing.from &&
                    time >= actor.hitstopUntil
                )
                    model.impact = { ...next.impact, at: actor.hitstopUntil };
                if (Number.isFinite(actor.z) && Number.isFinite(next.z))
                    model.z = Math.max(0, mix(actor.z, next.z, weight));
            }
            models.push(model);
        }
        return models;
    }
    function index(records, identity) {
        return new Map(records.map((actor) => [identity(actor), { ...actor }]));
    }
    const byId = (actor) => actor.id;
    const byUid = (actor) => actor.uid;

    function push(state, receivedAt) {
        if (frames.length && state.time <= frames.at(-1).state.time) return;
        if (Number.isFinite(receivedAt)) {
            network = true;
            if (lastArrival !== undefined) {
                const gap = receivedAt - lastArrival;
                const step = state.time - lastSnapshotTime;
                const extra = Math.max(0, gap - step);
                targetDelay = Math.min(
                    maximumDelayMs,
                    Math.max(delayMs, delayMs + extra, targetDelay - Math.min(step, 100) * 0.025),
                );
            }
            lastArrival = receivedAt;
            lastSnapshotTime = state.time;
        }
        frames.push({
            state: {
                ...state,
                bag: { ...state.bag },
                marks: [...state.marks],
            },
            players: index([state.player, ...(state.others ?? [])], byId),
            rocks: index(state.rocks, byUid),
            shards: index(state.shards, byId),
            finishSplits: state.marks.filter((mark) => mark.kind === 'split' && mark.finisher),
        });
        if (frames.length > maximumSnapshots) previous = frames.shift();
    }

    function sample(now) {
        if (!frames.length) return null;
        const newest = frames.at(-1).state.time;
        if (time === undefined) time = frames[0].state.time;
        firstFrameAt ??= now;
        started ||= newest - time >= targetDelay - 0.001 || now - firstFrameAt >= targetDelay * 1.5;
        const elapsed = lastFrameAt === undefined ? 0 : Math.max(0, now - lastFrameAt);
        lastFrameAt = now;
        // A small clock correction absorbs arrival jitter without resetting the lerp at each packet.
        const lag = newest - time;
        const pace = Math.min(1.12, Math.max(0.72, 1 + (lag - targetDelay) / 300));
        const tail = network && (frames.length > 1 || previous) ? maxExtrapolationMs : 0;
        const lastTime = time;
        if (started)
            time = Math.max(frames[0].state.time, Math.min(newest + tail, time + elapsed * pace));
        if (started) {
            metrics?.record('bufferMs', Math.max(0, newest - time));
            metrics?.record('bufferEmpty', newest - time <= 0.001 ? 1 : 0);
            metrics?.record('extrapolateFrame', time > newest ? 1 : 0);
            metrics?.record('playbackFrozen', elapsed > 0 && time === lastTime ? 1 : 0);
            metrics?.record('targetBufferMs', targetDelay);
        }
        while (frames.length > 1 && frames[1].state.time <= time) previous = frames.shift();
        const first = frames[0];
        const overdue = Math.max(0, time - first.state.time);
        const second = frames[1] ?? (overdue > 0 && previous ? previous : first);
        const extrapolating = second.state.time < first.state.time;
        const poseTime = extrapolating
            ? overdue * (1 - overdue / (2 * maxExtrapolationMs))
            : overdue;
        const weight = first === second ? 0 : poseTime / (second.state.time - first.state.time);
        const timing = { from: first.state.time, to: second.state.time, weight };
        let rockSamples = first.rocks;
        let shardSamples = first.shards;
        let marks = first.state.marks;
        if (timing.to > timing.from) {
            for (const split of second.finishSplits) {
                if (split.at <= timing.from || split.at > time) continue;
                if (rockSamples === first.rocks) {
                    rockSamples = new Map(rockSamples);
                    shardSamples = new Map(shardSamples);
                    marks = [...marks];
                }
                const { rockUid, firstShardId, lastShardId } = split.finisher;
                rockSamples.delete(rockUid);
                for (let id = firstShardId; id <= lastShardId; id++) {
                    const shard = second.shards.get(id);
                    if (shard) shardSamples.set(id, shard);
                }
                marks.push(split);
            }
        }
        const visible = new Set();
        const [player, ...others] = actors(
            first.players,
            second.players,
            timing,
            'p:',
            byId,
            visible,
        );
        const rocks = actors(rockSamples, second.rocks, timing, 'r:', byUid, visible);
        const shards = actors(shardSamples, second.shards, timing, 's:', byId, visible);
        for (const key of display.keys()) if (!visible.has(key)) display.delete(key);
        const actorFor = (actor) =>
            actor?.uid ? display.get('r:' + actor.uid) : display.get('s:' + actor?.id);
        const remap = (entry, field) => {
            const actor = actorFor(entry?.[field]);
            return actor ? { ...entry, [field]: actor } : null;
        };
        return {
            ...first.state,
            time,
            marks,
            player,
            others,
            rocks,
            shards,
            target: remap(first.state.target, 'actor'),
            breaking: remap(first.state.breaking, 'target'),
            breakingOthers: (first.state.breakingOthers ?? [])
                .map((entry) => remap(entry, 'target'))
                .filter(Boolean),
        };
    }
    return { push, sample };
}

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
const resumeStorageKey = 'bloom-pickaxe:resume';
const joinTimeoutMs = 20_000;
const reconnectBaseMs = 800;
const reconnectCapMs = 12_000;
const emoteBubbleMs = 1900;
const maxDesyncResyncs = 3;

function readResume() {
    try {
        const parsed = JSON.parse(sessionStorage.getItem(resumeStorageKey) ?? 'null');
        if (
            parsed &&
            typeof parsed.channel === 'string' &&
            parsed.channel &&
            typeof parsed.ticket === 'string' &&
            parsed.ticket
        )
            return { channel: parsed.channel, ticket: parsed.ticket };
    } catch {
        // Corrupt or unavailable storage simply means a fresh join.
    }
    return null;
}

function writeResume(resume) {
    try {
        if (resume) sessionStorage.setItem(resumeStorageKey, JSON.stringify(resume));
        else sessionStorage.removeItem(resumeStorageKey);
    } catch {
        // Resume is best-effort; the seat grace still covers in-page retries.
    }
}

export function createOnlineClient({
    url,
    guest,
    protocol,
    version,
    onChange = () => {},
    onEmote = () => {},
    metrics = null,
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
    let resume = readResume();
    let session = null;
    let input = null;
    let playback = null;
    let state = null;
    let sequence = 0;
    let lastHeldBytes = null;
    let lastHeldAt = -Infinity;
    let heldAxes = { x: 0, y: 0 };
    let inbox = null;
    let retryHeld = false;
    let lastHeldSequence = -1;
    let lastHeldAttempt = -1;
    let displayedPlayer;
    let miningTransition;
    let attackPreview;
    let displayedSwing;
    let lastPushedTick = -1;
    let pendingHash = null;
    const emoteBubbles = new Map();
    const inputListeners = new Set();

    const info = () => ({ phase, reason, channel, playerId, attempt, tickRate: MINE_TICK_RATE });
    const notify = () => onChange(info());

    function setPhase(next, nextReason = null) {
        phase = next;
        reason = nextReason;
        notify();
    }

    function previewAttack(now) {
        if (
            attackPreview ||
            !state ||
            state.swing ||
            displayedSwing ||
            !state.player.hp ||
            state.time < (state.player.hitstopUntil ?? 0)
        )
            return;
        const { player, target } = state;
        const facing = target
            ? { x: target.spot.x - player.x, y: target.spot.y - player.y }
            : { x: player.faceX, y: player.faceY };
        attackPreview = {
            at: now,
            after: state.time,
            spawnRevision: player.spawnRevision,
            facing,
        };
    }

    function previewPose(scene, now) {
        if (!attackPreview) return undefined;
        const age = now - attackPreview.at;
        const resolved = scene.swing?.at > attackPreview.after && scene.swing.contacted;
        if (
            !scene.player.hp ||
            scene.player.spawnRevision !== attackPreview.spawnRevision ||
            resolved ||
            age >= attackPreviewHoldMs + attackPreviewReleaseMs
        ) {
            attackPreview = undefined;
            return undefined;
        }
        const rise = Math.min(1, Math.max(0, age / attackDrawMs));
        const release = Math.max(0, (age - attackPreviewHoldMs) / attackPreviewReleaseMs);
        return { load: (1 - (1 - rise) ** 2) * (1 - release), facing: attackPreview.facing };
    }

    function startWorld(message) {
        input?.close();
        inputListeners.clear();
        sequence = message.sequenceBase ?? 0;
        lastHeldBytes = null;
        lastHeldAt = -Infinity;
        lastPushedTick = -1;
        state = null;
        playback = createPlayback(playbackDelayMs, metrics);
        retryHeld = false;
        session?.dispose();
        session = createMineReplica({
            playerId,
            onHash: (report) => {
                pendingHash = report;
            },
            onCorrection: () => {
                // Rollback moved the predicted head; drop stale display
                // state so the next snapshot re-anchors rendering.
                displayedPlayer = undefined;
                miningTransition = undefined;
                attackPreview = undefined;
                playback = createPlayback(playbackDelayMs, metrics);
                lastPushedTick = -1;
            },
        });
        const connection = socket;
        const rollback = session.start(message, {
            pollAcceptedCommands: connection.pollEarlyFrames
                ? (accept) =>
                      connection.pollEarlyFrames((buffer) =>
                          inbox.receiveCommands(new Uint8Array(buffer), accept),
                      )
                : undefined,
        });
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
                    connection.close(1012, 'Reservation unsupported');
                    return;
                }
                session.rejectReservation(receipt);
                if (receipt.sequence === lastHeldSequence && receipt.status !== 'accepted')
                    retryHeld = true;
            },
            onError: () => connection.close(1012, 'Input continuity lost'),
        });
    }

    function pushSnapshot(now) {
        if (!session) return;
        if (session.tick === lastPushedTick && state) return;
        const snapshot = session.snapshot();
        if (!snapshot) return;
        lastPushedTick = session.tick;
        state = snapshot;
        playback.push(snapshot, now);
        if (phase !== 'online' && session.ready) {
            attempt = 0;
            setPhase('online');
        }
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
        attackPreview = undefined;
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
            writeResume(null);
            setPhase('incompatible', 'version-mismatch');
            return;
        }
        if (kind === 'invalid-session') {
            resume = null;
            writeResume(null);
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
        displayedPlayer = undefined;
        miningTransition = undefined;
        attackPreview = undefined;
        displayedSwing = undefined;
        if (phase !== 'reconnecting') setPhase('connecting', reason);
        else notify();

        let connection;
        try {
            connection =
                createWorkerWebSocket(url, {
                    mirrorKinds: [REGION_COMMAND_FRAME, REGION_WIDE_COMMAND_FRAME],
                }) ?? new WebSocket(url);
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
                    connection.close(1012, 'Input continuity lost');
                }
                return;
            }
            let packet;
            try {
                packet = JSON.parse(data);
            } catch {
                connection.close(1002);
                return;
            }
            try {
                if (packet.type === 'welcome') {
                    playerId = typeof packet.playerId === 'string' ? packet.playerId : '';
                    channel = typeof packet.channel === 'string' ? packet.channel : '';
                    if (typeof packet.ticket === 'string' && packet.ticket && channel) {
                        resume = { channel, ticket: packet.ticket };
                        writeResume(resume);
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
                        connection.close(1012, 'Desync');
                        return;
                    }
                    desyncResyncs++;
                    // Rebuild from a majority checkpoint through the normal
                    // resume path; the seat and player survive.
                    connection.close(1012, 'Desync resync');
                } else if (packet.type === 'emote') {
                    const from = packet.playerId;
                    const id = packet.id;
                    if (typeof from === 'string' && Number.isInteger(id)) {
                        emoteBubbles.set(from, { id, shownAt: performance.now() });
                        onEmote(from, id);
                    }
                }
            } catch {
                connection.close(1012, 'Sync error');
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
            writeResume(null);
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
            if (inputAxes.attack) {
                if (!submit(encodeAttackInput())) return false;
                previewAttack(performance.now());
            }
            return true;
        },
        sendEmote(id) {
            if (socket?.readyState !== WebSocket.OPEN || phase !== 'online') return false;
            socket.send(JSON.stringify({ type: 'emote', id }));
            return true;
        },
        showEmote(player, id) {
            emoteBubbles.set(player, { id, shownAt: performance.now() });
        },
        sample(now) {
            if (session) {
                try {
                    session.advance(now);
                } catch {
                    socket?.close(1012, 'Sync error');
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
                pushSnapshot(now);
            }
            const scene = playback?.sample(now);
            if (!scene) return null;
            displayedSwing = scene.swing;
            if (displayedPlayer?.spawnRevision !== scene.player.spawnRevision) {
                displayedPlayer = undefined;
                miningTransition = undefined;
            }
            // The local body renders from the predicted head, not the
            // interpolated playback scene (soulmori does the same).
            const canPredict = state && scene.player.spawnRevision === state.player.spawnRevision;
            const swing = scene.swing?.rockUid ? scene.swing : state?.swing;
            const finisher = (mark) =>
                mark.kind === 'finisher' &&
                mark.attackerId === playerId &&
                scene.time < mark.recoilUntil;
            const contactAt =
                scene.marks.findLast(finisher)?.at ??
                state?.marks.findLast(finisher)?.at ??
                (swing?.rockUid ? swing.contactAt : undefined);
            let pose = canPredict ? state.player : scene.player;
            if (canPredict && contactAt !== undefined) {
                miningTransition ??= {
                    at: scene.time,
                    x: (displayedPlayer?.x ?? pose.x) - pose.x,
                    y: (displayedPlayer?.y ?? pose.y) - pose.y,
                };
                const left = Math.max(0, contactAt - scene.time);
                const blend = Math.min(1, left / Math.max(1, contactAt - miningTransition.at));
                if (blend > 0) {
                    pose = {
                        ...pose,
                        x: pose.x + miningTransition.x * blend,
                        y: pose.y + miningTransition.y * blend,
                    };
                }
            } else {
                miningTransition = undefined;
            }
            displayedPlayer = Object.assign(displayedPlayer ?? {}, pose);
            for (const [player, bubble] of emoteBubbles)
                if (now - bubble.shownAt > emoteBubbleMs) emoteBubbles.delete(player);
            return {
                ...scene,
                player: displayedPlayer,
                attackPreview: previewPose(scene, now),
                emoteBubbles,
            };
        },
    };
}
