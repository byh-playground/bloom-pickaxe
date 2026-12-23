# BLOOM 공통 린트 도입 기록 — 2026-12-23 (v1.6.1)

퀄리티 불합격 수정 4단계. 공통 프리셋(bloom-reference
`tools/bloom-lint`)을 곡갱이에 도입했다. 고정 복사본과 해시는
`tools/bloom-lint/README.md`, 프로필은 `eslint.bloom.config.mjs`
(`src/world` 결정론 시뮬레이션 경계, `src/**` 브라우저 경계).

## 게이트 방식

- `npm run check`에 `lint:bloom`(변경 파일 모드)을 포함했다. 프리셋
  설계대로 PR에서 변경한 JS 파일 전체의 프리셋 오류가 차단되고,
  손대지 않은 레거시 파일은 다른 PR을 막지 않는다.
- `npm run lint:bloom:all`은 전수 부채를 보여주는 별도 명령이다.
  머지 게이트가 아니다.

## 전후 수치 (전수, --all)

| 시점 | 오류 | 경고 |
| --- | ---: | ---: |
| 도입 전 (v1.6.0) | 116 | 0 |
| 도입 후 (v1.6.1) | 107 | 0 |

규칙별(도입 전): 인지 복잡도 64, 함수 길이 41, 파일 길이 4,
이유 없는 빈 catch 7. 확장 사다리 경고는 3단계에서 6→0이 됐다.

이번에 파일 단위로 완전히 정리한 6개 파일(동작 변경 없음):
`src/world/expedition.js`, `src/world/spawn.js`,
`src/world/state-codec.js`, `src/render/metrics.js`,
`src/online/simulation-runtime.js`, `src/main.js`.
spawn은 섹터 슬롯 출력 408개 케이스가 리팩토링 전후 동일함을
스크립트로 대조했고, 나머지는 기존 테스트(49개)로 증명했다.

## 남은 부채 107건과 이유

| 파일 | 오류 | 성격 |
| --- | ---: | --- |
| src/render/view.js | 38 | 4,958줄, createMineView 클로저 3,972줄 |
| src/world/world.js | 21 | createMineWorld 클로저, 복잡도 96·102 함수 |
| server/room-core.js | 8 | createMineRoom 클로저 544줄, 빈 catch 2 |
| server/cloudflare/worker.js | 8 | proxy/핸들러 분해 필요, 빈 catch 5 |
| src/game.js | 7 | createGameSession 클로저 |
| src/world/physics.js | 6 | castPolygon 복잡도 49, 결정론 핵심 |
| src/ui/menu-art.js | 4 | mountMenuArt 클로저 |
| src/render/playback.js | 4 | createPlayback 클로저 |
| src/ui/sound.js | 3 | createSound 클로저 |
| src/online/client.js | 3 | createOnlineClient 클로저 |
| src/online/replica.js | 2 | createMineReplica 클로저 |
| server/local.js | 2 | startLocalMine 분해 필요 |
| src/render/visual-floor.js | 1 | createVisualFloor 142줄 |

규칙을 끄거나 파일 단위 예외를 넣지 않았다. 남은 파일은 대부분
팩토리 클로저 안에 상태와 내부 함수가 함께 있어, 함수 길이·복잡도를
맞추려면 상태 객체 추출 같은 파일 단위 리팩토링이 필요하고,
world/physics는 결정론 해시 대조를 붙인 전용 PR로 해야 한다.
변경 파일 게이트가 켜져 있어, 이 파일들을 건드리는 다음 PR은 해당
파일을 함께 정리해야 통과한다. 정리 순서는 worker.js(빈 catch 포함)
→ local.js → replica/client → playback/sound/menu-art →
game/room-core → physics/world/view 순을 권장한다.
