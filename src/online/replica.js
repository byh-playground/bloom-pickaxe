import { MultiplayerController } from '../vendor/gamekit/multiplayer.js';
import { createMineWorld } from '../world/world.js';
import { decodeInputCommand, NEUTRAL_HELD } from './input-codec.js';
import { MINE_HASH_INTERVAL_TICKS, MINE_NETWORK_SETTINGS } from './network-settings.js';

// One client's deterministic replica of a channel world, with star-command
// rollback prediction (the soulmori pattern): the server reserves inputs
// onto client-requested ticks and streams accepted commands immediately;
// this replica executes ahead of the seal with its own input applied on
// the next frame, and GameKit's StarRollbackReplica restores + resimulates
// when a sealed batch disagrees with the prediction. Transport and
// rendering stay outside; the online client feeds sealed batches in
// through the region inbox and reads snapshots out, and tests drive the
// same object without a socket.
//
// Membership events are applied at their stamped tick before that tick's
// commands, in the order the relay broadcast them. They stay in the map
// until the tick confirms so a rollback replay re-applies them, and
// scheduling one invalidates the predicted suffix from its tick. A join
// creates the participant, a leave removes it, and offline/online keep
// the participant but clear its held input so a dropped player stops
// walking everywhere.
//
// Snapshot history: the rollback adapter must hand GameKit Uint8Array
// snapshots, but a mine checkpoint graph is ~0.3 MB of JSON and encoding
// it to bytes every predicted tick would dominate the frame. Instead the
// adapter keeps the encoded graphs in its own bounded ring and returns a
// 4-byte token; load() resolves the token back to the graph. The ring
// holds window+2 entries, so memory stays bounded by the prediction
// window, and checkpoint() exports the confirmed graph as JSON for the
// donor path exactly as before.
const HISTORY_ENTRIES = MINE_NETWORK_SETTINGS.rollback.windowTicks + 2;

