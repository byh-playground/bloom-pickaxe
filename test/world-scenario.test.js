import assert from 'node:assert/strict';
import test from 'node:test';
import { createMineWorld } from '../src/world/world.js';
import { createMinePhysics } from '../src/world/physics.js';

test('오프라인 고정 seed: 금 내기에서 파쇄와 조각 획득까지 이어진다', () => {
    const world = createMineWorld(17);
    assert.ok(world.state.rocks.length > 0);
    for (let tick = 0; tick < 300; tick++) {
        if (tick % 20 === 0) world.attack();
        world.step({ x: -1, y: 0 });
    }
    assert.ok(world.state.stats.cuts > 0, '금을 낸 횟수가 있어야 한다');
    assert.ok(world.state.stats.kills > 0, '파쇄한 광물이 있어야 한다');
    assert.ok(world.state.stats.pickups > 0, '주운 조각이 있어야 한다');
    world.dispose();
});

test('온라인 월드: 두 광부가 같은 채널에서 서로 보인다', () => {
    const world = createMineWorld(42, { online: true });
    world.join('a');
    world.join('b');
    const inputs = new Map([
        ['a', { x: 1, y: 0, attack: false }],
        ['b', { x: 0, y: 1, attack: true }],
    ]);
    const startX = world.snapshot('a').player.x;
    for (let tick = 0; tick < 60; tick++) world.tick(inputs);
    const snapshot = world.snapshot('a');
    assert.ok(snapshot.player.x > startX, '입력이 이동으로 반영돼야 한다');
    assert.equal(snapshot.others.length, 1);
    assert.equal(snapshot.others[0].id, 'b');
    assert.ok(snapshot.rocks.length > 0);
    world.leave('b');
    assert.equal(world.snapshot('a').others.length, 0);
    world.dispose();
});

test('결정론: 같은 시드와 인풋이면 해시가 일치하고 체크포인트 복원 후에도 이어진다', () => {
    const inputs = (tick) =>
        new Map([
            ['a', { x: Math.sin(tick / 40), y: Math.cos(tick / 55), attack: tick % 37 === 0 }],
            ['b', { x: Math.cos(tick / 31), y: Math.sin(tick / 47), attack: tick % 41 === 0 }],
        ]);
    const original = createMineWorld(777, { online: true });
    original.join('a');
    original.join('b');
    for (let tick = 0; tick < 900; tick++) original.tick(inputs(tick));
    const checkpoint = JSON.stringify(original.serialize());
    const restored = createMineWorld(777, { online: true });
    restored.restore(JSON.parse(checkpoint));
    assert.equal(restored.stateHash(), original.stateHash());
    for (let tick = 900; tick < 2400; tick++) {
        original.tick(inputs(tick));
        restored.tick(inputs(tick));
    }
    assert.equal(restored.stateHash(), original.stateHash());
    original.dispose();
    restored.dispose();
});

test('기하: 벽에 막히고 비스듬히 밀면 미끄러진다', () => {
    const physics = createMinePhysics();
    const wall = {
        x: 100,
        y: 0,
        angle: 0,
        polygon: [
            { x: -10, y: -60 },
            { x: 10, y: -60 },
            { x: 10, y: 60 },
            { x: -10, y: 60 },
        ],
    };
    const miner = { x: 0, y: 0 };
    physics.add(wall, 62);
    physics.add(miner, 13);
    const hit = physics.move(miner, { x: 200, y: 40 });
    assert.ok(hit, '벽과 충돌해야 한다');
    assert.equal(hit.actor, wall);
    assert.ok(miner.x < 90, '벽을 통과하면 안 된다: ' + miner.x);
    assert.ok(miner.y > 10, '벽을 따라 미끄러져야 한다: ' + miner.y);
    const closest = physics.closestPoint(wall, { x: 0, y: 0 });
    assert.ok(Math.abs(closest.x - 90) < 0.001);
    physics.dispose();
});
