import {
    createExpedition,
    expeditionGoldSector,
    goldLodeLocal,
    goldSuppliesLocal,
    upperGoldSector,
    upperGoldLocal,
} from './expedition.js';

const regions = [
    [81, 17, 2, 0, 0],
    [35, 36, 23, 6, 0],
    [5, 12, 34, 32, 17],
];

export const worldSector = { width: 760, height: 600 };
export const onlineSize = {
    width: worldSector.width * 100,
    height: worldSector.height * 100,
};
export const worldCenter = { x: onlineSize.width / 2, y: onlineSize.height / 2 };
const passageClearings = createExpedition(worldSector, worldCenter, true).passages.flatMap(
    (passage) => [passage, passage.exit],
);
export const onlineStarter = { x: worldCenter.x + 221, y: worldSector.height * 2 + 477 };
const starterNeighbor = { x: 45, y: 476, region: 0, guaranteed: 0, tutorial: true, anchor: true };
export const copperRavineCenter = { x: 449, y: 177 };
export const ironRidgeCenter = { x: 455, y: 450 };
export const onlineCopperRavineCenter = {
    x: worldCenter.x + copperRavineCenter.x,
    y: worldSector.height * 2 + copperRavineCenter.y,
};
export const onlineIronRidgeCenter = {
    x: worldCenter.x + ironRidgeCenter.x,
    y: worldSector.height * 3 + ironRidgeCenter.y,
};
const copperLode = [{ x: 345, y: 175 }, copperRavineCenter, { x: 553, y: 186 }].map((point) => ({
    ...point,
    region: 0,
    guaranteed: 1,
    lode: 'copper',
}));
const lodeClearance = 98;
const starterClearance = 126;
const copperRegion = [
    ...copperLode,
    { x: 545, y: 293, region: 0, guaranteed: 1, lode: 'copper', guardian: true },
];
const ironDeposit = [{ x: 345, y: 450 }, ironRidgeCenter, { x: 565, y: 449 }].map((point) => ({
    ...point,
    region: 1,
    guaranteed: 2,
    lode: 'iron',
}));
const ironLode = [
    ...ironDeposit,
    { x: 591, y: 335, region: 1, guaranteed: 2, lode: 'iron', guardian: true },
];
const goldLode = [
    { ...goldLodeLocal, guaranteed: 3, yield: 11 },
    { x: 424, y: 448, guaranteed: 3, yield: 11 },
    { x: 546, y: 322, guaranteed: 3, guardian: true, yield: 20 },
    { ...goldSuppliesLocal.stone, guaranteed: 0 },
    { ...goldSuppliesLocal.copper, guaranteed: 1 },
    { ...goldSuppliesLocal.iron, guaranteed: 2 },
].map((slot) => ({ ...slot, region: 1, lode: 'gold' }));
const upperGoldLode = [
    { ...upperGoldLocal, guaranteed: 3, yield: 11 },
    { x: 293, y: 190, guaranteed: 3, yield: 11 },
    { x: 229, y: 285, guaranteed: 3, guardian: true, yield: 20 },
].map((slot) => ({ ...slot, region: 1, lode: 'gold', vein: 'dawn' }));
// Return-path reward (expansion ladder): the rest camp the return passage
// drops you at is ringed by a guaranteed diamond cluster, so coming back
// with the gold pickaxe immediately re-reads the camp as a harvest field
// instead of an empty finish line. Placement only; no new state.
const returnCluster = [
    { x: 228, y: 492, guaranteed: 4, yield: 11 },
    { x: 318, y: 548, guaranteed: 4, yield: 11 },
    { x: 168, y: 402, guaranteed: 4, yield: 11 },
].map((slot) => ({ ...slot, region: 2, lode: 'return', vein: 'return' }));
const bossLocal = [
    { x: -138, y: 30 },
    { x: -19, y: 154 },
    { x: 154, y: 155 },
].map((slot) => ({ ...slot, region: 2, guaranteed: 3, lode: 'arena', anchor: true }));
const nearLode = (group, x, y) =>
    group.some((slot) => Math.hypot(slot.x - x, slot.y - y) < lodeClearance);

