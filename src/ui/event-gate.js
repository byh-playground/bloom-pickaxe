// Presentation-event deduplication gate.
//
// World marks carry deterministic eventIds (see mark() in
// src/world/world.js): the same event reached by prediction or by the
// confirmed path has the same id even though rollback resimulation
// recreates the mark object. Sound and HUD toasts claim an eventId
// here before playing, so a resimulated event never replays.
//
// Predicted events play immediately, in sync with the predicted visual
// head; deferring sound to confirmation would add the seal lag
// (100-400 ms) to every local swing and cut. An event that prediction
// played but confirmation erases cannot be un-played, so it simply
// ends after that one play: no compensating sound, and the gate keeps
// the id claimed so if the same deterministic event reappears (same
// tick resimulated, or a milestone confirmed at a later tick) it does
// not play again. A genuinely new occurrence has a different id and
// plays normally.
//
// Capacity bounds memory over a long session. Eviction is oldest-first;
// the rollback window (12 ticks) produces far fewer events than the
// capacity, so an id that could still be resimulated is never evicted.
export function createPresentationGate({ capacity = 4096 } = {}) {
    const seen = new Set();
    return {
        // True the first time an id is claimed, false afterwards.
        // A missing id cannot be deduplicated and always plays.
        claim(eventId) {
            if (!eventId) return true;
            if (seen.has(eventId)) return false;
            seen.add(eventId);
            if (seen.size > capacity)
                for (const oldest of seen) {
                    seen.delete(oldest);
                    if (seen.size <= capacity) break;
                }
            return true;
        },
        reset() {
            seen.clear();
        },
        get size() {
            return seen.size;
        },
    };
}
