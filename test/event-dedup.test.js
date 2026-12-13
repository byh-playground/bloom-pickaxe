import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMineWorld } from '../src/world/world.js';
import { decodeStateGraph, encodeStateGraph } from '../src/world/state-codec.js';
import { createPresentationGate } from '../src/ui/event-gate.js';
import { createSound } from '../src/ui/sound.js';

const inputs = (tick) =>
    new Map([
        ['a', { x: Math.sin(tick / 40), y: Math.cos(tick / 55), dash: tick % 37 === 0 }],
        ['b', { x: Math.cos(tick / 31), y: Math.sin(tick / 47), dash: tick % 41 === 0 }],
    ]);

// Collect every mark eventId a world presents, tick by tick. Marks live
// ~580 ms in the snapshot, so ids are gathered into a set as they appear.
function collect(world, from, to, into = new Set()) {
    for (let tick = from; tick < to; tick++) {
        world.tick(inputs(tick));
        for (const id of ['a', 'b'])
            for (const mark of world.snapshot(id)?.marks ?? []) into.add(mark.eventId);
    }
    return into;
}

test('이벤트: 재시뮬레이션해도 같은 이벤트는 같은 eventId를 갖는다', () => {
    const canonical = createMineWorld(777, { online: true });
    canonical.join('a');
    canonical.join('b');
    collect(canonical, 0, 200);
    const expected = collect(canonical, 200, 420);
    assert.ok(expected.size > 0, '마크가 발생해야 한다');

    const rolled = createMineWorld(777, { online: true });
    rolled.join('a');
    rolled.join('b');
    collect(rolled, 0, 200);
    const partial = rolled.captureSnapshot();
    // Predict ahead with different inputs, then roll back and resimulate
    // the canonical inputs: every recreated mark must carry the id the
    // uninterrupted run produced, so the presentation gate suppresses
    // the replay instead of sounding it again.
    for (let tick = 200; tick < 232; tick++)
        rolled.tick(new Map([['a', { x: -1, y: 1, dash: tick % 5 === 0 }]]));
    rolled.restoreSnapshot(partial);
    const replayed = collect(rolled, 200, 420);
    assert.deepEqual([...replayed].sort(), [...expected].sort());
    canonical.dispose();
    rolled.dispose();
});

test('이벤트: 예측에서만 있던 이벤트는 1회 재생으로 끝나고 확정 이벤트를 막지 않는다', () => {
    const gate = createPresentationGate();
    const world = createMineWorld(99, { online: true });
    world.join('a');
    for (let tick = 0; tick < 60; tick++)
        world.tick(new Map([['a', { x: Math.sin(tick / 40), y: Math.cos(tick / 55) }]]));
    const partial = world.captureSnapshot();
    // Predicted dash: a swing mark sounds immediately.
    world.tick(new Map([['a', { x: 0, y: 0, dash: true }]]));
    const predicted = world
        .snapshot('a')
        .marks.filter((mark) => mark.kind === 'dash')
        .map((mark) => mark.eventId);
    assert.ok(predicted.length > 0);
    for (const id of predicted) assert.ok(gate.claim(id), '예측 이벤트는 재생돼야 한다');
    // Confirmation erases it: rollback and resimulate without the dash.
    world.restoreSnapshot(partial);
    world.tick(new Map([['a', { x: 0, y: 0, dash: false }]]));
    const confirmed = world
        .snapshot('a')
        .marks.filter((mark) => mark.kind === 'dash')
        .map((mark) => mark.eventId);
    assert.ok(
        confirmed.every((id) => !predicted.includes(id)),
        '사라진 예측 이벤트가 확정 경로에 없어야 한다',
    );
    // The same deterministic event reappearing is suppressed, but a
    // genuinely new dash at a later tick plays.
    for (const id of predicted) assert.ok(!gate.claim(id));
    for (let tick = 0; tick < 40; tick++)
        world.tick(new Map([['a', { x: Math.sin(tick / 40), y: Math.cos(tick / 55) }]]));
    world.tick(new Map([['a', { x: 0, y: 0, dash: true }]]));
    const later = world
        .snapshot('a')
        .marks.filter((mark) => mark.kind === 'dash')
        .map((mark) => mark.eventId)
        .filter((id) => !predicted.includes(id));
    assert.ok(later.length > 0 && later.every((id) => gate.claim(id)));
    world.dispose();
});

