// G2 bot-band measurement (QLT-004). Not a merge gate (QLT-002): run it
// as a separate milestone command and record the result under
// docs/quality/. Deterministic world, 30 TPS, 180 s, seeds 1000+37*i.
//
//   node scripts/quality-bots.mjs [--seeds 20] [--out <dir>]
//
// Bots (all share the same navigation floor: if a bot makes <10 px of
// progress in 1.5 s it sidesteps for 0.73 s; stuck events are counted
// and reported instead of silently dropping seeds):
//   random          random heading changes, rare random dash
//   reasonable      nearest mineable rock, dash a cracked rock in reach
//   lookahead       reasonable plus chain/recipe target pricing and
//                   priming the next rock while the dash cools down
//                   (instead of walk-ramming the cracked one)
//   degenerate-move nearest rock, never dash
//   degenerate-dash nearest rock, dash whenever ready
import { mkdirSync, writeFileSync } from 'node:fs';
import { createMineWorld, minerals, pickaxes } from '../src/world/world.js';

const args = process.argv.slice(2);
const seedCount = Number(args[args.indexOf('--seeds') + 1]) || 20;
const outDir = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
const TICKS = 30 * 180;
const SEEDS = Array.from({ length: seedCount }, (_, i) => 1000 + i * 37);
const KINDS = ['random', 'reasonable', 'lookahead', 'degenerate-move', 'degenerate-dash'];

function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
};
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

function runBot(kind, seed) {
    const world = createMineWorld(seed);
    const { state } = world;
    const rand = rng(seed * 7919 + kind.length);
    let dir = { x: 1, y: 0 };
    let dirUntil = 0;
    let targetUid = null;
    let cachedTarget = null;
    let lastDecisionAt = 0;
    const decisionGaps = [];
    let firstReward = null;
    const novelty = [];
    let lastUpgrades = 0;
    let lastHits = 0;
    let lastKills = 0;
    let hitAt = null;
    const recoveries = [];
    let anchor = null;
    let anchorTick = 0;
    let sidestepUntil = 0;
    let sidestepDir = 1;
    let stuckEvents = 0;

    const mineable = () =>
        state.rocks.filter((r) => !r.boss && state.level >= minerals[r.id].tier && !r.ram);
    const recipeNeed = (ore) => {
        const need = pickaxes[state.level + 1]?.recipe[ore];
        return need !== undefined && state.bag[ore] < need;
    };

    function pickTarget() {
        const rocks = mineable();
        if (!rocks.length) return null;
        const p = state.player;
        let best = null;
        for (const r of rocks) {
            const d = dist(p, r);
            let score = r.primed && d < 230 ? d - 160 : d;
            if (kind === 'lookahead') {
                let chain = 0;
                for (const o of rocks) if (o !== r && dist(r, o) < 165) chain++;
                score -= Math.min(chain, 3) * 12 + (recipeNeed(r.id) ? 18 : 0);
            }
            if (kind === 'degenerate-move' || kind === 'degenerate-dash') score = d;
            if (!best || score < best.score) best = { rock: r, score };
        }
        return best.rock;
    }

    for (let tick = 0; tick < TICKS; tick++) {
        const t = state.time / 1000;
        const p = state.player;
        let input = { x: 0, y: 0, dash: false };
        if (p.hp > 0) {
            if (kind === 'random') {
                if (tick >= dirUntil) {
                    const a = rand() * Math.PI * 2;
                    dir = { x: Math.cos(a), y: Math.sin(a) };
                    dirUntil = tick + 18 + Math.floor(rand() * 36);
                }
                input = { x: dir.x, y: dir.y, dash: rand() < 0.012 };
            } else {
                if (
                    !cachedTarget ||
                    tick % 3 === 0 ||
                    !state.rocks.includes(cachedTarget) ||
                    cachedTarget.ram
                )
                    cachedTarget = pickTarget();
                const target = cachedTarget;
                if (target) {
                    if (target.uid !== targetUid) {
                        if (targetUid !== null) decisionGaps.push(t - lastDecisionAt);
                        targetUid = target.uid;
                        lastDecisionAt = t;
                    }
                    const d = dist(p, target);
                    const len = Math.hypot(target.x - p.x, target.y - p.y) || 1;
                    input.x = (target.x - p.x) / len;
                    input.y = (target.y - p.y) / len;
                    const dashReady = state.time >= state.dash.readyAt;
                    if (kind === 'degenerate-dash') input.dash = dashReady;
                    else if (kind === 'reasonable' || kind === 'lookahead')
                        input.dash = Boolean(dashReady && target.primed && d < 190);
                    // Lookahead setup: while the dash cools down, prime
                    // the next rock instead of wasting the crack on a
                    // walk-push break.
                    if (
                        kind === 'lookahead' &&
                        target.primed &&
                        !dashReady &&
                        state.dash.readyAt - state.time > 160
                    ) {
                        const setup = mineable()
                            .filter((r) => !r.primed && r !== target)
                            .sort((a, b) => dist(p, a) - dist(p, b))[0];
                        if (setup && dist(p, setup) < 240) {
                            const sl = Math.hypot(setup.x - p.x, setup.y - p.y) || 1;
                            input.x = (setup.x - p.x) / sl;
                            input.y = (setup.y - p.y) / sl;
                        } else if (d < 95) {
                            input.x *= -0.4;
                            input.y *= -0.4;
                        }
                    }
                    if (input.dash) {
                        decisionGaps.push(t - lastDecisionAt);
                        lastDecisionAt = t;
                    }
                }
            }
            if (!anchor || tick - anchorTick >= 45) {
                if (
                    anchor &&
                    Math.hypot(p.x - anchor.x, p.y - anchor.y) < 10 &&
                    (input.x || input.y)
                ) {
                    sidestepUntil = tick + 22;
                    sidestepDir = -sidestepDir;
                    stuckEvents++;
                }
                anchor = { x: p.x, y: p.y };
                anchorTick = tick;
            }
            if (tick < sidestepUntil && kind !== 'random')
                input = { x: -input.y * sidestepDir, y: input.x * sidestepDir, dash: input.dash };
        }
        world.step(input);
        const s = state.stats;
        if (firstReward === null && s.pickups > 0) firstReward = state.time / 1000;
        if (s.upgrades > lastUpgrades) {
            lastUpgrades = s.upgrades;
            novelty.push({ t: state.time / 1000, what: 'upgrade' + s.upgrades });
        }
        if (s.hitsTaken > lastHits) {
            lastHits = s.hitsTaken;
            hitAt = state.time / 1000;
        }
        if (hitAt !== null && s.kills > lastKills) {
            recoveries.push(state.time / 1000 - hitAt);
            hitAt = null;
        }
        lastKills = s.kills;
    }
    const s = state.stats;
    world.dispose();
    return {
        seed,
        kind,
        score: s.score,
        kills: s.kills,
        pickups: s.pickups,
        upgrades: s.upgrades,
        level: state.level,
        hitsTaken: s.hitsTaken,
        bestCombo: s.bestCombo,
        timingBreaks: s.timingBreaks ?? 0,
        firstReward,
        decisionMedian: median(decisionGaps),
        decisions: decisionGaps.length,
        novelty,
        recoveries,
        stuckEvents,
    };
}

