# E2E 테스트 (Playwright)

빌드한 앱을 실제 브라우저로 돌려 사용자 흐름을 검증한다. PR마다 CI의 `E2E (Playwright)` job이 실행한다.

| 파일 | 시나리오 |
|---|---|
| `browse.spec.ts` | 시설 목록 → 검색바로 시설 선택 → 상세 |
| `reserve.spec.ts` | 로그인 → 예약 위저드(종목·날짜·시간·인원·연락처·약관·결제수단) → 예약 내역에서 취소 |
| `checkin.spec.ts` | 고객 마이페이지 QR → 직원 체크인 화면에 **가짜 카메라**로 비춰 스캔 / 6자리 코드 입력 |

## 구성

- **로그인**: 실제 Firebase가 아니라 Firebase Auth 에뮬레이터(`demo-gym-e2e` 프로젝트)를 쓴다.
  `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST`(브라우저)·`FIREBASE_AUTH_EMULATOR_HOST`(서버)가 있을 때만 붙는다.
  운영 배포(`VERCEL_ENV=production`)에 이 값이 있으면 `scripts/check-admin-env.mjs`가 빌드를 막는다.
- **DB**: 이름에 `_e2e`가 들어간 Postgres만 쓴다(`e2e/seed.mjs`가 검사). 시설은 seed가, 사용자·예약은 각 시나리오가 만든다.
- **체크인 예약**: 예약 화면은 지난 시각을 받지 않으므로, 체크인 시나리오는 "지금 시작한" 예약을 DB에 바로 넣는다.
- **가짜 카메라**: `support/fake-camera.ts`가 `getUserMedia`를 캔버스 영상으로 바꾸고, 고객 화면의 QR SVG를 그 캔버스에 그린다.

## 로컬 실행

CI(`.github/workflows/ci.yml`의 `e2e` job)와 같은 환경변수를 셸에 넣은 뒤:

```bash
npx prisma migrate deploy && node e2e/seed.mjs
npm run build
npx -y firebase-tools@14 emulators:exec --only auth --project demo-gym-e2e --config e2e/firebase.json "npx playwright test"
```

실패하면 CI 실행 화면의 Artifacts에서 `playwright-report`(스크린샷·trace)를 받아 `npx playwright show-report`로 본다.
