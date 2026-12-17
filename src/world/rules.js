import { onlineSize, worldSector } from './spawn.js';

export const board = worldSector;
export const onlineBoard = onlineSize;
export const tickRate = 30;
export const tickMs = 1000 / tickRate;
export const crackGrowthMs = 100;
// Shell colours carry the ore tint on the rock body itself, so the tier
// reads at a glance instead of every rock looking grey.
const oreTypes = [
    ['stone', '돌', '#a8aaa2', '#e8e9dc', '#545954', '#97988d'],
    ['copper', '구리', '#ce8742', '#ffcf76', '#784535', '#b07a4e'],
    ['iron', '철', '#8ca3bc', '#d2e5f5', '#455b72', '#6f87a3'],
    ['gold', '금', '#eab644', '#fff2a5', '#845e30', '#c19a4b'],
    ['diamond', '다이아', '#46cbb7', '#c5fff4', '#2b766c', '#4fae9d'],
];
export const minerals = Object.fromEntries(
    oreTypes.map(([id, name, color, light, dark, shell], tier) => [
        id,
        { name, color, light, dark, shell, tier },
    ]),
);
// Every grade is felt, not just a new colour: swings quicken, the dash
// recharges sooner, and a rammed rock rolls farther into its neighbours.
const pickaxeStats = [
    { swingMs: 380, dashCooldownMs: 850, ramRollMs: 450 },
    { swingMs: 356, dashCooldownMs: 800, ramRollMs: 475 },
    { swingMs: 332, dashCooldownMs: 750, ramRollMs: 500 },
    { swingMs: 308, dashCooldownMs: 700, ramRollMs: 525 },
    { swingMs: 284, dashCooldownMs: 650, ramRollMs: 550 },
    { swingMs: 260, dashCooldownMs: 600, ramRollMs: 575 },
];
export const pickaxes = [
    { name: '나무 곡괭이', color: '#b9875f', ...pickaxeStats[0] },
    ...oreTypes.map(([id, name, color], tier) => ({
        name: name + ' 곡괭이',
        color,
        ore: id,
        ...pickaxeStats[tier + 1],
        recipe: Object.fromEntries(
            oreTypes.slice(0, tier + 1).map(([ore], index) => [ore, index === tier ? 50 : 15]),
        ),
    })),
];
