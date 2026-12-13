// Deterministic convex geometry for the mine world.
//
// This replaces the old Rapier collider casts. The world only ever needed
// swept casts of a moving convex shape (miner circle, rock polygon) against
// static convex shapes, plus closest-point queries, so a small SAT
// implementation keeps the same contract without a WASM dependency. That is
// what lets every client replica run the identical world from the same
// sealed inputs, in the browser and in Node tests alike.

const skin = 0.65;
const cellSize = 128;
const circleSides = 16;

function shapePoints(actor, radius) {
    if (actor.polygon) {
        const angle = actor.angle ?? 0;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        return actor.polygon.map((point) => ({
            x: actor.x + point.x * cos - point.y * sin,
            y: actor.y + point.x * sin + point.y * cos,
        }));
    }
    const points = [];
    for (let i = 0; i < circleSides; i++) {
        const angle = (i / circleSides) * Math.PI * 2;
        points.push({
            x: actor.x + Math.cos(angle) * radius,
            y: actor.y + Math.sin(angle) * radius,
        });
    }
    return points;
}

function project(points, axis) {
    let min = Infinity;
    let max = -Infinity;
    for (const point of points) {
        const value = point.x * axis.x + point.y * axis.y;
        if (value < min) min = value;
        if (value > max) max = value;
    }
    return { min, max };
}

function axesOf(points) {
    const axes = [];
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const edgeX = b.x - a.x;
        const edgeY = b.y - a.y;
        const length = Math.hypot(edgeX, edgeY);
        if (length < 1e-9) continue;
        axes.push({ x: -edgeY / length, y: edgeX / length });
    }
    return axes;
}

// Swept convex polygon vs convex polygon. Returns the earliest contact
// { time, nx, ny } with the normal pointing from the obstacle toward the
// mover, or null when the swept path stays clear (skin included).
function castPolygon(mover, obstacle, delta) {
    let entry = -Infinity;
    let exit = Infinity;
    let entryAxis = null;
    let penetration = Infinity;
    let penetrationAxis = null;
    for (const axis of [...axesOf(mover), ...axesOf(obstacle)]) {
        const a = project(mover, axis);
        const b = project(obstacle, axis);
        const speed = delta.x * axis.x + delta.y * axis.y;
        const gap = Math.max(b.min - a.max, a.min - b.max) - skin;
        if (gap > 0) {
            if (Math.abs(speed) < 1e-12) return null;
            const closing = b.min - a.max > a.min - b.max ? speed : -speed;
            if (closing <= 0) return null;
            const tEnter = gap / closing;
            const tExit =
                speed > 0 ? (b.max + skin - a.min) / speed : (a.max - b.min + skin) / -speed;
            if (tEnter > entry) {
                entry = tEnter;
                entryAxis = axis;
            }
            if (tExit < exit) exit = tExit;
        } else {
            const overlap = -gap;
            if (overlap < penetration) {
                penetration = overlap;
                penetrationAxis = axis;
            }
            if (Math.abs(speed) > 1e-12) {
                const tExit =
                    speed > 0 ? (b.max + skin - a.min) / speed : (a.max - b.min + skin) / -speed;
                if (tExit < exit) exit = tExit;
            }
        }
        if (entry > exit || entry > 1) return null;
    }
    if (entry > 1 || exit < 0) return null;
    const axis = entryAxis ?? penetrationAxis;
    if (!axis) return null;
    const facing = delta.x * axis.x + delta.y * axis.y;
    const sign = facing > 0 ? -1 : 1;
    return { time: Math.max(0, entry), nx: axis.x * sign, ny: axis.y * sign };
}

function closestOnSegment(point, a, b) {
    const edgeX = b.x - a.x;
    const edgeY = b.y - a.y;
    const lengthSq = edgeX * edgeX + edgeY * edgeY;
    const t =
        lengthSq === 0
            ? 0
            : Math.max(
                  0,
                  Math.min(1, ((point.x - a.x) * edgeX + (point.y - a.y) * edgeY) / lengthSq),
              );
    return { x: a.x + edgeX * t, y: a.y + edgeY * t };
}

function insidePolygon(points, point) {
    let sign = 0;
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
        if (Math.abs(cross) < 1e-9) continue;
        const next = Math.sign(cross);
        if (sign && next !== sign) return false;
        sign = next;
    }
    return true;
}

