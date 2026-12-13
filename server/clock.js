import { createDeadlineScheduler } from '../src/vendor/gamekit/simloop.js';
import { MINE_TICK_MS } from '../src/online/network-settings.js';

// Relay runtime clock: deadline-scheduled 30 TPS pulses. The scheduler
// reports how many ticks are due after a stall so the room can catch up
// (bounded by the scheduler's backlog limit) instead of drifting.
export const MINE_RELAY_CLOCK = Object.freeze({
    tickMs: MINE_TICK_MS,
    schedule(pulse, tickMs) {
        const scheduler = createDeadlineScheduler({
            getIntervalMs: () => tickMs,
            pulse: (_now, { due }) => pulse(due),
        });
        scheduler.start();
        return scheduler;
    },
    cancel(scheduler) {
        scheduler.stop();
    },
});
