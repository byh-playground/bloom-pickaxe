import assert from 'node:assert/strict';
import test from 'node:test';
import { createMinePhysics } from '../src/world/physics.js';
import { createMineWorld, tickRate, walkSpeed } from '../src/world/world.js';

// Regression tests for the "wedged on a rock" bug: resting at skin distance
// used to freeze the miner in every direction, because the contact normal
// flipped with the movement direction and cancelled escape inputs. Escape
// must hold for movement input alone, whatever direction is held.

const tickDelta = walkSpeed / tickRate;
const minerRadius = 13;
// Same outline family the world spawns rocks with ('round' contour).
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
const directions = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
];

function rock(x, y, r = 39, uid = 1) {
    return { x, y, r, uid, angle: 0, polygon: outline.map(([a, b]) => ({ x: a * r, y: b * r })) };
}

function setup(rocks, indexed = false) {
    const physics = createMinePhysics(indexed);
    for (const entry of rocks) physics.add(entry, entry.r * 1.1);
    const miner = { x: 0, y: 0, id: 'miner' };
    physics.add(miner, minerRadius);
    return { physics, miner };
}

function hold(physics, miner, [dx, dy], ticks) {
    const length = Math.hypot(dx, dy);
    const start = { x: miner.x, y: miner.y };
    let maxStep = 0;
    for (let tick = 0; tick < ticks; tick++) {
        const before = { x: miner.x, y: miner.y };
        physics.move(miner, { x: (dx / length) * tickDelta, y: (dy / length) * tickDelta });
        maxStep = Math.max(maxStep, Math.hypot(miner.x - before.x, miner.y - before.y));
    }
    return { moved: Math.hypot(miner.x - start.x, miner.y - start.y), maxStep };
}

// Signed clearance between the miner circle and the nearest rock surface.
function clearance(physics, rocks, miner) {
    let min = Infinity;
    for (const entry of rocks) {
        const closest = physics.closestPoint(entry, miner);
        min = Math.min(min, Math.hypot(miner.x - closest.x, miner.y - closest.y) - minerRadius);
    }
    return min;
}

function ticksToClear(physics, rocks, miner, direction, limit) {
    if (clearance(physics, rocks, miner) >= -0.01) return 0;
    for (let tick = 1; tick <= limit; tick++) {
        hold(physics, miner, direction, 1);
        if (clearance(physics, rocks, miner) >= -0.01) return tick;
    }
    return -1;
}

test('끼임: 돌에 닿은 뒤 옆으로 미끄러지거나 물러날 수 있다', () => {
    for (const escape of [
        [0, 1],
        [0, -1],
        [-1, 0],
        [-1, 1],
        [-1, -1],
    ]) {
        const rocks = [rock(60, 0)];
        const { physics, miner } = setup(rocks);
        hold(physics, miner, [1, 0], 4);
        assert.ok(clearance(physics, rocks, miner) < 2, '돌에 닿은 상태여야 한다');
        const { moved } = hold(physics, miner, escape, 15);
        assert.ok(moved > 50, `탈출 방향 ${escape}로 움직여야 한다: ${moved}`);
        physics.dispose();
    }
});

test('끼임: 평평한 벽에 닿아도 슬라이딩과 후퇴가 된다', () => {
    for (const escape of [
        [0, 1],
        [0, -1],
        [-1, 0],
    ]) {
        const physics = createMinePhysics();
        const wall = {
            x: 100,
            y: 0,
            r: 62,
            uid: 1,
            angle: 0,
            polygon: [
                { x: -10, y: -60 },
                { x: 10, y: -60 },
                { x: 10, y: 60 },
                { x: -10, y: 60 },
            ],
        };
        physics.add(wall, 62);
        const miner = { x: 0, y: 0, id: 'miner' };
        physics.add(miner, minerRadius);
        hold(physics, miner, [1, 0], 30);
        assert.ok(miner.x < 90, '벽을 통과하면 안 된다');
        const { moved } = hold(physics, miner, escape, 15);
        assert.ok(moved > 50, `탈출 방향 ${escape}로 움직여야 한다: ${moved}`);
        physics.dispose();
    }
});

test('끼임: 두 돌 모서리 포켓에서 대각선으로 빠져나온다', () => {
    const rocks = [rock(55, 0, 39, 1), rock(0, 55, 39, 2)];
    const { physics, miner } = setup(rocks);
    hold(physics, miner, [1, 1], 30);
    const { moved } = hold(physics, miner, [-1, -1], 15);
    assert.ok(moved > 50, `포켓에서 빠져나와야 한다: ${moved}`);
    physics.dispose();
});

test('끼임: 좁은 틈과 겹친 두 돌 사이에서는 어느 방향으로든 30틱 안에 탈출한다', () => {
    for (const gap of [40, 30]) {
        for (const direction of directions) {
            const rocks = [rock(0, -gap, 39, 1), rock(0, gap, 39, 2)];
            const { physics, miner } = setup(rocks);
            const cleared = ticksToClear(physics, rocks, miner, direction, 30);
            assert.ok(cleared >= 0, `틈 ${gap}, 방향 ${direction}: 30틱 안에 탈출해야 한다`);
            physics.dispose();
        }
    }
});

