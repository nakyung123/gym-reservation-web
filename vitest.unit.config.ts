import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// DB가 필요 없는 순수 함수/모듈 단위 테스트 전용 vitest 설정.
//
// 기본 vitest.config.ts는 tests/setup-db.ts를 거치며 prisma client를 import하고
// beforeEach에서 테스트 DB(gym_reservation_test)에 접근한다. 따라서 DB가
// 떠 있어야만 어떤 테스트도 돌릴 수 있다.
//
// 이 설정은 setup-db를 스킵해 DB 미기동 환경에서도 단위 테스트만 빠르게 돌릴 수 있게 한다.
// setup-env는 거친다. 셸에서 물려받은 외부 서비스 값(Slack webhook 등)을 지워 테스트가 실제로
// 외부에 요청을 보내지 않게 하기 위해서다(prisma client는 import하지 않는다).
// 기존 vitest.config.ts와 npm run test 정책은 그대로다.
//
// 새 unit 테스트를 추가할 때는 include 목록을 명시적으로 확장한다.
// 잘못된 파일이 자동 매치돼 DB 의존을 끌고 오는 일을 막기 위해서다.

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./tests/setup-env.ts"],
    include: [
      "src/lib/server/admin-page-auth.test.ts",
      "src/lib/server/admin-auth.test.ts",
      "src/lib/server/api-error-response.test.ts",
      "src/app/api/auth/login-id-by-email/route.test.ts",
      "src/components/auth/auth-action-view.test.tsx",
      "src/lib/admin/admin-auth-headers.test.ts",
      "src/lib/admin/admin-gym-client.test.ts",
      "src/lib/admin/admin-overview-client.test.ts",
      "src/lib/admin/admin-reservation-client.test.ts",
      "src/lib/admin/admin-reservation-slot-client.test.ts",
      // DB 불필요(firebase/auth 모킹). 메시지/매핑 회귀를 로컬 test:unit에서 잡기 위해 포함.
      "src/lib/firebase-email-auth.test.ts",
      "src/lib/firebase-password-update.test.ts",
      "src/lib/password-policy.test.ts",
      // 일일 리포트: 순수 타임존/메시지 로직 + cron 가드(모킹). DB 의존 집계 테스트는
      // daily-report.test.ts에 있고 그건 full suite(npm run test) 전용이라 여기 넣지 않는다.
      "src/lib/server/daily-report-format.test.ts",
      "src/app/api/cron/daily-report/route.test.ts",
      // 예약 이벤트 알림: 메시지 빌더 + best-effort 격리(notify-slack 모킹).
      "src/lib/server/reservation-notify.test.ts",
      // AI 브리핑(레이어2): PII 스크럽 + SDK 모킹으로 프롬프트/파싱/폴백 검증.
      "src/lib/server/ai-brief.test.ts",
      // 예약/정산 원장(Phase 4): googleapis/prisma 모킹으로 행 매핑·full-replace·가드 검증.
      "src/lib/server/sheets-ledger.test.ts",
      "src/app/api/cron/ledger-sync/route.test.ts",
      // FAQ 안내봇(Phase 5): 입력 캡/system 구성/키 가드(faq-bot), 3단 rate limit·fail-closed(route),
      // 위젯 상태 전이(jsdom). SDK·rate-limit·fetch 모킹으로 DB/네트워크 없이 검증.
      "src/lib/server/faq-bot.test.ts",
      // 조회 도구의 보안 불변식(대상 uid를 모델이 못 고름·쓰기 도구 없음)과 실패 처리.
      "src/lib/server/faq-tools.test.ts",
      "src/app/api/faq-chat/route.test.ts",
      "src/components/faq/faq-chat-widget.test.tsx",
      // 답변 마크다운(볼드·불릿) 파싱 — 위젯이 평문으로 찍어 별표가 노출되던 회귀 방지.
      "src/lib/faq-chat-markdown.test.ts",
      // 공개 데모 계정 판별 — 미설정이 기본(아무 동작도 안 바뀜)이라는 불변식.
      "src/lib/server/demo-account.test.ts",
      // 공지사항 SSOT(정적 데이터) 정렬/조회.
      "src/lib/notices.test.ts",
      // 종목별 인원(정원) SSOT: clamp/검증/합산가 — 순수 함수, DB 무관.
      "src/lib/sport-capacity.test.ts",
      // 시설 찾기 필터 리듀서: cascade·resetPage 불변식·정렬 순환 — 순수 함수, DB 무관.
      "src/components/gym/gym-filters-reducer.test.ts",
      // 공개 문의 게시판(VOC): rate limit(create per-IP / verify per-IP·per-post)·fail-closed·
      // dedup 통과·검증. checkRateLimit·repository 모킹으로 DB/네트워크 없이 검증.
      "src/app/api/voc/route.test.ts",
      "src/app/api/voc/[id]/verify/route.test.ts",
      // 모든 CREATE TABLE 에 RLS 를 켜는 문장이 있는지 마이그레이션 파일만 읽어 검사한다(DB 무관).
      "tests/migrations-rls.test.ts",
      // 테스트 실행 중 외부 서비스 값이 지워지는지(tests/setup-env.ts) — 이 설정도 setup-env 를 거치므로 함께 검사한다.
      "tests/external-env-guard.test.ts",
      // 로그인 외부 요청(카카오·네이버 OAuth)의 응답 해석과 시간 제한. fetch 대역, DB 무관.
      "src/lib/server/oauth/kakao-provider.test.ts",
      "src/lib/server/oauth/naver-provider.test.ts",
      // 아이디 로그인·아이디 찾기의 Firebase REST 요청 시간 제한. fetch 대역, DB 무관.
      "src/lib/server/firebase-password-verify.test.ts",
      // 화면용 체육관 읽기 캐시: provider 경유·태그/만료 옵션·만료 실패 격리. next/cache·provider 모킹, DB 무관.
      "src/lib/server/cached-gym-repository.test.ts",
      // 현장 QR 체크인: 토큰 서명·만료·코드 대조(키는 stubEnv), 체크인 구간(KST)·형식 검사. DB 무관.
      "src/lib/server/checkin-token.test.ts",
      "src/lib/checkin-rules.test.ts",
      // 오류 수집(Sentry): 개인정보 지우기, DSN 없으면 꺼짐·응답 뒤 전송. Sentry SDK 대역, 네트워크 무관.
      "src/lib/server/sentry-options.test.ts",
      "src/lib/server/error-reporting.test.ts",
      // 관리자 슬롯 관리 화면 회귀: 조회·행 저장·일괄 적용·충돌·늦은 응답 무시. API client 모킹, jsdom.
      "src/components/admin/admin-reservation-slots-form.test.tsx",
      // 고객 메일: Resend 호출(fetch 대역)·메일 내용·발송 흐름(Firebase·DB·발송기 대역). DB 무관.
      "src/lib/server/email-sender.test.ts",
      "src/lib/server/reservation-email.test.ts",
      "src/lib/server/payment-attention-notify.test.ts",
    ],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@tests": fileURLToPath(new URL("./tests", import.meta.url)),
      // server-only 가드는 노드 환경에서 무력화. 기본 config와 동일.
      "server-only": fileURLToPath(
        new URL("./tests/server-only-stub.ts", import.meta.url),
      ),
    },
  },
});
