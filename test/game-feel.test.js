import assert from 'node:assert/strict';
import test from 'node:test';
import { createMineWorld } from '../src/world/world.js';
import { sectorSlots } from '../src/world/spawn.js';
import { createMinePhysics } from '../src/world/physics.js';
import { decodeStateGraph, encodeStateGraph } from '../src/world/state-codec.js';

function tutorialRock(world) {
    return world.state.rocks.find((rock) => rock.slot?.tutorial && rock.x > 100);
}

function step(world, ticks, input = { x: 0, y: 0 }) {
    for (let tick = 0; tick < ticks; tick++) world.step(input);
}

test('자동 채굴: 정지 상태에서도 사거리 안 돌에 금이 가고, 반대 방향 이동이면 멈춘다', () => {
    const world = createMineWorld(17);
    const rock = tutorialRock(world);
    step(world, 30);
    assert.ok(rock.primed || world.state.stats.cuts > 0, '버튼 없이 금이 가야 한다');
    world.dispose();

    const away = createMineWorld(17);
    const awayRock = tutorialRock(away);
    step(away, 12, { x: 1, y: 0 });
    assert.ok(!awayRock.primed, '반대 방향으로 이동 중이면 자동 스윙이 없어야 한다');
    assert.equal(away.state.stats.cuts, 0);
    away.dispose();
});

test('자동 채굴: 상위 티어 돌은 자동으로 치지 않는다', () => {
    const world = createMineWorld(17);
    const copper = world.state.rocks.find((rock) => rock.id === 'copper' && rock.lode);
    world.state.rocks = [copper];
    world.state.player.x = copper.x - copper.r - 30;
    world.state.player.y = copper.y;
    step(world, 40);
    assert.ok(!copper.primed, '나무 곡괭이로 구리를 자동 채굴하면 안 된다');
    assert.equal(world.state.stats.cuts, 0);
    world.dispose();
});

test('대시 램: 금 간 돌에 대시하면 연쇄 파쇄와 콤보가 이어진다', () => {
    const world = createMineWorld(17);
    step(world, 30);
    const rock = tutorialRock(world);
    assert.ok(rock.primed, '먼저 금이 가야 한다');
    const player = world.state.player;
    const toward = () => {
        const dx = rock.x - player.x;
        const dy = rock.y - player.y;
        const length = Math.hypot(dx, dy) || 1;
        return { x: dx / length, y: dy / length };
    };
    world.dash();
    for (let tick = 0; tick < 90; tick++) world.step(toward());
    assert.ok(
        world.state.stats.kills >= 2,
        `연쇄로 2개 이상 깨져야 한다: ${world.state.stats.kills}`,
    );
    assert.ok(world.state.stats.bestCombo >= 2, '연속 파쇄 콤보가 쌓여야 한다');
    assert.ok(world.state.stats.score > 0, '콤보 점수가 쌓여야 한다');
    world.dispose();
});

test('자석 수집: 정지 상태에서도 조각이 빨려 들어와 수집되고 수확은 분할된다', () => {
    const world = createMineWorld(17);
    const rock = tutorialRock(world);
    world.state.rocks = [rock];
    step(world, 30);
    assert.ok(rock.primed);
    world.dash();
    step(world, 20, { x: -1, y: 0 });
    const shards = world.state.shards.filter((shard) => shard.collectible);
    assert.ok(
        shards.length >= 3 && shards.length <= 5,
        `수확 조각은 3~5개로 분할돼야 한다: ${shards.length}`,
    );
    assert.equal(
        shards.reduce((sum, shard) => sum + shard.amount, 0) + world.state.bag.stone,
        17,
        '신선한 금 타이밍 파쇄는 전량 11 + 보너스 6이 분할돼야 한다',
    );
    step(world, 90);
    assert.ok(world.state.stats.pickups >= 3, '움직이지 않아도 자석으로 수집돼야 한다');
    assert.equal(world.state.bag.stone, 17);
    world.dispose();
});

