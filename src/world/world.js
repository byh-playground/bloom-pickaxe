import {
    board,
    onlineBoard,
    tickRate,
    tickMs,
    crackGrowthMs,
    minerals,
    pickaxes,
} from './rules.js';
export {
    board,
    onlineBoard,
    tickRate,
    tickMs,
    crackGrowthMs,
    minerals,
    pickaxes,
} from './rules.js';
import { createMinePhysics } from './physics.js';
import { decodeStateGraph, encodeStateGraph } from './state-codec.js';
import { createExpedition, goldSuppliesLocal } from './expedition.js';
import {
    oreRng,
    oreSlots,
    oreTier,
    onlineStarter,
    sectorSlots,
    worldCenter,
    worldSector,
} from './spawn.js';

export const clockToleranceMs = 1e-6;
// Game-feel round (v1.2.0): movement is mining, dash is the finisher.
// The auto-swing primes a rock with a crack; dashing (or pushing) into a
// primed rock rams it into its neighbours for the full harvest and chain.
// The wire input is unchanged: the old attack edge byte now means "dash".
const swingReach = 80;
export const walkSpeed = 235;
const ramRunUp = 24;
const ramSpeed = 170;
const ramRecoilMs = 150;
const chainBeatMs = 75;
const shardLandingMs = 310;
const shardClaimMs = 900;
const shardMagnetReach = 120;
const shardCollectReach = 36;
const dashSpeed = 520;
const dashDurationMs = 180;
const dashInvulnMs = 200;
const comboWindowMs = 2000;
// Reward structure (v1.5.0): the crack is the decision. Dashing into a
// freshly cracked rock (timing break) pays bonus yield, double combo,
// and a dash-cooldown refund, so swing -> dash rhythm out-earns both
// walk-push breaks (partial yield, no combo, chain only primes) and
// dash spam (slamming an uncracked rock staggers the miner). Bot bands
// before this change: dash spam and move-only both matched the
// reasonable bot (degenerate ratio 1.019 > 0.8 band).
export const freshCrackMs = 1000;
const timingYieldBonusRatio = 0.5;
const timingDashRefundMs = 180;
const walkRamYieldRatio = 0.5;
const uncrackedDashStaggerMs = 260;
export function walkDelta(x, y, dt) {
    const distance = (walkSpeed * dt) / Math.max(1, Math.hypot(x, y));
    return { x: x * distance, y: y * distance };
}
export function secondsAfterHitstop(time, stepSeconds, hitstopUntil = 0) {
    // A step crossing the deadline spends only its remaining time on movement.
    return Math.min(stepSeconds, Math.max(0, (time - hitstopUntil) / 1000));
}
const playerRadius = 13;
const chipSpanLimit = 52;
const debrisLifetimeMs = 1200;
const dropLifetimeMs = 60000;
const minRockCutArea = 160;
const contours = ['round', 'copper', 'iron', 'spire', 'ridge'];
// Lode/guardian veins rest 25 s so a cluster is an event, not a faucet;
// plain rocks return in 15 s so a shared channel does not starve.
const respawnMs = 15000;
const lodeRespawnMs = 25000;
const playerRespawnMs = 1150;
const bossRespawnMs = 24000;
const bossPlateCount = 5;
const bossCoreHits = 3;
const bossBreatherMs = 740;
const bossCrashOpeningMs = 1700;
const bossFallDelayMs = 560;
const bossFallRadius = 76;
const bossQuakeBeatMs = 850;
const corePulseBeatMs = 1250;
const corePulseDelayMs = 980;
const goldBurstRadius = 132;
const bossRewardShape = [
    { x: -10, y: -4 },
    { x: -2, y: -11 },
    { x: 10, y: -7 },
    { x: 10, y: 5 },
    { x: 2, y: 10 },
    { x: -9, y: 7 },
];
const warnMs = 480;
const guardianAwareness = 300;
const guardianChargeReach = 154;
const guardianApproachSpeed = 76;
const collapseDelayMs = 450;
const collapseRadius = 116;
const tutorialWarnMs = 1000;
const recoverMs = 650;
const impactDrag = 7.5;
const swingWindupMs = 50;
// Auto-swings land every ~380 ms, so their hitstop is a tap, not a stall;
// the finisher keeps the long freeze that sells the break.
const miningHitstopMs = 35;
const finisherHitstopMs = 130;
const finisherRecoilMs = 120;
const finisherRecoilSpeed = 320;
const swingTotalMs = 245;
const impulseLimit = 390;
const starter = { x: 221, y: 477 };
const obstacles = [
    { x: 462, y: 431, r: 19 },
    { x: 630, y: 408, r: 18 },
];
const outlines = {
    round: [
        [-1.05, -0.09],
        [-0.79, -0.68],
        [-0.32, -0.91],
        [0.36, -0.88],
        [0.72, -0.6],
        [1.03, -0.22],
        [0.9, 0.45],
        [0.48, 0.86],
        [-0.19, 0.88],
        [-0.83, 0.59],
    ],
    broad: [
        [-1.08, -0.18],
        [-0.71, -0.66],
        [0.36, -0.76],
        [1.07, -0.29],
        [0.89, 0.4],
        [0.21, 0.74],
        [-0.76, 0.62],
    ],
    copper: [
        [-1.04, -0.3],
        [-0.59, -0.84],
        [0.16, -0.96],
        [0.62, -0.62],
        [1.08, -0.07],
        [0.64, 0.59],
        [-0.02, 0.88],
        [-0.84, 0.53],
    ],
    iron: [
        [-0.83, -0.58],
        [-0.17, -1.03],
        [0.49, -0.89],
        [0.78, -0.25],
        [0.68, 0.58],
        [0.04, 1.02],
        [-0.58, 0.77],
        [-0.9, 0.13],
    ],
    ridge: [
        [-0.96, -0.12],
        [-0.72, -0.72],
        [-0.19, -0.95],
        [0.41, -0.81],
        [0.93, -0.65],
        [0.98, -0.02],
        [0.63, 0.65],
        [0.19, 0.91],
        [-0.44, 0.72],
        [-0.84, 0.41],
    ],
    spire: [
        [-1.04, -0.17],
        [-0.66, -0.73],
        [-0.03, -0.96],
        [0.52, -0.72],
        [0.87, -0.36],
        [1.04, 0.24],
        [0.61, 0.78],
        [0.07, 0.88],
        [-0.56, 0.71],
        [-0.93, 0.38],
    ],
};
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (x, y) => {
    const length = Math.hypot(x, y);
    return length ? { x: x / length, y: y / length } : { x: 1, y: 0 };
};
const dot = (a, b) => a.x * b.x + a.y * b.y;

function resetRock(rock) {
    return {
        ...rock,
        polygon: outlines[rock.contour].map(([x, y]) => ({ x: x * rock.r, y: y * rock.r })),
        seam: [],
        cracks: [],
        geometryRevision: 0,
        lastHit: -Infinity,
    };
}
function centroid(points) {
    return points.reduce(
        (p, v) => ({ x: p.x + v.x / points.length, y: p.y + v.y / points.length }),
        { x: 0, y: 0 },
    );
}
function area(points) {
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
        const a = points[i],
            b = points[(i + 1) % points.length];
        sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) / 2;
}

export function splitPolygon(points, normal, offset) {
    const base = [],
        loose = [],
        seam = [];
    for (let i = 0; i < points.length; i++) {
        const a = points[i],
            b = points[(i + 1) % points.length];
        const da = dot(a, normal) - offset,
            db = dot(b, normal) - offset;
        if (da <= 0) base.push(a);
        if (da >= 0) loose.push(a);
        if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
            const t = da / (da - db);
            const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
            base.push(p);
            loose.push(p);
            seam.push(p);
        }
    }
    return { base, loose, seam };
}

function withFractureEdge(polygon, original, bends) {
    const [start, end] = original;
    return polygon.flatMap((point, index) => {
        const next = polygon[(index + 1) % polygon.length];
        if (point === start && next === end) return [point, ...bends];
        if (point === end && next === start) return [point, ...bends.toReversed()];
        return [point];
    });
}

function roughenCut(points, cut, normal, depth) {
    if (cut.seam.length !== 2) return cut;
    const [a, b] = cut.seam;
    const span = distance(a, b);
    const bend = Math.min(depth, span * 0.12);
    if (bend < 1) return cut;
    const samples = [
        [0.2, -0.45],
        [0.38, 0.8],
        [0.55, -0.8],
        [0.72, 0.65],
        [0.87, -0.25],
    ];
    const bends = samples.map(([t, amplitude]) => ({
        x: a.x + (b.x - a.x) * t + normal.x * bend * amplitude,
        y: a.y + (b.y - a.y) * t + normal.y * bend * amplitude,
    }));
    const seam = [a, ...bends, b];
    const fits = seam.slice(0, -1).every((point, index) => {
        const next = seam[index + 1];
        return [0.25, 0.5, 0.75].every((t) =>
            inPolygon(points, {
                x: point.x + (next.x - point.x) * t,
                y: point.y + (next.y - point.y) * t,
            }),
        );
    });
    if (!fits || !bends.every((point) => inPolygon(points, point))) return cut;
    return {
        base: withFractureEdge(cut.base, cut.seam, bends),
        loose: withFractureEdge(cut.loose, cut.seam, bends),
        seam,
    };
}

export function closestOnSegment(p, a, b) {
    const dx = b.x - a.x,
        dy = b.y - a.y;
    const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    return { x: a.x + dx * t, y: a.y + dy * t };
}

function closestOnPath(p, points, closed) {
    let nearest = points[0];
    for (let i = 1; i < points.length + Number(closed); i++) {
        const q = closestOnSegment(p, points[i - 1], points[i % points.length]);
        if (distance(p, q) < distance(p, nearest)) nearest = q;
    }
    return nearest;
}

function rotate({ x, y }, angle) {
    const cos = Math.cos(angle),
        sin = Math.sin(angle);
    return { x: x * cos - y * sin, y: x * sin + y * cos };
}

function fracturePaths(spot, seam) {
    if (!seam.length) return [];
    const join = closestOnPath(spot, seam, false);
    let i = 1;
    while (
        i < seam.length - 1 &&
        distance(closestOnSegment(join, seam[i - 1], seam[i]), join) > 0.001
    )
        i++;
    return [
        [spot, join, ...seam.slice(0, i).reverse()],
        [join, ...seam.slice(i)],
    ];
}

function planRock(rock, spot, level) {
    const whole = rock.polygon;
    const center = centroid(whole);
    const edge = closestOnPath(spot, whole, true);
    const depth = distance(spot, edge);
    const direction = unit(edge.x - center.x, edge.y - center.y);
    const size = area(whole);
    const perimeter = whole.reduce(
        (sum, p, i) => sum + distance(p, whole[(i + 1) % whole.length]),
        0,
    );
    const fragile = size / perimeter < rock.r * 0.12 || size < rock.r ** 2 * 0.55;
    const thick = depth > Math.sqrt(size / Math.PI) * 0.46;
    const nearCrack = rock.cracks.some((crack) => distance(crack.origin, spot) < rock.r * 0.38);
    if (fragile) {
        const split = splitChip(whole, direction, rock.r, size * 0.08);
        return { base: [], parts: split.parts, paths: fracturePaths(spot, split.seam), direction };
    }
    if (thick && !nearCrack) {
        const across = { x: -direction.y, y: direction.x };
        const paths = [-1, 1].map((side) => [
            spot,
            {
                x: spot.x + direction.x * depth * 0.3 + across.x * side * depth * 0.18,
                y: spot.y + direction.y * depth * 0.3 + across.y * side * depth * 0.18,
            },
            {
                x: spot.x + direction.x * depth * 0.63 + across.x * side * depth * 0.43,
                y: spot.y + direction.y * depth * 0.63 + across.y * side * depth * 0.43,
            },
        ]);
        return { paths, direction };
    }

    // Bisect a point at the exposed edge and one just inboard. Moving the
    // inboard point changes the depth without scaling the cut with the whole rock.
    const bite = rock.r * (level ? 0.42 : 0.28) * (nearCrack ? 1.35 : 1);
    const areaLimit = Math.min(size * 0.38, rock.r ** 2 * (nearCrack ? 0.95 : 0.62));
    for (const turn of [0, 0.35, -0.35, 0.7, -0.7, Math.PI / 2, -Math.PI / 2]) {
        const normal = rotate(direction, turn);
        const exposed = Math.max(...whole.map((p) => dot(p, normal)));
        for (const width of [1, 0.65, 1.4, 0.35]) {
            const plane = Math.min(exposed, dot(edge, normal) + bite * 0.35) - bite * width;
            const cut = splitPolygon(whole, normal, plane);
            const looseArea = area(cut.loose);
            if (cut.seam.length !== 2 || looseArea < minRockCutArea || looseArea > areaLimit)
                continue;
            const section = roughenCut(whole, cut, normal, bite * 0.27);
            return { ...section, paths: fracturePaths(spot, section.seam), direction: normal };
        }
    }

    for (const turn of [0, 0.35, -0.35, 0.7, -0.7]) {
        const normal = rotate(direction, turn);
        const lip = Math.max(...whole.map((p) => dot(p, normal)));
        for (const width of [0.35, 0.65, 1]) {
            const cut = splitPolygon(whole, normal, lip - bite * width);
            const looseArea = area(cut.loose);
            if (cut.seam.length === 2 && looseArea > 0 && looseArea <= areaLimit) {
                const section = roughenCut(whole, cut, normal, bite * 0.19);
                return { ...section, paths: fracturePaths(spot, section.seam), direction: normal };
            }
        }
    }
    const split = splitChip(whole, direction, rock.r, size * 0.08);
    return { base: [], parts: split.parts, paths: fracturePaths(spot, split.seam), direction };
}
function inPolygon(points, p) {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[i],
            b = points[j];
        if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
            hit = !hit;
    }
    return hit;
}

