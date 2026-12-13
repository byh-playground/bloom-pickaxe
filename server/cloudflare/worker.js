import { DurableObject } from 'cloudflare:workers';
import { createCloudflareRelayAdapter } from '../../src/vendor/gamekit/game-server-cloudflare.js';
import { CHANNEL_JOIN_CLOSE_CODES } from '../../src/vendor/gamekit/transport.js';
import {
    MINE_CHANNELS,
    MINE_COMPATIBILITY,
    MINE_MAX_CHANNELS,
} from '../../src/online/network-settings.js';
import { MINE_RELAY_CLOCK } from '../clock.js';
import { createMineDirectory } from '../directory.js';
import { createMineRoom, validateHello } from '../room-core.js';

const enabled = (env) => env.PICKAXE_ENABLED !== '0';
const count = (env) =>
    Math.min(
        MINE_MAX_CHANNELS,
        Math.max(1, Math.floor(Number(env.PICKAXE_CHANNELS)) || MINE_MAX_CHANNELS),
    );
const stub = (env, name) =>
    env.PICKAXE_ROOM.get(env.PICKAXE_ROOM.idFromName(name), { locationHint: 'apac-ne' });
const health = (env) => ({
    ...MINE_COMPATIBILITY,
    available: enabled(env),
    ...(env.BLOOM_RELAY_COMMIT && { commit: env.BLOOM_RELAY_COMMIT }),
});
// Internal admission headers, set only by the directory instance when it
// proxies a socket into a channel instance. The worker strips them from
// external requests so clients cannot forge a seat.
const INTERNAL_HEADERS = ['x-pickaxe-ticket', 'x-pickaxe-channel', 'x-pickaxe-resume'];
const admission = new WeakMap();

const adapter = createCloudflareRelayAdapter({
    durableObjectBase: DurableObject,
    binding: 'PICKAXE_ROOM',
    ...MINE_RELAY_CLOCK,
    selectRoom: () => ({ name: 'directory', locationHint: 'apac-ne' }),
    createCore() {
        const core = createMineRoom();
        return {
            ...core,
            get size() {
                return core.size;
            },
            connect(socket) {
                return core.connect(socket, admission.get(socket));
            },
        };
    },
    readHealth: (_core, env) => health(env),
});

// One Durable Object class serves both roles: the single "directory"
// instance reads each hello frame, assigns a channel (or routes a resume),
// and proxies the socket into that channel's instance, which owns the
// input-relay room core. Proxying is required because the resume target
// is only known after the first frame, and an accepted socket cannot move
// between Durable Objects.
export class PickaxeRoom extends adapter.Room {
    directoryInstance = null;

    async roomRequest(channelId, endpoint, body) {
        const response = await stub(this.env, channelId).fetch('https://internal/' + endpoint, {
            method: 'POST',
            ...(body !== undefined && {
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
            }),
            signal: AbortSignal.timeout(1500),
        });
        if (!response.ok) throw Error('Channel unavailable');
        return response.json();
    }

    directory() {
        this.directoryInstance ??= createMineDirectory({
            count: count(this.env),
            inspect: (id) => this.roomRequest(id, 'occupancy'),
            reserve: (id) => this.roomRequest(id, 'reserve'),
        });
        return this.directoryInstance;
    }

