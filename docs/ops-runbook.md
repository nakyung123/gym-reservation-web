# 운영 Runbook

운영자가 배포·복구·권한 관리를 실수 없이 수행하기 위한 절차서다. 코드 동작과 1:1로
맞춰 작성했으며, 동작이 바뀌면 이 문서도 함께 갱신한다.

- 대상: 이 서비스를 운영/배포하는 사람.
- 환경: Vercel(앱) + Supabase Postgres(운영 DB, Seoul) + Firebase Auth.
- 로컬 OS 기준 명령은 PowerShell(Windows)을 사용한다.

## 비밀 취급 원칙 (먼저 읽기)

- 이 문서에는 **비밀값 원문을 적지 않는다.** 변수명과 "어디서 가져오는지"만 적는다.
- 서비스 계정 JSON, `FIREBASE_ADMIN_PRIVATE_KEY`, OAuth client secret, `RATE_LIMIT_HMAC_SECRET`, `CHECKIN_TOKEN_SECRET`,
  DB 접속 URL은 로그·캡처·채팅·커밋에 절대 노출하지 않는다.
- PowerShell에 운영 비밀을 임시 주입했으면 **작업 직후 변수를 비운다**(`$env:X = $null`).
- `.env.local`, `.env`, `.env.test.local`, `./secrets/*`는 커밋하지 않는다.

---

## 1. 관리자 권한(admin custom claim) 부여·회수

### 권한 계층 (혼동 주의)

이 서비스의 관리자 보호는 **완전히 분리된 두 계층**이다. 둘은 서로 자격을 공유하지 않는다.

| 계층 | 보호 대상 | 자격 | 구현 |
|---|---|---|---|
| 페이지 1차 잠금 | `/admin`, `/admin/*` 화면 | `ADMIN_PAGE_USER` / `ADMIN_PAGE_PASSWORD` (Basic Auth) | `src/proxy.ts` |
| API 권한 | `/api/admin/*` | Firebase ID token + custom claim `admin === true` | `src/lib/server/admin-auth.ts` |

운영 관리자 계정에는 **배포 전에 custom claim `admin=true`가 부여되어 있어야** API가 동작한다.
Basic Auth만으로는 `/api/admin/*`를 호출할 수 없다.

### 부여

대상 사용자의 Firebase `uid`가 필요하다(Firebase Console → Authentication → Users).

```powershell
# 로컬 .env.local 자격으로 실행 (npm alias가 dotenv -e .env.local 주입)
npm run admin:grant-claim -- <uid>
```

운영 Firebase 프로젝트 자격으로 한 번 돌릴 때는 자격을 임시 주입한 뒤 스크립트를 직접 실행한다.

```powershell
# 옵션 ㄴ: 환경변수 3개 주입 (작은따옴표 필수, PRIVATE_KEY는 \n 그대로)
$env:FIREBASE_ADMIN_PROJECT_ID   = '<project-id>'
$env:FIREBASE_ADMIN_CLIENT_EMAIL = '<client-email>'
$env:FIREBASE_ADMIN_PRIVATE_KEY  = '<private-key>'
node scripts/grant-admin-claim.mjs <uid>
# 끝나면 즉시 비운다
$env:FIREBASE_ADMIN_PROJECT_ID = $null
$env:FIREBASE_ADMIN_CLIENT_EMAIL = $null
$env:FIREBASE_ADMIN_PRIVATE_KEY = $null
```

옵션 ㄱ(서비스 계정 JSON 경로)을 쓰려면 `$env:GOOGLE_APPLICATION_CREDENTIALS = '<json 경로>'`만
주입하고 같은 방식으로 실행한다.

### 회수

```powershell
node scripts/grant-admin-claim.mjs <uid> --revoke
```

회수는 claim 삭제 + **refresh token 무효화**(`revokeRefreshTokens`)까지 수행한다.
서버가 `verifyIdToken(token, true)`로 회수 여부까지 검사하므로(`admin-auth.ts:43`),
이미 발급된 ID token도 즉시 차단된다.

### 반영 확인