test('비상 타격: 대시 쿨다운 중 금 간 돌을 치면 부분 수확만 떨어지고 돌은 남는다', () => {
    const world = createMineWorld(17, { online: true });
    world.join('a');
    for (let tick = 0; tick < 30; tick++) world.tick(new Map([['a', { x: 0, y: 0 }]]));
    const primed = world.snapshot('a').rocks.find((rock) => rock.primed);
    assert.ok(primed, '온라인에서도 자동 채굴로 금이 가야 한다');
    const graph = decodeStateGraph(JSON.parse(JSON.stringify(world.serialize())));
    graph.participants.get('a').dashReadyAt = graph.state.time + 5000;
    world.restore(encodeStateGraph(graph));
    for (let tick = 0; tick < 20; tick++) world.tick(new Map([['a', { x: 0, y: 0 }]]));
    const snapshot = world.snapshot('a');
    const survivor = snapshot.rocks.find((rock) => rock.uid === primed.uid);
    assert.ok(survivor, '비상 타격으로는 돌이 전량 파쇄되면 안 된다');
    assert.equal(snapshot.stats.kills, 0);
    const collected = snapshot.bag.stone;
    const lying = snapshot.shards
        .filter((shard) => shard.collectible)
        .reduce((sum, shard) => sum + shard.amount, 0);
    assert.equal(collected + lying, 2, '부분 수확은 2개뿐이어야 한다');
    world.dispose();
});

test('보스 약점: 노출 중에는 사거리 내 자동 스윙으로 방어판이 깨진다', () => {
    const world = createMineWorld(17, { online: true });
    world.join('a');
    world.tick(new Map());
    // Teleport to the boss sector so its chunk activates, then open the
    // weak point through a second checkpoint edit.
    let graph = decodeStateGraph(JSON.parse(JSON.stringify(world.serialize())));
    let session = graph.participants.get('a');
    session.level = 4;
    session.player.x = 38000 - 120;
    session.player.y = 30000;
    world.restore(encodeStateGraph(graph));
    world.tick(new Map([['a', { x: 0, y: 0 }]]));
    graph = decodeStateGraph(JSON.parse(JSON.stringify(world.serialize())));
    session = graph.participants.get('a');
    const bossChunk = graph.state.rocks.find((rock) => rock.boss);
    assert.ok(bossChunk, '보스가 존재해야 한다');
    session.player.x = bossChunk.x - bossChunk.r - 40;
    session.player.y = bossChunk.y;
    bossChunk.exposedUntilMs = graph.state.time + 60000;
    const platesBefore = bossChunk.bossPlates;
    world.restore(encodeStateGraph(graph));
    for (let tick = 0; tick < 60; tick++) world.tick(new Map([['a', { x: 0, y: 0 }]]));
    const boss = world.snapshot('a').rocks.find((rock) => rock.boss);
    assert.ok(boss, '보스가 스냅샷에 보여야 한다');
    assert.ok(boss.bossPlates < platesBefore, '자동 스윙으로 방어판이 깨져야 한다');
    world.dispose();
});

test('클러스터 배치: 섹터당 개수 유지, 이웃 간격은 램 도달 거리 안', () => {
    let total = 0;
    let sectors = 0;
    let neighbourSum = 0;
    let neighbourCount = 0;
    for (let sx = 0; sx < 100; sx += 9) {
        for (let sy = 0; sy < 100; sy += 9) {
            const slots = sectorSlots(42, sx, sy);
            total += slots.length;
            sectors++;
            for (const slot of slots) {
                let best = Infinity;
                for (const other of slots)
                    if (other !== slot)
                        best = Math.min(best, Math.hypot(slot.x - other.x, slot.y - other.y));
                if (Number.isFinite(best)) {
                    neighbourSum += best;
                    neighbourCount++;
                }
            }
        }
    }
    const average = total / sectors;
    assert.ok(average >= 6.5 && average <= 9.5, `섹터당 평균 개수 유지: ${average}`);
    const neighbour = neighbourSum / neighbourCount;
    assert.ok(neighbour < 135, `평균 이웃 간격이 램 도달 거리 안이어야 한다: ${neighbour}`);
});

