# 곡갱이.io 온라인 배포

## 목차

- [구성](#구성)
- [배포 순서](#배포-순서)
- [기존 서버에서의 전환](#기존-서버에서의-전환)
- [수동 확인](#수동-확인)

## 구성

- 클라이언트: GitHub Pages (`https://byh-playground.github.io/bloom-pickaxe/`). `scripts/build-pages.mjs`가 GameKit 해시·버전·Worker 주소 정합성을 검증하고 `_site/`를 만든다. GameKit `buildPwaSimulationAssets`가 자체 완결형 시뮬레이션 런타임과 고정 SDK 호스트를 콘텐츠 해시 URL로 발행하고, `buildPwaRelease`가 해당 릴리스 자산만 연결한다.
- 서버: Cloudflare Worker `bloom-pickaxe` (`https://bloom-pickaxe.byh-playground.workers.dev`). Durable Object `PickaxeRoom`이 채널별 인풋 릴레이를 돌리고(월드 시뮬레이션 없음), 디렉터리 DO가 채널 배정을 직렬화한다. `GET /health`, `GET /multiplayer`(WebSocket)를 제공한다.
- 인증: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`은 byh-playground 조직 Actions secrets에 한 번만 등록한다. 게임 레포로 복제하지 않는다. 조직 secrets 접근 정책에 이 레포가 포함돼 있어야 한다.
- 전제: GitHub Pages 소스(Settings > Pages > Build and deployment > Source)가 GitHub Actions로 설정돼 있어야 한다. 브랜치 배포 방식이면 pages job이 단계 없이 실패한다 (2026-12-13 실제 사례).

## 브라우저 시뮬레이션

- 온라인의 소켓·입력·예측·롤백·상태 기부와 오프라인 연습의 월드 틱은 같은 GameKit 호스트 팩토리에서 실행한다. 격리 페이지에서는 SAB, 격리되지 않은 페이지에서는 Transferable, 브라우저가 Worker를 실행하지 못하면 같은 런타임을 inline으로 실행한다. 권위 런타임이 이미 시작된 후 실패하면 다른 런타임을 몰래 열지 않는다.
- 메인 스레드는 입력 장치·카메라·보간·Canvas·HUD·사운드·저장만 소유한다. 표시 프레임은 주변 오브젝트로 제한하며, 돌 윤곽 변화와 일회성 연출 마크는 별도 이벤트로 전달한다. 월드 체크포인트와 롤백 그래프는 화면으로 복사하지 않는다.
- 온라인 서버는 기존 입력 릴레이만 수행하며 `pickaxe-mine-3`와 3바이트 입력을 유지한다. 제품 버전이 다른 브라우저와 같은 방에 참가하지 않는 운영 규칙은 동일하다.

## 배포 순서

`.github/workflows/pages.yml`이 BLOOM 공통 워크플로를 연결한다.

1. PR에서 자격증명 없이 `npm run check`와 Worker 번들 dry-run을 검사한다. Pages는 Worker 자산 생성 → GameKit 브라우저 빌드 → PWA 버전 설정 → 배포 파일 검증을 순서대로 실행한다. 배포하지 않는다.
2. main 머지: 서버 경로가 바뀌었으면 Worker를 먼저 배포(또는 재사용)한다.
3. 공개 `/health`의 프로토콜·버전·커밋과 실제 WebSocket 입장/퇴장/버전 거부(`npm run smoke:relay`)를 확인한다.
4. 통과한 경우에만 Pages를 게시한다. 실패하면 Pages를 중단한다. Worker 자동 롤백은 없으므로, 호환 수정 커밋을 main에 다시 반영해 복구한다.

서버와 클라이언트를 함께 바꾸는 릴리스는 같은 소스로 검증한다. 프로토콜·버전이 다르면 온라인 입장은 의도대로 거부된다.

## 기존 서버에서의 전환

v1.0.0 이전 클라이언트는 자체 프로토콜(`/api/online`, `/play`)로 같은 Worker 이름을 썼다. 운영 중인 서비스가 아니므로 전환은 단순하다.

1. 이 PR을 main에 머지하면 CI가 Worker를 새 서버로 교체하고, 검증 후 Pages를 게시한다.
2. 교체 순간부터 구 클라이언트는 온라인에 입장할 수 없다(프로토콜 불일치). 오프라인 연습은 계속 동작한다.
3. 별도 주소의 후보 Worker가 필요하면 `wrangler.toml`의 `name`과 `index.html`의 health 메타를 함께 바꿔 배포한 뒤, 검증 후 원래 이름으로 되돌린다.

## 수동 확인

```sh
npm run check:worker   # Worker 번들 dry-run (자격증명 불필요)
RELAY_HEALTH_URL=https://bloom-pickaxe.byh-playground.workers.dev/health npm run smoke:relay
npm run serve:multiplayer   # 로컬 서버 + 클라이언트
```

Pages 게시 실패 시: Worker만 새 버전이 되고 사이트가 옛 버전으로 남으면 엄격 버전 일치 계약 때문에 온라인 입장이 막힌다. 워크플로를 재실행하거나 문서 커밋으로 재배포를 트리거해 사이트·서버 버전을 맞춘다.

2026-12-23 v1.4.0 배포에서 Worker 배포 직후 admission 검증(`smoke:relay`)이 한 번 실패해 Pages가 건너뛰어졌다. 같은 스모크를 운영 health 대상으로 로컬 재실행하면 통과하므로 전파 타이밍 문제로 보고, 이 문서 커밋으로 재배포를 트리거한다.

2026-12-23 v1.5.0 배포에서도 Worker는 1.5.0으로 올라갔으나 Pages가 옛 버전(1.4.0)에 남아, 같은 스모크 로컬 통과를 확인한 뒤 이 문서 커밋으로 재배포를 트리거한다.