- 부여/회수는 즉시 Firebase에 반영되지만, **해당 계정의 현재 ID token에는 자동 반영되지 않는다.**
- 반영하려면 해당 계정이 **재로그인**하거나 클라이언트에서 `getIdToken(true)`로 강제 갱신한다.
- 부여 검증: 그 계정으로 `/admin` 진입 후 관리자 화면 데이터(예약/시설 목록)가 로드되면 API 권한이 통과한 것.
- 회수 검증: 회수 직후 그 계정의 `/api/admin/*` 호출이 `401`(토큰 회수됨) 또는 `403`(claim 없음)이 되는지 확인.

### 주의

- claim은 `{ admin: true }` **불리언만** 인정한다. 문자열 `"true"`는 통과하지 못한다.
- 스크립트는 기존 다른 custom claim을 보존하고 `admin` 키만 갱신한다.
- 비밀값(키/토큰/이메일)은 출력하지 않는다. 화면에는 대상 uid와 결과 상태만 나온다.

---

## 2. App Check (reCAPTCHA v3) enforce 전/후 확인

App Check는 **점진 도입** 설계다. 키가 있으면 클라이언트가 자동으로 토큰을 첨부하고,
없으면 조용히 skip하며 기존 Auth 흐름은 그대로 동작한다(`src/lib/firebase-client.ts:28-44`).
**enforce(차단) 전환은 코드가 아니라 Firebase Console에서** 켠다.

### 도입 순서 (권장)

1. **키 등록** — Firebase Console → App Check → reCAPTCHA v3 공급자 등록 → 사이트 키 발급.
2. **배포** — Vercel 운영 env에 `NEXT_PUBLIC_RECAPTCHA_V3_SITE_KEY`(공개 키) 추가 → 재배포.
   이 값은 `NEXT_PUBLIC_` 빌드타임 인라인이라 **추가 후 재배포해야** 클라이언트 번들에 들어간다.
3. **모니터링 (며칠)** — Firebase Console → App Check → 각 API(Identity Toolkit 등)의
   **verified 요청 비율**을 본다. 정상 사용자 트래픽이 거의 100% verified로 잡힐 때까지 기다린다.
4. **enforce ON** — verified 비율이 충분히 높고 unverified가 실제 공격/봇으로 판단되면,
   Console에서 해당 API의 **Enforce**를 켠다.

### enforce 전 점검

- Vercel **운영** env에 `NEXT_PUBLIC_RECAPTCHA_V3_SITE_KEY`가 실제로 들어 있고, 그 키로 재배포됐는가.
- 모든 인증 흐름이 `getFirebaseClient()`(=App Check 초기화 경유)를 타는가. (직접 `getAuth` 우회 금지)
- Firebase Console verified 비율이 며칠간 안정적으로 높은가.

### enforce 후 점검 / 롤백

- 전환 직후 로그인/예약 흐름이 정상인지 직접 1회 확인한다.
- 인증 실패가 급증하면 = 정상 클라이언트가 토큰을 못 보내고 있다는 신호다.
- **롤백은 즉시 가능**: Console에서 해당 API의 **Enforce를 끄면** 재배포 없이 복구된다.
  (코드 변경/배포 불필요)
- 초기화 실패는 throw하지 않고 `console.warn("[app-check] ...")`만 남긴다. enforce 전에는
  Auth가 계속 동작하지만, enforce 후에는 토큰 미첨부 호출이 Firebase에서 차단되므로
  enforce 전에 반드시 verified 비율을 확인한다.

---

## 3. Supabase RLS 상태 점검

### 현재 정책

- 모든 도메인/메타 테이블에 **RLS 활성 + 정책 0건 = deny default**.
  anon / authenticated PostgREST 직접 접근은 전부 거부된다.
- **FORCE ROW LEVEL SECURITY는 쓰지 않는다.** Prisma는 table owner(Supabase pooler `postgres` role,
  BYPASSRLS)로 접근하므로 RLS의 영향을 받지 않는다. FORCE를 켜면 Prisma 트래픽 전체가 막힌다.
- 근거 마이그레이션: `20260526124231_enable_rls_deny_default`,
  `20260526132907_enable_rls_prisma_migrations`, `20260526163837_add_rate_limit_bucket`,
  `20261205120000_enable_rls_missing_tables`(빠져 있던 `admin_access_logs`, `inquiries`,
  `notice_views`, `voc_posts` 를 켬. 운영에서 꺼진 것을 2026-12-05 에 확인).

### RLS가 켜져 있어야 하는 테이블

