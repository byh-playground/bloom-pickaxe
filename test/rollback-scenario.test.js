import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRelayHarness } from './relay-harness.js';

function readyPair() {
    const harness = createRelayHarness();
    const a = harness.join(harness.makeClient('광부 갑'));
    harness.pulse(40);
    const b = harness.join(harness.makeClient('광부 을'));
    harness.pulse(80);
    assert.ok(a.session.ready && b.session.ready);
    return { ...harness, a, b };
}

test('롤백: 로컬 인풋이 봉인 전에 다음 프레임에 반영된다', () => {
    const { a, pulse } = readyPair();
    const before = a.session.snapshot().player;
    const confirmedBefore = a.session.confirmedTick;
    assert.ok(a.submitHeld(1, 0));
    pulse(1);
    const after = a.session.snapshot().player;
    assert.ok(after.x > before.x, '예측 헤드에서 바로 움직여야 한다');
    assert.equal(a.session.confirmedTick, confirmedBefore, '확정 틱이 전진하기 전에 반영돼야 한다');
    assert.ok(a.session.tick > a.session.confirmedTick, '헤드가 확정보다 앞서야 한다');
});

test('롤백: 원격 인풋 예측 오차가 보정되고 확정 상태가 일치한다', () => {
    const { a, b, pulse } = readyPair();
    // B starts moving; A learns it through the accepted-command stream.
    b.submitHeld(1, 0);
    pulse(20);
    // Hold A's inbound frames so A keeps predicting B's old held input
    // while B actually stops, then release: the seal must roll A back.
    const correctionsBefore = a.corrections.length;
    a.holdFrames = true;
    b.submitHeld(-1, 0);
    pulse(6);
    a.releaseFrames();
    pulse(90);
    assert.ok(
        a.corrections.length > correctionsBefore,
        '예측과 다른 봉인 배치가 롤백 보정을 일으켜야 한다',
    );
    assert.equal(a.session.confirmedTick, b.session.confirmedTick);
    assert.equal(
        a.session.checkpoint().snapshot,
        b.session.checkpoint().snapshot,
        '롤백 후 확정 상태가 상대 복제본과 같아야 한다',
    );
    assert.equal(a.desyncs.length + b.desyncs.length, 0);
});

test('롤백: 해시는 확정 틱 기준으로만 보고된다', () => {
    const { a, b, pulse } = readyPair();
    a.submitHeld(1, 0);
    b.submitHeld(0, 1);
    // Run past the 150-tick hash boundary; the server must not flag a
    // desync, which only holds if both sides hash the confirmed state
    // rather than their (possibly different) predicted heads.
    pulse(240);
    assert.ok(a.session.confirmedTick >= 150);
    assert.equal(a.desyncs.length + b.desyncs.length, 0);
    assert.equal(a.session.checkpoint().snapshot, b.session.checkpoint().snapshot);
});

test('롤백: 성장한 월드 그래프 추정 합산이 링 예산 안에 든다', async () => {
    const { estimateMineGraphBytes } = await import('../src/online/replica.js');
    const { MINE_NETWORK_SETTINGS } = await import('../src/online/network-settings.js');
    const graph = (counts) => ({ snapshot: { counts } });
    const ringEntries = MINE_NETWORK_SETTINGS.rollback.windowTicks + 1;
    const budget = MINE_NETWORK_SETTINGS.rollback.maxGraphHistoryBytes;
    // All-hot worst case at checkpoint-cap scale: 24 players scattered
    // so ~380 explored chunks are all active, rocks at the fresh-world
    // ratio (~6.75 per chunk). Estimates are heap-scale (the adapter's
    // coefficients); the SDK ring holds windowTicks + 1 graphs and
    // their estimate sum must fit the graph budget or a mature channel
    // would fail on history-capacity.
    const allHot = graph({
        hotChunks: 380,
        coldChunks: 0,
        participants: 24,
        activeRocks: 2565,
        shards: 0,
    });
    assert.ok(estimateMineGraphBytes(allHot) * ringEntries <= budget);
    // Typical grown world: 262 explored chunks, one neighbourhood hot.
    // Cold chunks are shared across the ring, so the estimate stays in
    // low MiB per ring, not per graph.
    const grown = graph({
        hotChunks: 25,
        coldChunks: 237,
        participants: 2,
        activeRocks: 170,
        shards: 20,
    });
    assert.ok(estimateMineGraphBytes(grown) * ringEntries < 16 * 1024 * 1024);
    // Fresh-world scale estimates in low MiB, not token bytes.
    const fresh = graph({
        hotChunks: 25,
        coldChunks: 15,
        participants: 2,
        activeRocks: 170,
        shards: 0,
    });
    const freshEstimate = estimateMineGraphBytes(fresh);
    assert.ok(freshEstimate > 256 * 1024 && freshEstimate < 1024 * 1024);
});