function hashEncoded(encoded) {
    // Same FNV-1a over the canonical JSON as world.stateHash().
    const text = JSON.stringify(encoded);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

export function createMineReplica({ playerId, onHash = () => {}, onCorrection = () => {} }) {
    const controller = new MultiplayerController(MINE_NETWORK_SETTINGS);
    let world = null;
    let rollback = null;
    let activation = Infinity;
    let headTick = 0;
    let primedOnce = false;
    const names = new Map();
    const events = new Map(); // tick -> membership events, until confirmed
    const heldByPlayer = new Map();
    const history = new Map(); // tick -> {id, tick, encoded, held}, latest per tick
    let nextHistoryId = 1;
    const pendingReceipts = [];

    function saveSnapshot() {
        const entry = {
            id: nextHistoryId++,
            tick: headTick,
            encoded: world.serialize(),
            held: Array.from(heldByPlayer, ([id, held]) => [id, held.x, held.y]),
        };
        history.set(entry.tick, entry);
        // Keep the confirmed boundary entry (checkpoint donation, hash,
        // resetPrediction) and everything after it; older ticks can never
        // be restored again.
        const boundary = rollback?.confirmedBoundary ?? 0;
        for (const tick of history.keys()) if (tick < boundary) history.delete(tick);
        while (history.size > HISTORY_ENTRIES) {
            const oldest = Math.min(...history.keys());
            if (oldest >= boundary) break;
            history.delete(oldest);
        }
        const bytes = new Uint8Array(4);
        new DataView(bytes.buffer).setUint32(0, entry.id, true);
        return bytes;
    }

    function loadSnapshot(bytes) {
        const id = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
        const entry = [...history.values()].find((item) => item.id === id);
        if (!entry) throw new Error('Mine rollback history lost its snapshot');
        world.restore(entry.encoded);
        heldByPlayer.clear();
        for (const [player, x, y] of entry.held) heldByPlayer.set(player, { x, y });
        headTick = entry.tick;
    }

    // Encoded graph + held inputs at the confirmed boundary, for checkpoint
    // donation and hash reporting. Never the speculative head.
    function confirmedState() {
        const boundary = rollback.confirmedBoundary;
        if (headTick === boundary) {
            return {
                tick: boundary,
                encoded: world.serialize(),
                held: Array.from(heldByPlayer, ([id, held]) => [id, held.x, held.y]),
            };
        }
        return history.get(boundary) ?? null;
    }

    function stepWorld({ tick, commands }) {
        for (const event of events.get(tick) ?? []) {
            if (event.type === 'join') world.join(event.playerId);
            else if (event.type === 'leave') {
                world.leave(event.playerId);
                heldByPlayer.delete(event.playerId);
            } else {
                heldByPlayer.set(event.playerId, { ...NEUTRAL_HELD });
            }
        }
        const attacks = new Set();
        for (const command of commands) {
            const decoded = decodeInputCommand(command.payload);
            if (!decoded) continue;
            if (decoded.attack) attacks.add(command.playerId);
            else heldByPlayer.set(command.playerId, { x: decoded.x, y: decoded.y });
        }
        const inputs = new Map();
        for (const [id, held] of heldByPlayer)
            inputs.set(id, { x: held.x, y: held.y, attack: attacks.has(id) });
        for (const id of attacks) if (!inputs.has(id)) inputs.set(id, { x: 0, y: 0, attack: true });
        world.tick(inputs);
        headTick = tick + 1;
    }

    function scheduleEvent(event) {
        if (!rollback || event.tick < rollback.confirmedBoundary) return;
        if (event.type === 'join') {
            if (event.meta?.name) names.set(event.playerId, event.meta.name);
            if (rollback.replica.playerIndex(event.playerId) === undefined)
                rollback.replica.authorizePlayerAt(event.playerId, event.tick);
        }
        if (event.playerId === playerId && (event.type === 'join' || event.type === 'online'))
            activation = event.tick;
        const list = events.get(event.tick) ?? [];
        list.push(event);
        events.set(event.tick, list);
        rollback.invalidateFrom(event.tick);
    }

    function drainReceipts() {
        while (pendingReceipts.length) {
            try {
                rollback?.rejectReservation(pendingReceipts[0]);
            } catch {
                return;
            }
            pendingReceipts.shift();
        }
    }

    const canPrime = () =>
        rollback &&
        rollback.confirmedBoundary > activation &&
        rollback.replica.sealedThrough - rollback.confirmedBoundary <= 2;

    return {
        get world() {
            return world;
        },
        // The region replica, for transport wiring only. Never advance it
        // directly; advance() drives the rollback replica.
        get replica() {
            return rollback?.replica ?? null;
        },
        get rollback() {
            return rollback;
        },
        get activation() {
            return activation;
        },
        // Predicted head tick (next tick to execute).
        get tick() {
            return rollback?.tick ?? 0;
        },
        get confirmedTick() {
            return rollback?.confirmedBoundary ?? 0;
        },
        get sealedThrough() {
            return rollback?.replica.sealedThrough ?? 0;
        },
        get ready() {
            return primedOnce;
        },
        start(message, { pollAcceptedCommands } = {}) {
            events.clear();
            heldByPlayer.clear();
            history.clear();
            // Held inputs submitted before the checkpoint are not in the
            // world graph; the donor reports them so this replica applies
            // the same movement from the checkpoint tick onward.
            for (const [id, x, y] of message.held ?? []) heldByPlayer.set(id, { x, y });
            names.clear();
            for (const entry of message.roster ?? [])
                if (entry.meta?.name) names.set(entry.playerId, entry.meta.name);
            world?.dispose();
            world = createMineWorld(message.seed, { online: true });
            if (message.snapshot) world.restore(JSON.parse(message.snapshot));
            activation = message.activation ?? Infinity;
            headTick = message.tick;
            primedOnce = false;
            rollback = controller.createRollbackReplica({
                group: message.group,
                tick: message.tick,
                admissions: message.admissions ?? [],
                allowPartialFirstBatch: true,
                localPlayerId: playerId,
                pollAcceptedCommands,
                adapter: {
                    save: saveSnapshot,
                    load: loadSnapshot,
                    step: stepWorld,
                },
                onEvent(event) {
                    if (event.type === 'reconciled' || event.type === 'prediction-reset')
                        onCorrection(event);
                },
                onConfirmed({ tick }) {
                    events.delete(tick);
                    const boundary = tick + 1;
                    if (boundary % MINE_HASH_INTERVAL_TICKS === 0) {
                        const confirmed = confirmedState();
                        if (confirmed && confirmed.tick === boundary)
                            onHash({ tick: boundary, hash: hashEncoded(confirmed.encoded) });
                    }
                },
            });
            for (const event of message.events ?? []) scheduleEvent(event);
            return rollback;
        },
        scheduleEvent,
        // Drive one frame on the caller's monotonic clock. While catching
        // up (late join / reconnect) only confirmed ticks run; once the
        // seal is within a tick, prediction primes ahead of it.
        advance(now = performance.now()) {
            if (!rollback) return 0;
            drainReceipts();
            const count = controller.advanceFrame({
                now,
                replica: rollback,
                // Recovering only until the first prime; after that a
                // two-tick seal burst must not reset prediction (soulmori
                // latches ready the same way).
                recovering: !primedOnce && !canPrime(),
            });
            if (!primedOnce && canPrime() && rollback.primed) primedOnce = true;
            return count;
        },
        submitLocal(sequence, payload, send) {
            const accepted = rollback?.submitLocal(sequence, payload, send) ?? false;
            drainReceipts();
            return accepted;
        },
        receiveAcceptedCommand(command) {
            return rollback?.receiveAcceptedCommand(command) ?? false;
        },
        rejectReservation(receipt) {
            if (!rollback || receipt.status === 'accepted') return;
            try {
                rollback.rejectReservation(receipt);
            } catch {
                // A receipt can arrive synchronously inside submitLocal's
                // send (in-process transports); the replica is busy then,
                // so apply it once the submit unwinds.
                pendingReceipts.push(receipt);
            }
        },
        resetPrediction() {
            if (rollback && !rollback.failed) rollback.resetPrediction();
        },
        checkpoint() {
            if (!world || !rollback) return null;
            const confirmed = confirmedState();
            if (!confirmed) return null;
            return {
                tick: confirmed.tick,
                snapshot: JSON.stringify(confirmed.encoded),
                held: confirmed.held,
            };
        },
        snapshot() {
            if (!world || !rollback || rollback.tick <= activation) return null;
            const snapshot = world.snapshot(playerId);
            if (!snapshot) return null;
            snapshot.player = {
                ...snapshot.player,
                id: playerId,
                name: names.get(playerId) ?? '',
            };
            snapshot.others = snapshot.others.map((other) => ({
                ...other,
                name: names.get(other.id) ?? '',
            }));
            snapshot.ranking = snapshot.ranking.map((entry) => ({
                ...entry,
                name: names.get(entry.id) ?? '',
            }));
            return snapshot;
        },
        dispose() {
            world?.dispose();
            world = null;
            rollback = null;
        },
    };
}
