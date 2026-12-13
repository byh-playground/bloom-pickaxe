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
    // Checkpoint-cap scale: ~380 explored chunks, 24 players, rocks at
    // the fresh-world ratio (~6.75 per chunk). The SDK ring holds
    // windowTicks + 1 graphs; their estimate sum must fit the budget or
    // a mature channel would fail on history-capacity.
    const grown = {
        encoded: {
            fields: {
                chunks: { entries: new Array(380) },
                participants: { entries: new Array(24) },
                state: { fields: { rocks: { items: new Array(2565) } } },
            },
        },
    };
    const ringEntries = MINE_NETWORK_SETTINGS.rollback.windowTicks + 1;
    assert.ok(
        estimateMineGraphBytes(grown) * ringEntries <=
            MINE_NETWORK_SETTINGS.rollback.maxHistoryBytes,
    );
    // Fresh-world scale estimates in low MiB, not token bytes.
    const fresh = {
        encoded: {
            fields: {
                chunks: { entries: new Array(40) },
                participants: { entries: new Array(2) },
                state: { fields: { rocks: { items: new Array(270) } } },
            },
        },
    };
    const freshEstimate = estimateMineGraphBytes(fresh);
    assert.ok(freshEstimate > 256 * 1024 && freshEstimate < 1024 * 1024);
});
