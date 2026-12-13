// Mine input command payloads: three bytes, held movement and dash edge
// kept apart like the soulmori raid input. The wire format is unchanged
// from the attack-button era (protocol pickaxe-mine-3): mining is now
// automatic from the held axes, so the edge byte means "dash".
//
//   byte 0: x axis, centre 128, scale 127
//   byte 1: y axis, centre 128, scale 127
//   byte 2: 0 = held movement state, 1 = dash edge (one-shot)
//
// A held command replaces the player's movement axes from its execution
// tick until the next held command; clients only submit on change. A
// dash command is a single dash request applied at its execution tick
// and is never retried or moved to another tick. Quantising the axes here
// is what makes every replica apply bit-identical inputs.

const CENTRE = 128;
const SCALE = 127;

const quantise = (axis) => {
    const clamped = Math.min(1, Math.max(-1, Number.isFinite(axis) ? axis : 0));
    return Math.round(CENTRE + clamped * SCALE);
};
const dequantise = (byte) => (byte - CENTRE) / SCALE;

export function encodeHeldInput(x, y) {
    return Uint8Array.of(quantise(x), quantise(y), 0);
}

export function encodeDashInput() {
    return Uint8Array.of(CENTRE, CENTRE, 1);
}

export function decodeInputCommand(payload) {
    if (!payload || payload.length !== 3) return null;
    if (payload[2] === 1) return { dash: true };
    if (payload[2] !== 0) return null;
    return { x: dequantise(payload[0]), y: dequantise(payload[1]), dash: false };
}

export const NEUTRAL_HELD = Object.freeze({ x: 0, y: 0 });
