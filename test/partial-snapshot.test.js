import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMineWorld } from '../src/world/world.js';
import { decodeStateGraph, encodeStateGraph } from '../src/world/state-codec.js';

// Grow an online world past its active neighbourhood by cloning real
// chunk rock arrays into neighbouring sectors inside a checkpoint
// graph: the state a long-lived channel reaches after exploration,
// with most chunks inactive. Returns the world plus one cold chunk key.
function grownWorld(targetChunks = 120) {
    const world = createMineWorld(17, { online: true });
    world.join('a');
    world.join('b');
    for (let tick = 0; tick < 300; tick++) {
        world.tick(
            new Map([
                ['a', { x: 1, y: 0.2, attack: tick % 25 === 0 }],
                ['b', { x: 0.8, y: -0.3, attack: tick % 31 === 0 }],
            ]),
        );
    }
    const graph = decodeStateGraph(JSON.parse(JSON.stringify(world.serialize())));
    const sources = [...graph.chunks.entries()];
    let maxUid = graph.nextId;
    let sector = 0;
    let coldKey = null;
    while (graph.chunks.size < targetChunks) {
        const [key, rocks] = sources[sector % sources.length];
        const [sx, sy] = key.split(':').map(Number);
        const nx = sx + 6 + Math.floor(sector / 9);
        const ny = Math.max(0, sy - 4 + (sector % 9));
        sector++;
        const newKey = `${nx}:${ny}`;
        if (graph.chunks.has(newKey)) continue;
        const clones = decodeStateGraph(JSON.parse(JSON.stringify(encodeStateGraph(rocks))));
        const dx = (nx - sx) * 760;
        const dy = (ny - sy) * 600;
        for (const rock of clones) {
            rock.uid = ++maxUid;
            rock.x += dx;
            rock.y += dy;
            rock.slot = { ...rock.slot, x: rock.slot.x + dx, y: rock.slot.y + dy, chunk: newKey };
            rock.primed = null;
            rock.ram = null;
            rock.bait = null;
            rock.evader = null;
        }
        graph.chunks.set(newKey, clones);
        coldKey ??= newKey;
    }
    graph.nextId = maxUid;
    world.restore(encodeStateGraph(graph));
    for (let tick = 0; tick < 30; tick++)
        world.tick(new Map([['a', { x: 1, y: 0, attack: tick % 10 === 0 }]]));
    return { world, coldKey };
}

const inputs = (tick) =>
    new Map([
        ['a', { x: Math.sin(tick / 40), y: Math.cos(tick / 55), attack: tick % 37 === 0 }],
        ['b', { x: Math.cos(tick / 31), y: Math.sin(tick / 47), attack: tick % 41 === 0 }],
    ]);

test('부분 스냅샷: 비활성 청크는 공유하고 export는 전체 체크포인트와 동일하다', () => {
    const { world } = grownWorld();
    const partial = world.captureSnapshot();
    assert.ok(partial.counts.coldChunks > 60, '탐색 청크 대부분이 비활성이어야 한다');
    assert.ok(partial.counts.hotChunks <= 50, '활성 청크만 인코딩해야 한다');
    assert.equal(
        JSON.stringify(world.encodeSnapshot(partial)),
        JSON.stringify(world.serialize()),
        '기부용 전체 상태 export가 serialize와 바이트 단위로 같아야 한다',
    );
    world.dispose();
});

test('부분 스냅샷: 복원 후 재시뮬레이션이 중단 없는 실행과 일치한다', () => {
    const { world } = grownWorld();
    for (let tick = 0; tick < 200; tick++) world.tick(inputs(tick));
    const partial = world.captureSnapshot();
    const hashAtCapture = world.stateHash();
    for (let tick = 200; tick < 500; tick++) world.tick(inputs(tick));
    const expected = world.stateHash();
    // Diverge with different inputs, then roll back and replay.
    world.restoreSnapshot(partial);
    assert.equal(world.stateHash(), hashAtCapture);
    for (let tick = 200; tick < 260; tick++)
        world.tick(new Map([['a', { x: -1, y: 1, attack: true }]]));
    world.restoreSnapshot(partial);
    assert.equal(world.stateHash(), hashAtCapture, '같은 스냅샷을 두 번 복원해도 같아야 한다');
    for (let tick = 200; tick < 500; tick++) world.tick(inputs(tick));
    assert.equal(world.stateHash(), expected);
    world.dispose();
});