test('클러스터 끼임: 세 돌 사이에서도 어느 방향으로든 빠져나온다', () => {
    const outline = [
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
    ];
    const rock = (x, y, uid) => ({
        x,
        y,
        r: 39,
        uid,
        angle: 0,
        polygon: outline.map(([a, b]) => ({ x: a * 39, y: b * 39 })),
    });
    // Cluster triangle, 114 px sides, miner in the middle pocket.
    const rocks = [rock(0, -66, 1), rock(-57, 33, 2), rock(57, 33, 3)];
    for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [1, 1],
        [-1, -1],
    ]) {
        const physics = createMinePhysics();
        for (const entry of rocks) physics.add(entry, entry.r * 1.1);
        const miner = { x: 0, y: 0, id: 'miner' };
        physics.add(miner, 13);
        const length = Math.hypot(dx, dy);
        for (let tick = 0; tick < 45; tick++)
            physics.move(miner, { x: (dx / length) * 7.83, y: (dy / length) * 7.83 });
        const moved = Math.hypot(miner.x, miner.y);
        assert.ok(moved > 90, `방향 ${dx},${dy}: 클러스터에서 빠져나와야 한다: ${moved}`);
        physics.dispose();
    }
});

function isolatedPrimedRock() {
    const world = createMineWorld(17);
    const rock = tutorialRock(world);
    world.state.rocks = [rock];
    step(world, 30);
    assert.ok(rock.primed, '먼저 금이 가야 한다');
    return { world, rock };
}
function harvestTotal(world) {
    return (
        world.state.bag.stone +
        world.state.shards
            .filter((shard) => shard.collectible)
            .reduce((sum, shard) => sum + shard.amount, 0)
    );
}

test('보상 구조: 신선한 금 타이밍 대시는 보너스 수확·콤보 2·쿨다운 환급', () => {
    const { world } = isolatedPrimedRock();
    world.dash();
    step(world, 40, { x: -1, y: 0 });
    assert.equal(world.state.stats.kills, 1);
    assert.equal(world.state.stats.timingBreaks, 1);
    assert.ok(world.state.stats.bestCombo >= 2, '타이밍 파쇄 콤보는 2부터 쌓인다');
    assert.equal(harvestTotal(world), 17, '전량 11 + 보너스 6');
    assert.ok(
        world.state.dash.readyAt <= world.state.time + 200,
        '타이밍 파쇄는 대시 쿨다운을 환급한다',
    );
    world.dispose();
});

test('보상 구조: 굳은 금 늦은 대시는 전량 수확이지만 보너스는 없다', () => {
    const { world, rock } = isolatedPrimedRock();
    step(world, 45); // 신선 창(1초)을 넘겨 금이 굳는다
    assert.ok(rock.primed, '굳어도 금은 남아 대시할 수 있다');
    world.dash();
    step(world, 40, { x: -1, y: 0 });
    assert.equal(world.state.stats.kills, 1);
    assert.equal(world.state.stats.timingBreaks, 0);
    assert.equal(harvestTotal(world), 11, '늦은 대시는 전량만');
    world.dispose();
});

test('보상 구조: 밀어붙이기 파쇄는 부분 수확이고 콤보가 쌓이지 않는다', () => {
    const { world, rock } = isolatedPrimedRock();
    const player = world.state.player;
    for (let tick = 0; tick < 90 && !world.state.stats.kills; tick++) {
        const dx = rock.x - player.x;
        const dy = rock.y - player.y;
        const length = Math.hypot(dx, dy) || 1;
        world.step({ x: dx / length, y: dy / length });
    }
    step(world, 30);
    assert.equal(world.state.stats.kills, 1);
    assert.equal(harvestTotal(world), 6, '밀기는 절반만 떨어진다');
    assert.equal(world.state.stats.bestCombo, 0, '밀기는 콤보를 쌓지 않는다');
    world.dispose();
});

test('보상 구조: 금 안 간 돌에 대시하면 둔탁하게 경직된다', () => {
    const world = createMineWorld(17);
    const rock = tutorialRock(world);
    world.state.rocks = [rock];
    const player = world.state.player;
    player.x = rock.x + rock.r + 120;
    player.y = rock.y;
    world.dash();
    let staggered = false;
    for (let tick = 0; tick < 20; tick++) {
        world.step({ x: -1, y: 0 });
        if (player.ramRecoverUntil - world.state.time > 180) staggered = true;
    }
    assert.ok(staggered, '금 안 간 돌 대시 충돌은 경직이 길어야 한다');
    assert.equal(world.state.stats.kills, 0);
    world.dispose();
});
