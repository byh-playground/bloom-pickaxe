import { createMineRoom } from '../server/room-core.js';
import { encodeAttackInput, encodeHeldInput } from '../src/online/input-codec.js';
import { MINE_COMPATIBILITY } from '../src/online/network-settings.js';
import { createMineReplica } from '../src/online/replica.js';
import {
    createRegionCommandInbox,
    createRegionInputClient,
} from '../src/vendor/gamekit/multiplayer.js';

// In-process relay harness: a real room core with fake sockets and real
// replica sessions, pulsed manually so scenarios are deterministic and
// fast. The same wiring the browser client uses, minus rendering.
export function createRelayHarness() {
    let nowMs = 0;
    const diagnostics = [];
    const room = createMineRoom({
        channel: 'mine-0',
        now: () => nowMs,
        onDiagnostic: (entry) => diagnostics.push(entry),
    });
    const clients = new Set();

    function fakeSocket() {
        const listeners = { message: [], close: [], error: [] };
        return {
            readyState: 1,
            bufferedAmount: 0,
            sent: [],
            closeCode: null,
            addEventListener(type, listener) {
                listeners[type].push(listener);
            },
            send(data) {
                this.sent.push(data);
                this.onSend?.(data);
            },
            close(code) {
                if (this.readyState !== 1) return;
                this.readyState = 3;
                this.closeCode = code;
                for (const listener of listeners.close) listener({ code });
            },
            emit(data) {
                for (const listener of listeners.message) listener({ data });
            },
        };
    }

    function makeClient(name) {
        const client = {
            name,
            socket: fakeSocket(),
            session: null,
            input: null,
            sequence: 0,
            playerId: null,
            ticket: null,
            desyncs: [],
            corrections: [],
            heldFrames: [],
            holdFrames: false,
            emotes: [],
            listeners: new Set(),
            submitHeld(x, y) {
                const next = client.sequence + 1;
                if (!client.session?.submitLocal(next, encodeHeldInput(x, y), client.input.submit))
                    return false;
                client.sequence = next;
                return true;
            },
            submitAttack() {
                const next = client.sequence + 1;
                if (!client.session?.submitLocal(next, encodeAttackInput(), client.input.submit))
                    return false;
                client.sequence = next;
                return true;
            },
            send(frame) {
                client.socket.emit(JSON.stringify(frame));
            },
            releaseFrames() {
                client.holdFrames = false;
                for (const bytes of client.heldFrames.splice(0)) {
                    if (!client.inbox?.receive(bytes)) {
                        for (const listener of client.listeners) listener(bytes);
                    }
                }
            },
        };
        client.socket.onSend = (data) => {
            if (typeof data !== 'string') {
                const bytes = new Uint8Array(data);
                if (client.holdFrames) {
                    client.heldFrames.push(bytes);
                    return;
                }
                if (!client.inbox?.receive(bytes)) {
                    for (const listener of client.listeners) listener(bytes);
                }
                return;
            }
            const message = JSON.parse(data);
            if (message.type === 'welcome') {
                client.playerId = message.playerId;
                client.ticket = message.ticket;
            } else if (message.type === 'start') {
                client.session = createMineReplica({
                    playerId: client.playerId,
                    onHash: (report) => client.send({ type: 'hash', ...report }),
                    onCorrection: (event) => client.corrections.push(event),
                });
                const rollback = client.session.start(message);
                client.sequence = message.sequenceBase;
                client.inbox = createRegionCommandInbox({
                    replica: rollback.replica,
                    onCommand(command) {
                        client.session.receiveAcceptedCommand(command);
                    },
                });
                client.input = createRegionInputClient({
                    replica: rollback.replica,
                    localPlayerId: client.playerId,
                    observer: true,
                    transport: {
                        send: (bytes) => {
                            client.socket.emit(bytes);
                            return true;
                        },
                        subscribe: (listener) => {
                            client.listeners.add(listener);
                            return () => client.listeners.delete(listener);
                        },
                    },
                    onReservation(receipt) {
                        client.session.rejectReservation(receipt);
                    },
                    onError: (error) => {
                        client.inputError = error;
                    },
                });
            } else if (message.type === 'membership') {
                client.session?.scheduleEvent(message.event);
            } else if (message.type === 'checkpoint-request') {
                const checkpoint = client.session?.checkpoint();
                if (checkpoint) client.send({ type: 'checkpoint', id: message.id, ...checkpoint });
            } else if (message.type === 'desync') {
                client.desyncs.push(message);
            } else if (message.type === 'emote') {
                client.emotes.push(message);
            }
        };
        clients.add(client);
        return client;
    }

    function join(client, { resume = false, version } = {}) {
        const ticket = resume ? client.ticket : room.reserve()?.ticket;
        room.connect(client.socket, {
            ticket,
            resume,
            channel: 'mine-0',
            hello: {
                type: 'hello',
                protocol: MINE_COMPATIBILITY.protocol,
                version: version ?? MINE_COMPATIBILITY.version,
                guest: { nickname: client.name, displayId: 'TEST' },
                ...(resume ? { resume: { channel: 'mine-0', ticket: client.ticket } } : {}),
            },
        });
        return client;
    }

    function pulse(times = 1) {
        for (let i = 0; i < times; i++) {
            nowMs += 17;
            room.pulse(1);
            for (const client of clients) client.session?.advance(nowMs);
        }
    }

    return { room, diagnostics, makeClient, join, pulse };
}
