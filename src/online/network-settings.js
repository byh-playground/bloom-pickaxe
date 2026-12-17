import { tickRate as MINE_TICK_RATE, tickMs as MINE_TICK_MS } from '../world/rules.js';
import { VERSION } from '../version.js';

// Deterministic input-relay contract shared by the client, the local server,
// and the Cloudflare worker. The server never simulates the world: it seats
// players, reserves their inputs onto client-requested future ticks through
// GameKit region-sync (server host), streams accepted commands immediately,
// seals tick ranges at 20 Hz, and relays the sealed command stream. Every
// client runs the same deterministic world at 30 TPS from the same seed and
// sealed inputs, predicting ahead of the seal with GameKit's star-command
// rollback replica (the soulmori pattern) so local input applies on the
// next frame instead of waiting for a sealed batch. Late joiners and
// reconnects start from a confirmed checkpoint donated by a live replica
// plus the sealed journal tail.
//
// Protocol history: pickaxe-mine-1 was the server-authoritative snapshot
// design that never shipped; pickaxe-mine-2 was the confirmed-only input
// relay; pickaxe-mine-3 adds tick reservation and accepted-command
// streaming for rollback prediction. The wire format changed, so the
// protocol and the product version (1.1.0) both moved. v1.2.0 reinterprets
// the edge byte as dash (mining became automatic from held axes) with the
// wire format untouched, so the protocol stays pickaxe-mine-3 and only
// the product version moves.
export const MINE_PROTOCOL = 'pickaxe-mine-3';
export { MINE_TICK_RATE, MINE_TICK_MS };
// The relay clock pulses at twice the tick rate so accepted commands flush
// as early command frames quickly; sealing runs at 20 Hz, alternating
// 2-tick and 1-tick batches, and sends only a compact seal frame because
// clients already hold the commands (the soulmori/pinmori pattern).
export const MINE_RESPONSE_HZ = MINE_TICK_RATE * 2;
export const MINE_SEAL_TPS = 20;
export const MINE_SEAL_MS = 1000 / MINE_SEAL_TPS;
export const MINE_JOIN_LEAD_TICKS = 3;
// Clients report a confirmed world-state hash every this many ticks; the
// relay compares reports per tick and asks a diverged replica to resync
// from a fresh checkpoint instead of silently drifting apart.
export const MINE_HASH_INTERVAL_TICKS = 150;

export function nextMineSealTick(nextTick) {
    const priorBatch = Math.ceil((nextTick * MINE_SEAL_TPS) / MINE_TICK_RATE);
    return Math.floor(((priorBatch + 1) * MINE_TICK_RATE) / MINE_SEAL_TPS);
}

export const MINE_CHANNEL_CAPACITY = 24;
export const MINE_MAX_CHANNELS = 4;
export const MINE_RECONNECT_MS = 30000;
export const MINE_RESERVATION_MS = 12000;
export const MINE_JOIN_TIMEOUT_MS = 18000;
// Checkpoint cap. A fresh channel checkpoint is ~0.3 MB and grows with
// explored chunks (retained rock state), so this is deliberately roomier
// than soulmori's 2 MiB raid snapshot; see docs/PRD.md for the growth risk.
export const MINE_SNAPSHOT_BYTES = 4 * 1024 * 1024;
export const MINE_JOURNAL_TICKS = MINE_TICK_RATE * 12;
export const MINE_MAX_FRAME_BYTES = 8192;
export const MINE_MAX_BUFFERED_BYTES = MINE_SNAPSHOT_BYTES * 2;

// MultiplayerController settings, shared verbatim by client and server.
// Rollback mirrors soulmori's shape with a shallower prime: a 12-tick
// prediction window, inputs reserved 4 ticks ahead of the seal, and the
// predicted head primed 5 ticks past sealedThrough so a fresh local
// command still lands on the head tick and runs on the next frame.
// Soulmori primes 9/8, but a mine snapshot capture costs ~4 ms (Node,
// fresh world; partial snapshots keep it there as the world grows,
// encoding only active chunks + participants) against soulmori's packed
// codec, so priming 9 ticks inside the frame budget could never catch
// the seal in real time; 5/4 keeps the same next-frame input latency
// with half the prime work.
// maxGraphHistoryBytes bounds the SDK-owned graph snapshot ring against
// the adapter's heap-scale estimateGraphBytes estimates (see replica.js
// for the calibration). It is an accounting bound, not an allocation:
// partial snapshots share cold chunks across the ring, so a grown world
// estimates ~0.9 MiB per graph and ~12 MiB per 13-entry ring; only the
// all-hot worst case (24 players scattered across ~380 explored chunks
// at the 4 MiB checkpoint cap) reaches ~9.3 MiB per graph and ~121 MiB
// per ring. 256 MiB is roughly twice that worst case, leaving headroom
// for shard/mark bursts and coefficient error so a grown world keeps
// predicting instead of failing on history-capacity, while staying at
// half of GameKit's 512 MiB graph ceiling so the guard still catches a
// runaway hot set. maxHistoryBytes stays at GameKit's 64 MiB ceiling:
// it budgets retained byte snapshots, which this game does not use, and
// the graph budget no longer derives from it (GameKit v0.67.67).
export const MINE_NETWORK_SETTINGS = Object.freeze({
    protocol: MINE_PROTOCOL,
    tickRate: MINE_TICK_RATE,
    topology: 'star-command',
    profile: 'interpolated',
    capacity: MINE_CHANNEL_CAPACITY,
    playout: Object.freeze({ maxSteps: 12, budgetMs: 16 }),
    rollback: Object.freeze({
        windowTicks: 12,
        reservationLeadTicks: 4,
        primeHeadroomTicks: 5,
        maxHistoryBytes: 64 * 1024 * 1024,
        maxGraphHistoryBytes: 256 * 1024 * 1024,
    }),
    inputLimits: Object.freeze({
        inputDelayTicks: 0,
        maxBufferedTicks: 384,
        maxPendingCommands: 512,
        maxBufferedCommands: 8192,
        reservationWindowTicks: 15,
        maxPayloadBytes: 3,
        maxPlayers: 256,
    }),
});

// Region-sync host/replica limits. Both sides must use identical values;
// they come from the controller settings above. maxPlayers is region-sync's
// hard cap on cumulative admissions per epoch, not the channel capacity.
export const MINE_INPUT_LIMITS = MINE_NETWORK_SETTINGS.inputLimits;

export const MINE_CHANNELS = Object.freeze({
    capacity: MINE_CHANNEL_CAPACITY,
    maxChannels: MINE_MAX_CHANNELS,
    reconnectMs: MINE_RECONNECT_MS,
    reservationMs: MINE_RESERVATION_MS,
    joinTimeoutMs: MINE_JOIN_TIMEOUT_MS,
    snapshotBytes: MINE_SNAPSHOT_BYTES,
    journalTicks: MINE_JOURNAL_TICKS,
    maxFrameBytes: MINE_MAX_FRAME_BYTES,
    maxBufferedBytes: MINE_MAX_BUFFERED_BYTES,
});

export const MINE_COMPATIBILITY = Object.freeze({
    protocol: MINE_PROTOCOL,
    version: VERSION,
});
