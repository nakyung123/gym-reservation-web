# 2026-12-08 과부하 응답 전후 측정

## 계획

**왜:** 2026-11-23 측정(`2026-11-23-booking-stress.md`)에서 한 슬롯에 초당 500건부터 Prisma `P2028` 500 이 났다.
이번 변경은 `P2024`·`P2028` 이 나면 500 대신 503 + `Retry-After: 5` + `{"status":"busy", ...}` 를 주고,
서버 로그에 Prisma 엔진 문장 부분(`detail`)을 남긴다. 같은 조건에서 이전 코드와 새 코드를 재서
(1) 500 이 바쁨 응답으로 바뀌었는지, (2) DB 불변식이 그대로인지, (3) `P2028` 이 어느 경우인지 확인한다.
그 전에 Prisma 오류 문장과 시간 초과 뒤 롤백을 작은 스크립트로 재현한다.

**변경의 종류:** 새 확인 방법이 필요한 변경. 로컬 Docker dev DB 와 Firebase Auth 에뮬레이터만 쓴다.
운영(Supabase)·Vercel·실제 Firebase 프로젝트에는 요청을 보내지 않는다.

**조건:** 2026-11-23 일정 속도 시나리오 1(한 슬롯 정원 10, 초당 500·1,000, 각 30초)과 같다.
이전 코드와 새 코드를 같은 날 연달아 쟀다. 11-23 숫자와 직접 비교하지 않는다(PC 상태가 다르다).

**실행 환경 (명령에서만 준 값, 파일에 쓰지 않음)**
- `PAYMENT_PROVIDER=none`(결제 없는 예약 API 를 잰다), `SLACK_WEBHOOK_URL=http://127.0.0.1:9/`(닿지 않는 주소),
  `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099`(서버와 토큰 발급에만).
- DB 주소 등은 원래 폴더의 `.env.local` 을 열지 않고 작업 폴더의 `node_modules/.bin/dotenv -e <경로>` 로 넘겼다.
  넘긴 주소의 호스트가 localhost, DB 이름이 `gym_reservation_dev` 인 것만 확인했다.

## 환경

| 항목 | 값 |
| --- | --- |
| 실행일 | 2026-12-08 00:5x (KST) |
| 이전 코드 | b9355dd (`origin/dev`) |
| 새 코드 | 24105e9 (`feat/overload`) |
| 앱 | Next.js 16.2.9 프로덕션 빌드(`next start -p 3100`), Prisma Client 6.19.3 |
| Node | v24.22.1 |
| k6 | v1.8.2 (공식 배포판, zip SHA256 `c763b479…d0c2` 가 공식 checksums 와 같음) |
| k6 스크립트 | 두 측정 모두 새 코드의 `load-test/booking-stress.js`(`res_busy` 카운터 있음) |
| DB | PostgreSQL 17.11 (Docker, 로컬 dev DB, `max_connections` 100) |
| 인증 | Firebase Auth 에뮬레이터(firebase-tools 15.38.1), firebase-admin 13.10.0, 사용자 토큰 5,000개 |
| PC | Windows 10, 논리 프로세서 6개. k6·서버·DB·에뮬레이터가 모두 이 PC 에서 실행 |
| 대상 슬롯 | jongno-culture-sports-center / 농구 / 2026-12-21 / 07:00, 정원 10 |

## 재현 (Prisma 오류 문장과 롤백)

작업 폴더에서 Prisma Client 를 직접 불렀다(새 파일 없이 표준 입력 스크립트). 이 스크립트의 클라이언트만 주소에
`connection_limit=1`(경우 A·B·C 는 `pool_timeout=1` 도)을 붙였다. 앱 설정은 바꾸지 않았다.

| 경우 | 만든 상황 | 결과 (클래스 / 코드 / 엔진 문장) |
| --- | --- | --- |
| A | 연결 1개를 쥔 동안 트랜잭션 시작, `pool_timeout=1` | `PrismaClientKnownRequestError` / `P2024` / `Timed out fetching a new connection from the connection pool. ... (Current connection pool timeout: 1, connection limit: 1)` (1,001ms) |
| A' | A 와 같고 `pool_timeout` 기본(10초) | `PrismaClientKnownRequestError` / `P2028` / `Transaction API error: Unable to start a transaction in the given time.` (2,028ms), `meta.error` 에 같은 문장 |
| B | `timeout: 1000` 트랜잭션에서 정원 +1, `pending` 결제 행 생성, 1.5초 기다린 뒤 다음 쿼리 | `P2028` / `Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 1000 ms, however 1515 ms passed ...` |
| B2 | B 와 같고 마지막을 `pg_sleep(2)` 쿼리로(쿼리 실행 중 시간 초과) | `P2028` / 같은 문장(`... however 2005 ms passed ...`) |
| C | 연결을 쥔 동안 보통 쿼리(`findUnique`), `pool_timeout=1` | `P2024` / 연결 풀 문장. 메시지 앞에 ``Invalid `prisma.reservationSlot.findUnique()` invocation:`` 이 붙음 |

- B·B2 뒤 다른 연결로 확인: 슬롯 `reservedCount` 0 → 0, `k6load-repro` 결제 행 0개. 시간 초과된 트랜잭션은
  정원 선점과 `pending` 결제 행을 남기지 않았다(롤백됨).
- 트랜잭션 시작 대기는 `pool_timeout` 과 `maxWait`(2초) 중 짧은 쪽에서 끝난다. 앱은 기본값(10초, 2초)이라 `P2028` "Unable to start" 가 된다.
- 세 엔진 문장은 커밋 9f816a4 의 로그 정규식과 같은 형태다. 로그 코드는 바꾸지 않았다.

## 결과

### 요약