test('끼임: 세 돌에 둘러싸여도 어느 방향으로든 30틱 안에 탈출한다', () => {
    for (const direction of directions) {
        const rocks = [rock(0, -34, 39, 1), rock(-30, 17, 39, 2), rock(30, 17, 39, 3)];
        const { physics, miner } = setup(rocks);
        const cleared = ticksToClear(physics, rocks, miner, direction, 30);
        assert.ok(cleared >= 0, `방향 ${direction}: 30틱 안에 탈출해야 한다`);
        physics.dispose();
    }
});

test('끼임: 돌 한가운데 겹쳐도 부드럽게 밀려나며 15틱 안에 탈출한다', () => {
    for (const r of [52, 78]) {
        for (const direction of directions) {
            const rocks = [rock(0, 0, r, 1)];
            const { physics, miner } = setup(rocks);
            let maxStep = 0;
            let cleared = -1;
            for (let tick = 1; tick <= 15; tick++) {
                maxStep = Math.max(maxStep, hold(physics, miner, direction, 1).maxStep);
                if (clearance(physics, rocks, miner) >= -0.01) {
                    cleared = tick;
                    break;
                }
            }
            assert.ok(cleared >= 0, `반경 ${r}, 방향 ${direction}: 15틱 안에 탈출해야 한다`);
            assert.ok(maxStep <= 24, `한 틱에 튀면 안 된다: ${maxStep}`);
            physics.dispose();
        }
    }
});

test('끼임: 돌이 돌진해 닿아도 광부를 가두지 않는다', () => {
    for (const escape of [
        [-1, 0],
        [0, 1],
        [0, -1],
        [-1, -1],
    ]) {
        const rocks = [rock(90, 0)];
        const { physics, miner } = setup(rocks);
        // Charge movement does not slide; it must stop at the miner's skin.
        for (let tick = 0; tick < 30; tick++)
            physics.move(rocks[0], { x: -tickDelta * 1.5, y: 0 }, false);
        assert.ok(clearance(physics, rocks, miner) >= -0.01, '돌이 광부를 파고들면 안 된다');
        const { moved } = hold(physics, miner, escape, 15);
        assert.ok(moved > 50, `탈출 방향 ${escape}로 움직여야 한다: ${moved}`);
        physics.dispose();
    }
});

test('끼임: 인덱스 유무와 무관하게 같은 결과로 탈출한다 (결정론)', () => {
    const run = (indexed) => {
        const rocks = [rock(0, -30, 39, 1), rock(0, 30, 39, 2), rock(70, 10, 39, 3)];
        const { physics, miner } = setup(rocks, indexed);
        hold(physics, miner, [1, 1], 20);
        hold(physics, miner, [-1, 0], 20);
        const result = { x: miner.x, y: miner.y };
        physics.dispose();
        return result;
    };
    assert.deepEqual(run(true), run(false));
    assert.deepEqual(run(false), run(false));
});

test('끼임: 월드 경계 근처에서 끼여도 보드 안쪽으로 탈출한다', () => {
    const bounds = { width: 760, height: 600 };
    const physics = createMinePhysics(false, bounds);
    const rocks = [rock(30, 270, 39, 1), rock(30, 330, 39, 2)];
    for (const entry of rocks) physics.add(entry, entry.r * 1.1);
    const miner = { x: 30, y: 300, id: 'miner' };
    physics.add(miner, minerRadius);
    const cleared = ticksToClear(physics, rocks, miner, [-1, 0], 30);
    assert.ok(cleared >= 0, '30틱 안에 탈출해야 한다');
    assert.ok(miner.x >= 24 && miner.y >= 24, `보드 안에 있어야 한다: ${miner.x},${miner.y}`);
    physics.dispose();
});

test('이동: 빈 공간에서는 입력만큼 정확히 움직이고 벽은 막는다', () => {
    const { physics, miner } = setup([rock(300, 300)]);
    const hit = physics.move(miner, { x: 30, y: 40 });
    assert.equal(hit, null);
    assert.equal(miner.x, 30);
    assert.equal(miner.y, 40);
    physics.dispose();
});

test('월드: 돌 한가운데서 시작해도 입력 방향으로 빠져나온다', () => {
    for (const direction of directions.slice(0, 5)) {
        const world = createMineWorld(17);
        const target = world.state.rocks[0];
        world.state.player.x = target.x;
        world.state.player.y = target.y;
        const start = { x: target.x, y: target.y };
        for (let tick = 0; tick < 30; tick++) world.step({ x: direction[0], y: direction[1] });
        const moved = Math.hypot(world.state.player.x - start.x, world.state.player.y - start.y);
        assert.ok(moved > 45, `방향 ${direction}: 월드에서도 빠져나와야 한다: ${moved}`);
        world.dispose();
    }
});
