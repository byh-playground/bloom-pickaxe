# BLOOM 공통 린트 (고정 복사본)

`preset.mjs`와 `run.mjs`는 bloom-reference `tools/bloom-lint`의 고정
복사본이다. 실행 시 원격 최신 코드를 받지 않는다.

- 원본 커밋: `8d7f549217791360502d8379ff8c84a2ed57c3e6`
  (파일 최종 변경 커밋 `aba16a7`)
- `preset.mjs` SHA-256:
  `cbce04ac980d55ebfed816f9b9e3f57219aa2a81fb9c42864ba7b69080067d3b`
- `run.mjs` SHA-256:
  `774e11e7356fcfa2d0050d04857b9a6b68eee4040d1cd190c4169e3448192305`

갱신할 때는 원본 커밋과 해시를 함께 올리고, `npm run lint:bloom:all`로
전수 영향 범위를 확인한다.

## 실행

- `npm run lint:bloom` — main과의 merge-base 이후 변경한 JS 파일만
  검사한다. PR에서는 변경 파일의 프리셋 오류가 차단된다(프리셋 설계).
  `npm run check`에 포함된다.
- `npm run lint:bloom:all` — 전수 검사. 손대지 않은 레거시 부채를
  그대로 보여주는 별도 명령이며 머지 게이트가 아니다.

레거시 부채 현황과 정리 순서는 `docs/quality/2026-12-23-bloom-lint.md`
참조.
