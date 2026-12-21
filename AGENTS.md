# 곡갱이.io 개발 안내

작업 전 [BLOOM Reference AGENTS.md](https://github.com/byh-playground/bloom-reference/blob/main/AGENTS.md)와 [곡갱이.io PRD](docs/PRD.md)를 읽습니다. 게임 규칙·온라인 계약은 PRD와 해당 모듈을 원본으로 사용합니다.

- 월드는 결정론 인풋 릴레이입니다. 서버(`server/room-core.js`)는 시뮬레이션하지 않고 GameKit `multiplayer` 리전 틱 중계 호스트로 인풋을 예약·봉인해 중계만 합니다. 클라이언트는 소울모리와 같은 star-command 롤백(`createRollbackReplica`)으로 봉인보다 앞서 예측 실행해 로컬 인풋을 다음 프레임에 반영하고, 봉인 배치가 예측과 다르면 복원·재시뮬레이션합니다. 해시 보고와 체크포인트 기부는 예측 헤드가 아니라 확정 틱 상태로만 합니다. `src/world/` 시뮬레이션은 고정 30 TPS로 모든 클라이언트 복제본과 오프라인이 같은 시드·인풋으로 돌립니다. 월드 코드에 `Math.random`·`Date.now` 같은 비결정 요소를 넣지 않습니다. 규칙 수치와 렌더 연출을 동시에 바꾸지 않습니다.
- 온라인은 GameKit `multiplayer` 리전 틱 중계+롤백 싱크와 `game-server` 채널 좌석, `transport` 가용성/종료 코드 계약을 따릅니다. 늦은 입장은 체크포인트 기부 + 저널 꼬리, 디싱크는 해시 다수결 재동기화로 처리합니다. 프로토콜(`pickaxe-mine-3`)이나 제품 버전을 바꾸면 클라이언트·서버·`/health`가 함께 바뀌어야 합니다.
- GameKit 배포 파일(`src/vendor/gamekit/`, `scripts/vendor/gamekit/`)은 수동 수정하지 않습니다. 교체 시 정확한 태그, 커밋 및 해시(`gamekit.lock.json`)를 함께 올립니다.
- `npm ci`, `npm run check` 후 브라우저로 첫 진입과 영향받는 실제 장면(고정 seed)을 확인합니다. PR에 발표 버전과 검증 조건·미실행 범위를 기록합니다.
- 작업을 마치면 작업 브랜치에 커밋하고 원격 PR 브랜치에 푸시합니다. 배포도 원격에 반영된 커밋으로 진행합니다.
- 공개 클라이언트는 GitHub Pages, 온라인 서버는 Cloudflare Worker(`bloom-pickaxe`, `/health`와 `/multiplayer`)입니다. [배포 문서](docs/multiplayer-deployment.md)의 공통 CI/CD가 main에서 Worker 검증 후 Pages를 게시합니다. Cloudflare 인증은 byh-playground 조직 Actions secrets를 사용하며 게임별로 복제하지 않습니다.
- PM-016에 따라 `npm run build:pages`의 GameKit 브라우저 빌드와 공통 로더, 최종 산출물 검증을 거친 결과만 게시합니다.
