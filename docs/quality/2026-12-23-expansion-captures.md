# 확장 캡처 정렬 기록 — 2026-12-23 (v1.6.0)

QLT-012 진행도 캡처 정렬 테스트 첫 기록이다. 사다리 표는
`spec/expansion-ladder.md`, 판정 루브릭은 bloom-reference
`quality/rubric/expansion.md` 버전 1이다.

## 방법

- 수집: `npm run quality:captures -- --out docs/quality/captures-2026-12-23`
  (`scripts/quality-captures.mjs`). 결정론 온라인 월드(seed 17)를 조향
  봇이 시작 채굴터→구리 협곡→철 능선→황금 협곡→귀환 캠프 순으로
  걸어가 스냅샷을 뜨고, 실제 렌더러(`createMineView`)가 모바일
  뷰포트 390×844에서 해당 단계 곡괭이 등급으로 그린다.
- 플레이어 등급은 스냅샷에서 단계에 맞춘 값이다. 실제 플레이로 등급을
  올려 도달한 캡처가 아니며, 구역 도달만 봇 이동으로 이뤄졌다.
- PNG 실물은 재생성 가능해 레포에 넣지 않는다(`.gitignore`). 캡처
  목록 `captures-2026-12-23/captures.json`과 아래 해시가 기록이다.
  - p0-starter.png `57d119b54b31c00f723a9cba5b0a7a8d`
  - p25-copper.png `d803443bd5d75662fd086a7e72e7dc4a`
  - p50-iron.png `62be8c84a1cf4d4a221bc64595712970`
  - p75-gold.png `7b510a3886f12bd5dd3a575aeb6881c4`
  - p100-return.png `9e1dcc9d05f910a9ca9d2a39f8a8e2f5`

## 정렬 테스트 (자가 판정)

GameKit `quality-gate` CLI(v0.72.0 dist)로 섞고 채점했다.

- shuffle seed 20261223:
  `["p50-iron","p25-copper","p100-return","p75-gold","p0-starter"]`
- 제출 순서(구현자 자가 판정): p0→p25→p50→p75→p100
- score: exact true, correct_positions 5/5, pair_accuracy 1,
  inversions 0

판정 근거: 시작 초원(회색 돌)→구리 협곡(갈색 지형·구리 바위)→철 능선
(청회색 지형·슬랩 실루엣)→황금 협곡(금빛 아레나·첨탑)→귀환 캠프
(청록 캠프·다이아 첨탑 클러스터)로 구역 지형·빛·실루엣이 단계마다
바뀌어 순서가 읽힌다. 약한 구간은 p0↔p25로, 시작 지점에서도 구리
협곡이 화면에 들어와 두 캡처가 가장 비슷하다.

한계: 판정자가 구현자 본인이라 독립 판정이 아니고, 골든 통과 항목과의
쌍대 비교는 하지 않았다. 그래서 QLT-012 예외는 "정렬 테스트 없음"에서
"독립 판정·골든 쌍대 없음"으로 좁혀 유지한다(스탬프 참조).

## 모바일 터치 실측

헤드리스 Chromium 모바일 뷰포트(390×844, 터치)에서 `build:pages`
산출물(`_site`)을 서빙해 `?offline=1&seed=17`로 진입하고, CDP 터치
이벤트로 조이스틱 드래그를 넣었다. 드래그 전/중/후 스크린샷 해시가
모두 달랐고, 중 캡처에서 플레이어 이동과 금 간 돌 표시를 확인했다.
실기기 검증은 아니다. 온라인 헬스 체크는 샌드박스 네트워크에서
실패해 온라인 진입은 확인하지 못했다.