const anchors = [
    [128, 120],
    [362, 97],
    [595, 136],
    [227, 276],
    [574, 313],
    [155, 476],
    [420, 461],
    [643, 490],
];

function clusterCentres(sectorSeed, starterSector) {
    const rotation = sectorSeed % anchors.length;
    const otherAnchors = [0, 1, 2, 3, 4, 6, 7];
    return starterSector
        ? [
              5,
              otherAnchors[rotation % otherAnchors.length],
              otherAnchors[(rotation + 3) % otherAnchors.length],
          ]
        : [rotation, (rotation + 3) % anchors.length, (rotation + 5) % anchors.length];
}

function clusterMemberSlot({ x, y, tutorial, random }) {
    if (Math.hypot(x - worldCenter.x, y - worldCenter.y) < 160) return null;
    if (passageClearings.some((point) => Math.hypot(x - point.x, y - point.y) < lodeClearance))
        return null;
    const depth = Math.max(
        Math.abs(x - worldCenter.x) / worldCenter.x,
        Math.abs(y - worldCenter.y) / worldCenter.y,
    );
    return {
        x,
        y,
        region: depth > 0.55 ? 0 : depth > 0.22 ? 1 : 2,
        seed: Math.floor(random() * 2 ** 32),
        guaranteed: tutorial ? 0 : undefined,
        tutorial,
        anchor: true,
    };
}

function addCluster(slots, { anchorIndex, clusterIndex, starterSector, originX, originY, random }) {
    const [ax, ay] = anchors[anchorIndex];
    const tutorial = starterSector && clusterIndex === 0;
    const size = [3, 3, 2][clusterIndex];
    const phase = random() * Math.PI * 2;
    const centreX = ax + (tutorial ? 0 : (random() - 0.5) * 40);
    const centreY = ay + (tutorial ? 0 : (random() - 0.5) * 40);
    // The tutorial cluster is hand-placed west of the starter point
    // (with starterNeighbor below it forms a 102-119 px triangle), so
    // a new miner spawns facing a chainable cluster, not inside one.
    const tutorialSpots = [
        [155, 476],
        [104, 368],
    ];
    for (let member = 0; member < (tutorial ? tutorialSpots.length : size); member++) {
        // Triangle (side ~125) for three, a pair 124 apart for two:
        // surface gaps stay 20-60 px even for large high-tier rocks,
        // so a miner can always slip between cluster members.
        const angle = phase + (member * Math.PI * 2) / size;
        const radius = size === 2 ? 62 : 72;
        const localX = Math.max(
            64,
            Math.min(worldSector.width - 64, centreX + Math.cos(angle) * radius),
        );
        const localY = Math.max(
            64,
            Math.min(worldSector.height - 64, centreY + Math.sin(angle) * radius),
        );
        const slot = clusterMemberSlot({
            x: originX + (tutorial ? tutorialSpots[member][0] : localX),
            y: originY + (tutorial ? tutorialSpots[member][1] : localY),
            tutorial,
            random,
        });
        if (slot) slots.push(slot);
    }
}

function lodeForSector(sx, sy) {
    if (sx === 50 && sy === 2) return copperRegion;
    if (sx === 50 && sy === 3) return ironLode;
    if (sx === expeditionGoldSector.x && sy === expeditionGoldSector.y) return goldLode;
    if (sx === upperGoldSector.x && sy === upperGoldSector.y)
        return [...upperGoldLode, ...returnCluster];
    if (sx === 50 && sy === 50) return bossLocal;
    return null;
}

function addLode(slots, lode, originX, originY, random) {
    for (let i = slots.length - 1; i >= 0; i--)
        if (nearLode(lode, slots[i].x - originX, slots[i].y - originY)) slots.splice(i, 1);
    for (const slot of lode)
        slots.push({
            ...slot,
            x: originX + slot.x,
            y: originY + slot.y,
            seed: Math.floor(random() * 2 ** 32),
        });
}

