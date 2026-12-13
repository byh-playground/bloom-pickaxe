import { VERSION } from '../version.js';

// Deterministic input-relay contract shared by the client, the local server,
// and the Cloudflare worker. The server never simulates the world: it seats
// players, stamps their inputs onto future ticks through GameKit
// region-sync (server host), seals tick ranges, and relays the sealed
// command stream. Every client runs the same deterministic world at 30 TPS
// from the same seed and sealed inputs. Late joiners and reconnects start
// from a checkpoint donated by a live replica plus the sealed journal tail.
//
// Protocol history: pickaxe-mine-1 was the server-authoritative snapshot
// design that never shipped; pickaxe-mine-2 is this input relay. The product
// version stays 1.0.0 because nothing has been released yet, and the
// protocol string is what isolates incompatible wire formats.
export const MINE_PROTOCOL = 'pickaxe-mine-2';
export const MINE_TICK_RATE = 30;
export const MINE_TICK_MS = 1000 / MINE_TICK_RATE;
// The relay clock pulses at twice the tick rate so accepted commands flush
// as early command frames quickly; sealing runs at 20 Hz, alternating
// 2-tick and 1-tick batches, and sends only a compact seal frame because
// clients already hold the commands (the soulmori/pinmori pattern).
export const MINE_RESPONSE_HZ = MINE_TICK_RATE * 2;
export const MINE_SEAL_TPS = 20;
export const MINE_SEAL_MS = 1000 / MINE_SEAL_TPS;
export const MINE_JOIN_LEAD_TICKS = 3;
// Clients report a world-state hash every this many ticks; the relay
// compares reports per tick and asks a diverged replica to resync from a
// fresh checkpoint instead of silently drifting apart.
export const MINE_HASH_INTERVAL_TICKS = 150;

export function nextMineSealTick(nextTick) {
    const priorBatch = Math.ceil((nextTick * MINE_SEAL_TPS) / MINE_TICK_RATE);
    return Math.floor(((priorBatch + 1) * MINE_TICK_RATE) / MINE_SEAL_TPS);
}

// Region-sync host/replica limits. Both sides must use identical values.
// inputDelayTicks shifts execution two ticks past arrival so a command
// always lands before its tick seals; the host never waits for a slow
// player, whose held input simply stays as last submitted (neutral after
// an offline membership event). maxPlayers is region-sync's hard cap on
// cumulative admissions per epoch, not the channel capacity.
export const MINE_INPUT_LIMITS = Object.freeze({
    inputDelayTicks: 2,
    maxBufferedTicks: 384,
    maxPendingCommands: 512,
    maxBufferedCommands: 8192,
    maxPayloadBytes: 3,
    maxPlayers: 256,
});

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

export const MINE_NETWORK_SETTINGS = Object.freeze({
    protocol: MINE_PROTOCOL,
    version: VERSION,
    tickRate: MINE_TICK_RATE,
    tickMs: MINE_TICK_MS,
    responseHz: MINE_RESPONSE_HZ,
    sealTps: MINE_SEAL_TPS,
    sealMs: MINE_SEAL_MS,
    joinLeadTicks: MINE_JOIN_LEAD_TICKS,
    hashIntervalTicks: MINE_HASH_INTERVAL_TICKS,
    inputLimits: MINE_INPUT_LIMITS,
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