public 스키마의 모든 테이블(2026-12-05 기준 20개). 목록은 손으로 적지 않는다.
`tests/migrations-rls.test.ts` 가 마이그레이션의 모든 `CREATE TABLE` 에 RLS 를 켜는 문장이
있는지 검사한다(CI 와 `npm run test:unit`). FORCE 와 `CREATE POLICY` 가 없는지도 같은 파일이 본다.
`_prisma_migrations` 는 Prisma 가 만들어 검사 대상이 아니며 `20260526132907_enable_rls_prisma_migrations`
가 켠다. 운영 DB 의 실제 상태는 아래 점검 SQL (2) 로 본다.

### 점검 SQL (Supabase → SQL Editor에서 실행)

```sql
-- (1) public 스키마 모든 테이블의 RLS 상태. rls_enabled가 전부 true여야 한다.
SELECT relname            AS table_name,
       relrowsecurity     AS rls_enabled,
       relforcerowsecurity AS rls_forced   -- 전부 false 여야 정상 (FORCE 미사용)
FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relkind = 'r'
ORDER BY relname;
```

```sql
-- (2) RLS가 꺼진 테이블만 추출. 결과가 0행이어야 한다.
--     (신규 테이블을 RLS 없이 추가하면 여기에 잡힌다 = Supabase Advisor "RLS Disabled in Public")
SELECT relname AS table_without_rls
FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relkind = 'r'
  AND relrowsecurity = false
ORDER BY relname;
```

```sql
-- (3) 정책 목록. deny-default 설계이므로 결과가 0행이어야 한다.
--     정책이 생겨 있으면 anon/authenticated에 일부 row가 열렸다는 뜻이니 의도 확인.
SELECT schemaname, tablename, policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;
```

### 점검 시점