    // Directory role: validate hello, assign, then pump frames both ways.
    proxy(socket) {
        const buffered = [];
        let channelSocket = null;
        let helloSeen = false;
        let settled = false;
        const timer = setTimeout(() => {
            if (!channelSocket) socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Join timeout');
        }, MINE_CHANNELS.joinTimeoutMs);
        const closeBoth = (code, reason) => {
            clearTimeout(timer);
            try {
                socket.close(code, reason);
            } catch {}
            try {
                channelSocket?.close(code, reason);
            } catch {}
        };
        socket.addEventListener('close', () => {
            settled = true;
            clearTimeout(timer);
            // The channel core holds the seat for reconnect; the close code
            // it observes does not matter, only that the socket is gone.
            try {
                channelSocket?.close(1000, 'Client disconnected');
            } catch {}
        });
        socket.addEventListener('message', async (event) => {
            if (channelSocket) {
                try {
                    channelSocket.send(event.data);
                } catch {
                    closeBoth(1011, 'Relay unavailable');
                }
                return;
            }
            if (helloSeen) {
                buffered.push(event.data);
                return;
            }
            helloSeen = true;
            let message;
            try {
                if (
                    typeof event.data !== 'string' ||
                    event.data.length > MINE_CHANNELS.maxFrameBytes
                )
                    throw Error('Invalid frame');
                message = JSON.parse(event.data);
            } catch {
                closeBoth(1008, 'Invalid frame');
                return;
            }
            const verdict = validateHello(message);
            if (!verdict.ok) {
                closeBoth(verdict.code, verdict.reason);
                return;
            }
            const directory = this.directory();
            let channel;
            let ticket;
            let resume = false;
            if (verdict.resume) {
                if (!directory.has(verdict.resume.channel)) {
                    closeBoth(CHANNEL_JOIN_CLOSE_CODES.invalidSession, 'Unknown channel');
                    return;
                }
                channel = verdict.resume.channel;
                ticket = verdict.resume.ticket;
                resume = true;
            } else {
                let assigned;
                try {
                    assigned = await directory.assign();
                } catch {
                    assigned = { status: 'unavailable' };
                }
                if (settled) {
                    if (assigned.status === 'assigned') {
                        this.roomRequest(assigned.route.channelId, 'cancel', {
                            ticket: assigned.ticket,
                        }).catch(() => {});
                    }
                    return;
                }
                if (assigned.status !== 'assigned') {
                    closeBoth(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'All channels full');
                    return;
                }
                channel = assigned.route.channelId;
                ticket = assigned.ticket;
            }
            let upstream;
            try {
                const headers = new Headers({ Upgrade: 'websocket' });
                headers.set('x-pickaxe-ticket', ticket);
                headers.set('x-pickaxe-channel', channel);
                headers.set('x-pickaxe-resume', resume ? '1' : '0');
                const response = await stub(this.env, channel).fetch(
                    'https://internal/multiplayer',
                    {
                        headers,
                    },
                );
                upstream = response.webSocket;
                if (!upstream) throw Error('Channel unavailable');
            } catch {
                if (!resume) {
                    this.roomRequest(channel, 'cancel', { ticket }).catch(() => {});
                }
                closeBoth(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Channel unavailable');
                return;
            }
            if (settled) {
                try {
                    upstream.close(1000, 'Client disconnected');
                } catch {}
                return;
            }
            channelSocket = upstream;
            clearTimeout(timer);
            // Workers default binary frames to Blob; the relay speaks
            // ArrayBuffer (same fix soulmori applies on its sockets).
            upstream.binaryType = 'arraybuffer';
            upstream.accept();
            upstream.addEventListener('message', (frame) => {
                try {
                    if ((socket.bufferedAmount ?? 0) > MINE_CHANNELS.maxBufferedBytes) {
                        closeBoth(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Backpressure');
                        return;
                    }
                    socket.send(frame.data);
                } catch {
                    closeBoth(1011, 'Relay unavailable');
                }
            });
            upstream.addEventListener('close', (event) => {
                // Forward the channel's verdict (1000 leave, 4410 invalid
                // session, 1013 backpressure, ...) to the client verbatim.
                const code =
                    Number.isInteger(event.code) && event.code >= 1000 && event.code !== 1006
                        ? event.code
                        : 1011;
                try {
                    socket.close(code, event.reason || 'Channel closed');
                } catch {}
            });
            upstream.addEventListener('error', () => closeBoth(1011, 'Relay unavailable'));
            try {
                upstream.send(event.data);
                for (const frame of buffered) upstream.send(frame);
                buffered.length = 0;
            } catch {
                closeBoth(1011, 'Relay unavailable');
            }
        });
    }

    async fetch(request) {
        const url = new URL(request.url);
        if (!enabled(this.env)) {
            // /health still answers so clients can tell "disabled" apart
            // from "incompatible version".
            if (url.pathname === '/health' && request.method === 'GET') {
                return Response.json(health(this.env), {
                    headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
                });
            }
            return new Response('Unavailable', { status: 503 });
        }
        if (url.pathname === '/occupancy' && request.method === 'POST') {
            return Response.json(this.runtime.inspect().occupancy());
        }
        if (url.pathname === '/reserve' && request.method === 'POST') {
            return Response.json(this.runtime.inspect().reserve());
        }
        if (url.pathname === '/cancel' && request.method === 'POST') {
            const { ticket } = await request.json().catch(() => ({}));
            return Response.json(this.runtime.inspect().cancel(ticket));
        }
        if (url.pathname !== '/multiplayer') return super.fetch(request);
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
            return new Response('WebSocket required', { status: 426 });
        const [client, server] = Object.values(new WebSocketPair());
        server.binaryType = 'arraybuffer';
        server.accept();
        const ticket = request.headers.get('x-pickaxe-ticket');
        if (ticket) {
            // Channel role: admission was decided by the directory.
            admission.set(server, {
                ticket,
                channel: request.headers.get('x-pickaxe-channel'),
                resume: request.headers.get('x-pickaxe-resume') === '1',
            });
            this.runtime.connect(server);
        } else {
            this.proxy(server);
        }
        return new Response(null, { status: 101, webSocket: client });
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === '/health') {
            if (request.method !== 'GET')
                return new Response('GET required', { status: 405, headers: { Allow: 'GET' } });
            return Response.json(health(env), {
                headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
            });
        }
        if (url.pathname !== '/multiplayer' || request.method !== 'GET')
            return new Response('Not found', { status: 404 });
        if (!enabled(env)) return new Response('Unavailable', { status: 503 });
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
            return new Response('WebSocket required', { status: 426 });
        const headers = new Headers(request.headers);
        for (const name of INTERNAL_HEADERS) headers.delete(name);
        return stub(env, 'directory').fetch(new Request(request, { headers }));
    },
};
