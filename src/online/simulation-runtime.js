import { createMineWorld, tickMs } from '../world/world.js';
import { createOnlineClient } from './client.js';
import { MINE_RESPONSE_HZ } from './network-settings.js';
import { MineViewWriter } from './view-writer.js';

// 싱글·멀티는 동일한 createMineWorld의 게임 규칙을 사용한다.
// 로컬 틱과 서버 인풋 봉인만 다른 실행 방식이다.

function practiceView(rt) {
    const view = rt.world.snapshot();
    view.player = { ...view.player, id: 'solo', name: rt.guest.nickname };
    rt.writer.publish(view);
}

function resetRuntime(rt) {
    rt.held = { x: 0, y: 0 };
    rt.dashPending = false;
    rt.lastInputPulse = -Infinity;
    if (rt.online) {
        rt.connection.connect();
        return;
    }
    rt.world?.dispose();
    rt.world = createMineWorld(rt.seed, { online: false });
    rt.carry = 0;
    rt.last = performance.now();
    rt.writer.reset(true);
    practiceView(rt);
}

function pulseRuntime(rt, now) {
    if (rt.online) {
        if (rt.connection.send({ ...rt.held, dash: rt.dashPending })) rt.dashPending = false;
        rt.writer.publish(rt.connection.sample(now));
        return;
    }
    rt.carry += Math.min(80, now - rt.last);
    rt.last = now;
    if (rt.carry < tickMs) return;
    while (rt.carry >= tickMs) {
        rt.world.step(rt.held);
        rt.carry -= tickMs;
    }
    practiceView(rt);
}

function pumpRuntime(rt, now = performance.now()) {
    if (rt.failed) return;
    try {
        pulseRuntime(rt, now);
    } catch (error) {
        rt.failed = true;
        clearInterval(rt.timer);
        rt.io.emit({ type: 'error', message: error.message });
    }
}

// Wake on an input edge rather than waiting a second clock. Only
// GameKit can advance the predicted head, and repeated pointer events
// cannot run more input wakes per second than the normal relay cadence.
function pumpInput(rt) {
    if (rt.connection?.info().phase !== 'online') return;
    const now = performance.now();
    if (now - rt.lastInputPulse < rt.pulseMs) return;
    rt.lastInputPulse = now;
    pumpRuntime(rt, now);
}

function commandRuntime(rt, command) {
    switch (command.type) {
        case 'axes':
            rt.held = command.axes;
            pumpInput(rt);
            break;
        case 'dash':
            if (rt.online && rt.connection.info().phase === 'online') {
                rt.dashPending = true;
                pumpInput(rt);
            } else if (!rt.online) rt.world.dash();
            break;
        case 'release':
            rt.held = { x: 0, y: 0 };
            rt.dashPending = false;
            rt.world?.cancelDash();
            pumpInput(rt);
            break;
        case 'emote':
            rt.connection?.sendEmote(command.id);
            break;
        case 'reset':
            resetRuntime(rt);
            break;
        case 'leave':
            rt.leave = command.leave;
            break;
    }
}

export function createSimulationRuntime(io, options) {
    const writer = new MineViewWriter(io);
    const { mode, seed, guest } = options;
    const online = mode === 'online';
    const connection = online
        ? createOnlineClient({
              url: options.socketUrl,
              guest,
              protocol: options.protocol,
              version: options.version,
              initialResume: options.resume,
              onResume: (resume) => io.emit({ type: 'resume', resume }),
              onChange: (info) => io.emit({ type: 'connection', info }),
              onEmote: (playerId, id) => io.emit({ type: 'emote', playerId, id }),
              onBoundary: (sceneChanged) => writer.reset(sceneChanged),
          })
        : null;
    const rt = {
        io,
        writer,
        seed,
        guest,
        online,
        connection,
        world: undefined,
        leave: true,
        held: { x: 0, y: 0 },
        dashPending: false,
        last: performance.now(),
        carry: 0,
        lastInputPulse: -Infinity,
        pulseMs: 1000 / MINE_RESPONSE_HZ,
        failed: false,
        timer: null,
    };
    resetRuntime(rt);
    rt.timer = setInterval(() => pumpRuntime(rt), rt.pulseMs);
    return {
        command: (command) => commandRuntime(rt, command),
        close() {
            clearInterval(rt.timer);
            connection?.close({ leave: rt.leave });
            rt.world?.dispose();
        },
    };
}