- 신규 테이블이 추가된 마이그레이션을 운영에 배포한 직후 (2)를 돌려 누락 테이블이 없는지 확인.
- 정기적으로 Supabase Dashboard → **Advisors**의 "RLS Disabled in Public" 경고가 없는지 확인.
- **새 테이블 추가 시 마이그레이션에 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`를 함께 넣는다**
  (기존 테이블과 동일 패턴). 그래야 (2)가 계속 0행으로 유지된다.
  빠뜨리면 `tests/migrations-rls.test.ts` 가 실패한다.

---

## 4. Rate limit 운영 관찰

### 동작 요약

- DB 기반(`rate_limit_buckets` 테이블)으로 카운트한다. in-memory 아님(`src/lib/server/rate-limit.ts`).
- 식별자(IP/email/uid/ticketId 원문)는 저장하지 않고 **HMAC-SHA256 해시만** 저장한다.
- fixed window. `count > limit`이면 `429` + `Retry-After` 헤더로 응답한다.
- `RATE_LIMIT_HMAC_SECRET`(16자 이상)가 없으면 helper가 **throw → OAuth/admin API가 500**으로 묶인다.
- 만료 bucket은 호출 시 5% 확률로 opportunistic 정리된다.

### 주요 scope

| scope | 위치 | 한도 |
|---|---|---|
| `admin-page:ip` | `src/proxy.ts` (/admin Basic Auth brute force 방어) | 30회 / 60초 |
| `admin-api:ip` | `/api/admin/*` | 코드 확인 (별도 scope, cross-scope HMAC 격리) |
| `oauth-*` | 카카오/네이버 start·token·finalize·callback | 각 route 코드 확인 |
| `checkin-token:uid` | `GET /api/reservations/[reservationId]/checkin-token` (사용자 QR 30초 갱신) | 20회 / 60초 |
| `admin-checkin:ip` | `POST /api/admin/checkin` (현장 스캔·6자리 코드 대입 방어) | 120회 / 60초 |
| `payment-webhook:ip` | `/api/payments/webhook` (토스 결제 상태 웹훅) | 120회 / 60초 |

> 한도 수치는 각 route 코드가 SSOT다. 운영 한도를 조정하려면 코드를 바꾸고 배포해야 한다(런타임 변경 불가).

### 관찰 포인트

1. **429 발생** — Vercel 로그에서 HTTP 429를 관찰한다. 특정 IP/엔드포인트에 몰리면 공격 또는 한도 과소 신호.
2. **scope별 현황** — 어떤 흐름에서 한도에 닿는지 본다(원문 식별자는 노출 안 됨, 해시·count만):

```sql
-- 최근 활성 window에서 scope별 요청 집중도 (원문 식별자 없음)
SELECT scope,
       COUNT(*)          AS active_buckets,
       MAX(count)        AS max_count_in_window,
       SUM(count)        AS total_hits
FROM rate_limit_buckets
WHERE expires_at > NOW()
GROUP BY scope
ORDER BY total_hits DESC;
```

```sql
-- bucket 테이블이 비정상적으로 커지는지 (cleanup이 따라오는지) 점검
SELECT COUNT(*) AS total_rows,
       COUNT(*) FILTER (WHERE expires_at < NOW()) AS expired_not_cleaned
FROM rate_limit_buckets;
```

3. **500 급증** — OAuth/admin API가 갑자기 500이면 `RATE_LIMIT_HMAC_SECRET` 누락/길이부족을 먼저 의심한다(§6).
   QR 체크인(사용자 QR 화면·`/admin/checkin`)만 500이면 `CHECKIN_TOKEN_SECRET` 누락/32자 미만을 의심한다.

---

## 5. 배포 전 env 체크리스트

### 빌드가 자동으로 막는 값 (fail-fast 가드)

`npm run build`는 `node scripts/check-admin-env.mjs`를 먼저 실행한다. 다음이 비었거나 정책 위반이면
**빌드 자체가 실패**한다(비밀값은 출력 안 됨, 변수명만):

- `ADMIN_PAGE_USER` — 누락 시 차단
- `ADMIN_PAGE_PASSWORD` — 누락 시 차단
- `RATE_LIMIT_HMAC_SECRET` — 누락 또는 16자 미만 시 차단

> CI(`.github/workflows/ci.yml`)는 검증 빌드라 `SKIP_ADMIN_ENV_CHECK=1`로 이 가드를 건너뛴다.
> **운영(Vercel) 빌드는 이 값을 설정하지 않으므로 가드가 살아 있다.** Vercel env에 위 3개가
> 반드시 들어 있어야 운영 빌드가 통과한다.

### 운영(Vercel) 주요 환경변수

전체 목록은 코드가 기준이다: `git grep -ohE 'process\.env\.[A-Z0-9_]+' -- src scripts prisma next.config.ts | sort -u`. 아래 표는 빠지면 동작이 막히는 것과 공개 여부를 적은 것이다.

| 그룹 | 변수 | 비고 |
|---|---|---|
| Firebase 클라이언트 | `NEXT_PUBLIC_FIREBASE_API_KEY` 외 5개 | 공개값, 브라우저 노출 OK |
| App Check | `NEXT_PUBLIC_RECAPTCHA_V3_SITE_KEY` | 공개 키. 없으면 App Check skip(§2) |
| admin 페이지 | `ADMIN_PAGE_USER`, `ADMIN_PAGE_PASSWORD` | 서버 전용. `NEXT_PUBLIC_` 금지. 누락 시 /admin 503 |
| rate limit | `RATE_LIMIT_HMAC_SECRET` | 서버 전용. 16자 이상. 누락 시 OAuth/admin 500 |
| 현장 QR 체크인 | `CHECKIN_TOKEN_SECRET` | 서버 전용. 32자 이상. 누락 시 QR 발급·`/api/admin/checkin` 500(빌드는 막지 않음). Production·Preview 모두 등록. 바꾸면 떠 있던 QR은 최대 60초 안에 새 키로 재발급된다 |
| Firebase Admin | `FIREBASE_ADMIN_PROJECT_ID` / `_CLIENT_EMAIL` / `_PRIVATE_KEY` | 서버 전용(옵션 ㄴ). 또는 `GOOGLE_APPLICATION_CREDENTIALS`(옵션 ㄱ) |
| 카카오 OAuth | `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`, `KAKAO_REDIRECT_URI` | 서버 전용. redirect는 운영 도메인 |
| 네이버 OAuth | `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`, `NAVER_REDIRECT_URI` | 서버 전용. redirect는 운영 도메인 |
| 데이터 백엔드 | `NEXT_PUBLIC_GYM_DATA_BACKEND` / `_FAVORITE_` / `_RESERVATION_` | 운영은 모두 `db`. 옛 `*_DATA_SOURCE`는 throw |
| Postgres | `DATABASE_URL`, `DIRECT_URL` | Supabase 통합값 매핑(아래) |
| cron | `CRON_SECRET` | 서버 전용. 누락 시 `/api/cron/*` 가 500(일일 리포트·원장 동기화·결제 정리·미이용 정리가 돌지 않음) |
| 고객 메일 | `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REDIRECT_TO`, `APP_BASE_URL` | 서버 전용. 키가 없으면 메일만 꺼진다(예약 영향 없음). 도메인 인증 전에는 `EMAIL_FROM`을 비우고 `EMAIL_REDIRECT_TO`에 Resend 가입 주소를 넣어 본인 메일함으로만 받는다. 운영 발송은 도메인 인증 후 `EMAIL_FROM`을 그 도메인으로 바꾸고 `EMAIL_REDIRECT_TO`를 비운다 |
| 오류 수집 | `SENTRY_DSN` | 서버 전용. 비우면 Sentry를 불러오지 않는다. 있으면 처리되지 않은 서버 오류(onRequestError), `serverErrorResponse`의 5xx·503, cron 실패를 보낸다. 쿠키·인증 헤더·IP·이메일은 지운다. 트레이싱은 끔 |
| 결제 | `PAYMENT_PROVIDER` | 비우거나 `none` 이면 결제 없이 예약. `toss` 면 테스트 결제. 그 밖의 값은 throw |
| 결제(toss 일 때) | `TOSS_CLIENT_KEY`, `TOSS_SECRET_KEY` | 클라이언트 키는 공개값이지만 서버가 화면에 내려준다(`NEXT_PUBLIC_` 아님). 둘 다 `test_` 로 시작해야 하고 클라이언트 키는 `test_ck_` 만 받는다. 누락·live 키면 throw. 예약 화면(`/reserve/[gymId]`)이 렌더 중 이 설정을 읽어 화면이 열리지 않는다 |

`CHECKIN_TOKEN_SECRET` 생성(PowerShell, 44자):

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
```


- `DATABASE_URL` ← Supabase `POSTGRES_PRISMA_URL` (pooled, 앱 트래픽용)
- `DIRECT_URL` ← Supabase `POSTGRES_URL_NON_POOLING` (direct, migration용)

### 배포 전 수동 점검

- [ ] `main` 기준 CI(test·lint·build) 통과.
- [ ] 위 운영 env가 Vercel에 모두 등록(특히 빌드 가드 3종 + Postgres 2종).
- [ ] 운영 도메인이 Firebase Authentication **승인 도메인**에 등록.
- [ ] 카카오/네이버 콘솔의 redirect URI가 운영 도메인과 일치.
- [ ] (결제 모드 `toss`라면) 토스 개발자센터 → 웹훅에 `https://<운영 도메인>/api/payments/webhook` 를 `PAYMENT_STATUS_CHANGED` 로 등록. 서명이 없는 이벤트라 본문은 신호로만 쓰고, 서버가 orderId로 토스에 다시 조회해 판단한다. 웹훅이 없어도 매일 결제 정리 cron이 같은 일을 하지만, 웹훅이 있으면 결제창 이탈·멈춘 승인·환불 대기가 수 분 안에 정리된다.
- [ ] (App Check 도입했다면) §2 enforce 전 점검 완료.
- [ ] 새 마이그레이션이 있으면 운영 DB 적용(§7) + RLS 누락 점검(§3-(2)).

---

## 6. 배포 · Rollback 절차

### 배포

- `main`에 머지되면 Vercel이 자동 배포한다. 운영 빌드는 `check-admin-env → prisma generate → next build`.
- 빌드 실패 시 Vercel 로그에서 단계를 본다. `[check-admin-env] 빌드 차단: ...`이면 §5 env 누락이다.

### 앱 Rollback (코드/배포 되돌리기)

- **Vercel Dashboard → 해당 프로젝트 → Deployments → 직전 정상 deployment → "Promote to Production".**
- 즉시 적용되며 빌드 재실행 없이 이전 산출물로 복구된다. **DB 스키마와는 무관**하다.
- 앱만 되돌려도 DB는 그대로이므로, **마이그레이션을 동반한 배포를 되돌릴 때는 DB 호환성에 주의**한다
  (아래 DB Rollback 참고).

### DB Rollback (마이그레이션 되돌리기)

- Prisma 마이그레이션은 **forward-only**다. down 마이그레이션이 없다.
- 이미 적용된 마이그레이션 파일을 **편집하거나 삭제하지 않는다**(checksum/이력 깨짐). PR 과 main 푸시의 CI 단계 `Check applied migrations are unchanged`(`scripts/check-migrations-unchanged.mjs`)가 막는다. 로컬: `node scripts/check-migrations-unchanged.mjs origin/dev`.
- 운영 DB 적용은 그 마이그레이션이 든 PR 이 `dev` 에 합쳐진 뒤에 한다. 합치기 전에 적용하고 같은 PR 에서 고치면 검사가 잡지 못한다.
- 되돌리려면 **되돌리는 내용의 새 마이그레이션을 추가**해서 forward로 적용한다.
- 데이터 손상/대규모 사고 시에는 마이그레이션 되돌리기보다 **Supabase 백업 복구**(§8)를 우선 검토한다.
- 운영 DB에 마이그레이션을 적용하는 절차. 운영 주소(`DATABASE_URL`, `DIRECT_URL`)는 아래 (1)·(2) 중 하나로 넣는다. 값·호스트는 출력하지 않는다.

(1) 원래 폴더의 `.env.production.local` 을 이름으로만 넘긴다(파일을 열지 않는다).

```powershell
# 1) 읽기만: 대상이 운영(Datasource 가 supabase.com)인지, 대기 중인 마이그레이션이 예상한 것뿐인지 본다
npx dotenv -e C:/nakyung/gym-reservation-web/.env.production.local -v PRISMA_ENV=production -- npx prisma migrate status

# 2) 쓰기(사용자 허락 뒤에만)
npx dotenv -e C:/nakyung/gym-reservation-web/.env.production.local -- npm run db:migrate:prod
```

(2) PowerShell 임시 주입:

```powershell
# 1) 운영 URL 임시 주입 (작은따옴표 필수, 외부 노출 금지)
$env:DATABASE_URL = '<POSTGRES_PRISMA_URL>'
$env:DIRECT_URL   = '<POSTGRES_URL_NON_POOLING>'

# 읽기만: 대상이 운영인지, 대기 중인 마이그레이션이 예상한 것뿐인지 본다.
# PRISMA_ENV=production 이 없으면 prisma.config.ts 가 .env.local 로 주소를 덮어써 로컬 DB 를 본다.
npx dotenv -v PRISMA_ENV=production -- npx prisma migrate status

# 2) 운영 전용 스크립트 (PRISMA_ENV=production 마커가 .env.local override를 건너뛴다)
npm run db:migrate:prod   # 운영 DB에 migration 적용

# 3) 끝나면 변수 비우기
$env:DATABASE_URL = $null
$env:DIRECT_URL   = $null
```

> 마이그레이션을 동반한 배포 순서: **DB 마이그레이션 먼저 적용 → 앱 배포**. 새 컬럼/테이블을
> 기대하는 코드가 DB보다 먼저 뜨면 런타임 오류가 난다.

---

## 7. CI 실패 대응

CI(`.github/workflows/ci.yml`)가 도는 조건은 파일의 `on:` 절이 기준이다. Postgres 17 서비스 컨테이너 위에서
순서대로: 적용된 마이그레이션 변경 검사 → `npm ci` → `db:test:migrate` → `test` → `lint` → `build`(`SKIP_ADMIN_ENV_CHECK=1`).

| 실패 단계 | 흔한 원인 | 로컬 재현 |
|---|---|---|
| Check applied migrations are unchanged | 이미 있던 `prisma/migrations/*/migration.sql` 을 고치거나 지우거나 폴더 이름을 바꿈. 바꿀 것은 새 마이그레이션으로 더한다 | `node scripts/check-migrations-unchanged.mjs origin/dev` |
| Apply test database migrations | 마이그레이션 SQL 오류, shadow DB 이슈 | `npm run db:test:migrate` (test DB 필요) |
| Test | 단언/스키마 변경 누락, DB 의존 테스트 | `npm run test` (test DB 필요) |
| Lint | eslint 위반 | `npm run lint` |
| Build | 타입 오류, Next 빌드 오류 | `npm run build` |

- **DB 의존 테스트**는 로컬 test DB(`gym_reservation_test`)가 필요하다. `test:unit`은 curated 서브셋이라
  초록이어도 CI 전체(`npm run test`) 초록을 보장하지 않는다.
- 원칙: **fix-forward**. CI에서 실패하면 로컬에서 해당 단계를 그대로 재현해 고친 뒤 다시 푸시한다.
- 단언 값을 바꿨으면 해당 테스트도 같이 갱신한다(테스트를 무력화해 통과시키지 않는다).

---

## 8. 백업 · 복구 (최소 절차)

운영 데이터는 Supabase Postgres가 SSOT다. 백업/복구는 Supabase 기능을 1차로 쓴다.

### 백업

- **자동 백업**: Supabase Dashboard → **Database → Backups**에서 자동 백업 주기/보존을 확인한다.
  세부 정책(일일/PITR 등)은 Supabase 플랜에 따라 다르므로 현재 플랜 기준으로 확인한다.
- **수동 스냅샷**(이식 가능, 마이그레이션/대형 변경 직전 권장): `DIRECT_URL`로 `pg_dump`.

```powershell
# 운영 DIRECT_URL을 임시 주입한 뒤 덤프 (URL/덤프 파일은 외부 노출 금지)
$env:PGSSLMODE = 'require'
pg_dump '<POSTGRES_URL_NON_POOLING>' -Fc -f ".\backup-$(Get-Date -Format yyyyMMdd-HHmm).dump"
$env:PGSSLMODE = $null
```

### 복구

- **Supabase 백업 복구**: Dashboard → Database → Backups → 해당 시점 restore. 데이터 사고 시 1차 수단.
- **수동 덤프 복구**: `pg_restore`로 복원(빈/신규 DB 권장).

```powershell
$env:PGSSLMODE = 'require'
pg_restore --clean --if-exists -d '<대상 DIRECT_URL>' ".\backup-YYYYMMDD-HHmm.dump"
$env:PGSSLMODE = $null
```

### 권장 운영 습관

- **운영 DB에 마이그레이션/시드를 적용하기 직전 수동 덤프**를 한 번 떠 둔다(롤백 안전망).
- 복구 절차는 한 번이라도 **비운영(staging/로컬) DB에 실제 복원**해 동작을 검증해 둔다.
- 백업 파일과 접속 URL은 비밀로 취급한다(§비밀 취급 원칙).

---

## 9. 데모 데이터 (시연용 seed)

매출/정산 화면을 채우기 위한 **시연용** 더미 예약 스크립트다(`prisma/seed-demo-reservations.mjs`).
실제 운영 데이터가 아니므로 운영 DB에서는 **시연 후 반드시 정리**한다.

- 모든 데모 행은 `demo-rev-` prefix로 격리되어 `--clean`이 정확히 그 행만 지운다(실예약은 건드리지 않음).
- **운영 오염 가드**: 대상 DB가 로컬(localhost)이 아니면 `--confirm-prod` 없이는 실행을 거부한다.

```powershell
# 개발 DB
npm run db:seed:demo               # 생성(재실행 시 기존 데모 정리 후 재생성)
npm run db:seed:demo -- --clean    # 정리