const results = {};
for (const kind of KINDS) {
    results[kind] = SEEDS.map((seed) => runBot(kind, seed));
    const r = results[kind];
    console.log(
        kind.padEnd(16),
        'mean',
        Math.round(mean(r.map((x) => x.score))),
        'median',
        median(r.map((x) => x.score)),
        'min',
        Math.min(...r.map((x) => x.score)),
        'kills',
        mean(r.map((x) => x.kills)).toFixed(1),
        'pickups',
        Math.round(mean(r.map((x) => x.pickups))),
        'upg',
        mean(r.map((x) => x.upgrades)).toFixed(2),
        'hits',
        mean(r.map((x) => x.hitsTaken)).toFixed(1),
        'timing',
        mean(r.map((x) => x.timingBreaks)).toFixed(1),
        'stuck',
        r.reduce((a, x) => a + x.stuckEvents, 0),
    );
}
const scoreMean = (kind) => mean(results[kind].map((r) => r.score));
const measurements = {
    metrics: {
        time_to_first_reward_sec: median(results.reasonable.map((r) => r.firstReward)),
        meaningful_decision_interval_sec: median(results.reasonable.map((r) => r.decisionMedian)),
        novelty_interval_sec: {
            early: median(
                results.reasonable.map((r) => r.novelty[0]?.t).filter((v) => v !== undefined),
            ),
        },
        recovery_time_sec: median(results.reasonable.flatMap((r) => r.recoveries)),
        degenerate_strategy_win_rate_ratio:
            Math.max(scoreMean('degenerate-move'), scoreMean('degenerate-dash')) /
            scoreMean('reasonable'),
        skill_gap: {
            random: Math.round(scoreMean('random')),
            reasonable: Math.round(scoreMean('reasonable')),
            lookahead: Math.round(scoreMean('lookahead')),
        },
    },
};
console.log(JSON.stringify(measurements, null, 1));
if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(outDir + '/bot-results.json', JSON.stringify(results, null, 1));
    writeFileSync(outDir + '/measurements.json', JSON.stringify(measurements, null, 1));
    console.log('wrote', outDir);
}