function addStarterNeighbor(slots, originX, originY, sectorSeed) {
    for (let i = slots.length - 1; i >= 0; i--) {
        const slot = slots[i];
        if (
            !slot.tutorial &&
            Math.hypot(slot.x - onlineStarter.x, slot.y - onlineStarter.y) < starterClearance
        )
            slots.splice(i, 1);
    }
    slots.push({
        ...starterNeighbor,
        x: originX + starterNeighbor.x,
        y: originY + starterNeighbor.y,
        seed: sectorSeed,
    });
}

export function sectorSlots(seed, sx, sy) {
    const sectorSeed = (seed ^ Math.imul(sx + 1, 0x9e3779b1) ^ Math.imul(sy + 1, 0x85ebca6b)) >>> 0;
    const random = oreRng(sectorSeed);
    const originX = sx * worldSector.width;
    const originY = sy * worldSector.height;
    const slots = [];
    // Rocks spawn in clusters of 2-3 (3 clusters, ~8 rocks per sector,
    // the same total as the old anchor scatter) with 100-135 px centre
    // spacing: a rammed rock rolling 110-140 px reaches its neighbour,
    // so the chain break the game is about can actually happen. Members
    // are anchored to their slot so the cluster geometry survives.
    const starterSector = sx === 50 && sy === 2;
    clusterCentres(sectorSeed, starterSector).forEach((anchorIndex, clusterIndex) =>
        addCluster(slots, { anchorIndex, clusterIndex, starterSector, originX, originY, random }),
    );
    const lode = lodeForSector(sx, sy);
    if (lode) addLode(slots, lode, originX, originY, random);
    if (starterSector) addStarterNeighbor(slots, originX, originY, sectorSeed);
    if (sx === 50 && sy === 50)
        slots.push({ ...worldCenter, region: 2, seed: sectorSeed, guaranteed: 4, boss: true });
    return slots;
}

// Practice board clusters mirror the online sector layout: groups of
// 2-3 rocks 90-135 px apart (centre to centre), anchored in place.
const practiceSlots = [
    { x: 155, y: 476, region: 0, guaranteed: 0, tutorial: true, anchor: true },
    starterNeighbor,
    { x: 104, y: 368, region: 0, guaranteed: 0, tutorial: true, anchor: true },
    { x: 91, y: 177, region: 0, anchor: true },
    { x: 196, y: 140, region: 0, anchor: true },
    { x: 120, y: 282, region: 0, anchor: true },
    { x: 282, y: 72, region: 0, anchor: true },
    { x: 392, y: 65, region: 0, guaranteed: 1, anchor: true },
    { x: 502, y: 66, region: 0, anchor: true },
    { x: 600, y: 88, region: 0, anchor: true },
    { x: 671, y: 179, region: 0, anchor: true },
    { x: 690, y: 285, region: 0, anchor: true },
    { x: 700, y: 405, region: 0, anchor: true },
    { x: 677, y: 509, region: 0, anchor: true },
    { x: 289, y: 534, region: 0, anchor: true },
    { x: 392, y: 545, region: 0, anchor: true },
    { x: 213, y: 242, region: 1, anchor: true },
    { x: 300, y: 300, region: 1, anchor: true },
    { x: 260, y: 395, region: 1, anchor: true },
    { x: 419, y: 337, region: 2, guaranteed: 4, boss: true },
];
export const oreSlots = [
    ...practiceSlots.filter(
        (slot) =>
            slot.boss ||
            (!nearLode(copperRegion, slot.x, slot.y) && !nearLode(ironLode, slot.x, slot.y)),
    ),
    ...copperRegion,
    ...ironLode,
];

export function oreRng(seed) {
    let value = seed >>> 0;
    const random = () => {
        value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
        return value / 4294967296;
    };
    // Checkpoint restore needs the exact stream position; the sequence
    // itself is unchanged.
    Object.defineProperty(random, 'state', {
        get: () => value,
        set: (next) => {
            value = next >>> 0;
        },
    });
    return random;
}

export function oreTier(slot, random) {
    if (slot.guaranteed !== undefined) return slot.guaranteed;
    let roll = random() * 100;
    return regions[slot.region].findIndex((weight) => (roll -= weight) < 0);
}
