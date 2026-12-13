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
// Snapshot history uses GameKit's graph adapter (v0.67.66, graph budget
// split in v0.67.67): saveGraph
// hands the SDK a partial snapshot (world.captureSnapshot) — the encoded
// dynamic part (active chunks + participants + pending events) plus
// cold chunk arrays shared by reference under copy-on-write — and the
// SDK owns the tick-keyed ring (windowTicks + 1 entries). A grown
// channel's explored chunks therefore cost one shared copy across the
// whole ring instead of a full world encode per predicted tick.
// estimateGraphBytes prices a graph from the O(1) counts captured with
// it (never a JSON encoding, which would resurrect the cost the graph
// form exists to avoid), and exportConfirmed rebuilds the full
// canonical checkpoint graph from the retained confirmed partial
// snapshot for the donor path.
const KIB = 1024;

// Per-graph size estimate coefficients. The ring is priced at measured
// heap scale (MINE_GRAPH_HEAP_ESTIMATE, the default and what the adapter
// below binds explicitly) against rollback.maxGraphHistoryBytes in
// network-settings.js; GameKit v0.67.67 split that graph budget out from
// the 64 MiB byte-snapshot cap, so the estimate no longer has to
// understate heap to fit a legal budget. Cold chunks price at their
// marginal ring cost (a shared map entry), not their retained heap,
// which the ring pays once across all entries: a typical grown world
// (262 explored chunks, one neighbourhood hot) estimates ~0.9 MiB per
// graph and ~12 MiB per 13-entry ring, matching the measured ring heap.
// The all-hot worst case (24 players scattered so ~380 explored chunks
// at the 4 MiB checkpoint cap are all hot) estimates ~9.3 MiB per graph
// and ~121 MiB per ring, inside the 256 MiB budget with headroom for
// shard/mark bursts and coefficient error, so a mature channel keeps
// predicting instead of failing on history-capacity.
//
// MINE_GRAPH_ESTIMATE is the old JSON/wire scale (~11 KiB per chunk on
// the wire, roughly half of heap). Nothing budgets against it any more;
// it stays as the wire-scale reference for checkpoint-size reasoning.
export const MINE_GRAPH_ESTIMATE = Object.freeze({
    baseBytes: 128 * KIB,
    hotChunkBytes: 9 * KIB,
    coldChunkBytes: 256,
    participantBytes: 16 * KIB,
    activeRockBytes: KIB / 4,
    shardBytes: KIB / 4,
});
export const MINE_GRAPH_HEAP_ESTIMATE = Object.freeze({
    baseBytes: 256 * KIB,
    hotChunkBytes: 20 * KIB,
    coldChunkBytes: 256,
    participantBytes: 16 * KIB,
    activeRockBytes: KIB / 2,
    shardBytes: KIB / 2,
});

export function estimateMineGraphBytes(graph, coefficients = MINE_GRAPH_HEAP_ESTIMATE) {
    const counts = graph?.snapshot?.counts ?? {};
    return (
        coefficients.baseBytes +
        (counts.hotChunks ?? 0) * coefficients.hotChunkBytes +
        (counts.coldChunks ?? 0) * coefficients.coldChunkBytes +
        (counts.participants ?? 0) * coefficients.participantBytes +
        (counts.activeRocks ?? 0) * coefficients.activeRockBytes +
        (counts.shards ?? 0) * coefficients.shardBytes
    );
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
    // Hash of the latest hash-boundary state this replica stepped, keyed
    // by boundary tick. A predicted step writes a candidate; a rollback
    // resimulation of the same tick overwrites it with the canonical
    // state, so by the time the tick confirms the candidate is the
    // confirmed hash. Capturing it in step avoids reading the confirmed
    // graph back out of the SDK ring (saveConfirmed is busy-reentrant
    // inside onConfirmed, and a boundary crossed during confirmed-only
    // catch-up may never enter the ring at all).
    let hashCandidate = null;
    const pendingHashes = [];

    function saveGraph() {
        return {
            tick: headTick,
            snapshot: world.captureSnapshot(),
            held: Array.from(heldByPlayer, ([id, held]) => [id, held.x, held.y]),
        };
    }

    function loadGraph(graph) {
        // The dynamic part decodes into fresh objects and cold chunks
        // splice back as shared pristine arrays, so the retained graph
        // is not mutated and can be restored again.
        world.restoreSnapshot(graph.snapshot);
        heldByPlayer.clear();
        for (const [player, x, y] of graph.held) heldByPlayer.set(player, { x, y });
        headTick = graph.tick;
    }

    function exportConfirmed(graph) {
        return new TextEncoder().encode(
            JSON.stringify({
                snapshot: JSON.stringify(world.encodeSnapshot(graph.snapshot)),
                held: graph.held,
            }),
        );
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
        if (headTick % MINE_HASH_INTERVAL_TICKS === 0)
            hashCandidate = { tick: headTick, hash: world.stateHash() };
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
            hashCandidate = null;
            pendingHashes.length = 0;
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
                    saveGraph,
                    loadGraph,
                    estimateGraphBytes: (graph) =>
                        estimateMineGraphBytes(graph, MINE_GRAPH_HEAP_ESTIMATE),
                    exportConfirmed,
                    step: stepWorld,
                },
                onEvent(event) {
                    if (event.type === 'reconciled' || event.type === 'prediction-reset')
                        onCorrection(event);
                },
                onConfirmed({ tick }) {
                    events.delete(tick);
                    const boundary = tick + 1;
                    // Report after advanceFrame returns: onHash consumers
                    // must not run inside the busy replica callback.
                    if (
                        boundary % MINE_HASH_INTERVAL_TICKS === 0 &&
                        hashCandidate?.tick === boundary
                    )
                        pendingHashes.push({ tick: boundary, hash: hashCandidate.hash });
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
            const count = controller.advanceFrame({
                now,
                replica: rollback,
                // Recovering only until the first prime; after that a
                // two-tick seal burst must not reset prediction (soulmori
                // latches ready the same way).
                recovering: !primedOnce && !canPrime(),
            });
            if (!primedOnce && canPrime() && rollback.primed) primedOnce = true;
            while (pendingHashes.length) onHash(pendingHashes.shift());
            return count;
        },
        submitLocal(sequence, payload, send) {
            return rollback?.submitLocal(sequence, payload, send) ?? false;
        },
        receiveAcceptedCommand(command) {
            return rollback?.receiveAcceptedCommand(command) ?? false;
        },
        rejectReservation(receipt) {
            // GameKit queues receipts that arrive synchronously inside
            // submitLocal's send and applies them when the busy call
            // unwinds; no game-side queue is needed.
            if (!rollback || receipt.status === 'accepted' || rollback.failed) return;
            rollback.rejectReservation(receipt);
        },
        resetPrediction() {
            if (rollback && !rollback.failed) rollback.resetPrediction();
        },
        checkpoint() {
            if (!world || !rollback || rollback.failed) return null;
            try {
                // Confirmed graph only, encoded by exportConfirmed. The
                // SDK throws when the boundary graph is no longer
                // retained (confirmed-only catch-up that primed past it
                // without predicting it); then this replica simply
                // cannot donate right now.
                const { tick, bytes } = rollback.saveConfirmed();
                const { snapshot, held } = JSON.parse(new TextDecoder().decode(bytes));
                return { tick, snapshot, held };
            } catch {
                return null;
            }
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