| 코드 | 목표 초당 | 보낸 요청 | 실제 초당 | 보내지 못함 | 성공 | 마감 | 중복 | 500 | 503 busy | 연결 거부 | 중앙값 | p95 | 최대 | DB 불변식 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 이전 b9355dd | 500 | 12,103 | 355.71 | 2,897 | 10 | 10,479 | 27 | 1,587 | 0 | 0 | 6.11s | 8.01s | 8.54s | 정상 |
| 이전 b9355dd | 1,000 | 17,775 | 529.12 | 12,226 | 10 | 5,434 | 33 | 10,819 | 0 | 1,479 | 7.79s | 10.55s | 13.8s | 정상 |
| 새 24105e9 | 500 | 11,837 | 354.08 | 3,162 | 10 | 11,602 | 25 | 0 | 200 | 0 | 5.38s | 7.33s | 7.63s | 정상 |
| 새 24105e9 | 1,000 | 18,414 | 521.43 | 11,587 | 10 | 6,910 | 32 | 0 | 10,168 | 1,294 | 7.9s | 10.88s | 13.48s | 정상 |

- 응답 수는 k6 카운터(`res_created`, `res_full`, `res_duplicate`, `res_5xx`, `res_busy`, `res_conn_error`). 0 인 카운터는 k6 가 출력하지 않는다.
  401·422·기타는 모든 단계에서 0건. 응답 시간은 `http_req_duration`(연결 거부 건 포함).
- 확인용 1건(이전 코드): 201 created 1건, 167ms, 불변식 정상.
- DB 불변식(`slot.mjs verify`, 네 단계 모두 같은 값): capacity 10, reservedCount 10, actualReservations 10, uniqueUsers 10,
  uniqueActiveKeys 10, totalLocks 10. 정원 초과·카운터 불일치·사용자 중복·키 중복 0.
- 서버 로그(단계별로 잘라 셈):

| 코드 | 목표 초당 | `Failed to create reservation` | `code: 'P2028'` | `code: 'P2024'` | `detail` |
| --- | ---: | ---: | ---: | ---: | --- |
| 이전 | 500 | 1,587 | 1,587 | 0 | (이전 코드는 남기지 않음) |
| 이전 | 1,000 | 10,819 | 10,819 | 0 | (이전 코드는 남기지 않음) |
| 새 | 500 | 200 | 200 | 0 | `Unable to start a transaction in the given time.` 200 |
| 새 | 1,000 | 10,168 | 10,168 | 0 | `Unable to start a transaction in the given time.` 10,168 |

- 로그의 나머지 줄은 단계마다 Slack 알림 실패 10건(성공 10건, 닿지 않는 주소로 보냄)뿐이다. 실제 Slack 전송 없음.

### 확인한 것과 추정한 것

확인한 것
- 새 코드에서는 두 단계 모두 500 이 0건이고, 서버 로그의 `P2028` 수와 503 busy 응답 수가 같다(200 = 200, 10,168 = 10,168).
  이전 코드에서는 같은 로그 줄 수만큼 500 이 났다(1,587, 10,819).
- 이 측정의 `P2028` 은 모두 "트랜잭션을 시작하지 못함(연결 대기 2초 초과)" 이었다. 실행 시간 초과(5초)와 `P2024` 는 0건.
  11-23 기록이 추정한 원인과 같다.
- 마감·중복 응답은 두 코드에서 같은 종류로 나왔다. 네 단계 모두 DB 불변식이 정상이다.
- 시간 초과된 트랜잭션은 정원 선점과 `pending` 결제 행을 남기지 않는다(재현 B·B2).

추정한 것 (확인 안 함)
- 500/busy 수가 이전 500 단계 1,587 과 새 500 단계 200 처럼 크게 다르다. 같은 코드의 11-23 측정도 1,404 였다.
  새 코드는 오류 응답의 종류만 바꾸므로 이 차이는 실행마다 연결 대기가 몰리는 정도가 달라서라고 본다.
  같은 단계를 여러 번 돌려 분포를 재지 않았다. "오류가 줄었다" 고 말하지 않는다.
- 바쁨 응답이 오기까지의 시간은 따로 재지 않았다. 트랜잭션 시작 대기 2초 뒤에 응답하는 것으로 본다(재현 A' 2,028ms).
- 결제 준비 API(`/api/payments/prepare`)는 부하로 재지 않았다. 같은 분기를 route 테스트(CI)와 재현 B·B2 로만 확인했다.

### 이 결과로 할 수 있는 말과 없는 말

- 할 수 있는 말: 이 PC 에서 한 슬롯에 초당 500·1,000건을 보내도, 새 코드는 DB 연결 대기 실패를 500 이 아니라 503 busy 로
  알리고 그 원인을 로그에 남긴다. 정원 정합성은 그대로다.
- 없는 말: 운영(Vercel 서버리스 + Supabase pooler)에서 과부하가 같은 오류로 나타나는지, 처리량이 늘었는지(이 변경은 처리량을 바꾸지 않는다).

## 정리

- `slot.mjs clean`: 테스트 예약 10건 삭제, 슬롯 카운터 0. 뒤이은 `verify`: actualReservations 0, totalLocks 0.
- DB 직접 확인: `k6load-` 예약 0, 예약 잠금 전체 0, `k6load-` 결제 0(재현 B·B2 의 `k6load-repro` 포함).
- 서버(`next start`)와 에뮬레이터 종료, 포트 3100·9099·4400·4500 닫힘 확인. 에뮬레이터 사용자는 에뮬레이터와 함께 사라졌다.
- `tokens.json`, `target.json` 삭제. 작업 폴더는 측정 뒤 `feat/overload` 로 돌아왔다.
- 대상 슬롯 capacity 10 은 dev DB 에 남아 있다(race 측정이 둔 값과 같음).