test('부분 스냅샷: 공유 청크 활성화 시 copy-on-write로 원본이 보존된다', () => {
    const { world, coldKey } = grownWorld();
    // Move player a into the cold chunk's sector inside a checkpoint,
    // so the next tick's refreshChunks activates that chunk. Capture
    // first: the chunk array is shared with the snapshot at that point.
    const graph = decodeStateGraph(JSON.parse(JSON.stringify(world.serialize())));
    const [cx, cy] = coldKey.split(':').map(Number);
    const session = graph.participants.get('a');
    session.player.x = cx * 760 + 380;
    session.player.y = cy * 600 + 300;
    session.target = null;
    session.swing = null;
    session.breaking = null;
    graph.neighborhood = '';
    world.restore(encodeStateGraph(graph));
    const partial = world.captureSnapshot();
    assert.ok(partial.coldChunks.has(coldKey), '활성화 전에는 공유 청크여야 한다');
    const sharedRocks = partial.coldChunks.get(coldKey);
    const sharedPositions = sharedRocks.map((rock) => [rock.x, rock.y]);
    const hashAtCapture = world.stateHash();
    // Tick: the chunk activates and its rocks wander/mutate.
    for (let tick = 0; tick < 240; tick++)
        world.tick(new Map([['a', { x: 1, y: 0.3, attack: tick % 20 === 0 }]]));
    assert.deepEqual(
        sharedRocks.map((rock) => [rock.x, rock.y]),
        sharedPositions,
        '공유된 청크 배열은 활성화 후에도 변하면 안 된다',
    );
    assert.notEqual(world.stateHash(), hashAtCapture);
    world.restoreSnapshot(partial);
    assert.equal(world.stateHash(), hashAtCapture, '롤백하면 캡처 시점 상태로 돌아가야 한다');
    assert.equal(JSON.stringify(world.encodeSnapshot(partial)), JSON.stringify(world.serialize()));
    world.dispose();
});

test('부분 스냅샷: 동적 상태가 참조하는 비활성 청크는 핫으로 승격된다', () => {
    const { world, coldKey } = grownWorld();
    const graph = decodeStateGraph(JSON.parse(JSON.stringify(world.serialize())));
    const coldRock = graph.chunks.get(coldKey)[0];
    // A pending collapse and a session target both reference the cold
    // rock; sharing its chunk would freeze stale identities.
    graph.collapses.push({
        x: coldRock.x,
        y: coldRock.y,
        source: coldRock,
        at: graph.state.time + 100000,
        kind: 'collapse',
        radius: 116,
        innerRadius: 0,
    });
    graph.participants.get('a').target = {
        actor: coldRock,
        spot: { x: coldRock.x, y: coldRock.y },
    };
    world.restore(encodeStateGraph(graph));
    const partial = world.captureSnapshot();
    assert.ok(!partial.coldChunks.has(coldKey), '참조되는 청크는 공유하면 안 된다');
    assert.equal(
        JSON.stringify(world.encodeSnapshot(partial)),
        JSON.stringify(world.serialize()),
        '승격된 청크까지 포함해 export가 동일해야 한다',
    );
    world.restoreSnapshot(partial);
    assert.equal(
        JSON.stringify(world.encodeSnapshot(partial)),
        JSON.stringify(world.serialize()),
        '복원 후에도 참조 동일성이 유지돼야 한다',
    );
    world.dispose();
});