test('이벤트: 마일스톤 eventId는 틱이 달라도 같다', () => {
    // Grant the first upgrade recipe inside a checkpoint so tryUpgrade
    // fires on the next tick, whenever that tick is. Two worlds confirm
    // the same upgrade 90 ticks apart — the predicted-then-confirmed
    // shape — and must produce the same milestone id.
    const upgradeMark = (idleTicks) => {
        const world = createMineWorld(5, { online: true });
        world.join('a');
        for (let tick = 0; tick < idleTicks; tick++) world.tick(new Map([['a', { x: 1, y: 0 }]]));
        const graph = decodeStateGraph(JSON.parse(JSON.stringify(world.serialize())));
        graph.participants.get('a').bag.stone = 50;
        world.restore(encodeStateGraph(graph));
        let mark;
        for (let tick = 0; tick < 30 && !mark; tick++) {
            world.tick(new Map());
            mark = world.snapshot('a').marks.find((entry) => entry.kind === 'upgrade');
        }
        world.dispose();
        return mark;
    };
    const first = upgradeMark(0);
    const second = upgradeMark(90);
    assert.ok(first && second, '강화 마크가 있어야 한다');
    assert.match(first.eventId, /:\*:upgrade:a:1$/);
    assert.equal(second.eventId, first.eventId);
    const gate = createPresentationGate();
    assert.ok(gate.claim(first.eventId));
    assert.ok(!gate.claim(second.eventId), '늦게 확정돼도 톤/토스트가 재생되면 안 된다');
});

test('게이트: 한 번만 claim되고 용량을 넘으면 오래된 것부터 밀려난다', () => {
    const gate = createPresentationGate({ capacity: 3 });
    assert.ok(gate.claim('a'));
    assert.ok(!gate.claim('a'));
    assert.ok(gate.claim(null), 'id 없는 이벤트는 막지 않는다');
    gate.claim('b');
    gate.claim('c');
    gate.claim('d');
    assert.equal(gate.size, 3);
    assert.ok(gate.claim('a'), '밀려난 id는 다시 claim될 수 있다');
    gate.reset();
    assert.ok(gate.claim('b'));
});

test('사운드: 같은 eventId의 새 마크 객체는 다시 재생되지 않는다', () => {
    let oscillators = 0;
    const param = () => ({
        value: 0,
        setValueAtTime() {},
        exponentialRampToValueAtTime() {},
    });
    const node = () => ({
        connect: (next) => next,
        disconnect() {},
        start() {},
        stop() {},
        gain: param(),
        frequency: param(),
        playbackRate: param(),
        Q: param(),
        type: '',
        buffer: null,
        onended: null,
    });
    class FakeAudioContext {
        constructor() {
            this.state = 'running';
            this.currentTime = 0;
            this.sampleRate = 48000;
            this.destination = node();
        }
        resume() {
            return Promise.resolve();
        }
        createBuffer(channels, length) {
            return { getChannelData: () => new Float32Array(length) };
        }
        createBufferSource() {
            return node();
        }
        createBiquadFilter() {
            return node();
        }
        createGain() {
            return node();
        }
        createOscillator() {
            oscillators++;
            return node();
        }
    }
    globalThis.window = { AudioContext: FakeAudioContext };
    try {
        const sound = createSound();
        sound.unlock();
        const mark = (eventId) => ({
            kind: 'cut',
            x: 0,
            y: 0,
            ore: 'stone',
            at: 0,
            eventId,
            strength: 1,
        });
        const state = (marks) => ({ time: 100, player: { x: 0, y: 0 }, marks });
        sound.playMarks(state([mark('seed:10:cut:a>r1')]));
        const afterFirst = oscillators;
        assert.ok(afterFirst > 0, '첫 재생이 있어야 한다');
        // Resimulation recreates the mark object with the same eventId.
        sound.playMarks(state([mark('seed:10:cut:a>r1')]));
        assert.equal(oscillators, afterFirst, '재시뮬 마크는 다시 울리면 안 된다');
        sound.playMarks(state([mark('seed:11:cut:a>r1')]));
        assert.ok(oscillators > afterFirst, '새 이벤트는 울려야 한다');
        sound.resetHeard();
        sound.playMarks(state([mark('seed:11:cut:a>r1')]));
        assert.ok(oscillators > afterFirst + 1, '리셋 후에는 다시 울려야 한다');
    } finally {
        delete globalThis.window;
    }
});