function splitChip(whole, direction, radius, minArea = 120) {
    const center = centroid(whole);
    const angle = Math.atan2(direction.y, direction.x) + Math.PI / 2;
    for (const turn of [0, 0.32, -0.32, 0.64, -0.64, 1.05, Math.PI / 2]) {
        const normal = { x: Math.cos(angle + turn), y: Math.sin(angle + turn) };
        const cut = splitPolygon(whole, normal, dot(center, normal));
        if (cut.seam.length !== 2) continue;
        const parts = roughenCut(whole, cut, normal, radius * 0.1);
        if ([parts.base, parts.loose].every((p) => p.length >= 3 && area(p) >= minArea)) {
            return { parts: [parts.base, parts.loose], seam: parts.seam };
        }
    }
    return { parts: [whole], seam: [] };
}

function breakOversizedChip(piece, remainingCuts = 2) {
    let ends;
    let maxSpan = chipSpanLimit;
    for (const a of piece) {
        for (const b of piece) {
            const span = distance(a, b);
            if (span > maxSpan) {
                maxSpan = span;
                ends = [a, b];
            }
        }
    }
    if (!ends || remainingCuts <= 0) return [piece];
    const [a, b] = ends;
    const normal = unit(b.x - a.x, b.y - a.y);
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const cut = splitPolygon(piece, normal, dot(middle, normal));
    if (cut.seam.length !== 2 || area(cut.base) < 35 || area(cut.loose) < 35) return [piece];
    const parts = roughenCut(piece, cut, normal, 4);
    return [parts.base, parts.loose].flatMap((part) => breakOversizedChip(part, remainingCuts - 1));
}