# 운영 DB (시연용) — 셸에 운영 DATABASE_URL 주입 후, 의도 명시 플래그 필수
npm run db:seed:demo:prod -- --confirm-prod            # 생성
npm run db:seed:demo:prod -- --clean --confirm-prod    # 정리(시연 종료 후)
$env:DATABASE_URL = $null
```

- 운영에 데모를 넣었다면 **시연 종료 직후 `--clean --confirm-prod`로 정리**한다. 정리 전에 실예약이 생기면 매출이 데모와 섞이므로, 가능하면 실서비스 오픈 전 시점에만 시연한다.

---

## 부록: 빠른 참조

| 작업 | 명령 / 위치 |
|---|---|
| admin 부여 | `npm run admin:grant-claim -- <uid>` |
| admin 회수 | `node scripts/grant-admin-claim.mjs <uid> --revoke` |
| 운영 마이그레이션 | `$env` 주입 후 `npm run db:migrate:prod` |
| 데모 데이터 정리 | `npm run db:seed:demo -- --clean` (운영은 `:prod -- --clean --confirm-prod`) |
| 앱 롤백 | Vercel → Deployments → 직전 정상본 Promote |
| RLS 점검 | §3 SQL (2)·(3) 결과 0행 확인 |
| env 빌드 가드 | `scripts/check-admin-env.mjs` (build prebuild) |
| CI | `.github/workflows/ci.yml` |
