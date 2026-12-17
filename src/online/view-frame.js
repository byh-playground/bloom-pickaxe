// Only the nearby presentation projection crosses the host, not the world graph.
export const MINE_FRAME_BYTES = 128 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const header = Uint32Array.BYTES_PER_ELEMENT;
// TextEncoder/Decoder cannot borrow a SharedArrayBuffer view.
const scratch = new Uint8Array(MINE_FRAME_BYTES - header);

export function writeMineFrame(buffer, view) {
    const json = JSON.stringify(view, (_, value) =>
        typeof value === 'number' && !Number.isFinite(value) ? { $number: String(value) } : value,
    );
    const { read, written } = encoder.encodeInto(json, scratch);
    if (read !== json.length || written > buffer.byteLength - header)
        throw new RangeError('Mine view exceeds its frame capacity');
    buffer.set(scratch.subarray(0, written), header);
    new DataView(buffer.buffer, buffer.byteOffset, header).setUint32(0, written, true);
}

export function readMineFrame(buffer) {
    const length = new DataView(buffer.buffer, buffer.byteOffset, header).getUint32(0, true);
    if (length > buffer.byteLength - header) throw new RangeError('Invalid mine view frame');
    scratch.set(buffer.subarray(header, header + length));
    return JSON.parse(decoder.decode(scratch.subarray(0, length)), (_, value) =>
        value && typeof value === 'object' && Object.hasOwn(value, '$number')
            ? Number(value.$number)
            : value,
    );
}
