import { createDeadlineScheduler } from '../src/vendor/gamekit/simloop.js';
import { MINE_RESPONSE_HZ } from '../src/online/network-settings.js';

// Relay runtime clock: deadline-scheduled pulses at twice the world tick
// rate. The room seals input batches at 20 Hz from these pulses; the
// scheduler reports how many pulses are due after a stall so sealing can
// catch up (bounded by the scheduler's backlog limit) instead of drifting.
export const MINE_RELAY_CLOCK = Object.freeze({
    tickMs: 1000 / MINE_RESPONSE_HZ,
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