export function createMinePhysics(indexed = false) {
    const bodies = new Map();
    const cells = new Map();
    let maxReach = 0;

    function unindex(actor, body) {
        if (body.key === undefined) return;
        const bucket = cells.get(body.key);
        bucket.delete(actor);
        if (!bucket.size) cells.delete(body.key);
    }

    function reindex(actor, body) {
        if (!indexed) return;
        const key = `${Math.floor(actor.x / cellSize)}:${Math.floor(actor.y / cellSize)}`;
        if (body.key === key) return;
        unindex(actor, body);
        if (!cells.has(key)) cells.set(key, new Map());
        cells.get(key).set(actor, body);
        body.key = key;
    }

    function* nearby(actor, reach) {
        if (!indexed) {
            yield* bodies;
            return;
        }
        const left = Math.floor((actor.x - reach) / cellSize);
        const right = Math.floor((actor.x + reach) / cellSize);
        const top = Math.floor((actor.y - reach) / cellSize);
        const bottom = Math.floor((actor.y + reach) / cellSize);
        for (let y = top; y <= bottom; y++) {
            for (let x = left; x <= right; x++) {
                const bucket = cells.get(`${x}:${y}`);
                if (bucket) yield* bucket;
            }
        }
    }

    function add(actor, radius) {
        const body = { reach: radius };
        bodies.set(actor, body);
        maxReach = Math.max(maxReach, radius);
        reindex(actor, body);
    }

    function sync(actor) {
        const body = bodies.get(actor);
        if (body) reindex(actor, body);
    }

    function closestPoint(actor, point) {
        const body = bodies.get(actor);
        if (!actor.polygon) {
            const dx = point.x - actor.x;
            const dy = point.y - actor.y;
            const distance = Math.hypot(dx, dy);
            if (distance <= body.reach || distance === 0) return { x: point.x, y: point.y };
            return {
                x: actor.x + (dx / distance) * body.reach,
                y: actor.y + (dy / distance) * body.reach,
            };
        }
        const points = shapePoints(actor, body.reach);
        if (insidePolygon(points, point)) return { x: point.x, y: point.y };
        let best = null;
        let bestDistance = Infinity;
        for (let i = 0; i < points.length; i++) {
            const candidate = closestOnSegment(point, points[i], points[(i + 1) % points.length]);
            const distance = Math.hypot(point.x - candidate.x, point.y - candidate.y);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = candidate;
            }
        }
        return best;
    }

    function cast(actor, delta) {
        const body = bodies.get(actor);
        const travel = Math.hypot(delta.x, delta.y);
        const mover = shapePoints(actor, body.reach);
        let closest = null;
        for (const [other, shape] of nearby(actor, travel + body.reach + maxReach + skin)) {
            if (other === actor) continue;
            if (
                Math.abs(actor.x - other.x) > travel + body.reach + shape.reach + skin ||
                Math.abs(actor.y - other.y) > travel + body.reach + shape.reach + skin
            )
                continue;
            const hit = castPolygon(mover, shapePoints(other, shape.reach), delta);
            if (!hit) continue;
            if (closest) {
                // Canonical tie-break: bucket iteration order depends on
                // insertion history, which a checkpoint restore cannot
                // reproduce, so equal-time contacts resolve by actor key.
                const key = (candidate) => String(candidate.uid ?? candidate.id ?? '');
                if (hit.time > closest.time + 1e-12) continue;
                if (hit.time >= closest.time - 1e-12 && key(other) >= key(closest.actor)) continue;
            }
            if (delta.x * hit.nx + delta.y * hit.ny >= -0.0001 && hit.time > 0) continue;
            const contact = {
                x: actor.x + delta.x * hit.time,
                y: actor.y + delta.y * hit.time,
            };
            const witness = closestPoint(other, contact);
            closest = { actor: other, time: hit.time, nx: hit.nx, ny: hit.ny, ...witness };
        }
        return closest;
    }

    function move(actor, delta, slide = true) {
        sync(actor);
        let first = null;
        let remaining = { ...delta };
        for (let i = 0; i < (slide ? 2 : 1); i++) {
            if (Math.hypot(remaining.x, remaining.y) < 0.001) break;
            const hit = cast(actor, remaining);
            const t = hit?.time ?? 1;
            actor.x += remaining.x * t;
            actor.y += remaining.y * t;
            sync(actor);
            if (!hit) break;
            first ??= hit;
            const inward = Math.min(0, remaining.x * hit.nx + remaining.y * hit.ny);
            remaining = {
                x: (remaining.x - inward * hit.nx) * (1 - t),
                y: (remaining.y - inward * hit.ny) * (1 - t),
            };
        }
        return first;
    }

    return {
        add,
        move,
        sync,
        replaceHull() {},
        remove(actor) {
            const body = bodies.get(actor);
            if (!body) return;
            unindex(actor, body);
            bodies.delete(actor);
        },
        closestPoint,
        dispose() {
            cells.clear();
            bodies.clear();
        },
    };
}
