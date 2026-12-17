import { createMineWorld, tickMs } from '../world/world.js';
import { createOnlineClient } from './client.js';
import { MINE_RESPONSE_HZ } from './network-settings.js';
import { MineViewWriter } from './view-writer.js';

// 싱글·멀티는 동일한 createMineWorld의 게임 규칙을 사용한다.
// 로컬 틱과 서버 인풋 봉인만 다른 실행 방식이다.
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
    let world;
    let leave = true;
    let held = { x: 0, y: 0 };
    let dashPending = false;
    let last = performance.now();
    let carry = 0;

    function practiceView() {
        const view = world.snapshot();
        view.player = { ...view.player, id: 'solo', name: guest.nickname };
        writer.publish(view);
    }

    function reset() {
        held = { x: 0, y: 0 };
        dashPending = false;
        if (online) {
            connection.connect();
            return;
        }
        world?.dispose();
        world = createMineWorld(seed, { online: false });
        carry = 0;
        last = performance.now();
        writer.reset(true);
        practiceView();
    }

    function pulse() {
        const now = performance.now();
        if (online) {
            if (connection.send({ ...held, dash: dashPending })) dashPending = false;
            writer.publish(connection.sample(now));
            return;
        }
        carry += Math.min(80, now - last);
        last = now;
        if (carry < tickMs) return;
        while (carry >= tickMs) {
            world.step(held);
            carry -= tickMs;
        }
        practiceView();
    }

    reset();
    const timer = setInterval(() => {
        try {
            pulse();
        } catch (error) {
            clearInterval(timer);
            io.emit({ type: 'error', message: error.message });
        }
    }, 1000 / MINE_RESPONSE_HZ);

    return {
        command(command) {
            switch (command.type) {
                case 'axes':
                    held = command.axes;
                    break;
                case 'dash':
                    if (online && connection.info().phase === 'online') dashPending = true;
                    else if (!online) world.dash();
                    break;
                case 'release':
                    held = { x: 0, y: 0 };
                    dashPending = false;
                    world?.cancelDash();
                    break;
                case 'emote':
                    connection?.sendEmote(command.id);
                    break;
                case 'reset':
                    reset();
                    break;
                case 'leave':
                    leave = command.leave;
                    break;
            }
        },
        close() {
            clearInterval(timer);
            connection?.close({ leave });
            world?.dispose();
        },
    };
}
