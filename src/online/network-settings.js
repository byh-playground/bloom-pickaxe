import { VERSION } from '../version.js';

// Authoritative mine relay contract shared by the client, the local server,
// and the Cloudflare worker. The world simulates at 30 TPS and each socket
// receives a snapshot every second tick (15 Hz).
export const MINE_PROTOCOL = 'pickaxe-mine-1';
export const MINE_TICK_RATE = 30;
export const MINE_TICK_MS = 1000 / MINE_TICK_RATE;
export const MINE_SNAPSHOT_HZ = 15;
export const MINE_SNAPSHOT_EVERY_TICKS = MINE_TICK_RATE / MINE_SNAPSHOT_HZ;
export const MINE_CHANNEL_CAPACITY = 24;
export const MINE_MAX_CHANNELS = 4;
export const MINE_RECONNECT_MS = 30000;
export const MINE_RESERVATION_MS = 12000;
export const MINE_JOIN_TIMEOUT_MS = 12000;
export const MINE_MAX_FRAME_BYTES = 8192;
export const MINE_MAX_BUFFERED_BYTES = 1024 * 1024;

export const MINE_NETWORK_SETTINGS = Object.freeze({
    protocol: MINE_PROTOCOL,
    version: VERSION,
    tickRate: MINE_TICK_RATE,
    tickMs: MINE_TICK_MS,
    snapshotHz: MINE_SNAPSHOT_HZ,
    snapshotEveryTicks: MINE_SNAPSHOT_EVERY_TICKS,
    capacity: MINE_CHANNEL_CAPACITY,
    maxChannels: MINE_MAX_CHANNELS,
    reconnectMs: MINE_RECONNECT_MS,
    reservationMs: MINE_RESERVATION_MS,
    joinTimeoutMs: MINE_JOIN_TIMEOUT_MS,
    maxFrameBytes: MINE_MAX_FRAME_BYTES,
    maxBufferedBytes: MINE_MAX_BUFFERED_BYTES,
});

export const MINE_CHANNELS = Object.freeze({
    capacity: MINE_CHANNEL_CAPACITY,
    maxChannels: MINE_MAX_CHANNELS,
    reconnectMs: MINE_RECONNECT_MS,
    reservationMs: MINE_RESERVATION_MS,
    joinTimeoutMs: MINE_JOIN_TIMEOUT_MS,
    maxFrameBytes: MINE_MAX_FRAME_BYTES,
    maxBufferedBytes: MINE_MAX_BUFFERED_BYTES,
});

export const MINE_COMPATIBILITY = Object.freeze({
    protocol: MINE_PROTOCOL,
    version: VERSION,
});