export function createMineWorld(seed = 17, { online = false } = {}) {
    let simulationTick = 0;
    let nextId = 0;
    // Presentation-event ordinals within the current tick; see mark().
    const markOrdinals = new Map();
    const rng = oreRng(seed);
    const bounds = online ? onlineBoard : board;
    const physics = createMinePhysics(online, bounds);
    const keys = Object.keys(minerals);
    const center = online ? worldCenter : { x: bounds.width / 2, y: bounds.height / 2 };
    const expedition = createExpedition(worldSector, center, online);
    const entry = online ? onlineStarter : starter;
    const state = {
        time: 0,
        rocks: [],
        obstacles: online ? [] : obstacles,
        shards: [],
        marks: [],
    };
    const participants = new Map();
    let ranking = null;
    const playerSessions = new Map();
    const chunks = new Map();
    const activeChunks = new Set();
    const liveChunks = new Set();
    // Chunk rock arrays currently shared with retained partial snapshots
    // (captureSnapshot). A shared array belongs to an inactive chunk and
    // must never mutate in place: refreshChunks copy-on-writes it at
    // activation, the only gateway through which an inactive chunk's
    // rocks can start moving, fighting, or spawning again. WeakSet so
    // versions the rollback ring drops stay collectable.
    const sharedChunkArrays = new WeakSet();
    const depleted = [];
    const wireGeometry = new WeakMap();
    let neighborhood = '';
    let slams = 0;
    let impactFractures = [];
    const finishers = new Map();
    const collapses = [];
    let victoryAtMs = null;
    // A Map, not a WeakMap: checkpoint serialisation must enumerate the
    // live shard claims. Entries are pruned to live shards on serialise
    // and whenever the map outgrows the shard list.
    const shardOwners = new Map();

    function addPlayer(id) {
        const player = {
            id,
            ...entry,
            faceX: -1,
            faceY: 0,
            hp: 4,
            maxHp: 4,
            hurtAt: -Infinity,
            deadAt: null,
            respawnAt: null,
            spawnRevision: 0,
            ramRecoverUntil: 0,
            dashUntil: 0,
            dashDirX: 0,
            dashDirY: 0,
        };
        const session = {
            id,
            player,
            level: 0,
            target: null,
            breaking: null,
            swing: null,
            bag: Object.fromEntries(keys.map((key) => [key, 0])),
            stats: {
                cuts: 0,
                pickups: 0,
                upgrades: 0,
                kills: 0,
                hitsTaken: 0,
                score: 0,
                combo: 0,
                bestCombo: 0,
                timingBreaks: 0,
            },
            message: '',
            pendingDash: false,
            moving: false,
            ramTravel: 0,
            ramHeading: null,
            inputX: 0,
            inputY: 0,
            nextSwingAt: 0,
            dashReadyAt: 0,
            invulnUntil: 0,
            comboUntil: 0,
        };
        participants.set(id, session);
        ranking = null;
        playerSessions.set(player, session);
        return session;
    }

    function blockedSpawn(session, point) {
        return (
            Array.from(participants.values()).some(
                (other) =>
                    other !== session && distance(other.player, point) < playerRadius * 2 + 12,
            ) ||
            state.rocks.some((rock) => distance(rock, point) < rock.r * 1.07 + playerRadius + 5)
        );
    }
    function respawnPoint(session) {
        if (!online || !blockedSpawn(session, entry)) return entry;
        for (let ring = 1; ring <= 8; ring++) {
            for (let i = 0; i < 8 * ring; i++) {
                const angle = (i * Math.PI) / (4 * ring);
                const candidate = {
                    x: entry.x + Math.cos(angle) * ring * 31,
                    y: entry.y + Math.sin(angle) * ring * 31,
                };
                if (!blockedSpawn(session, candidate)) return candidate;
            }
        }
        return entry;
    }
    function randomRespawn(session) {
        const margin = 70;
        const checkpoint = session.checkpoint ?? entry;
        for (let i = 0; i < 48; i++) {
            const x = online
                ? checkpoint.x + (rng() - 0.5) * (session.checkpoint ? 480 : 2500)
                : margin + rng() * (bounds.width - margin * 2);
            const y = online
                ? checkpoint.y + (rng() - 0.25) * (session.checkpoint ? 400 : 1450)
                : margin + rng() * (bounds.height - margin * 2);
            const point = { x, y };
            if (
                x < margin ||
                y < margin ||
                x > bounds.width - margin ||
                y > bounds.height - margin ||
                distance(session.player, point) < 125 ||
                blockedSpawn(session, point) ||
                state.obstacles.some(
                    (obstacle) => distance(obstacle, point) < obstacle.r + playerRadius + 12,
                )
            )
                continue;
            if (online) {
                const sx = Math.floor(x / worldSector.width),
                    sy = Math.floor(y / worldSector.height);
                let crowded = false;
                for (let cy = Math.max(0, sy - 1); cy <= Math.min(99, sy + 1); cy++) {
                    for (let cx = Math.max(0, sx - 1); cx <= Math.min(99, sx + 1); cx++) {
                        const here = chunks.get(`${cx}:${cy}`) ?? sectorSlots(seed, cx, cy);
                        if (here.some((actor) => distance(actor, point) < (actor.r ?? 80) + 42))
                            crowded = true;
                    }
                }
                if (crowded) continue;
            }
            return point;
        }
        return null;
    }

    for (const obstacle of state.obstacles) physics.add(obstacle, obstacle.r);
    function spawn(slot) {
        const random = online ? oreRng(slot.seed + (slot.generation ?? 0)) : rng;
        if (online) slot.generation = (slot.generation ?? 0) + 1;
        const tier = oreTier(slot, random);
        const rock = resetRock({
            uid: ++nextId,
            id: keys[tier],
            // Anchored cluster members spawn exactly on their slot so the
            // designed surface gaps (and chain geometry) hold.
            x:
                slot.x +
                (slot.guaranteed === 0 || slot.boss || slot.anchor ? 0 : (random() - 0.5) * 16),
            y:
                slot.y +
                (slot.guaranteed === 0 || slot.boss || slot.anchor ? 0 : (random() - 0.5) * 16),
            r: slot.boss ? 78 : slot.guardian ? 52 : 39 + tier * 2 + random() * 5,
            lode: slot.lode,
            guardian: slot.guardian,
            vein: slot.vein,
            contour:
                !slot.tutorial && tier === 0 && Math.floor(slot.seed ?? slot.x + slot.y) % 3 === 1
                    ? 'broad'
                    : contours[tier],
            heading: random() * Math.PI * 2,
            stage: 'roam',
            stageUntil: state.time + 500 + random() * 1400,
            chargeDir: null,
            chargeDistance: slot.boss || slot.guardian ? 125 : slot.guaranteed === 0 ? 68 : 96,
            chargeLeft: 0,
            // A tier costs 50 of its ore: at 8 per plain rock and 11 per
            // lode rock that is 5-7 breaks of deliberate mining, not two.
            remainingYield:
                slot.yield ??
                (slot.boss
                    ? pickaxes.at(-1).recipe.diamond
                    : slot.guardian
                      ? 20
                      : slot.tutorial || slot.lode
                        ? 11
                        : 8),
            boss: Boolean(slot.boss),
            bossPlates: slot.boss ? bossPlateCount : undefined,
            exposedUntilMs: slot.boss ? 0 : undefined,
            ...(slot.boss && { quake: null, coreHp: bossCoreHits }),
            slot,
        });
        if (online) chunks.get(slot.chunk).push(rock);
        physics.add(rock, rock.r * 1.1);
        state.rocks.push(rock);
    }
    function refreshChunks() {
        if (!online) return;
        const sectors = new Set();
        for (const { player } of participants.values()) {
            const sx = Math.floor(player.x / worldSector.width);
            const sy = Math.floor(player.y / worldSector.height);
            sectors.add(`${sx}:${sy}`);
        }
        const signature = Array.from(sectors).sort().join('|');
        if (signature === neighborhood) return;
        neighborhood = signature;
        const wanted = new Set();
        liveChunks.clear();
        for (const sector of sectors) {
            const [sx, sy] = sector.split(':').map(Number);
            for (let y = Math.max(0, sy - 2); y <= Math.min(99, sy + 2); y++) {
                for (let x = Math.max(0, sx - 2); x <= Math.min(99, sx + 2); x++) {
                    const key = `${x}:${y}`;
                    wanted.add(key);
                    if (Math.abs(x - sx) <= 1 && Math.abs(y - sy) <= 1) liveChunks.add(key);
                }
            }
        }
        for (const key of activeChunks) {
            if (wanted.has(key)) continue;
            for (const rock of chunks.get(key)) physics.remove(rock);
            activeChunks.delete(key);
        }
        state.rocks = state.rocks.filter((rock) => activeChunks.has(rock.slot.chunk));
        for (const key of wanted) {
            if (activeChunks.has(key)) continue;
            activeChunks.add(key);
            const existing = chunks.get(key);
            if (existing) {
                // Copy-on-write: a chunk array shared with retained
                // partial snapshots stays pristine for rollback; the
                // live world continues on a deep copy. Cold chunks hold
                // no references from dynamic state (captureSnapshot
                // promotes any that do), so cloning the array alone
                // cannot break identity with sessions or pending events.
                let rocks = existing;
                if (sharedChunkArrays.has(rocks)) {
                    rocks = decodeStateGraph(encodeStateGraph(rocks));
                    chunks.set(key, rocks);
                }
                for (const rock of rocks) {
                    physics.add(rock, rock.r * 1.1);
                    state.rocks.push(rock);
                }
            } else {
                const [x, y] = key.split(':').map(Number);
                chunks.set(key, []);
                for (const slot of sectorSlots(seed, x, y)) spawn({ ...slot, chunk: key });
            }
        }
    }
    if (!online) for (const slot of oreSlots) spawn(slot);

    function join(id) {
        if (participants.has(id)) return;
        const session = addPlayer(id);
        refreshChunks();
        Object.assign(session.player, respawnPoint(session));
        physics.add(session.player, playerRadius);
        session.target = nearestTarget(session);
    }
    function leave(id) {
        const session = participants.get(id);
        if (!session) return;
        if (session.player.hp > 0) physics.remove(session.player);
        playerSessions.delete(session.player);
        participants.delete(id);
        ranking = null;
        refreshChunks();
    }
    // Presentation events (marks) carry a deterministic eventId so the
    // sound/HUD layer can deduplicate across rollback resimulation: the
    // same event reached by prediction or by the confirmed path gets the
    // same id, even though resimulation recreates the mark object. The
    // id is built only from deterministic inputs — world seed, tick,
    // kind, and a subject naming the actor/target identities involved
    // (player id, rock uid, shard id) — never from positions or a
    // running counter, both of which diverge between predicted and
    // confirmed paths. Milestone events (upgrade to a level, a boss
    // plate breaking, collecting a specific shard) omit the tick: their
    // subject already identifies the occurrence, so an event predicted,
    // rolled back, and later confirmed at a different tick still
    // deduplicates instead of replaying its tone/toast. A per-tick
    // ordinal disambiguates genuinely repeated same-subject events in
    // one tick (two collapse warnings from one source); call order
    // within a tick is deterministic for a given input set.
    function actorKey(actor) {
        if (!actor) return '-';
        if (actor.polygon) return 'r' + actor.uid;
        if (actor.shape) return 's' + actor.id;
        if (typeof actor.id === 'string') return 'p' + actor.id;
        return 'o' + actor.x + ':' + actor.y;
    }
    function mark(kind, x, y, ore, subject, extra = {}) {
        pushMark(kind, x, y, ore, simulationTick, subject, extra);
    }
    function markMilestone(kind, x, y, ore, subject, extra = {}) {
        pushMark(kind, x, y, ore, '*', subject, extra);
    }
    function pushMark(kind, x, y, ore, tick, subject, extra) {
        const base = seed.toString(36) + ':' + tick + ':' + kind + ':' + subject;
        const ordinal = (markOrdinals.get(base) ?? 0) + 1;
        markOrdinals.set(base, ordinal);
        const eventId = ordinal > 1 ? base + '#' + ordinal : base;
        state.marks.push({ kind, x, y, ore, at: state.time, eventId, ...extra });
    }
    function aim(session, p) {
        const f = unit(p.x - session.player.x, p.y - session.player.y);
        session.player.faceX = f.x;
        session.player.faceY = f.y;
        return f;
    }
    function plan(session, target, local) {
        if (target.polygon) {
            const tier = minerals[target.id].tier;
            return session.level < tier ? null : planRock(target, local, session.level > tier);
        }
        const direction = unit(local.x, local.y);
        const split = splitChip(target.shape, direction, target.radius, area(target.shape) * 0.08);
        return { parts: split.parts, paths: fracturePaths(local, split.seam), direction };
    }
    function miningAction(session, target, spot) {
        const local = rotate({ x: spot.x - target.x, y: spot.y - target.y }, -(target.angle ?? 0));
        const points = target.polygon ?? target.shape;
        const aimPoint = inPolygon(points, local) ? local : closestOnPath(local, points, true);
        return { target, local: aimPoint, plan: plan(session, target, aimPoint), shape: points };
    }
    function contactPoint({ target, local }) {
        const p = rotate(local, target.angle ?? 0);
        return { x: target.x + p.x, y: target.y + p.y };
    }
    function targetSpot(session, actor) {
        const { player } = session;
        if (actor.polygon) return physics.closestPoint(actor, player);
        const local = rotate({ x: player.x - actor.x, y: player.y - actor.y }, -actor.angle);
        const edge = rotate(closestOnPath(local, actor.shape, true), actor.angle);
        return { x: actor.x + edge.x, y: actor.y + edge.y };
    }
    // Auto-aim for the auto-swing. Only mineable rocks qualify (never a
    // higher tier, never an already-primed rock: primed rocks are dash
    // food). Among candidates the swing prefers ore the next recipe still
    // needs, then the nearest surface. The boss only counts while its
    // weak point is exposed, so standing in range auto-swings the opening
    // and dashing in also strikes it (see dashPlayer).
    function recipeNeed(session, ore) {
        const need = pickaxes[session.level + 1]?.recipe[ore];
        return need !== undefined && session.bag[ore] < need;
    }
    function facingGate(session, spot) {
        const { inputX, inputY, player } = session;
        if (Math.hypot(inputX, inputY) < 0.2) return true;
        const heading = unit(inputX, inputY);
        const toward = unit(spot.x - player.x, spot.y - player.y);
        // Sideways strafing still mines; heading away stops the swing.
        return dot(heading, toward) >= -0.25;
    }
    function autoTarget(session) {
        let best = null;
        for (const rock of state.rocks) {
            if (rock.ram || finishers.has(rock) || rock.primed) continue;
            if (session.level < minerals[rock.id].tier) continue;
            if (rock.boss && state.time >= rock.exposedUntilMs) continue;
            // Wedged inside a rock: escape first, mine after. Auto-swing
            // hitstop/ram recoil would otherwise fight the depenetration.
            if (distance(session.player, rock) < rock.r * 0.8) continue;
            if (distance(session.player, rock) > swingReach + rock.r * 1.8) continue;
            const spot = targetSpot(session, rock);
            const reach = distance(session.player, spot);
            if (reach > swingReach || !facingGate(session, spot)) continue;
            const needed = recipeNeed(session, rock.id) ? 0 : 1;
            if (!best || needed < best.needed || (needed === best.needed && reach < best.reach))
                best = { actor: rock, spot, needed, reach };
        }
        return best && { actor: best.actor, spot: best.spot };
    }
    // A primed rock in dash range is the display target when nothing is
    // auto-swingable, so the ring, label, and "dash!" prompt point at it.
    function primedTarget(session) {
        let best = null;
        for (const rock of state.rocks) {
            if (!rock.primed || rock.ram || finishers.has(rock)) continue;
            if (distance(session.player, rock) < rock.r * 0.8) continue;
            if (session.level < minerals[rock.id].tier) continue;
            const spot = targetSpot(session, rock);
            const reach = distance(session.player, spot);
            if (reach > 170 || (best && reach >= best.reach)) continue;
            best = { actor: rock, spot, reach, primed: true };
        }
        return best && { actor: best.actor, spot: best.spot, primed: true };
    }
    function nearestTarget(session) {
        return autoTarget(session) ?? primedTarget(session);
    }
    function impactMass(actor) {
        if (!actor.polygon) return 1;
        return clamp(area(actor.polygon) / (Math.PI * 35 ** 2), 0.57, 2.8);
    }
    function kick(actor, direction, speed, strength, cap = impulseLimit) {
        const x = (actor.kickX ?? 0) + direction.x * speed;
        const y = (actor.kickY ?? 0) + direction.y * speed;
        const limit = Math.min(1, cap / (Math.hypot(x, y) || 1));
        actor.kickX = x * limit;
        actor.kickY = y * limit;
        actor.impact = { at: state.time, x: direction.x, y: direction.y, strength };
    }
    // ramInfo carries how the break was earned ({ dashing, timing }) from
    // the ram that caused it, including chain breaks, so applyFracture
    // can pay the timing/dash reward and withhold it from walk pushes.
    // A walk-push chain into an uncracked neighbour only primes it: the
    // setup is free, the shatter still wants a dash.
    function fractureOnImpact(session, target, hit, direction, chained = false, ramInfo = null) {
        if (target.boss || finishers.has(target) || session.level < minerals[target.id].tier)
            return;
        const { primed } = target;
        const action = primed ?? miningAction(session, target, hit);
        let plan = action.plan;
        const walkChainPrime = chained && ramInfo && !ramInfo.dashing && !primed;
        if ((primed || chained) && !target.boss && !walkChainPrime)
            plan = planShatter(target, direction);
        target.lastHit = state.time;
        impactFractures.push({
            session,
            at: state.time + (chained ? finisherHitstopMs + chainBeatMs : 0),
            action: {
                ...action,
                plan,
                direction,
                claimed: true,
                chained,
                prepare: walkChainPrime || undefined,
                dashBreak: ramInfo ? ramInfo.dashing : undefined,
                timingBreak: Boolean(ramInfo?.timing && !chained),
            },
        });
    }
    function planShatter(target, direction) {
        const split = splitChip(target.polygon, direction, target.r, area(target.polygon) * 0.08);
        return { base: [], parts: split.parts, direction };
    }
    function finishRam(rock) {
        const roll = rock.ram;
        if (!roll) return;
        rock.ram = null;
        fractureOnImpact(roll.session, rock, rock, roll.direction, false, roll);
    }
    function slam(actor, hit, direction, speed) {
        if (speed < 68 || state.time - (actor.slamAt ?? -Infinity) < 115) return;
        const ore = actor.ore ?? actor.id ?? hit.actor?.id ?? actor.impactOre;
        if (!Object.hasOwn(minerals, ore)) return;
        actor.slamAt = state.time;
        slams++;
        const strength = clamp(speed / 190, 0.4, 1.25);
        mark('slam', hit.x, hit.y, ore, actorKey(actor) + '>' + actorKey(hit.actor), {
            direction,
            strength,
            z: 6,
        });
        if (hit.actor?.polygon && !finishers.has(hit.actor)) {
            const other = hit.actor;
            const incoming = Math.max(0, -direction.x * hit.nx - direction.y * hit.ny);
            const transfer = Math.min(190, (speed * 0.62 * impactMass(actor)) / impactMass(other));
            if (incoming > 0.2) {
                kick(other, direction, transfer * incoming, strength * 0.7);
                if (actor.ram && speed >= 100 && incoming >= 0.5) {
                    fractureOnImpact(actor.ram.session, other, hit, direction, true, actor.ram);
                    finishRam(actor);
                } else if (
                    actor.stage === 'charge' &&
                    actor.primed &&
                    speed >= 100 &&
                    incoming >= 0.5
                ) {
                    const owner = participants.get(actor.primed.ownerId);
                    if (owner?.player.hp && !actor.boss) {
                        fractureOnImpact(owner, actor, hit, direction);
                        fractureOnImpact(owner, other, hit, direction, true);
                        mark('bait', hit.x, hit.y, ore, actorKey(actor) + '>' + actorKey(other), {
                            direction,
                            strength: 1.4,
                            z: 8,
                        });
                    }
                } else if (
                    actor.stage === 'charge' &&
                    actor.guardian &&
                    actor.lode === 'gold' &&
                    other.lode === actor.lode &&
                    other.slot.vein === actor.slot.vein &&
                    !other.guardian &&
                    speed >= 100 &&
                    incoming >= 0.5
                ) {
                    const hunter = actor.bait?.session;
                    if (
                        hunter?.player.hp &&
                        participants.get(hunter.id) === hunter &&
                        hunter.level >= minerals[other.id].tier &&
                        distance(hunter.player, actor) <= guardianAwareness
                    ) {
                        fractureOnImpact(hunter, other, hit, direction, true);
                        mark(
                            'goldChain',
                            hit.x,
                            hit.y,
                            other.id,
                            actorKey(actor) + '>' + actorKey(other),
                            {
                                direction,
                                strength: 1.65,
                                z: 8,
                                durationMs: 1650,
                            },
                        );
                    }
                }
            }
        }
    }
    function advanceImpact(actor, dt) {
        const x = actor.kickX ?? 0,
            y = actor.kickY ?? 0;
        const speed = Math.hypot(x, y);
        if (speed < 3) {
            actor.kickX = 0;
            actor.kickY = 0;
            return;
        }
        const hit = moveActor(actor, x * dt, y * dt);
        let vx = x,
            vy = y;
        if (hit) {
            const inward = Math.min(0, x * hit.nx + y * hit.ny);
            const kickDirection = { x: x / speed, y: y / speed };
            slam(actor, hit, kickDirection, -inward);
            vx -= 1.16 * inward * hit.nx;
            vy -= 1.16 * inward * hit.ny;
        }
        // A rammed rock keeps rolling: with the gentler drag it travels
        // 110-140 px, enough to reach the next rock in a cluster.
        const drag = Math.exp(-(actor.ram ? 2.2 : impactDrag) * dt);
        actor.kickX = vx * drag;
        actor.kickY = vy * drag;
    }
    function chargeHeading(target, player) {
        const aim = unit(player.x - target.x, player.y - target.y);
        if (!target.lode) return aim;
        let best = aim;
        let alignment = 0.55;
        for (const rock of state.rocks) {
            if (
                rock === target ||
                rock.lode !== target.lode ||
                finishers.has(rock) ||
                distance(rock, target) > target.chargeDistance + target.r + rock.r
            )
                continue;
            const lane = unit(rock.x - target.x, rock.y - target.y);
            const score = dot(lane, aim);
            if (score > alignment) {
                best = lane;
                alignment = score;
            }
        }
        return best;
    }
    function startStrike(session, action) {
        const { target } = action;
        const spot = contactPoint(action);
        const direction = aim(session, spot);
        const ore = target.ore ?? target.id;
        const z = target.z === undefined ? 14 : target.z + 4;
        if (target.boss) {
            strikeBoss(session, action, direction, spot, z);
            return;
        }
        if (target.polygon) target.lastHit = state.time;
        if (action.plan) {
            session.swing.hitAt = state.time;
            const separated = Boolean(action.plan.loose || action.plan.parts);
            const strength = separated ? 1.05 : 0.68;
            const plan =
                !action.emergency && (target.slot?.tutorial || target.lode) && target.primed
                    ? planShatter(target, direction)
                    : separated
                      ? action.plan
                      : (target.primed?.plan ?? action.plan);
            if (
                !action.emergency &&
                target.polygon &&
                target.primed &&
                plan.parts &&
                !plan.base.length
            ) {
                session.swing.holdUntil = beginFinisher(session, { ...action, plan, direction });
                session.swing.endsAt += finisherHitstopMs;
                return;
            }
            session.breaking = {
                ...action,
                plan,
                at: state.time,
                direction,
                prepare: Boolean(target.polygon && !target.primed),
            };
            if (target.polygon) {
                const braced = target.stage === 'charge' ? 0.42 : 1;
                kick(
                    target,
                    direction,
                    ((session.breaking.prepare ? 65 : 165) * strength * braced) /
                        Math.sqrt(impactMass(target)),
                    strength,
                );
            }
            if (target.polygon && target.stage === 'roam') {
                target.stage = 'warn';
                target.stageUntil = state.time + (target.slot.tutorial ? tutorialWarnMs : warnMs);
                target.chargeDir = chargeHeading(target, session.player);
                target.heading = Math.atan2(target.chargeDir.y, target.chargeDir.x);
            }
            if (target.polygon) {
                session.swing.holdUntil = holdMiningContact(session, target, miningHitstopMs);
                session.swing.endsAt += miningHitstopMs;
            }
            mark('cut', spot.x, spot.y, ore, session.id + '>' + actorKey(target), {
                z,
                direction,
                strength,
            });
        } else {
            kick(session.player, { x: -direction.x, y: -direction.y }, 44, 0.38);
            mark('clink', spot.x, spot.y, ore, session.id + '>' + actorKey(target), {
                z,
                direction,
                strength: 0.6,
            });
            session.message =
                pickaxes[minerals[ore].tier].name + '부터 ' + minerals[ore].name + ' 채굴 가능';
        }
    }
    function strikeBoss(session, action, direction, spot, z) {
        const boss = action.target;
        if (!action.plan || state.time >= boss.exposedUntilMs) {
            mark('clink', spot.x, spot.y, boss.id, session.id + '>' + actorKey(boss), {
                direction,
                strength: 0.85,
                z,
            });
            session.message = action.plan
                ? '대광맥의 껍질이 닫혔어요. 돌진을 피하거나 광석에 부딪치게 유도하세요.'
                : '금 곡괭이를 만들면 대광맥을 깰 수 있어요.';
            return;
        }
        session.swing.hitAt = state.time;
        boss.lastHit = state.time;
        boss.exposedUntilMs = 0;
        const evader = boss.evader;
        boss.evader = null;
        if (
            evader &&
            evader !== session &&
            participants.get(evader.id) === evader &&
            evader.player.hp &&
            distance(evader.player, boss) <= guardianAwareness
        ) {
            let healed = false;
            for (const { player } of [session, evader]) {
                if (player.hp === player.maxHp) continue;
                player.hp++;
                healed = true;
            }
            mark(
                'bossAssist',
                session.player.x,
                session.player.y,
                boss.id,
                session.id + '>' + evader.id + '@' + boss.bossPlates + '/' + boss.coreHp,
                {
                    target: { x: evader.player.x, y: evader.player.y },
                    durationMs: 2100,
                    ...(healed && { healed }),
                },
            );
        }
        const coreExposed = boss.bossPlates === 0;
        if (coreExposed) boss.coreHp--;
        else boss.bossPlates--;
        const finishing = boss.coreHp === 0;
        const duration = finishing ? finisherHitstopMs : miningHitstopMs;
        session.swing.holdUntil = finishing
            ? beginFinisher(session, { ...action, plan: planShatter(boss, direction), direction })
            : holdMiningContact(session, boss, duration);
        session.swing.endsAt += duration;
        markMilestone(
            coreExposed ? 'bossCoreHit' : 'bossPlate',
            spot.x,
            spot.y,
            boss.id,
            actorKey(boss) + ':' + (coreExposed ? boss.coreHp : boss.bossPlates),
            { direction, strength: coreExposed ? 1.8 : 1.4, z },
        );
        if (!finishing) {
            mark('cut', spot.x, spot.y, boss.id, session.id + '>' + actorKey(boss), {
                direction,
                strength: 1.2,
                z,
            });
            session.message =
                boss.bossPlates === 0
                    ? '대광맥의 코어가 드러났어요. 연속 돌진이 끝나면 반격하세요.'
                    : '대광맥 껍질이 깨졌어요. 남은 껍질 ' + boss.bossPlates + '장.';
            if (!coreExposed && boss.bossPlates === 0) {
                markMilestone('bossCoreOpen', boss.x, boss.y, boss.id, actorKey(boss), {
                    strength: 2.1,
                });
                boss.quake = { nextAt: state.time + duration + 350, beats: 2, opens: false };
            } else if (boss.bossPlates === 2 || boss.bossPlates === 1) {
                const beats = boss.bossPlates === 1 ? 3 : 2;
                const startsAt = state.time + duration + 350;
                boss.quake = { nextAt: startsAt, beats };
                boss.stageUntil = startsAt + beats * bossQuakeBeatMs;
            } else if (boss.bossPlates === 3) {
                const { player } = session;
                queueCollapse(
                    boss,
                    player.x,
                    player.y,
                    'bossFall',
                    bossFallRadius,
                    bossFallDelayMs,
                );
            }
        }
    }
    function tryPassage(session) {
        const player = session.player;
        const passage = expedition.passages.find(
            (link) => session.level >= link.level && distance(player, link) < link.radius,
        );
        if (!passage) return false;
        session.checkpoint = passage.exit;
        Object.assign(player, passage.exit, {
            spawnRevision: player.spawnRevision + 1,
            kickX: 0,
            kickY: 0,
            impact: null,
        });
        physics.sync(player);
        session.pendingDash = false;
        session.swing = null;
        session.breaking = null;
        session.ramTravel = 0;
        session.moving = false;
        session.message = passage.label + '를 지났어요.';
        if (passage.level === 5) {
            session.message = '귀환 캠프에 도착했어요. 대광맥 원정 완주!';
            markMilestone('expeditionReturn', player.x, player.y, 'diamond', session.id, {
                playerId: session.id,
            });
        } else {
            mark('passage', player.x, player.y, 'gold', session.id + ':' + passage.level, {
                playerId: session.id,
            });
        }
        return true;
    }
    function holdMiningContact(session, target, durationMs) {
        const holdUntil = state.time + durationMs;
        const oldDeadline = Math.max(state.time, target.hitstopUntil ?? state.time);
        if (oldDeadline === state.time) target.hitstopAt = state.time;
        target.stageUntil += Math.max(0, holdUntil - oldDeadline);
        target.hitstopUntil = Math.max(oldDeadline, holdUntil);
        if (!(session.player.hitstopUntil > state.time)) session.player.hitstopAt = state.time;
        session.player.hitstopUntil = Math.max(session.player.hitstopUntil ?? 0, holdUntil);
        return holdUntil;
    }
    function beginFinisher(session, action) {
        const { target, direction } = action;
        const holdUntil = holdMiningContact(session, target, finisherHitstopMs);
        target.lastHit = state.time;
        const { x, y } = contactPoint(action);
        mark('finisher', x, y, target.id, session.id + '>' + actorKey(target), {
            direction,
            strength: 1.4,
            z: 14,
            attackerId: session.id,
            recoilUntil: holdUntil + finisherRecoilMs,
        });
        finishers.set(target, { session, action, holdUntil });
        return holdUntil;
    }
    function releaseFinishers() {
        for (const [rock, { session, action, holdUntil }] of finishers) {
            if (state.time < holdUntil) continue;
            finishers.delete(rock);
            applyFracture(session, action, holdUntil);
            const { player } = session;
            if (!player.hp || !participants.has(session.id)) continue;
            const { x, y } = action.direction;
            const recoil = { x: -x, y: -y };
            const existing = dot({ x: player.kickX ?? 0, y: player.kickY ?? 0 }, recoil);
            kick(player, recoil, Math.max(0, finisherRecoilSpeed - existing), 1.25);
            player.impact.origin = { x: player.x, y: player.y };
            player.impactOre = rock.id;
            player.ramRecoverUntil = Math.max(player.ramRecoverUntil, holdUntil + finisherRecoilMs);
        }
    }
    function chip(rock, points, push, index, amount, breakable, claim) {
        const center = centroid(points);
        const section = points.map((p) => ({ x: p.x - center.x, y: p.y - center.y }));
        const radius = Math.sqrt(area(points) / Math.PI);
        const collectible = amount > 0;
        const speed = collectible ? 93 : 163;
        const scatter = index === 0 ? -55 : index === 1 ? 55 : ((index % 4) - 1.5) * 39;
        const shard = {
            id: ++nextId,
            ore: rock.id,
            x: rock.x + center.x,
            y: rock.y + center.y,
            shape: section,
            radius,
            collectible,
            amount,
            breakable,
            expiresAt: collectible
                ? online
                    ? state.time + dropLifetimeMs
                    : Infinity
                : state.time + debrisLifetimeMs,
            z: rock.z ?? 12,
            vz: (collectible ? 124 : 155) + (index % 3) * 18,
            vx: (rock.vx ?? 0) + push.x * speed - push.y * scatter,
            vy: (rock.vy ?? 0) + push.y * speed + push.x * scatter,
            angle: 0,
            spin: index ? 4.2 : -3.5,
            bornAt: state.time,
            bounces: 0,
        };
        if (collectible && claim) shardOwners.set(shard, claim);
        state.shards.push(shard);
    }
    function scatterChips(source, pieces, direction, canBreak, amount, claim) {
        const parts = pieces
            .flatMap((piece) => breakOversizedChip(piece))
            .sort((a, b) => area(b) - area(a));
        // The harvest is split over 3-5 collectible shards (same total),
        // so collecting is a little fountain of pickups, not one lump.
        const shardCount = amount >= 3 ? Math.min(5, amount) : Math.max(0, amount);
        const share = shardCount ? Math.floor(amount / shardCount) : 0;
        const extra = shardCount ? amount % shardCount : 0;
        const total = Math.max(parts.length, shardCount);
        for (let i = 0; i < total; i++) {
            const part = parts[i % parts.length];
            const reward = i < shardCount ? share + (i < extra ? 1 : 0) : 0;
            chip(
                source,
                part,
                direction,
                i,
                reward,
                canBreak && reward > 0 && area(part) >= minRockCutArea,
                claim,
            );
        }
    }
    function applyFracture(session, action, finisherAt) {
        const { target, local, plan: result, direction, shape, prepare, claimed, chained } = action;
        const emergency = Boolean(action.emergency);
        const activeTargets = target.polygon ? state.rocks : state.shards;
        const active = activeTargets.includes(target);
        const sector = target.polygon && online ? chunks.get(target.slot.chunk) : null;
        const finalizing = finisherAt !== undefined;
        const available = active || (finalizing && sector?.includes(target));
        if (!available || (target.polygon ?? target.shape) !== shape || finishers.has(target))
            return;
        if (
            !finalizing &&
            !prepare &&
            !chained &&
            !emergency &&
            target.polygon &&
            result.parts &&
            !result.base.length
        ) {
            beginFinisher(session, action);
            return;
        }
        const name = minerals[target.ore ?? target.id].name;
        if (prepare) {
            if (target.primed) return;
            const plan =
                result.parts || result.loose
                    ? result
                    : planRock(target, closestOnPath(local, shape, true), true);
            target.primed = {
                ...action,
                plan,
                prepare: false,
                ownerId: session.id,
                primedAt: state.time,
            };
            target.cracks = [
                ...target.cracks.slice(-3),
                { origin: local, paths: plan.paths, armed: true },
            ];
            target.geometryRevision++;
            session.message = target.lode
                ? '금이 갔어요. 돌진을 피해서 옆 광물과 부딪치게 해 보세요.'
                : name + '에 금이 갔어요. 바로 대시하면 타이밍 파쇄 보너스!';
            return;
        }
        if (target.polygon && !result.parts && !result.loose) {
            target.cracks = [...target.cracks.slice(-3), { origin: local, paths: result.paths }];
            target.geometryRevision++;
            session.message = name + '에 실금이 갔어요. 금이 난 자리를 다시 쳐 보세요.';
            return;
        }
        const firstShardId = nextId + 1;
        let harvestAmount = 0;
        let brokeRock = false;
        if (target.polygon) {
            target.primed = null;
            target.ram = null;
            const pieces = result.parts ?? [result.loose];
            // Emergency pickaxe hits on a primed rock only chip off 2.
            // A walk-push break pays partial yield and a timing dash
            // break pays bonus yield on top of the full remaining yield;
            // late dash and chain breaks pay the full remaining yield.
            const walkBreak = action.dashBreak === false;
            const amount = emergency
                ? Math.min(2, target.remainingYield)
                : result.base.length
                  ? Math.min(2, Math.max(0, target.remainingYield - 4))
                  : walkBreak
                    ? Math.ceil(target.remainingYield * walkRamYieldRatio)
                    : action.timingBreak
                      ? target.remainingYield +
                        Math.ceil(target.remainingYield * timingYieldBonusRatio)
                      : target.remainingYield;
            harvestAmount = amount;
            target.remainingYield = Math.max(0, target.remainingYield - amount);
            const push = unit(
                result.direction.x + direction.x * 0.42,
                result.direction.y + direction.y * 0.42,
            );
            scatterChips(
                { ...target, vx: (target.kickX ?? 0) * 0.44, vy: (target.kickY ?? 0) * 0.44 },
                pieces,
                push,
                true,
                amount,
                claimed
                    ? { id: session.id, until: state.time + shardLandingMs + shardClaimMs }
                    : null,
            );
            if (result.base.length) {
                target.polygon = result.base;
                physics.replaceHull(target);
                target.seam = result.seam;
                target.cracks = target.cracks.filter(
                    (crack) => !crack.armed && inPolygon(result.base, crack.origin),
                );
                target.geometryRevision++;
            } else if (emergency && target.remainingYield > 0) {
                // The rock survives an emergency chip with its crack spent;
                // it must be primed again (or dashed) for the rest.
                target.cracks = target.cracks.filter((crack) => !crack.armed);
                target.geometryRevision++;
            } else {
                brokeRock = true;
                state.rocks = state.rocks.filter((rock) => rock !== target);
                if (active) physics.remove(target);
                if (sector) sector.splice(sector.indexOf(target), 1);
                session.stats.kills++;
                ranking = null;
                if (target.boss) dropExpeditionReward(session, target);
                depleted.push({
                    slot: target.slot,
                    respawnAt:
                        state.time +
                        (target.boss
                            ? bossRespawnMs
                            : target.slot.lode || target.slot.guardian
                              ? lodeRespawnMs
                              : respawnMs),
                });
            }
        } else {
            const { x, y, z, vx, vy, angle, ore } = target;
            const pieces = result.parts.map((part) => part.map((p) => rotate(p, angle)));
            state.shards = state.shards.filter((piece) => piece !== target);
            scatterChips(
                { x, y, z, vx, vy, id: ore },
                pieces,
                rotate(result.direction, angle),
                false,
                target.amount,
                shardOwners.get(target),
            );
        }
        if (brokeRock) {
            const stats = session.stats;
            // Combo is the dash finisher's score: walk-push breaks keep
            // the harvest points but neither grow nor refresh the combo.
            if (action.dashBreak === false) {
                stats.score += harvestAmount * 10;
            } else {
                const gain = action.timingBreak ? 2 : 1;
                stats.combo = state.time <= session.comboUntil ? stats.combo + gain : gain;
                session.comboUntil = state.time + comboWindowMs;
                stats.bestCombo = Math.max(stats.bestCombo, stats.combo);
                stats.score += 100 * Math.min(stats.combo, 10) + harvestAmount * 10;
                if (action.timingBreak) stats.timingBreaks++;
            }
        }
        const spot = contactPoint({ target, local });
        mark('split', spot.x, spot.y, target.ore ?? target.id, actorKey(target), {
            direction,
            z: target.z === undefined ? 12 : target.z + 4,
            strength: brokeRock ? 1.3 : 0.95,
            amount: harvestAmount,
            combo: brokeRock ? session.stats.combo : 0,
            chained: Boolean(chained),
            timing: Boolean(action.timingBreak && brokeRock),
            playerId: session.id,
            ...(finalizing && {
                at: finisherAt,
                finisher: { rockUid: target.uid, firstShardId, lastShardId: nextId },
            }),
        });
        session.stats.cuts++;
        session.message = target.boss
            ? '대광맥 격파! 조각을 주워 다이아 곡괭이를 완성하세요.'
            : action.timingBreak && brokeRock
              ? '타이밍 파쇄! 보너스 조각 + 대시 쿨다운 환급!'
              : chained
                ? '연쇄 파쇄! 옆 광물에서도 조각이 떨어졌어요.'
                : emergency
                  ? '곡괭이로는 일부만 떨어져요. 대시로 밀면 전량 수확!'
                  : action.dashBreak === false && brokeRock
                    ? '밀어붙여 깨졌지만 일부만 떨어졌어요. 대시 파쇄가 전량이에요.'
                    : name + (target.polygon ? ' 조각이 떨어졌어요.' : ' 파편이 잘게 깨졌어요.');
    }
    function dropExpeditionReward(session, boss) {
        victoryAtMs = state.time;
        const recipe = pickaxes.at(-1).recipe;
        const claim = { id: session.id, until: state.time + shardLandingMs + shardClaimMs };
        for (let i = 0; i < keys.length - 1; i++) {
            const ore = keys[i];
            const angle = Math.PI / 4 + (i * Math.PI) / 2;
            const direction = { x: Math.cos(angle), y: Math.sin(angle) };
            chip(
                { id: ore, x: boss.x + direction.x * 29, y: boss.y + direction.y * 29 },
                bossRewardShape,
                direction,
                i,
                recipe[ore],
                false,
                claim,
            );
        }
        markMilestone('bossVictory', boss.x, boss.y, boss.id, actorKey(boss), { strength: 1.8 });
    }
    function tryUpgrade(session) {
        const next = pickaxes[session.level + 1];
        if (!next || session.breaking) return;
        const costs = Object.entries(next.recipe);
        if (!costs.every(([ore, amount]) => session.bag[ore] >= amount)) return;
        for (const [ore, amount] of costs) session.bag[ore] -= amount;
        session.level++;
        ranking = null;
        session.stats.upgrades++;
        markMilestone(
            'upgrade',
            session.player.x,
            session.player.y,
            next.ore,
            session.id + ':' + session.level,
            {
                playerId: session.id,
                level: session.level,
            },
        );
        session.message =
            next.name +
            ' 완성! 이제 ' +
            minerals[next.ore].name +
            '를 캘 수 있어요. 스윙과 대시도 빨라졌어요.';
    }
    function moveActor(actor, dx, dy, slide = true) {
        const boundary = actor.r ? actor.r * 1.08 + 8 : 24;
        const delta = {
            x: clamp(actor.x + dx, boundary, bounds.width - boundary) - actor.x,
            y: clamp(actor.y + dy, boundary, bounds.height - boundary) - actor.y,
        };
        const inside =
            actor.x >= boundary &&
            actor.x <= bounds.width - boundary &&
            actor.y >= boundary &&
            actor.y <= bounds.height - boundary;
        const hit = physics.move(actor, delta, slide);
        // Depenetration push-out bypasses the delta clamp above; keep an
        // actor that started inside the board from being squeezed out of it.
        if (inside) {
            actor.x = clamp(actor.x, boundary, bounds.width - boundary);
            actor.y = clamp(actor.y, boundary, bounds.height - boundary);
            physics.sync(actor);
        }
        if (hit) return hit;
        const bx = dx - delta.x,
            by = dy - delta.y;
        if (Math.hypot(bx, by) <= 0.001) return null;
        if (Math.abs(bx) > Math.abs(by))
            return { nx: -Math.sign(bx), ny: 0, x: actor.x, y: actor.y };
        return { nx: 0, ny: -Math.sign(by), x: actor.x, y: actor.y };
    }
    function walkPlayer(session, x, y, dt) {
        const player = session.player;
        if ((!x && !y) || state.time < player.ramRecoverUntil) {
            session.ramTravel = 0;
            return false;
        }
        const heading = unit(x, y);
        if (!session.ramHeading || dot(heading, session.ramHeading) < 0.75) session.ramTravel = 0;
        session.ramHeading = heading;
        const move = walkDelta(x, y, dt);
        const before = { x: player.x, y: player.y };
        const hit = moveActor(player, move.x, move.y);
        const speed = hit ? Math.max(0, -(move.x * hit.nx + move.y * hit.ny) / dt) : 0;
        const ready = hit?.actor?.primed && session.level >= minerals[hit.actor.id].tier;
        if (
            (ready && speed >= ramSpeed * 0.75) ||
            (hit?.actor && session.ramTravel >= ramRunUp && speed >= ramSpeed)
        )
            ram(session, hit, speed);
        else if (!hit)
            session.ramTravel = Math.min(ramRunUp, session.ramTravel + distance(before, player));
        else session.ramTravel = 0;
        if (!session.swing) aim(session, { x: player.x + x, y: player.y + y });
        return true;
    }
    function ram(session, hit, speed, dashing = false) {
        const { actor: other } = hit;
        const receiver = playerSessions.get(other);
        if ((!receiver && !other.polygon) || other.ram || finishers.has(other)) return;
        const { player } = session;
        const direction = { x: -hit.nx, y: -hit.ny };
        const ore = other.polygon ? other.id : (pickaxes[session.level].ore ?? 'stone');
        player.ramRecoverUntil = state.time + ramRecoilMs;
        player.impactOre = ore;
        session.ramTravel = 0;
        // A dash that connects bounces back less than a full-speed shove:
        // the player chose the impact, so keep them in the action.
        kick(player, { x: -direction.x, y: -direction.y }, dashing ? 150 : speed * 0.62, 0.65);
        if (receiver) {
            kick(other, direction, speed * 0.68, 0.85);
            mark('slam', hit.x, hit.y, ore, session.id + '>' + receiver.id, {
                direction,
                strength: 0.82,
                z: 9,
            });
            return;
        }
        mark('slam', hit.x, hit.y, ore, session.id + '>' + actorKey(other), {
            direction,
            strength: 1.1,
            z: 9,
        });
        const armed = other.primed && session.level >= minerals[ore].tier;
        // Dashing into an uncracked rock is a dull slam: the rock barely
        // budges and the miner staggers, so dash spam into solid rock
        // loses to waiting for the crack. Dodging into empty space and
        // dashing a cracked rock are untouched.
        const dullDash = dashing && !armed && session.level >= minerals[ore].tier;
        if (dullDash) {
            player.ramRecoverUntil = state.time + uncrackedDashStaggerMs;
            session.message = '금이 안 간 돌에 대시하면 둔탁하게 튕겨요. 금이 간 뒤 대시하세요.';
        }
        const rollSpeed = armed
            ? Math.max(speed, ramSpeed) * 1.7
            : speed * (dullDash ? 0.18 : 0.46);
        kick(
            other,
            direction,
            rollSpeed / Math.sqrt(impactMass(other)),
            1.1,
            armed ? 640 : impulseLimit,
        );
        if (!armed) return;
        const timing = dashing && state.time - (other.primed.primedAt ?? -Infinity) <= freshCrackMs;
        if (timing)
            session.dashReadyAt = Math.min(session.dashReadyAt, state.time + timingDashRefundMs);
        other.ram = {
            session,
            direction,
            dashing,
            timing,
            until: state.time + pickaxes[session.level].ramRollMs,
        };
        other.stage = 'recover';
        other.stageUntil = state.time + recoverMs;
    }
    function hurtPlayer(session, source, hit, speed, cause = 'charge') {
        const player = session.player;
        if (!player.hp || state.time - player.hurtAt < 650) return;
        if (state.time < session.invulnUntil) return;
        const ore = source.id;
        player.hurtAt = state.time;
        player.hp--;
        session.stats.hitsTaken++;
        const direction = { x: -hit.nx, y: -hit.ny };
        const strength = source.boss ? 1.28 : 1.05;
        player.impactOre = ore;
        kick(player, direction, 100 + speed * 0.68, strength);
        mark('hurt', hit.x, hit.y, ore, session.id + '<' + actorKey(source) + ':' + cause, {
            direction,
            strength,
            z: 10,
            playerId: session.id,
        });
        const recoil = { x: -direction.x, y: -direction.y };
        kick(source, recoil, (speed * 0.26) / impactMass(source), 0.38);
        if (!player.hp) {
            player.deadAt = state.time;
            player.respawnAt = state.time + playerRespawnMs;
            physics.remove(player);
            session.pendingDash = false;
            session.swing = null;
            session.breaking = null;
            session.target = null;
            session.moving = false;
            session.message = session.checkpoint
                ? '쓰러졌어요. 잠시 뒤 마지막 통로 근처에서 다시 시작해요.'
                : '쓰러졌어요. 잠시 뒤 다른 채굴터에서 다시 시작해요.';
        } else {
            session.message =
                cause === 'bossFall' || cause === 'goldBurst' || cause === 'corePulse'
                    ? '여파에 맞았어요. 바닥의 표시 밖으로 피하세요.'
                    : '돌진에 맞았어요. 예고 방향 옆으로 피해 보세요.';
        }
    }
    function revive(session) {
        const point = randomRespawn(session);
        if (!point) return false;
        const { player } = session;
        Object.assign(player, point, {
            hp: player.maxHp,
            deadAt: null,
            respawnAt: null,
            spawnRevision: player.spawnRevision + 1,
            hurtAt: state.time,
            ramRecoverUntil: 0,
            dashUntil: 0,
            hitstopAt: 0,
            hitstopUntil: 0,
            kickX: 0,
            kickY: 0,
            impact: null,
        });
        physics.add(player, playerRadius);
        session.message = '새 채굴터에서 다시 시작했어요.';
        return true;
    }
    function seekWithGuardian(rock, dt) {
        let nearest = null;
        let reach = guardianAwareness;
        const tier = minerals[rock.id].tier;
        for (const session of participants.values()) {
            const { player, level } = session;
            if (!player.hp || level < tier) continue;
            const range = distance(rock, player);
            if (range >= reach) continue;
            nearest = session;
            reach = range;
        }
        if (!nearest) return false;
        const aim = unit(nearest.player.x - rock.x, nearest.player.y - rock.y);
        rock.heading = Math.atan2(aim.y, aim.x);
        if (reach > guardianChargeReach) {
            moveActor(rock, aim.x * guardianApproachSpeed * dt, aim.y * guardianApproachSpeed * dt);
        } else {
            rock.stage = 'warn';
            const core = rock.boss && rock.bossPlates === 0;
            rock.stageUntil = state.time + (core ? warnMs * 0.75 : warnMs);
            const goldGuardian = rock.guardian && rock.lode === 'gold';
            rock.chargeDir = goldGuardian ? chargeHeading(rock, nearest.player) : aim;
            if (rock.boss) {
                if (!rock.coreCharges) {
                    if (core) rock.coreCharges = 2;
                    rock.evader = null;
                }
            }
            if (rock.boss || goldGuardian) rock.bait = { session: nearest, at: state.time };
            const name = rock.boss ? '대광맥' : minerals[rock.id].name + ' 수호석';
            nearest.message = name + ' 돌진! 예고 방향 옆으로 피하세요.';
            if (rock.boss && rock.bossPlates <= 3) {
                const { x, y } = nearest.player;
                queueCollapse(rock, x, y, 'bossFall', bossFallRadius, bossFallDelayMs);
                if (rock.bossPlates <= 1)
                    queueCollapse(
                        rock,
                        x + aim.y * 104,
                        y - aim.x * 104,
                        'bossFall',
                        bossFallRadius,
                        bossFallDelayMs,
                    );
            }
        }
        return true;
    }
    function warnCollapse(rock) {
        if (rock.lode !== 'gold') {
            queueCollapse(rock, rock.x, rock.y, 'collapse', collapseRadius, collapseDelayMs);
        } else if (rock.slot.vein === 'dawn' && rock.chargeDir) {
            const { x, y } = rock.chargeDir;
            for (const side of [-1, 1])
                queueCollapse(
                    rock,
                    rock.x + y * side * 72,
                    rock.y - x * side * 72,
                    'goldBurst',
                    bossFallRadius,
                    bossFallDelayMs,
                );
        } else {
            queueCollapse(rock, rock.x, rock.y, 'goldBurst', goldBurstRadius, bossFallDelayMs);
        }
    }
    function queueCollapse(source, x, y, kind, radius, durationMs, innerRadius = 0) {
        collapses.push({ x, y, source, at: state.time + durationMs, kind, radius, innerRadius });
        mark(kind + 'Warn', x, y, source.id, actorKey(source), {
            radius,
            durationMs,
            ...(innerRadius && { innerRadius }),
        });
    }
    function stepBossQuake(boss) {
        const quake = boss.quake;
        if (!quake || state.time < quake.nextAt) return;
        if (quake.beats === 0) {
            boss.quake = null;
            if (quake.opens === false) {
                boss.stageUntil = state.time;
                return;
            }
            boss.exposedUntilMs = state.time + bossCrashOpeningMs;
            boss.stageUntil = boss.exposedUntilMs;
            mark('bossOpen', boss.x, boss.y, boss.id, actorKey(boss), {
                durationMs: bossCrashOpeningMs,
            });
            return;
        }
        if (quake.core && quake.beats <= 2) {
            const innerWave = quake.beats === 1;
            queueCollapse(
                boss,
                boss.x,
                boss.y,
                'corePulse',
                innerWave ? 136 : 264,
                corePulseDelayMs,
                innerWave ? 0 : 108,
            );
        } else {
            const warnings = [];
            for (const { player } of participants.values()) {
                if (!player.hp || distance(player, boss) > guardianAwareness) continue;
                if (warnings.some((point) => distance(point, player) < bossFallRadius)) continue;
                warnings.push(player);
                queueCollapse(
                    boss,
                    player.x,
                    player.y,
                    'bossFall',
                    bossFallRadius,
                    bossFallDelayMs,
                );
            }
        }
        quake.beats--;
        quake.nextAt = state.time + (quake.core ? corePulseBeatMs : bossQuakeBeatMs);
    }
    function stepCollapses() {
        for (let i = collapses.length - 1; i >= 0; i--) {
            const collapse = collapses[i];
            if (collapse.at > state.time) continue;
            collapses.splice(i, 1);
            const { x, y, source, kind, radius, innerRadius } = collapse;
            mark(kind, x, y, source.id, actorKey(source), {
                radius,
                strength: 1.45,
                ...(innerRadius && { innerRadius }),
            });
            for (const session of participants.values()) {
                const player = session.player;
                const gap = distance(player, collapse);
                if (gap > radius || gap < innerRadius) continue;
                const inward = unit(x - player.x, y - player.y);
                hurtPlayer(
                    session,
                    source,
                    { x: player.x, y: player.y, nx: inward.x, ny: inward.y },
                    155,
                    kind,
                );
            }
        }
    }
    function stepMobs(stepSeconds) {
        for (const rock of state.rocks) {
            const dt = secondsAfterHitstop(state.time, stepSeconds, rock.hitstopUntil);
            if (!dt) continue;
            if (
                online &&
                rock.stage === 'roam' &&
                !liveChunks.has(rock.slot.chunk) &&
                !rock.kickX &&
                !rock.kickY
            )
                continue;
            advanceImpact(rock, dt);
            if (rock.ram && state.time >= rock.ram.until) finishRam(rock);
            if (rock.stage === 'warn') {
                if (state.time >= rock.stageUntil) {
                    rock.stage = 'charge';
                    rock.chargeLeft = rock.chargeDistance;
                }
            } else if (rock.stage === 'charge') {
                const core = rock.boss && rock.bossPlates === 0;
                const speed = core ? 410 : rock.slot.guaranteed === 0 ? 235 : 295;
                const movement = Math.min(rock.chargeLeft, speed * dt);
                const { x, y } = rock.chargeDir;
                const before = { x: rock.x, y: rock.y };
                const hit = moveActor(rock, x * movement, y * movement, false);
                const moved = distance(before, rock);
                rock.chargeLeft -= moved;
                const hitPlayer = hit ? playerSessions.get(hit.actor) : null;
                if (hitPlayer) {
                    hurtPlayer(hitPlayer, rock, hit, speed);
                } else if (hit) {
                    slam(
                        rock,
                        hit,
                        rock.chargeDir,
                        Math.max(0, -(x * hit.nx + y * hit.ny) * speed),
                    );
                    kick(rock, { x: hit.nx, y: hit.ny }, (speed * 0.24) / impactMass(rock), 0.5);
                }
                if (hit || moved + 0.005 < movement || rock.chargeLeft <= 0.005) {
                    if (rock.guardian) warnCollapse(rock);
                    if (rock.bait) {
                        const { session, at } = rock.bait;
                        if (
                            rock.boss &&
                            !hitPlayer &&
                            session.player.hp &&
                            session.player.hurtAt < at
                        )
                            rock.evader = session;
                        rock.bait = null;
                    }
                    rock.stage = 'recover';
                    rock.stageUntil = state.time + recoverMs;
                    if (core) {
                        if (--rock.coreCharges === 0)
                            rock.quake = {
                                nextAt: state.time + 280,
                                beats: rock.coreHp === 1 ? 3 : 2,
                                core: true,
                            };
                        continue;
                    }
                    if (rock.boss && !hitPlayer) {
                        const duration = hit?.actor?.polygon ? bossCrashOpeningMs : bossBreatherMs;
                        rock.exposedUntilMs = state.time + duration;
                        rock.stageUntil = Math.max(rock.stageUntil, rock.exposedUntilMs);
                        mark('bossOpen', rock.x, rock.y, rock.id, actorKey(rock), {
                            durationMs: duration,
                        });
                    }
                }
            } else if (rock.stage === 'recover') {
                if (rock.quake) {
                    stepBossQuake(rock);
                    continue;
                }
                if (state.time >= rock.stageUntil) {
                    rock.stage = 'roam';
                    rock.stageUntil = state.time;
                }
            } else {
                if ((rock.guardian || rock.boss) && seekWithGuardian(rock, dt)) continue;
                if (rock.slot.anchor) {
                    // Cluster members hold their slot (returning after a
                    // charge or shove) so chain geometry stays readable.
                    const home = distance(rock, rock.slot);
                    if (home > 12 && !rock.primed) {
                        const back = unit(rock.slot.x - rock.x, rock.slot.y - rock.y);
                        moveActor(rock, back.x * 34 * dt, back.y * 34 * dt);
                    }
                    continue;
                }
                if (state.time >= rock.stageUntil) {
                    const back = Math.atan2(rock.slot.y - rock.y, rock.slot.x - rock.x);
                    rock.heading = distance(rock, rock.slot) > 37 ? back : rng() * Math.PI * 2;
                    rock.stageUntil = state.time + 700 + rng() * 1100;
                }
                if (rock.boss || rock.slot.tutorial) continue;
                const speed = 27 * dt;
                moveActor(rock, Math.cos(rock.heading) * speed, Math.sin(rock.heading) * speed);
            }
        }
    }
    function advanceShard(shard, dt) {
        if (state.time >= shard.expiresAt) return false;
        const x = shard.x + shard.vx * dt;
        const y = shard.y + shard.vy * dt;
        shard.x = clamp(x, 16, bounds.width - 16);
        shard.y = clamp(y, 20, bounds.height - 18);
        if (x !== shard.x) shard.vx *= -0.43;
        if (y !== shard.y) shard.vy *= -0.43;
        if (shard.z || shard.vz) {
            shard.vz -= 860 * dt;
            shard.z += shard.vz * dt;
            if (shard.z <= 0) {
                shard.z = 0;
                shard.vz = shard.bounces++ === 0 ? -shard.vz * 0.33 : 0;
                shard.vx *= 0.67;
                shard.vy *= 0.67;
                shard.spin *= 0.6;
            }
        }
        shard.angle += shard.spin * dt;
        const friction = Math.exp(-(shard.z ? 0.65 : 4.3) * dt);
        shard.vx *= friction;
        shard.vy *= friction;
        shard.spin *= friction;
        if (!shard.collectible || state.time - shard.bornAt < shardLandingMs || shard.z > 18)
            return true;
        // Magnet: a landed shard within 120 px accelerates into the
        // nearest eligible miner, standing still included. The 900 ms
        // ownership claim still gates other players: their magnet only
        // applies after the claim expires.
        const claim = shardOwners.get(shard);
        let session = null;
        let best = shardMagnetReach;
        for (const candidate of participants.values()) {
            if (!candidate.player.hp) continue;
            const reach = distance(candidate.player, shard);
            if (reach > best) continue;
            if (
                claim?.until > state.time &&
                claim.id !== candidate.id &&
                participants.has(claim.id)
            )
                continue;
            if (session && reach === best) continue;
            session = candidate;
            best = reach;
        }
        if (!session) return true;
        if (best > shardCollectReach) {
            const pull = unit(session.player.x - shard.x, session.player.y - shard.y);
            shard.vx += pull.x * 1500 * dt;
            shard.vy += pull.y * 1500 * dt;
            const speed = Math.hypot(shard.vx, shard.vy);
            if (speed > 460) {
                shard.vx *= 460 / speed;
                shard.vy *= 460 / speed;
            }
            return true;
        }
        // Surplus sink: ore beyond the next recipe (or any ore at max
        // grade) converts to score instead of piling up dead inventory.
        const need = pickaxes[session.level + 1]?.recipe[shard.ore];
        const kept =
            need === undefined
                ? 0
                : Math.max(0, Math.min(shard.amount, need - session.bag[shard.ore]));
        session.bag[shard.ore] += kept;
        if (kept < shard.amount) session.stats.score += (shard.amount - kept) * 10;
        session.stats.pickups++;
        markMilestone('collect', shard.x, shard.y, shard.ore, actorKey(shard), {
            target: { x: session.player.x, y: session.player.y },
            amount: shard.amount,
            playerId: session.id,
        });
        return false;
    }
    function stepSwing(session) {
        const active = session.swing;
        if (active && state.time >= active.contactAt && !active.contacted) {
            active.contacted = true;
            const target = active.target;
            if (
                target &&
                !target.ram &&
                !finishers.has(target) &&
                // A rock primed by someone else mid-swing is dash food
                // now; only an emergency swing may still chip it.
                (!target.primed || active.emergency) &&
                state.rocks.includes(target)
            ) {
                const spot = targetSpot(session, target);
                if (spot && distance(session.player, spot) <= swingReach)
                    startStrike(session, {
                        ...miningAction(session, target, spot),
                        emergency: Boolean(active.emergency),
                    });
            }
        }
        if (active && state.time >= active.endsAt) session.swing = null;
        if (session.swing || state.time < session.nextSwingAt) return;
        if (state.time < session.player.dashUntil) return;
        let hit = autoTarget(session);
        let emergency = false;
        if (!hit && state.time < session.dashReadyAt) {
            // Emergency strike: while the dash recharges, a primed rock in
            // reach can still be chipped with the pickaxe for a partial
            // harvest (2). With the dash ready this never fires, so the
            // full-harvest ram stays the obvious play.
            const primed = primedTarget(session);
            if (
                primed &&
                distance(session.player, primed.spot) <= swingReach &&
                facingGate(session, primed.spot)
            ) {
                hit = primed;
                emergency = true;
            }
        }
        if (!hit) return;
        aim(session, hit.spot);
        session.swing = {
            at: state.time,
            contactAt: state.time + swingWindupMs,
            endsAt: state.time + swingTotalMs,
            target: hit.actor,
            contacted: false,
            emergency,
        };
        session.nextSwingAt = state.time + pickaxes[session.level].swingMs;
        mark(
            'swing',
            session.player.x,
            session.player.y,
            pickaxes[session.level].ore ?? 'stone',
            session.id,
        );
    }

    // Dash: the old attack edge. Direction is the held axis, or facing
    // when the stick is neutral (no aim-assist). Hitting a primed rock
    // rams it; hitting the exposed boss strikes the weak point.
    function tryDash(session) {
        const { player } = session;
        if (!player.hp || state.time < session.dashReadyAt) return;
        if (state.time < (player.hitstopUntil ?? 0)) {
            session.pendingDash = true;
            return;
        }
        const moving = Math.hypot(session.inputX, session.inputY) >= 0.2;
        const direction = moving
            ? unit(session.inputX, session.inputY)
            : unit(player.faceX, player.faceY);
        player.dashUntil = state.time + dashDurationMs;
        player.dashDirX = direction.x;
        player.dashDirY = direction.y;
        player.faceX = direction.x;
        player.faceY = direction.y;
        player.ramRecoverUntil = 0;
        session.dashReadyAt = state.time + pickaxes[session.level].dashCooldownMs;
        session.invulnUntil = state.time + dashInvulnMs;
        mark('dash', player.x, player.y, pickaxes[session.level].ore ?? 'stone', session.id, {
            direction,
            strength: 1,
            playerId: session.id,
        });
    }
    function dashPlayer(session, dt) {
        const { player } = session;
        const direction = { x: player.dashDirX, y: player.dashDirY };
        const hit = moveActor(player, direction.x * dashSpeed * dt, direction.y * dashSpeed * dt);
        if (!hit?.actor) return true;
        const other = hit.actor;
        player.dashUntil = state.time;
        if (other.boss && session.level >= minerals[other.id].tier) {
            if (state.time < other.exposedUntilMs && !session.swing) {
                session.swing = {
                    at: state.time,
                    contactAt: state.time,
                    endsAt: state.time + swingTotalMs,
                    target: other,
                    contacted: false,
                    emergency: false,
                };
                session.nextSwingAt = Math.max(
                    session.nextSwingAt,
                    state.time + pickaxes[session.level].swingMs,
                );
            }
            return true;
        }
        ram(session, hit, dashSpeed, true);
        return true;
    }

    function tick(inputs) {
        state.time = (++simulationTick * 1000) / tickRate;
        markOrdinals.clear();
        const dt = tickMs / 1000;
        refreshChunks();
        releaseFinishers();
        let relocated = false;
        for (const [id, session] of participants) {
            if (!session.player.hp) {
                if (state.time >= session.player.respawnAt)
                    relocated = revive(session) || relocated;
                continue;
            }
            const { x = 0, y = 0, dash = false } = inputs.get(id) ?? {};
            session.inputX = x;
            session.inputY = y;
            if (dash || session.pendingDash) {
                session.pendingDash = false;
                tryDash(session);
            }
            const moveSeconds = secondsAfterHitstop(state.time, dt, session.player.hitstopUntil);
            if (!moveSeconds) {
                session.moving = false;
                continue;
            }
            advanceImpact(session.player, moveSeconds);
            session.moving =
                state.time < session.player.dashUntil
                    ? dashPlayer(session, moveSeconds)
                    : walkPlayer(session, x, y, moveSeconds);
            if (session.moving) relocated = tryPassage(session) || relocated;
        }
        if (relocated) refreshChunks();
        stepMobs(dt);
        stepCollapses();
        if (impactFractures.length)
            impactFractures = impactFractures.filter(({ session, action, at }) => {
                if (state.time < at) return true;
                applyFracture(session, action);
                return false;
            });
        for (const session of participants.values()) {
            if (!session.player.hp) continue;
            if (
                session.breaking &&
                state.time - session.breaking.at + clockToleranceMs >= crackGrowthMs
            ) {
                applyFracture(session, session.breaking);
                session.breaking = null;
            }
            stepSwing(session);
        }
        state.shards = state.shards.filter((shard) => advanceShard(shard, dt));
        for (const session of participants.values()) tryUpgrade(session);
        for (let i = depleted.length - 1; i >= 0; i--) {
            const { slot, respawnAt } = depleted[i];
            if (
                state.time < respawnAt ||
                (online && !activeChunks.has(slot.chunk)) ||
                Array.from(participants.values()).some(
                    ({ player }) => distance(player, slot) < (slot.boss ? 82 : 65),
                ) ||
                state.rocks.some((rock) => distance(rock, slot) < rock.r + (slot.boss ? 62 : 49))
            )
                continue;
            spawn(slot);
            depleted.splice(i, 1);
        }
        for (const session of participants.values()) {
            if (state.time > session.comboUntil) session.stats.combo = 0;
            session.target = session.player.hp ? nearestTarget(session) : null;
        }
        state.marks = state.marks.filter(
            (m) =>
                state.time - m.at <
                (m.kind === 'corePulseWarn' || m.kind === 'bossAssist' || m.kind === 'goldChain'
                    ? m.durationMs
                    : 580),
        );
    }
    function visualSwing(swing) {
        if (!swing) return null;
        const { at, contactAt, endsAt, contacted, hitAt, holdUntil } = swing;
        return { at, contactAt, endsAt, contacted, hitAt, holdUntil, rockUid: swing.target?.uid };
    }
    function roundWire(value) {
        return Math.round(value * 100) / 100;
    }
    function wirePoints(points) {
        let rounded = wireGeometry.get(points);
        if (!rounded) {
            rounded = points.map(({ x, y }) => ({ x: roundWire(x), y: roundWire(y) }));
            wireGeometry.set(points, rounded);
        }
        return rounded;
    }
    function wireRock(rock) {
        const {
            uid,
            id,
            lode,
            guardian,
            vein,
            geometryRevision,
            x,
            y,
            r,
            polygon,
            seam,
            cracks,
            angle,
            boss,
            bossPlates,
            exposedUntilMs,
            impact,
            hitstopAt,
            hitstopUntil,
            stage,
            chargeDir,
            chargeDistance,
            heading,
        } = rock;
        return {
            uid,
            id,
            lode,
            guardian,
            vein,
            geometryRevision,
            x: roundWire(x),
            y: roundWire(y),
            r: roundWire(r),
            polygon: wirePoints(polygon),
            seam: wirePoints(seam),
            cracks,
            angle,
            boss,
            bossPlates,
            exposedUntilMs,
            impact,
            hitstopAt,
            hitstopUntil,
            stage,
            chargeDir,
            chargeDistance,
            heading,
            primed: Boolean(rock.primed),
            primedFresh: Boolean(
                rock.primed && state.time - (rock.primed.primedAt ?? -Infinity) <= freshCrackMs,
            ),
            tutorial: Boolean(rock.slot?.tutorial),
            lastHit: Number.isFinite(rock.lastHit) ? rock.lastHit : -100000,
        };
    }
    function wirePlayer(player) {
        return { ...player, hurtAt: Number.isFinite(player.hurtAt) ? player.hurtAt : -100000 };
    }
    function wireActor(actor) {
        if (actor.polygon)
            return {
                uid: actor.uid,
                id: actor.id,
                x: actor.x,
                y: actor.y,
                r: actor.r,
                primed: Boolean(actor.primed),
            };
        return { id: actor.id, x: actor.x, y: actor.y, radius: actor.radius };
    }
    function wireDash(session) {
        return {
            readyAt: session.dashReadyAt,
            until: session.player.dashUntil,
            cooldownMs: pickaxes[session.level].dashCooldownMs,
        };
    }
    function wireBreaking(breaking) {
        return breaking
            ? {
                  at: breaking.at,
                  target: wireActor(breaking.target),
                  plan: { paths: breaking.plan.paths },
              }
            : null;
    }
    function wireExpedition(player, level, bag, nearby) {
        let neededSupply;
        if (online && level === 3) {
            const recipe = pickaxes[level + 1].recipe;
            if (bag.gold >= recipe.gold) {
                const ore = Object.keys(goldSuppliesLocal).find((key) => bag[key] < recipe[key]);
                if (ore)
                    neededSupply = {
                        ...goldSuppliesLocal[ore],
                        label: minerals[ore].name + ' 보충',
                    };
            }
        }
        const route = expedition.objective(player, level, bag.gold, neededSupply);
        if (!route) return null;
        const boss = state.rocks.find((rock) => rock.boss && nearby(rock));
        if (!boss) return { ...route, boss: null, victoryAtMs };
        return {
            ...route,
            victoryAtMs,
            ...(route.kind === 'boss' && { x: boss.x, y: boss.y }),
            boss: {
                plates: boss.bossPlates,
                maxPlates: bossPlateCount,
                exposedUntilMs: boss.exposedUntilMs,
                quaking: Boolean(boss.quake),
                pulsing: Boolean(boss.quake?.core),
                coreHp: boss.coreHp,
                coreHits: bossCoreHits,
            },
        };
    }
    function snapshot(id) {
        const session = participants.get(id);
        if (!session) return null;
        ranking ??= Array.from(participants.values())
            .map(({ id, stats, level }) => ({ id, breaks: stats.kills, level }))
            .sort((a, b) => b.breaks - a.breaks || b.level - a.level)
            .slice(0, 4);
        const near = (object) =>
            Math.abs(object.x - session.player.x) <= 800 &&
            Math.abs(object.y - session.player.y) <= 700;
        const { level, target, breaking, bag, stats, message, player, swing } = session;
        const nearbyPeers = Array.from(participants.values()).filter(
            (other) => other !== session && near(other.player),
        );
        return {
            time: state.time,
            ranking,
            level,
            dash: wireDash(session),
            combo: { count: stats.combo, until: session.comboUntil },
            bag,
            message,
            bounds,
            center,
            expedition: wireExpedition(player, level, bag, near),
            player: wirePlayer(player),
            stats: { ...stats, slams },
            rocks: state.rocks.filter(near).map(wireRock),
            obstacles: state.obstacles.filter(near),
            shards: state.shards.filter(near),
            marks: state.marks.filter(near),
            target: target
                ? {
                      actor: wireActor(target.actor),
                      spot: target.spot,
                      primed: Boolean(target.primed),
                  }
                : null,
            breaking: wireBreaking(breaking),
            breakingOthers: nearbyPeers
                .filter((other) => other.breaking)
                .map((other) => wireBreaking(other.breaking)),
            swing: visualSwing(swing),
            others: nearbyPeers.map((other) => ({
                ...wirePlayer(other.player),
                id: other.id,
                level: other.level,
                swing: visualSwing(other.swing),
            })),
        };
    }

    // Checkpoint serialisation for the input relay: a late joiner or a
    // reconnecting replica restores this graph, then replays the sealed
    // journal tail. The whole closure graph is encoded with shared
    // references preserved (state-codec.js); caches that can be rebuilt
    // (wire geometry, ranking, player-session index, physics bodies) are
    // excluded and reconstructed on restore. The encoding is canonical,
    // so its JSON string also serves as the desync hash input.
    function checkpointGraph() {
        const liveShards = new Set(state.shards);
        return {
            v: 1,
            seed,
            simulationTick,
            nextId,
            rngState: rng.state,
            slams,
            victoryAtMs,
            neighborhood,
            state: {
                time: state.time,
                rocks: state.rocks,
                shards: state.shards,
                marks: state.marks,
            },
            participants,
            chunks,
            activeChunks,
            liveChunks,
            depleted,
            finishers,
            collapses,
            impactFractures,
            shardOwners: Array.from(shardOwners).filter(([shard]) => liveShards.has(shard)),
        };
    }
    function serialize() {
        // Note: rock polygons are stored in full even though a pristine
        // one could be rebuilt from its contour. Fracture actions, primed
        // cracks, and split plans share polygon/point identity with the
        // rock, and the simulation compares some of those by reference;
        // stripping and rebuilding broke that web in testing.
        return encodeStateGraph(checkpointGraph());
    }
    function stateHash() {
        const text = JSON.stringify(serialize());
        // FNV-1a over UTF-16 code units; identical on every JS engine,
        // unlike the simulation's transcendental functions.
        let hash = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193);
        }
        return (hash >>> 0).toString(16).padStart(8, '0');
    }
    // Partial snapshots for the rollback ring. Encoding the whole
    // explored world every predicted tick costs tens of milliseconds and
    // ~11 MiB of heap per graph once a channel has explored hundreds of
    // chunks, yet almost all of that state is inactive: rocks in chunks
    // outside every participant's active neighbourhood have no physics
    // body, never step, and cannot be reached by any interaction (every
    // mutation path — movement, strikes, slams, fractures, respawns —
    // requires an active chunk). So a partial snapshot encodes only the
    // dynamic part (participants, shards, marks, pending events, and
    // hot chunks: active chunks plus any inactive chunk still referenced
    // by dynamic state) and shares cold chunk arrays by reference.
    // Shared arrays are immutable in practice: captureSnapshot promotes
    // referenced chunks to hot, and refreshChunks copy-on-writes a
    // shared array before activation lets it mutate again. Restoring
    // splices the pristine cold arrays back in; encodeSnapshot rebuilds
    // the full canonical checkpoint graph for checkpoint donation, byte
    // for byte what serialize() would have produced at capture time.
    function captureSnapshot() {
        const referenced = new Set();
        for (const rock of finishers.keys()) referenced.add(rock);
        for (const { action } of impactFractures)
            if (action.target?.polygon) referenced.add(action.target);
        for (const { source } of collapses) referenced.add(source);
        for (const session of participants.values())
            for (const actor of [
                session.target?.actor,
                session.breaking?.target,
                session.swing?.target,
            ])
                if (actor?.polygon) referenced.add(actor);
        const hotChunks = new Map();
        const coldChunks = new Map();
        for (const [key, rocks] of chunks) {
            // A rock holding a session reference (ram/bait/evader) also
            // promotes its chunk: the session is dynamic, so sharing the
            // rock would freeze a stale session identity into the ring.
            const hot =
                activeChunks.has(key) ||
                rocks.some((rock) => referenced.has(rock) || rock.ram || rock.bait || rock.evader);
            if (hot) hotChunks.set(key, rocks);
            else {
                coldChunks.set(key, rocks);
                sharedChunkArrays.add(rocks);
            }
        }
        const graph = checkpointGraph();
        graph.chunks = hotChunks;
        return {
            tick: simulationTick,
            dynamic: encodeStateGraph(graph),
            coldChunks,
            chunkOrder: Array.from(chunks.keys()),
            counts: {
                hotChunks: hotChunks.size,
                coldChunks: coldChunks.size,
                participants: participants.size,
                activeRocks: state.rocks.length,
                shards: state.shards.length,
                marks: state.marks.length,
            },
        };
    }
    function decodeSnapshot(partial) {
        const graph = decodeStateGraph(partial.dynamic);
        if (!graph || graph.v !== 1 || graph.seed !== seed)
            throw new Error('Invalid mine checkpoint');
        const hotChunks = graph.chunks;
        const allChunks = new Map();
        for (const key of partial.chunkOrder)
            allChunks.set(key, hotChunks.get(key) ?? partial.coldChunks.get(key));
        graph.chunks = allChunks;
        return graph;
    }
    function restoreSnapshot(partial) {
        applyCheckpoint(decodeSnapshot(partial));
        for (const rocks of partial.coldChunks.values()) sharedChunkArrays.add(rocks);
    }
    // Full canonical checkpoint encoding of a partial snapshot, for the
    // donor path (exportConfirmed). Cold arrays are only read.
    function encodeSnapshot(partial) {
        return encodeStateGraph(decodeSnapshot(partial));
    }
    function restore(encoded) {
        applyCheckpoint(decodeStateGraph(encoded));
    }
    function applyCheckpoint(graph) {
        if (!graph || graph.v !== 1 || graph.seed !== seed)
            throw new Error('Invalid mine checkpoint');
        for (const rock of state.rocks) physics.remove(rock);
        for (const session of participants.values())
            if (session.player.hp > 0) physics.remove(session.player);
        simulationTick = graph.simulationTick;
        nextId = graph.nextId;
        rng.state = graph.rngState;
        slams = graph.slams;
        victoryAtMs = graph.victoryAtMs;
        neighborhood = graph.neighborhood;
        state.time = graph.state.time;
        state.rocks = graph.state.rocks;
        state.shards = graph.state.shards;
        state.marks = graph.state.marks;
        participants.clear();
        for (const [id, session] of graph.participants) participants.set(id, session);
        chunks.clear();
        for (const [key, rocks] of graph.chunks) chunks.set(key, rocks);
        activeChunks.clear();
        for (const key of graph.activeChunks) activeChunks.add(key);
        liveChunks.clear();
        for (const key of graph.liveChunks) liveChunks.add(key);
        depleted.length = 0;
        depleted.push(...graph.depleted);
        finishers.clear();
        for (const [rock, finisher] of graph.finishers) finishers.set(rock, finisher);
        collapses.length = 0;
        collapses.push(...graph.collapses);
        impactFractures = graph.impactFractures;
        shardOwners.clear();
        for (const [shard, session] of graph.shardOwners) shardOwners.set(shard, session);
        playerSessions.clear();
        for (const session of participants.values()) playerSessions.set(session.player, session);
        ranking = null;
        for (const rock of state.rocks) physics.add(rock, rock.r * 1.1);
        for (const session of participants.values())
            if (session.player.hp > 0) physics.add(session.player, playerRadius);
    }

    if (online)
        return {
            join,
            leave,
            tick,
            snapshot,
            serialize,
            restore,
            captureSnapshot,
            restoreSnapshot,
            encodeSnapshot,
            stateHash,
            dispose: physics.dispose,
        };

    const soloId = 'solo';
    join(soloId);
    const solo = participants.get(soloId);
    for (const key of ['player', 'level', 'target', 'breaking', 'swing', 'bag', 'message']) {
        Object.defineProperty(state, key, {
            enumerable: true,
            get: () => solo[key],
            set: (value) => {
                solo[key] = value;
            },
        });
    }
    Object.defineProperty(solo.stats, 'slams', { enumerable: true, get: () => slams });
    Object.defineProperty(state, 'expedition', {
        enumerable: true,
        get: () => wireExpedition(solo.player, solo.level, solo.bag, () => true),
    });
    Object.defineProperty(state, 'dash', {
        enumerable: true,
        get: () => wireDash(solo),
    });
    Object.defineProperty(state, 'combo', {
        enumerable: true,
        get: () => ({ count: solo.stats.combo, until: solo.comboUntil }),
    });
    state.stats = solo.stats;
    const inputs = new Map();
    return {
        state,
        snapshot: () => snapshot(soloId),
        step(input) {
            inputs.set(soloId, input);
            tick(inputs);
        },
        dash() {
            solo.pendingDash = true;
        },
        cancelDash() {
            solo.pendingDash = false;
        },
        dispose: physics.dispose,
    };
}
