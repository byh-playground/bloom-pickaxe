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
// Overlap shallower than this is resting contact, not penetration.
const penetrationEpsilon = 0.01;
// How far one move call may push an overlapped mover back out. Bounded so a
// deep overlap (rock respawned onto a miner, squeezed between rocks) eases
// out over a few ticks instead of popping, while still guaranteeing escape:
// the swept cast below refuses re-entry, so every tick makes progress.
const depenetrationBudget = 14;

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
// { time, nx, ny, depth } with the normal pointing from the obstacle toward
// the mover, or null when the swept path stays clear (skin included).
//
// The normal must come from the shapes' relative placement, never from the
// movement direction: a mover resting at skin distance that then walks away
// or slides sideways is still "in contact" on every axis, and deriving the
// sign from delta flips the normal into the obstacle, which cancels the
// escape movement and wedges the mover against the rock for good. When the
// shapes already overlap (depth > 0) the normal is the minimum translation
// direction that separates them, so callers can push the mover back out.
function castPolygon(mover, obstacle, delta) {
    let entry = -Infinity;
    let exit = Infinity;
    let entryNormal = null;
    let penetration = Infinity;
    let penetrationNormal = null;
    for (const axis of [...axesOf(mover), ...axesOf(obstacle)]) {
        const a = project(mover, axis);
        const b = project(obstacle, axis);
        const speed = delta.x * axis.x + delta.y * axis.y;
        // Separation on each side: positive when the obstacle sits wholly on
        // that side of the mover along this axis.
        const above = b.min - a.max;
        const below = a.min - b.max;
        const gap = Math.max(above, below) - skin;
        if (gap > 0) {
            if (Math.abs(speed) < 1e-12) return null;
            const closing = above > below ? speed : -speed;
            if (closing <= 0) return null;
            const tEnter = gap / closing;
            const tExit =
                speed > 0 ? (b.max + skin - a.min) / speed : (a.max - b.min + skin) / -speed;
            if (tEnter > entry) {
                entry = tEnter;
                // Obstacle above the mover on this axis: normal points down.
                const sign = above > below ? -1 : 1;
                entryNormal = { x: axis.x * sign, y: axis.y * sign };
            }
            if (tExit < exit) exit = tExit;
        } else {
            // Overlapping on this axis. Pushing the mover out either way
            // costs the projection overlap plus skin; the cheaper side over
            // all axes is the minimum translation vector.
            const pushPositive = b.max + skin - a.min;
            const pushNegative = a.max + skin - b.min;
            const depth = Math.min(pushPositive, pushNegative);
            if (depth < penetration) {
                penetration = depth;
                const sign = pushPositive < pushNegative ? 1 : -1;
                penetrationNormal = { x: axis.x * sign, y: axis.y * sign };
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
    if (entryNormal)
        return { time: Math.max(0, entry), nx: entryNormal.x, ny: entryNormal.y, depth: 0 };
    if (!penetrationNormal) return null;
    return {
        time: 0,
        nx: penetrationNormal.x,
        ny: penetrationNormal.y,
        depth: Math.max(0, penetration),
    };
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

export function createMinePhysics(indexed = false, bounds = null) {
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

    function* nearbyAt(x, y, reach) {
        if (!indexed) {
            yield* bodies;
            return;
        }
        const left = Math.floor((x - reach) / cellSize);
        const right = Math.floor((x + reach) / cellSize);
        const top = Math.floor((y - reach) / cellSize);
        const bottom = Math.floor((y + reach) / cellSize);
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

    // Canonical tie-break: bucket iteration order depends on insertion
    // history, which a checkpoint restore cannot reproduce, so equal
    // contacts resolve by actor key.
    function actorKey(candidate) {
        return String(candidate.uid ?? candidate.id ?? `${candidate.x}:${candidate.y}`);
    }

    function cast(actor, delta) {
        const body = bodies.get(actor);
        const travel = Math.hypot(delta.x, delta.y);
        const mover = shapePoints(actor, body.reach);
        let closest = null;
        for (const [other, shape] of nearbyAt(
            actor.x,
            actor.y,
            travel + body.reach + maxReach + skin,
        )) {
            if (other === actor) continue;
            if (
                Math.abs(actor.x - other.x) > travel + body.reach + shape.reach + skin ||
                Math.abs(actor.y - other.y) > travel + body.reach + shape.reach + skin
            )
                continue;
            const hit = castPolygon(mover, shapePoints(other, shape.reach), delta);
            if (!hit) continue;
            // Only an approaching contact blocks movement. Resting at skin
            // distance and walking away or sliding sideways must stay free;
            // genuine overlap is resolved by depenetration in move(), not
            // by cancelling the escape input here.
            if (delta.x * hit.nx + delta.y * hit.ny >= -0.0001) continue;
            if (closest) {
                if (hit.time > closest.time + 1e-12) continue;
                if (hit.time >= closest.time - 1e-12 && actorKey(other) >= actorKey(closest.actor))
                    continue;
            }
            const contact = {
                x: actor.x + delta.x * hit.time,
                y: actor.y + delta.y * hit.time,
            };
            const witness = closestPoint(other, contact);
            closest = { actor: other, time: hit.time, nx: hit.nx, ny: hit.ny, ...witness };
        }
        return closest;
    }

    // Deepest current overlap for the actor placed at (x, y), or null when
    // the placement is clear (skin included). The normal is the minimum
    // translation direction out of that obstacle.
    function penetrationAt(actor, x, y) {
        const body = bodies.get(actor);
        const mover = shapePoints({ x, y, polygon: actor.polygon, angle: actor.angle }, body.reach);
        let deepest = null;
        let contactCount = 0;
        for (const [other, shape] of nearbyAt(x, y, body.reach + maxReach + skin)) {
            if (other === actor) continue;
            if (
                Math.abs(x - other.x) > body.reach + shape.reach + skin ||
                Math.abs(y - other.y) > body.reach + shape.reach + skin
            )
                continue;
            const hit = castPolygon(mover, shapePoints(other, shape.reach), { x: 0, y: 0 });
            if (!hit || hit.depth <= penetrationEpsilon) continue;
            contactCount++;
            if (deepest) {
                if (hit.depth < deepest.depth - 1e-9) continue;
                if (hit.depth <= deepest.depth + 1e-9 && actorKey(other) >= actorKey(deepest.actor))
                    continue;
            }
            const witness = closestPoint(other, { x, y });
            deepest = {
                actor: other,
                time: 0,
                nx: hit.nx,
                ny: hit.ny,
                depth: hit.depth,
                ...witness,
            };
        }
        if (deepest) deepest.contactCount = contactCount;
        return deepest;
    }

    // Last resort for a mover squeezed where iterative push-out oscillates
    // (gap narrower than the mover, enclosed pocket): the nearest clear
    // placement on expanding deterministic rings, preferring the side the
    // input points toward. Only reached while genuinely overlapped, so
    // normal movement never teleports or squeezes through a wall.
    function escapeTarget(actor, delta) {
        const body = bodies.get(actor);
        const travel = Math.hypot(delta.x, delta.y);
        const heading =
            travel > 0.001 ? { x: delta.x / travel, y: delta.y / travel } : { x: 1, y: 0 };
        for (let radius = 8; radius <= 224; radius += 8) {
            let best = null;
            let bestAlignment = -Infinity;
            for (let i = 0; i < 24; i++) {
                const angle = (i / 24) * Math.PI * 2;
                const direction = { x: Math.cos(angle), y: Math.sin(angle) };
                const candidate = {
                    x: actor.x + direction.x * radius,
                    y: actor.y + direction.y * radius,
                };
                // Keep the escape inside the board; the world's boundary
                // clamp would otherwise pull the mover back into the pocket.
                if (
                    bounds &&
                    (candidate.x < body.reach + 12 ||
                        candidate.x > bounds.width - body.reach - 12 ||
                        candidate.y < body.reach + 12 ||
                        candidate.y > bounds.height - body.reach - 12)
                )
                    continue;
                if (penetrationAt(actor, candidate.x, candidate.y)) continue;
                const alignment = direction.x * heading.x + direction.y * heading.y;
                if (alignment > bestAlignment + 1e-12) {
                    bestAlignment = alignment;
                    best = candidate;
                }
            }
            if (best) return best;
        }
        return null;
    }

    function move(actor, delta, slide = true) {
        sync(actor);
        let first = null;

        // Push out of any existing overlap first, deepest contact first.
        // This runs whatever direction the input points, so holding any
        // movement direction eventually frees a wedged mover; the swept
        // cast below then keeps it from re-entering.
        let budget = depenetrationBudget;
        let pushes = 0;
        let squeezed = false;
        const squeezedBy = new Set();
        for (let i = 0; i < 8 && budget > 0; i++) {
            const contact = penetrationAt(actor, actor.x, actor.y);
            if (!contact) break;
            if (contact.contactCount >= 2) squeezed = true;
            if (delta.x * contact.nx + delta.y * contact.ny < -0.0001) first ??= contact;
            const step = Math.min(contact.depth, budget);
            actor.x += contact.nx * step;
            actor.y += contact.ny * step;
            budget -= step;
            pushes++;
            squeezedBy.add(contact.actor);
            sync(actor);
        }

        // Swept move with wall sliding. Four passes cover resting contact
        // (t = 0, project, then travel) and corners formed by two rocks.
        let remaining = { ...delta };
        for (let i = 0; i < (slide ? 4 : 1); i++) {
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

        // Squeezed between several obstacles where push-out oscillates and
        // sliding cannot free the mover this tick: settle on the nearest
        // clear placement instead of leaving it wedged. A single deep
        // overlap never reaches this branch (one push, one obstacle), so
        // ordinary penetration still eases out smoothly over a few ticks.
        if (squeezed || pushes >= 2 || squeezedBy.size >= 2) {
            const contact = penetrationAt(actor, actor.x, actor.y);
            if (contact && contact.depth > 0.5) {
                const target = escapeTarget(actor, delta);
                if (target) {
                    actor.x = target.x;
                    actor.y = target.y;
                    sync(actor);
                }
            }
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
