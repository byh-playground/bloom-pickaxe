// Deterministic plain-data graph codec for world checkpoints.
//
// The mine world keeps shared references everywhere (a rock lives in its
// chunk list and the active rock list; a session points at its target rock;
// finishers key on rocks). A checkpoint must preserve that identity or the
// restored world diverges from the donor. This codec encodes an arbitrary
// graph of plain objects, arrays, Maps, Sets, and primitives into JSON-safe
// data with explicit node ids, and decodes it back with the same sharing.
//
// It is intentionally game-agnostic (no world imports) so it can move into
// GameKit later; see the multiplayer design notes in docs/PRD.md.
//
// Encoding rules:
// - finite numbers, strings, booleans, null pass through unchanged
// - undefined, NaN, and +/-Infinity become tagged objects
// - objects/arrays/Maps/Sets get sequential ids in first-visit order;
//   repeat visits become { $ref: id }
// - object keys are emitted in sorted order so the encoding is canonical:
//   two equal states encode to the same JSON string, which doubles as the
//   desync hash input
// Functions, symbols, class instances with behaviour, and WeakMaps are not
// supported; callers keep those outside the checkpoint graph.

const TAG = '$';

function isPlainObject(value) {
    if (!value || typeof value !== 'object') return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

export function encodeStateGraph(root, { transform } = {}) {
    const ids = new Map();
    let nextId = 0;

    function encode(value) {
        if (value === undefined) return { [TAG]: 'u' };
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
        if (typeof value === 'number') {
            if (Number.isFinite(value)) return value;
            return { [TAG]: 'n', v: Number.isNaN(value) ? 'NaN' : value > 0 ? 'Inf' : '-Inf' };
        }
        if (typeof value !== 'object')
            throw new TypeError('State graph cannot encode ' + typeof value);
        const known = ids.get(value);
        if (known !== undefined) return { [TAG]: 'r', id: known };
        const id = nextId++;
        ids.set(value, id);
        if (Array.isArray(value)) {
            return { [TAG]: 'a', id, items: value.map(encode) };
        }
        if (value instanceof Map) {
            return {
                [TAG]: 'm',
                id,
                entries: Array.from(value, ([key, entry]) => [encode(key), encode(entry)]),
            };
        }
        if (value instanceof Set) {
            return { [TAG]: 's', id, items: Array.from(value, encode) };
        }
        if (!isPlainObject(value))
            throw new TypeError('State graph only encodes plain objects, arrays, Maps, Sets');
        // Optional per-object substitution (identity still keys on the
        // original object): callers strip fields that restore can rebuild.
        const source = transform ? transform(value) : value;
        const fields = {};
        for (const key of Object.keys(source).sort()) {
            if (key === TAG) throw new TypeError('State graph field name "$" is reserved');
            fields[key] = encode(source[key]);
        }
        return { [TAG]: 'o', id, fields };
    }

    return encode(root);
}

export function decodeStateGraph(encoded) {
    const nodes = new Map();

    function decode(value) {
        if (value === null || typeof value !== 'object') return value;
        if (Array.isArray(value)) throw new TypeError('State graph arrays must be tagged');
        const tag = value[TAG];
        if (tag === undefined) {
            // Untagged plain object: decode fields in place order.
            const out = {};
            for (const key of Object.keys(value)) out[key] = decode(value[key]);
            return out;
        }
        switch (tag) {
            case 'u':
                return undefined;
            case 'n':
                return value.v === 'NaN' ? NaN : value.v === 'Inf' ? Infinity : -Infinity;
            case 'r': {
                if (!nodes.has(value.id)) throw new TypeError('State graph dangling reference');
                return nodes.get(value.id);
            }
            case 'a': {
                const out = [];
                nodes.set(value.id, out);
                for (const item of value.items) out.push(decode(item));
                return out;
            }
            case 'm': {
                const out = new Map();
                nodes.set(value.id, out);
                for (const [key, entry] of value.entries) out.set(decode(key), decode(entry));
                return out;
            }
            case 's': {
                const out = new Set();
                nodes.set(value.id, out);
                for (const item of value.items) out.add(decode(item));
                return out;
            }
            case 'o': {
                const out = {};
                nodes.set(value.id, out);
                for (const key of Object.keys(value.fields)) out[key] = decode(value.fields[key]);
                return out;
            }
            default:
                throw new TypeError('State graph unknown tag ' + tag);
        }
    }

    return decode(encoded);
}

// Canonical JSON for a state graph: sorted keys and stable node ids make
// equal states produce identical strings across clients.
export function stringifyStateGraph(root) {
    return JSON.stringify(encodeStateGraph(root));
}

export function parseStateGraph(text) {
    return decodeStateGraph(JSON.parse(text));
}
