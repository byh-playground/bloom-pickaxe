import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { restCampLocal, upperGoldSector } from '../src/world/expedition.js';
import { oreTier, sectorSlots } from '../src/world/spawn.js';

test('확장 사다리: 귀환 캠프를 확정 다이아 클러스터가 둘러싼다', () => {
    const slots = sectorSlots(17, upperGoldSector.x, upperGoldSector.y);
    const cluster = slots.filter((slot) => slot.lode === 'return');
    assert.equal(cluster.length, 3);
    const camp = {
        x: upperGoldSector.x * 760 + restCampLocal.x,
        y: upperGoldSector.y * 600 + restCampLocal.y,
    };
    for (const slot of cluster) {
        assert.equal(
            oreTier(slot, () => 0.5),
            4,
            '다이아 확정 슬롯이어야 한다',
        );
        const dist = Math.hypot(slot.x - camp.x, slot.y - camp.y);
        assert.ok(dist > 90 && dist < 280, `캠프에서 수확 거리 안이어야 한다: ${dist}`);
    }
});

test('확장 사다리: 표 문서가 단계와 미달 표시를 담는다', () => {
    const ladder = readFileSync(new URL('../spec/expansion-ladder.md', import.meta.url), 'utf8');
    for (const stage of ['나무→돌', '돌→구리', '구리→철', '철→금', '금→다이아'])
        assert.ok(ladder.includes(stage), `단계 누락: ${stage}`);
    assert.ok(ladder.includes('미달'), '못 미치는 지점의 정직한 표시가 있어야 한다');
});
