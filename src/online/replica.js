import { createRegionInputReplica } from '../vendor/gamekit/region-sync.js';
import { createMineWorld } from '../world/world.js';
import { decodeInputCommand, NEUTRAL_HELD } from './input-codec.js';
import { MINE_HASH_INTERVAL_TICKS, MINE_INPUT_LIMITS } from './network-settings.js';

// One client's deterministic replica of a channel world: the mine world,
// the region-sync confirmed-input replica driving it, membership events,
// held inputs, and name overlays. Transport and rendering stay outside;
// the online client feeds sealed batches in and reads snapshots out, and
// tests drive the same object without a socket.
//
// Membership events are applied at their stamped tick before that tick's
// commands, in the order the relay broadcast them. A join creates the
// participant, a leave removes it, and offline/online keep the participant
// but clear its held input so a dropped player stops walking everywhere.
export function createMineReplica({ playerId, onHash = () => {} }) {
    let world = null;
    let replica = null;
    let activation = Infinity;
    const names = new Map();
    const events = new Map(); // tick -> membership events
    const heldByPlayer = new Map();

    function scheduleEvent(event) {
        if (!replica || event.tick < replica.tick) return;
        if (event.type === 'join') {
            if (event.meta?.name) names.set(event.playerId, event.meta.name);
            if (replica.playerIndex(event.playerId) === undefined)
                replica.authorizePlayerAt(event.playerId, event.tick);
        }
        if (event.playerId === playerId && (event.type === 'join' || event.type === 'online'))
            activation = event.tick;
        const list = events.get(event.tick) ?? [];
        list.push(event);
        events.set(event.tick, list);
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
        events.delete(tick);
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
        if ((tick + 1) % MINE_HASH_INTERVAL_TICKS === 0)
            onHash({ tick: tick + 1, hash: world.stateHash() });
    }

    return {
        get world() {
            return world;
        },
        get replica() {
            return replica;
        },
        get activation() {
            return activation;
        },
        get tick() {
            return replica?.tick ?? 0;
        },
        get sealedThrough() {
            return replica?.sealedThrough ?? 0;
        },
        get ready() {
            return (
                Boolean(replica) &&
                replica.tick > activation &&
                replica.sealedThrough - replica.tick <= 2
            );
        },
        start(message) {
            events.clear();
            heldByPlayer.clear();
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
            replica = createRegionInputReplica({
                group: message.group,
                tick: message.tick,
                admissions: message.admissions ?? [],
                allowPartialFirstBatch: true,
                options: MINE_INPUT_LIMITS,
                step: stepWorld,
            });
            for (const event of message.events ?? []) scheduleEvent(event);
            return replica;
        },
        scheduleEvent,
        advance(maxSteps = 8) {
            if (!replica) return 0;
            const backlog = replica.sealedThrough - replica.tick;
            if (backlog <= 0) return 0;
            return replica.advance(replica.sealedThrough, backlog > 30 ? 120 : maxSteps);
        },
        checkpoint() {
            if (!world || !replica) return null;
            return {
                tick: replica.tick,
                snapshot: JSON.stringify(world.serialize()),
                held: Array.from(heldByPlayer, ([id, held]) => [id, held.x, held.y]),
            };
        },
        snapshot() {
            if (!world || !replica || replica.tick <= activation) return null;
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
            replica = null;
        },
    };
}
