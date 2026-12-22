# 곡갱이.io · PICKAXE.IO

돌 쪽으로 움직이면 자동으로 금이 가고, 대시로 밀어붙이면 한 번에 연쇄로 파쇄됩니다. 광물을 모아 곡괭이를 강화하고, 다른 광부들과 같은 채굴터에서 대광맥 원정에 도전하는 브라우저 채굴 게임입니다.

[브라우저에서 플레이](https://byh-playground.github.io/bloom-pickaxe/)

## 핵심 특징

- **#MoveToMine · 이동이 곧 채굴, 대시가 곧 파쇄:** 돌 쪽으로 이동하면 자동으로 금이 가고, 금 간 돌에 대시(또는 밀어붙이기)하면 전량 수확하며 주변 광물까지 연쇄로 무너집니다. 조각은 자석처럼 빨려 들어옵니다.
- **#GearUp · 곡괭이 강화:** 돌 → 구리 → 철 → 금 → 다이아. 등급마다 스윙이 빨라지고 대시 쿨다운이 줄며 램이 멀리 굴러갑니다. 상위 광물은 그 등급 곡괭이부터 캘 수 있습니다.
- **#SharedMine · 공유 채굴터:** 온라인에서는 채널당 최대 24명이 같은 월드에서 채굴하고, 파쇄 순위를 겨룹니다. 서버는 월드를 돌리지 않고 인풋만 중계하며, 모든 클라이언트가 같은 결정론 월드를 각자 시뮬레이션합니다(GameKit 리전 틱 중계 + 롤백 예측으로 인풋이 바로 반영됩니다). 끊겨도 30초 안에 돌아오면 자리를 이어받습니다.
- **#GoldExpedition · 대광맥 원정:** 금 곡괭이를 갖추면 대광맥 보스의 갑판을 벗기고 핵을 깨는 원정이 열립니다.

## 조작

| 환경   | 이동·자동 채굴 | 대시 파쇄            | 이모트   |
| ------ | -------------- | -------------------- | -------- |
| PC     | WASD / 방향키  | 클릭 / Space / Shift | 숫자 1~5 |
| 모바일 | 왼쪽 스틱      | 오른쪽 큰 버튼       | 💬 버튼  |

## 로컬 실행

```sh
npm ci
npm run serve:multiplayer   # 정적 클라이언트 + 온라인 서버를 함께 실행
```

콘솔에 출력되는 로컬 URL을 열면 온라인 채굴터에 입장합니다. 서로 다른 브라우저 프로필에서 열면 같은 채널에서 만납니다. 서버 없이 혼자 연습하려면 메뉴에서 **혼자 연습**을 고르거나 `?offline=1`을 붙이세요. `?seed=숫자`로 오프라인 월드를 고정할 수 있습니다.

## 구조

- `src/world/` — 결정론 월드 시뮬레이션(규칙·스폰·원정·기하·체크포인트 직렬화). 온라인 복제본과 오프라인 클라이언트가 공유합니다.
- `src/render/` — Canvas 렌더러. `src/ui/` — 메뉴·HUD·터치 조작. `src/online/` — 온라인 클라이언트와 공유 네트워크 설정.
- `src/vendor/gamekit/` — BLOOM GameKit 배포물(수동 수정 금지, `gamekit.lock.json`으로 고정).
- `server/` — 인풋 릴레이 룸 코어, 로컬 서버, Cloudflare Worker(Durable Object). 월드 시뮬레이션은 없습니다.
- `docs/PRD.md` — 기획·규칙·온라인 계약 원본. `docs/multiplayer-deployment.md` — 배포 절차.

[기획 및 검수 기준](docs/PRD.md) · [BLOOM GameKit](https://github.com/byh-playground/bloom-gamekit) · [BLOOM Reference](https://github.com/byh-playground/bloom-reference)

## 앱 설치

메인 화면의 **앱 설치**를 누르세요. iPhone/iPad는 Safari에서 **공유 → 홈 화면에 추가**를 선택하세요. 오프라인 연습은 설치 후 온라인으로 한 번 열어 두면 됩니다. 온라인 채굴에는 연결이 필요합니다.

## 브라우저 배포 검증

PM-016에 따라 Pages는 GameKit v0.69.13로 브라우저 모듈을 묶고 공통 로더를 삽입한 뒤 배포 파일을 검사합니다. 배포 폴더를 새로 준비한 후 검사에 통과한 결과만 게시합니다. 소스 개발 서버에서는 원본 모듈을 직접 실행할 수 있습니다.

로컬에서는 GameKit의 같은 태그에서 `browser-build.mjs`와 `browser-loader.js`를 `.browser-kit/`에 준비한 뒤 아래 명령을 실행합니다.

```sh
npm install --prefix .browser-kit --ignore-scripts --no-package-lock --no-save esbuild@0.28.2
npm run build:pages
```
