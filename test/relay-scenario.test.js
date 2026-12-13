import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRelayHarness } from './relay-harness.js';
import { CHANNEL_JOIN_CLOSE_CODES } from '../src/vendor/gamekit/transport.js';

test('인풋 릴레이: 두 복제본이 같은 해시로 동기화된다', () => {
    const { makeClient, join, pulse } = createRelayHarness();
    const a = join(makeClient('광부 갑'));
    pulse(30);
    assert.ok(a.session.ready, '첫 입장자는 바로 준비돼야 한다');
    const b = join(makeClient('광부 을'));
    pulse(60);
    assert.ok(b.session.ready, '늦은 입장자는 체크포인트로 따라잡아야 한다');
    assert.equal(b.session.snapshot().others[0].name, '광부 갑');

    a.submitHeld(1, 0);
    b.submitHeld(0, 1);
    b.submitAttack();
    pulse(300);
    assert.equal(a.session.confirmedTick, b.session.confirmedTick);
    assert.equal(a.session.checkpoint().snapshot, b.session.checkpoint().snapshot);
    assert.equal(a.desyncs.length + b.desyncs.length, 0);
});

test('인풋 릴레이: 재접속하면 같은 플레이어로 체크포인트 복구된다', () => {
    const { makeClient, join, pulse } = createRelayHarness();
    const a = join(makeClient('광부 갑'));
    pulse(30);
    const b = join(makeClient('광부 을'));
    pulse(60);
    a.submitHeld(1, 0);
    b.submitHeld(0, 1);
    pulse(150);
    const playerId = b.playerId;
    const ticket = b.ticket;
    b.socket.close(1006);
    pulse(5);
    const resumed = makeClient('광부 을');
    resumed.ticket = ticket;
    resumed.playerId = playerId;
    join(resumed, { resume: true });
    pulse(120);
    assert.equal(resumed.playerId, playerId);
    assert.ok(resumed.session.ready);
    assert.equal(a.session.confirmedTick, resumed.session.confirmedTick);
    assert.equal(a.session.checkpoint().snapshot, resumed.session.checkpoint().snapshot);
});

test('인풋 릴레이: 버전 불일치는 4409로 거부된다', () => {
    const { makeClient, join } = createRelayHarness();
    const stale = join(makeClient('옛 광부'), { version: '0.0.0-stale' });
    assert.equal(stale.socket.closeCode, CHANNEL_JOIN_CLOSE_CODES.versionMismatch);
});

test('인풋 릴레이: 인풋 없는 플레이어가 채널을 멈추지 않는다', () => {
    const { makeClient, join, pulse } = createRelayHarness();
    const a = join(makeClient('광부 갑'));
    pulse(30);
    const silent = join(makeClient('조용한 광부'));
    pulse(60);
    const startX = a.session.snapshot().player.x;
    a.submitHeld(1, 0);
    // The silent player never submits; sealing must not wait for them.
    pulse(180);
    assert.ok(a.session.snapshot().player.x > startX + 30, '이동이 반영돼야 한다');
    assert.equal(a.session.confirmedTick, silent.session.confirmedTick);
    assert.equal(a.session.checkpoint().snapshot, silent.session.checkpoint().snapshot);
});

test('인풋 릴레이: 해시가 갈라지면 소수 쪽에 재동기화를 알린다', () => {
    const { makeClient, join, pulse } = createRelayHarness();
    const a = join(makeClient('광부 갑'));
    pulse(30);
    const b = join(makeClient('광부 을'));
    pulse(60);
    const c = join(makeClient('광부 병'));
    pulse(60);
    // Let A, B, C report the true hash at tick 150 through their replicas,
    // then forge a diverged report for the same tick from a fourth peer.
    pulse(200);
    const d = join(makeClient('광부 정'));
    pulse(60);
    d.send({ type: 'hash', tick: 150, hash: 'deadbeef' });
    pulse(10);
    assert.ok(d.desyncs.length > 0, '갈라진 복제본이 desync 통지를 받아야 한다');
    assert.equal(c.desyncs.length, 0);
    assert.equal(a.desyncs.length, 0);
    assert.equal(b.desyncs.length, 0);
});

test('인풋 릴레이: 이모트는 다른 플레이어에게만 간다', () => {
    const { makeClient, join, pulse } = createRelayHarness();
    const a = join(makeClient('광부 갑'));
    pulse(30);
    const b = join(makeClient('광부 을'));
    pulse(60);
    a.send({ type: 'emote', id: 1 });
    assert.equal(b.emotes.length, 1);
    assert.equal(b.emotes[0].playerId, a.playerId);
    assert.equal(a.emotes.length, 0);
});
