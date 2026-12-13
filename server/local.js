import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, dirname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createRelayRuntime } from '../src/vendor/gamekit/game-server.js';
import { CHANNEL_JOIN_CLOSE_CODES } from '../src/vendor/gamekit/transport.js';
import {
    MINE_CHANNELS,
    MINE_COMPATIBILITY,
    MINE_MAX_CHANNELS,
} from '../src/online/network-settings.js';
import { MINE_RELAY_CLOCK } from './clock.js';
import { createMineDirectory } from './directory.js';
import { createMineRoom, validateHello } from './room-core.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.wasm': 'application/wasm',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.wav': 'audio/wav',
};
// Only the published client surface is served; server code, tests, and repo
// metadata stay off the wire even on a LAN-exposed dev server.
const staticPath = /^\/(index\.html|manifest\.webmanifest|sw\.js|bloom-game\.json|src\/|pwa\/)/;

export async function startLocalMine({
    port = 8081,
    host = '127.0.0.1',
    channelCount = MINE_MAX_CHANNELS,
    onDiagnostic,
} = {}) {
    const count = Math.min(MINE_MAX_CHANNELS, Math.max(1, Math.floor(channelCount) || 1));
    const channels = new Map();
    const admissions = new WeakMap();
    const wss = new WebSocketServer({
        noServer: true,
        // Checkpoint donations are the largest frames on the wire.
        maxPayload: MINE_CHANNELS.snapshotBytes * 2,
    });
    let available = true;

    function runtime(id) {
        if (!channels.has(id)) {
            channels.set(
                id,
                createRelayRuntime({
                    ...MINE_RELAY_CLOCK,
                    createCore() {
                        const core = createMineRoom({ channel: id, onDiagnostic });
                        return {
                            ...core,
                            get size() {
                                return core.size;
                            },
                            connect(socket) {
                                return core.connect(socket, admissions.get(socket));
                            },
                        };
                    },
                    onError: (error) => console.error('Mine relay', error),
                }),
            );
        }
        return channels.get(id);
    }
    const directory = createMineDirectory({
        count,
        inspect: (id) => runtime(id).inspect().occupancy(),
        reserve: (id) => runtime(id).inspect().reserve(),
    });

    const server = createServer(async (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/health') {
            if (req.method !== 'GET') {
                res.writeHead(405, { Allow: 'GET' });
                res.end();
                return;
            }
            res.writeHead(200, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'no-store',
            });
            res.end(
                JSON.stringify({
                    ...MINE_COMPATIBILITY,
                    available,
                    ...(process.env.BLOOM_RELAY_COMMIT && {
                        commit: process.env.BLOOM_RELAY_COMMIT,
                    }),
                }),
            );
            return;
        }
        try {
            if (req.method !== 'GET' && req.method !== 'HEAD') throw Error('Not found');
            const pathname =
                url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
            if (!staticPath.test(pathname)) throw Error('Not found');
            const path = resolve(root, '.' + pathname);
            // Re-check after resolution so encoded dot segments cannot
            // escape the published surface into server code.
            const relative = path.startsWith(root + sep) ? path.slice(root.length + 1) : '';
            if (!staticPath.test('/' + relative.split(sep).join('/'))) throw Error('Not found');
            const body = await readFile(path);
            res.writeHead(200, {
                'Content-Type': types[extname(path)] || 'application/octet-stream',
                'Cache-Control': 'no-store',
                ...(extname(path) === '.html' && {
                    'Cross-Origin-Opener-Policy': 'same-origin',
                    'Cross-Origin-Embedder-Policy': 'require-corp',
                }),
            });
            res.end(req.method === 'HEAD' ? undefined : body);
        } catch {
            if (!res.headersSent) res.writeHead(404);
            res.end();
        }
    });

    // The hello frame decides routing (resume target vs. fresh assignment),
    // so admission reads it before handing the socket to a channel core.
    // Frames that arrive while assignment is in flight are buffered and
    // replayed into the core after the hello.
    function admit(socket) {
        const buffered = [];
        let hello = null;
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'Join timeout');
        }, MINE_CHANNELS.joinTimeoutMs);
        timer.unref?.();
        socket.addEventListener('close', () => {
            settled = true;
            clearTimeout(timer);
        });
        socket.addEventListener('message', async (event) => {
            if (settled) return;
            if (hello) {
                buffered.push(event.data);
                return;
            }
            let message;
            try {
                if (
                    typeof event.data !== 'string' ||
                    event.data.length > MINE_CHANNELS.maxFrameBytes
                )
                    throw Error('Invalid frame');
                message = JSON.parse(event.data);
            } catch {
                settled = true;
                clearTimeout(timer);
                socket.close(1008, 'Invalid frame');
                return;
            }
            const verdict = validateHello(message);
            if (!verdict.ok) {
                settled = true;
                clearTimeout(timer);
                socket.close(verdict.code, verdict.reason);
                return;
            }
            hello = message;
            let channel;
            let ticket;
            let resume = false;
            if (verdict.resume) {
                if (!directory.has(verdict.resume.channel)) {
                    settled = true;
                    clearTimeout(timer);
                    socket.close(CHANNEL_JOIN_CLOSE_CODES.invalidSession, 'Unknown channel');
                    return;
                }
                channel = verdict.resume.channel;
                ticket = verdict.resume.ticket;
                resume = true;
            } else {
                const assigned = await directory.assign();
                if (settled || socket.readyState !== 1) {
                    if (assigned.status === 'assigned') {
                        runtime(assigned.route.channelId).inspect().cancel(assigned.ticket);
                    }
                    return;
                }
                if (assigned.status !== 'assigned') {
                    settled = true;
                    clearTimeout(timer);
                    socket.close(CHANNEL_JOIN_CLOSE_CODES.retryLater, 'All channels full');
                    return;
                }
                channel = assigned.route.channelId;
                ticket = assigned.ticket;
            }
            settled = true;
            clearTimeout(timer);
            admissions.set(socket, { ticket, resume, channel, hello, messages: buffered });
            runtime(channel).connect(socket);
        });
    }

    server.on('upgrade', (request, socket, head) => {
        const url = new URL(request.url, 'http://localhost');
        if (!available || url.pathname !== '/multiplayer') {
            socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
            return;
        }
        wss.handleUpgrade(request, socket, head, (ws) => admit(ws));
    });

    await new Promise((resolveListen, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolveListen);
    });
    const address = server.address();
    return {
        url: `http://${host}:${address.port}`,
        port: address.port,
        setAvailable(value) {
            available = Boolean(value);
        },
        close() {
            for (const channel of channels.values()) channel.close();
            for (const client of wss.clients) client.terminate();
            wss.close();
            return new Promise((resolveClose) => server.close(resolveClose));
        },
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const server = await startLocalMine({ port: Number(process.env.PORT) || 8081 });
    console.log(
        'Pickaxe local mine: ' +
            server.url +
            '/?relay=' +
            encodeURIComponent(server.url + '/health'),
    );
    process.on('SIGINT', () => server.close());
}
