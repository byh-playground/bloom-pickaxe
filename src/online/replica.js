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
// Snapshot history uses GameKit's graph adapter (v0.67.66): a mine
// checkpoint graph is ~0.3 MB of JSON and encoding it to bytes every
// predicted tick would dominate the frame, so saveGraph hands the SDK the
// encoded graph itself and the SDK owns the tick-keyed ring
// (windowTicks + 1 entries). estimateGraphBytes reports a conservative
// heap estimate from O(1) graph counts (never a JSON encoding, which
// would resurrect the cost the graph form exists to avoid), and
// exportConfirmed encodes only the retained confirmed graph for the
// donor path.
const KIB = 1024;

// Per-graph size estimate from O(1) counts. Measured on a fresh online
// world (seed 17, 2 players, 300 ticks): 40 explored chunks, 270 rocks,
// ~437 KiB of checkpoint JSON, ~1.2 MiB of heap for the encoded graph.
// The coefficients track the JSON scale (~11 KiB per chunk), so the
// estimate understates true heap by roughly 2x; that is deliberate.
// GameKit caps maxHistoryBytes at 64 MiB, and pricing full heap would
// make the 13-entry ring exceed any legal budget long before the
// 4 MiB checkpoint cap (~380 chunks), killing a mature channel on
// history-capacity. At JSON scale the cap-scale graph estimates
// ~4.5 MiB and the ring ~59 MiB, inside the 64 MiB budget, so growth
// degrades memory (bounded by the window) instead of failing the
// replica. Partial snapshots remain the real fix for ring memory.
export function estimateMineGraphBytes(graph) {
    const fields = graph?.encoded?.fields ?? {};
    const chunks = fields.chunks?.entries?.length ?? 0;
    const participants = fields.participants?.entries?.length ?? 0;
    const rocks = fields.state?.fields?.rocks?.items?.length ?? 0;
    return 128 * KIB + chunks * 9 * KIB + participants * 16 * KIB + rocks * (KIB / 4);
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
            encoded: world.serialize(),
            held: Array.from(heldByPlayer, ([id, held]) => [id, held.x, held.y]),
        };
    }

    function loadGraph(graph) {
        // world.restore decodes into fresh objects, so the retained graph
        // is not mutated and can be restored again.
        world.restore(graph.encoded);
        heldByPlayer.clear();
        for (const [player, x, y] of graph.held) heldByPlayer.set(player, { x, y });
        headTick = graph.tick;
    }

    function exportConfirmed(graph) {
        return new TextEncoder().encode(
            JSON.stringify({ snapshot: JSON.stringify(graph.encoded), held: graph.held }),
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
                    estimateGraphBytes: estimateMineGraphBytes,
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
