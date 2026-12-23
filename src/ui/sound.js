// Procedural sound effects, carried over from the original fracture client
// and wrapped in a small controller with a persisted on/off toggle. The
// AudioContext is created lazily on the first user gesture so browsers do
// not start it suspended or block boot while allocating the graph.
import { createPresentationGate } from './event-gate.js';

const storageKey = 'bloom-pickaxe:sound';

function readEnabled() {
    try {
        return localStorage.getItem(storageKey) !== 'off';
    } catch {
        return true;
    }
}

export function createSound() {
    let enabled = readEnabled();
    let context = null;
    let impactNoise = null;
    // Dedupe by deterministic eventId, not object identity: rollback
    // resimulation recreates mark objects for the same event.
    const heard = createPresentationGate();
    let collectStreak = 0;
    let lastCollectAt = -Infinity;
    let lastPrimedTickAt = -Infinity;
    const reducedMotion =
        typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)');

    function ensure() {
        if (!enabled) return null;
        if (!context) {
            const AudioCtor = window.AudioContext ?? window.webkitAudioContext;
            if (!AudioCtor) return null;
            try {
                context = new AudioCtor();
            } catch {
                return null;
            }
        }
        if (context.state !== 'running') void context.resume().catch(() => {});
        return context;
    }

    function strike(mark, now) {
        const sound = context;
        if (!impactNoise) {
            impactNoise = sound.createBuffer(
                1,
                Math.round(sound.sampleRate * 0.12),
                sound.sampleRate,
            );
            const samples = impactNoise.getChannelData(0);
            let value = 3701;
            for (let i = 0; i < samples.length; i++) {
                value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
                samples[i] = value / 2147483648 - 1;
            }
        }
        const strength = mark.strength ?? 0.75;
        const tierPitch =
            (1 + (mark.combo ? Math.min(mark.combo, 10) * 0.05 : 0)) * (mark.timing ? 1.18 : 1);
        const hard = mark.kind === 'clink';
        const rock = mark.kind === 'cut' || mark.kind === 'split' || mark.kind === 'finisher';
        const split = mark.kind === 'split';
        const air = mark.kind === 'swing';
        const grit = sound.createBufferSource();
        const band = sound.createBiquadFilter();
        const crack = sound.createGain();
        grit.buffer = impactNoise;
        grit.playbackRate.value = hard ? 1.45 : 1;
        band.type = 'bandpass';
        band.frequency.value =
            (air ? 820 : hard ? 2850 : split ? 1160 : rock ? 1680 : 690) * tierPitch;
        band.Q.value = hard ? 2.7 : 0.8;
        crack.gain.setValueAtTime(strength * (air ? 0.07 : hard ? 0.2 : 0.25), now);
        crack.gain.exponentialRampToValueAtTime(0.001, now + (hard ? 0.035 : 0.09));
        grit.connect(band).connect(crack).connect(sound.destination);
        grit.onended = () => {
            grit.disconnect();
            band.disconnect();
            crack.disconnect();
        };
        grit.start(now);
        if (air) return;

        const thump = sound.createOscillator();
        const volume = sound.createGain();
        thump.type = hard ? 'triangle' : 'sine';
        thump.frequency.setValueAtTime((hard ? 465 : rock ? 145 : 105) * tierPitch, now);
        thump.frequency.exponentialRampToValueAtTime(hard ? 245 : 45, now + 0.075);
        volume.gain.setValueAtTime(hard ? 0.035 : strength * 0.17, now);
        volume.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        thump.connect(volume).connect(sound.destination);
        thump.onended = () => {
            thump.disconnect();
            volume.disconnect();
        };
        thump.start(now);
        thump.stop(now + 0.11);
    }

    function tone(frequency, { at = 0, duration = 0.12, gain = 0.1, slide = 1.23 } = {}) {
        const sound = context;
        if (!sound || sound.state !== 'running') return;
        const start = sound.currentTime + at;
        const osc = sound.createOscillator();
        const volume = sound.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(frequency, start);
        osc.frequency.exponentialRampToValueAtTime(
            Math.max(40, frequency * slide),
            start + duration,
        );
        volume.gain.setValueAtTime(gain, start);
        volume.gain.exponentialRampToValueAtTime(0.001, start + duration + 0.02);
        osc.connect(volume).connect(sound.destination);
        osc.start(start);
        osc.stop(start + duration + 0.03);
        osc.onended = () => {
            osc.disconnect();
            volume.disconnect();
        };
    }

    return {
        get enabled() {
            return enabled;
        },
        setEnabled(next) {
            enabled = Boolean(next);
            try {
                localStorage.setItem(storageKey, enabled ? 'on' : 'off');
            } catch {
                // Private-mode storage failures just lose persistence.
            }
            if (enabled) ensure();
            else if (context?.state === 'running') void context.suspend().catch(() => {});
            return enabled;
        },
        toggle() {
            return this.setEnabled(!enabled);
        },
        // Call from any user gesture (start buttons, dash, stick) so the
        // context unlocks before the first impact needs it.
        unlock() {
            ensure();
        },
        resetHeard() {
            heard.reset();
        },
        playMarks(state, { nearRadius = Infinity } = {}) {
            if (!enabled || context?.state !== 'running') return;
            // A primed target ticks softly so the dash moment is audible.
            if (
                state.target?.primed &&
                state.time - lastPrimedTickAt >= 480 &&
                state.time >= (state.dash?.readyAt ?? 0)
            ) {
                lastPrimedTickAt = state.time;
                tone(1560, { duration: 0.05, gain: 0.028, slide: 1 });
            }
            for (const mark of state.marks) {
                if (state.time < mark.at) continue;
                // Claim before the near-radius check: a far event is
                // consumed silently rather than playing late if the
                // player walks toward it within the mark's lifetime,
                // and a resimulated copy is suppressed either way.
                if (!heard.claim(mark.eventId)) continue;
                if (
                    Number.isFinite(nearRadius) &&
                    Math.hypot(state.player.x - mark.x, state.player.y - mark.y) > nearRadius
                )
                    continue;
                const now = context.currentTime;
                const mine =
                    mark.playerId === state.player.id || mark.attackerId === state.player.id;
                if (mine && !reducedMotion?.matches && navigator.vibrate) {
                    if (mark.kind === 'finisher') navigator.vibrate(35);
                    else if (mark.kind === 'split' && mark.chained) navigator.vibrate([25, 35, 25]);
                    else if (mark.kind === 'hurt') navigator.vibrate(60);
                    else if (mark.kind === 'dash') navigator.vibrate(12);
                }
                if (mark.kind === 'dash') {
                    if (mine) tone(320, { duration: 0.14, gain: 0.05, slide: 2.1 });
                    continue;
                }
                if (
                    mark.kind === 'swing' ||
                    mark.kind === 'cut' ||
                    mark.kind === 'finisher' ||
                    mark.kind === 'split' ||
                    mark.kind === 'clink' ||
                    mark.kind === 'hurt' ||
                    mark.kind === 'slam' ||
                    mark.kind === 'bait' ||
                    mark.kind === 'bossPlate' ||
                    mark.kind === 'bossFall' ||
                    mark.kind === 'goldBurst' ||
                    mark.kind === 'collapse'
                ) {
                    strike(mark, now);
                    continue;
                }
                if (mark.kind === 'collect') {
                    // Staircase pitch: rapid pickups climb a scale.
                    collectStreak =
                        state.time - lastCollectAt < 900 ? Math.min(collectStreak + 1, 12) : 0;
                    lastCollectAt = state.time;
                    tone(620 * 2 ** (collectStreak / 12), { gain: 0.085 });
                } else if (mark.kind === 'upgrade') {
                    tone(660, { gain: 0.09 });
                    tone(880, { at: 0.07, gain: 0.09 });
                    tone(1180, { at: 0.14, duration: 0.18, gain: 0.1 });
                } else if (mark.kind === 'bossVictory') {
                    tone(523, { duration: 0.2, slide: 1 });
                    tone(659, { at: 0.12, duration: 0.2, slide: 1 });
                    tone(784, { at: 0.24, duration: 0.32, slide: 1 });
                }
            }
        },
        playEmote() {
            if (!enabled) return;
            ensure();
            tone(880, { duration: 0.09, gain: 0.06, slide: 1.35 });
        },
        playUi() {
            if (!enabled) return;
            ensure();
            tone(540, { duration: 0.07, gain: 0.05, slide: 1.15 });
        },
    };
}
