# 2026-12-10 예약 정원 경쟁: DB 연결 수별 초과와 30회 반복

## 계획

**왜:** 2026-12-08 기록(`2026-12-08-booking-race-compare.md`)의 두 약점을 보완한다.
- "초과가 정원과 상관없이 11~12건인 것은 앱의 DB 연결 수(최대 13개)에 묶여 있어서"라고 추정만 했다. 연결 수를 바꿔 가며 재지 않았다.
- 조건마다 3회씩만 쟀다.

**재는 것**
1. 비교판(조회 후 증가), 정원 10, 200명 동시. Prisma `connection_limit` 을 1 / 5 / 13 / 25 / 50 으로 바꿔 각 10회. 지금 코드는 연결 50 으로 10회.
2. 지금 코드와 비교판, 정원 3·10, 200명 동시, 연결 수 기본값. 조건마다 30회.

**변경의 종류:** 새 확인 방법이 필요한 변경. 앱 코드는 커밋하지 않는다.
- 인증은 Firebase Auth 에뮬레이터. DB 는 로컬 Docker dev DB(`gym_reservation_dev`). 운영(Supabase)·Vercel 에는 요청을 보내지 않는다.
- 비교판은 지울 로컬 브랜치 `tmp/race-toctou` 에만 두었다. 코드는 2026-12-08 비교판과 같다. 커밋·푸시하지 않았고 측정 뒤 삭제했다.

**새로 만든 것**
- `load-test/setup/start-app.mjs`: 측정 서버(`next start`)를 연결 수를 정해 띄운다.
  - 환경 값 파일의 `DATABASE_URL` 이 로컬이고 DB 이름이 `_dev` 로 끝날 때만 실행한다.
  - `connection_limit`(기본값이면 넣지 않음)과 `application_name=loadtest-app` 을 붙인다. DB 호스트 `localhost` 는 `127.0.0.1` 로 바꾼다(아래 "측정 중 장애").
  - `PAYMENT_PROVIDER=none`, `SLACK_WEBHOOK_URL=http://127.0.0.1:9/`(닿지 않는 주소), `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099` 를 덮어쓴다.
- `load-test/race-repeat.mjs`: 회마다 `slot.mjs prepare <정원>` → `k6 run booking-stress.js` → `slot.mjs verify` 를 반복한다.
  - k6 가 도는 동안 `pg_stat_activity` 를 0.2초마다 읽어 측정 서버의 연결 수(전체·active) 최대를 남긴다.
  - 서버 로그에서 `Failed to create reservation` 줄과 Prisma 오류 코드(`P20xx`)를 센다.
  - 출력 파일에 회마다 원본을, 같은 이름 `.jsonl` 에 회마다 한 줄 요약을 붙인다.
- 이 파일.

**순서**
1. 에뮬레이터 실행, 토큰 200개 발급.
2. 비교판으로 빌드. 연결 1 / 5 / 13 / 25 / 50 마다 서버를 다시 띄우고 정원 10 × 10회. 기본값으로 정원 3 × 30회, 정원 10 × 30회.
3. 지금 코드로 되돌려 다시 빌드. 기본값으로 1명 확인 1회, 정원 3 × 30회, 정원 10 × 30회. 연결 50 으로 정원 10 × 10회.
4. 정리.

## 환경

| 항목 | 값 |
| --- | --- |
| 실행일 | 2026-12-10 (KST). 비교판 첫 회 시작 23:01:58. 지금 코드 마지막 회 시작 23:17:22 |
| 코드 | 79c4330(origin/main) + 위 두 스크립트(커밋 전). 비교판은 그 위에 `reserveSlot` 변경(2026-12-08 과 같음) |
| 앱 | Next.js 16.2.9 프로덕션 빌드(`next start -p 3100`), Prisma Client 6.19.3, `PAYMENT_PROVIDER=none` |
| Node | v24.22.1 |
| k6 | v1.8.2(2026-12-08 과 같은 파일. 실행 파일 SHA256 `ca7a68ed…53ca6e` 가 체크섬을 확인한 zip 안의 파일과 같음) |
| DB | PostgreSQL 17.11 (Docker `postgres:17-alpine`, 로컬 dev DB `gym_reservation_dev`, `max_connections` 100) |
| 인증 | Firebase Auth 에뮬레이터(firebase-tools 15.37.0), 사용자 토큰 200개 |
| PC | Windows 10, 논리 프로세서 6개. k6·서버·DB·에뮬레이터가 모두 이 PC 에서 실행 |
| 대상 슬롯 | jongno-culture-sports-center / 농구 / 2026-12-24 / 07:00 |
| 동시 요청 | 서로 다른 사용자 200명이 한꺼번에 1번씩(`booking-stress.js` 기본 MODE) |
| 연결 수 기본값 | `connection_limit` 을 넣지 않으면 13(Prisma 기본값 물리 CPU × 2 + 1) |

## 결과

### 1. 연결 수별 초과 (정원 10, 200명, 각 10회)

| 판 | 연결 수 | 회 | 확정 최소/중앙/최대 | 초과 최소/중앙/최대 | 불변식 정상 | 측정 서버 연결(회차 뒤) | 동시 active 최대 |
| --- | ---: | ---: | --- | --- | --- | --- | ---: |
| 조회 후 증가 | 1 | 10 | 10 / 10 / 10 | 0 / 0 / 0 | 10/10 | 2 | 1 |
| 조회 후 증가 | 5 | 10 | 10 / 14 / 14 | 0 / 4 / 4 | 1/10 | 5 | 5 |
| 조회 후 증가 | 13 | 10 | 21 / 22 / 22 | 11 / 12 / 12 | 0/10 | 13 | 13 |
| 조회 후 증가 | 25 | 10 | 33 / 34 / 34 | 23 / 24 / 24 | 0/10 | 25 | 25 |
| 조회 후 증가 | 50 | 10 | 58 / 59 / 59 | 48 / 49 / 49 | 0/10 | 50 | 49 |
| 조건부 UPDATE (지금 코드) | 50 | 10 | 10 / 10 / 10 | 0 / 0 / 0 | 10/10 | 50 | 50 |

**가설 판정: 맞았다.** 조회 후 증가 판의 초과 최대값은 다섯 경우 모두 정확히 "연결 수 − 1"이었다(0·4·12·24·49).
연결이 1개면 초과가 0이었다. 초과는 정원이 아니라 측정 서버가 연 DB 연결 수에 묶여 있다.

"연결 수 − 1"은 상한이다. 트랜잭션이 덜 겹친 회에서는 초과가 더 적었다.
- 연결 5: 10회 중 확정 14가 8회, 13이 1회, 10(초과 0)이 1회.
- 연결 13: 확정 22가 9회, 21이 1회. 연결 25·50: 최대값이 7회, 1 적은 값이 3회.

### 2. 30회 반복 (연결 수 기본값, 200명)

| 판 | 정원 | 회 | 확정 최소/중앙/최대 | 초과 최소/중앙/최대 | 불변식 정상 | 측정 서버 연결(회차 뒤) | 동시 active 최대 |
| --- | ---: | ---: | --- | --- | --- | --- | ---: |
| 조건부 UPDATE (지금 코드) | 3 | 30 | 3 / 3 / 3 | 0 / 0 / 0 | 30/30 | 14 | 12 |
| 조건부 UPDATE (지금 코드) | 10 | 30 | 10 / 10 / 10 | 0 / 0 / 0 | 30/30 | 14 | 12 |
| 조회 후 증가 | 3 | 30 | 13 / 15 / 15 | 10 / 12 / 12 | 0/30 | 13 | 13 |
| 조회 후 증가 | 10 | 30 | 17 / 22 / 22 | 7 / 12 / 12 | 0/30 | 13 | 12 |

조회 후 증가 판의 확정 분포
- 정원 3: 15건 20회, 14건 8회, 13건 2회.
- 정원 10: 22건 16회, 21건 10회, 20건 1회, 19건 2회, 17건 1회.

깨진 불변식은 모든 회에서 `reservedCount <= capacity` 하나였다. `actualReservations == reservedCount`, `uniqueUsers`, `uniqueActiveKeys` 는
두 판 모두 모든 회에서 지켜졌다.

### 응답 시간 (k6 `http_req_duration`, 회마다의 값을 라벨별로 묶음)

| 판 | 조건 | 회 | 중앙값 ms 최소/중앙/최대 | p95 ms 최소/중앙/최대 |
| --- | --- | ---: | --- | --- |
| 조회 후 증가 | 연결 1, 정원 10 | 10 | 1260 / 1320 / 1520 | 1300 / 1370 / 1570 |
| 조회 후 증가 | 연결 5, 정원 10 | 10 | 540 / 637 / 766 | 584 / 653 / 861 |
| 조회 후 증가 | 연결 13, 정원 10 | 10 | 558 / 633 / 1450 | 581 / 653 / 1510 |
| 조회 후 증가 | 연결 25, 정원 10 | 10 | 535 / 651 / 1310 | 562 / 683 / 1430 |
| 조회 후 증가 | 연결 50, 정원 10 | 10 | 593 / 664 / 993 | 744 / 815 / 1210 |
| 조회 후 증가 | 기본값, 정원 3 | 30 | 503 / 581 / 832 | 511 / 612 / 872 |
| 조회 후 증가 | 기본값, 정원 10 | 30 | 483 / 561 / 813 | 496 / 595 / 947 |
| 조건부 UPDATE (지금 코드) | 기본값, 정원 3 | 30 | 438 / 546 / 783 | 477 / 562 / 817 |
| 조건부 UPDATE (지금 코드) | 기본값, 정원 10 | 30 | 496 / 555 / 680 | 512 / 572 / 693 |
| 조건부 UPDATE (지금 코드) | 연결 50, 정원 10 | 10 | 546 / 634 / 899 | 586 / 687 / 950 |

### 그 밖의 응답과 서버 로그

- 409 duplicate, 422, 401, 503, 5xx, 연결 실패, 그 외 응답: 두 판 모두 181회(1명 확인 1회 포함) 전부 0건(k6 카운터에 나타나지 않음).
- 서버 로그의 `Failed to create reservation` 과 Prisma 오류 코드: 모든 회에서 0줄.
- 1명 확인 실행(지금 코드, 정원 3): 확정 1, 불변식 정상, 응답 55ms.
- Slack 알림은 닿지 않는 주소로 보내 실패했다. 실제 Slack 전송 없음.

### 측정 중 장애: DB 호스트 localhost(IPv6) 연결이 멈춤

첫 측정은 `DATABASE_URL` 의 호스트를 `localhost` 그대로 썼다. 비교판 연결 50 배치 도중부터
`Can't reach database server at localhost:5432` 가 나기 시작했다.
- Postgres 컨테이너는 정상이었고, 포트 5432 에 TCP 로는 붙었다.
- Prisma 가 `localhost` 를 IPv6(`::1`)로 붙을 때 5초 시간 초과가 났고, `127.0.0.1` 로 붙으면 21ms 에 성공했다.
- 원인: Docker Desktop 의 IPv6 포트 전달이 멈춘 것으로 본다(Docker 재시작은 하지 않아 확인 안 함).
- 해결: 두 스크립트가 DB 호스트 `localhost` 를 `127.0.0.1` 로 바꾸게 했다.
- 조건을 같게 하려고, 그때까지 잰 결과(111회)는 모두 버리고 이 기록의 수치는 전부 IPv4 로 다시 쟀다.
  버린 결과도 연결 1·5·13·25 의 경향은 이번과 같았다(초과 최대 0·4·12·24).

### 확인한 것과 추정한 것

확인한 것
- 조회 후 증가 판의 초과 최대값 = 연결 수 − 1 (연결 1·5·13·25·50, 각 10회).
- 연결 1 에서는 조회 후 증가 판도 10회 모두 정원만큼만 확정했다.
- 연결 수 기본값에서 30회: 조회 후 증가 판은 정원 3·10 모두 30회 전부 초과(최대 12). 지금 코드는 정원 3·10 모두 30회 전부 정원만큼만 확정했다(초과 0, 불변식 30/30). 연결 50 에서도 10회 모두 초과 0.
- 측정 서버가 연 연결 수는 정한 값과 같았다(5·13·25·50). 연결 1 에서는 열린 연결이 2개였지만 동시에 active 인 연결은 최대 1개였다.
  두 번째 연결이 무엇인지는 확인 안 함. 지금 코드 기본값 회차에서는 14개로 잡혔다(마찬가지로 확인 안 함).

추정한 것 (확인 안 함)
- "연결 수 − 1"이 나오는 과정. 조건 없는 `UPDATE` 는 행을 잠그고, 잠금은 커밋까지 유지된다. 한 트랜잭션이 잠금을 쥐고 있는 동안
  나머지 연결의 트랜잭션은 커밋된 옛 값을 조회해 검사를 통과하고 잠금 앞에서 기다린다. 커밋된 값이 정원 − 1 일 때 이렇게 되면
  정원을 채우는 1건 뒤로 이미 통과한 연결 수 − 1 건이 차례로 증가한다. 이것이 상한 "정원 + 연결 수 − 1" 이다. `pg_locks` 로
  잠금 대기를 직접 본 것은 아니다.
- 운영(Vercel 서버리스 + Supabase 풀러)에서는 동시에 트랜잭션을 여는 연결 수가 인스턴스 수와 풀러 설정으로 정해진다.
  조회 후 증가 구조였다면 초과 상한도 그 수에 따라 달라졌을 것이다. 운영에서는 재지 않았다.

### 이 결과로 할 수 있는 말과 없는 말

- 할 수 있는 말: 이 PC 에서 정원 검사를 조회 후 증가로 나눈 판은, 앱의 DB 연결 수가 1 / 5 / 13 / 25 / 50 일 때 초과가 최대
  0 / 4 / 12 / 24 / 49 건이었다(각 10회). 연결 수 기본값(13)에서 30회 반복하면 정원 3팀에 최대 15팀, 정원 10팀에 최대 22팀을
  확정했다. 같은 조건에서 지금 코드(조건부 UPDATE)는 매번 정원만큼만 확정했다(정원 3 은 3건, 정원 10 은 10건, 각 30회, 초과 0). 연결을 50 으로 늘려도 10회 모두 초과 0 이었다.
- 없는 말: "운영에서 초과가 N건 날 수 있었다". 운영은 지금 코드만 돌았고, 연결 구조도 이 PC 와 다르다.
  응답 시간 차이도 말할 수 없다. 한 회 200건이고, 연결 1 을 빼면 두 판의 범위가 겹친다.

### 정리

- `slot.mjs clean`(IPv4 로 실행): 테스트 예약 10건 삭제, 슬롯 카운터 0. 뒤이은 `verify` 에서 actualReservations 0, totalLocks 0.
- DB 직접 확인(`gym_reservation_dev`): `k6load-` 사용자의 예약 0, 예약 잠금 0.
- 비교판 로컬 브랜치 `tmp/race-toctou` 삭제(커밋·푸시하지 않음). 작업 폴더의 앱 코드는 원래대로(`git status` 에 새 스크립트 2개와 이 파일만 남음).
- `tokens.json`, `target.json` 삭제. 서버·에뮬레이터 종료, 포트 3100·9099·4400·4500 닫힘 확인. 에뮬레이터 사용자는 에뮬레이터와 함께 사라졌다.
- 대상 슬롯 capacity 10 은 dev DB 에 남아 있다(마지막 회가 정원 10).

## 출력 원본

`race-repeat.mjs` 가 회마다 남긴 원본이다. 라벨의 `toctou` 는 조회 후 증가 판, `current` 는 지금 코드, `connN` 은 `connection_limit=N`,
`default` 는 연결 수 기본값, `capN` 은 정원이다. `app_db_connections` 와 `server_log` 줄은 `race-repeat.mjs` 가 더한 줄이다.

```text
== toctou-conn1-cap10-r1
### toctou-conn1-cap10-r1  정원=10  VUS=200  시작=2026-12-10 23:01:58
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     6.220609/s
res_full: 190    118.191567/s
http_req_duration: avg=1.32s    med=1.38s    p(95)=1.57s    p(99)=1.57s    max=1.57s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    124.412176/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r2
### toctou-conn1-cap10-r2  정원=10  VUS=200  시작=2026-12-10 23:02:02
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     6.18489/s
res_full: 190    117.512905/s
http_req_duration: avg=1.38s    med=1.52s    p(95)=1.57s    p(99)=1.57s    max=1.57s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    123.697795/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r3
### toctou-conn1-cap10-r3  정원=10  VUS=200  시작=2026-12-10 23:02:05
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     6.776768/s
res_full: 190    128.75859/s
http_req_duration: avg=1.21s    med=1.39s    p(95)=1.43s    p(99)=1.44s    max=1.44s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    135.535358/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r4
### toctou-conn1-cap10-r4  정원=10  VUS=200  시작=2026-12-10 23:02:09
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     7.300252/s
res_full: 190    138.704781/s
http_req_duration: avg=1.08s    med=1.28s    p(95)=1.33s    p(99)=1.33s    max=1.33s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    146.005032/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r5
### toctou-conn1-cap10-r5  정원=10  VUS=200  시작=2026-12-10 23:02:12
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     7.424548/s
res_full: 190    141.066406/s
http_req_duration: avg=1.08s    med=1.27s    p(95)=1.31s    p(99)=1.31s    max=1.31s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    148.490953/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r6
### toctou-conn1-cap10-r6  정원=10  VUS=200  시작=2026-12-10 23:02:16
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     7.219321/s
res_full: 190    137.167101/s
http_req_duration: avg=1.13s    med=1.3s     p(95)=1.35s    p(99)=1.35s    max=1.35s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    144.386422/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r7
### toctou-conn1-cap10-r7  정원=10  VUS=200  시작=2026-12-10 23:02:19
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     7.425106/s
res_full: 190    141.077006/s
http_req_duration: avg=1.09s    med=1.26s    p(95)=1.3s     p(99)=1.31s    max=1.31s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    148.502111/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r8
### toctou-conn1-cap10-r8  정원=10  VUS=200  시작=2026-12-10 23:02:23
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     7.173018/s
res_full: 190    136.287345/s
http_req_duration: avg=1.15s    med=1.29s    p(95)=1.34s    p(99)=1.35s    max=1.35s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    143.460363/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r9
### toctou-conn1-cap10-r9  정원=10  VUS=200  시작=2026-12-10 23:02:26
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     6.518062/s
res_full: 190    123.843174/s
http_req_duration: avg=1.32s    med=1.45s   p(95)=1.49s    p(99)=1.5s     max=1.5s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    130.361236/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn1-cap10-r10
### toctou-conn1-cap10-r10  정원=10  VUS=200  시작=2026-12-10 23:02:30
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     7.024795/s
res_full: 190    133.471104/s
http_req_duration: avg=1.15s    med=1.34s    p(95)=1.39s   p(99)=1.39s    max=1.39s
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    140.495899/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=2 peak_total=2 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r1
### toctou-conn5-cap10-r1  정원=10  VUS=200  시작=2026-12-10 23:02:37
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 14     16.029008/s
res_full: 186    212.95682/s
http_req_duration: avg=754.64ms med=766.04ms p(95)=861.14ms p(99)=863.36ms max=863.36ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    228.985827/s
"capacity": 10,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=5 peak_total=5 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r2
### toctou-conn5-cap10-r2  정원=10  VUS=200  시작=2026-12-10 23:02:40
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 14     19.76836/s
res_full: 186    262.636783/s
http_req_duration: avg=590.58ms med=665.45ms p(95)=677.82ms p(99)=678.97ms max=679.46ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    282.405143/s
"capacity": 10,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=5 peak_total=5 peak_active=3
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r3
### toctou-conn5-cap10-r3  정원=10  VUS=200  시작=2026-12-10 23:02:43
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     14.389485/s
res_full: 190    273.400217/s
http_req_duration: avg=592.13ms med=645.76ms p(95)=662.15ms p(99)=671.66ms max=678.03ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    287.789702/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=5 peak_total=5 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r4
### toctou-conn5-cap10-r4  정원=10  VUS=200  시작=2026-12-10 23:02:45
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 14     21.834514/s
res_full: 186    290.087115/s
http_req_duration: avg=535.52ms med=593.74ms p(95)=601.01ms p(99)=605.09ms max=606.29ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    311.921629/s
"capacity": 10,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=5 peak_total=5 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r5
### toctou-conn5-cap10-r5  정원=10  VUS=200  시작=2026-12-10 23:02:48
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 14     22.835042/s
res_full: 186    303.379847/s
http_req_duration: avg=506.58ms med=568.09ms p(95)=583.93ms p(99)=584.7ms  max=584.98ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    326.214889/s
"capacity": 10,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=5 peak_total=5 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r6
### toctou-conn5-cap10-r6  정원=10  VUS=200  시작=2026-12-10 23:02:51
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 14     19.661626/s
res_full: 186    261.218748/s
http_req_duration: avg=614.9ms  med=672.54ms p(95)=682.31ms p(99)=683.86ms max=684.37ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    280.880375/s
"capacity": 10,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=5 peak_total=5 peak_active=3
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r7
### toctou-conn5-cap10-r7  정원=10  VUS=200  시작=2026-12-10 23:02:54
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 14     20.889312/s
res_full: 186    277.529427/s
http_req_duration: avg=552.05ms med=626.05ms p(95)=643ms    p(99)=643.52ms max=644.69ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    298.418739/s
"capacity": 10,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=5 peak_total=5 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r8
### toctou-conn5-cap10-r8  정원=10  VUS=200  시작=2026-12-10 23:02:57
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 13     17.762824/s
res_full: 187    255.511394/s
http_req_duration: avg=625.13ms med=694.01ms p(95)=709.07ms p(99)=710.7ms  max=711.22ms
http_req_failed: 93.50% 187 out of 200
http_reqs: 200    273.274219/s
"capacity": 10,
"reservedCount": 13,
"actualReservations": 13,
"uniqueUsers": 13,
"uniqueActiveKeys": 13,
"totalLocks": 13
app_db_connections: after_run=5 peak_total=5 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r9
### toctou-conn5-cap10-r9  정원=10  VUS=200  시작=2026-12-10 23:03:00
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 14     21.280017/s
res_full: 186    282.720231/s
http_req_duration: avg=535.65ms med=540.49ms p(95)=632.26ms p(99)=633.02ms max=633.54ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    304.000248/s
"capacity": 10,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=5 peak_total=5 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn5-cap10-r10
### toctou-conn5-cap10-r10  정원=10  VUS=200  시작=2026-12-10 23:03:02
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 14     20.963378/s
res_full: 186    278.513451/s
http_req_duration: avg=550.09ms med=627.64ms p(95)=641.29ms p(99)=643.39ms max=645.59ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    299.476829/s
"capacity": 10,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=5 peak_total=5 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r1
### toctou-conn13-cap10-r1  정원=10  VUS=200  시작=2026-12-10 23:03:09
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     26.742625/s
res_full: 178    216.372151/s
http_req_duration: avg=711.2ms  med=706.73ms p(95)=783.93ms p(99)=786.5ms  max=787.2ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    243.114777/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r2
### toctou-conn13-cap10-r2  정원=10  VUS=200  시작=2026-12-10 23:03:12
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     32.178181/s
res_full: 178    260.350733/s
http_req_duration: avg=589.72ms med=645.79ms p(95)=654.67ms p(99)=661.06ms max=662.72ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    292.528914/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r3
### toctou-conn13-cap10-r3  정원=10  VUS=200  시작=2026-12-10 23:03:14
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     34.040125/s
res_full: 178    275.415556/s
http_req_duration: avg=538.28ms med=557.57ms p(95)=614.9ms  p(99)=616.74ms max=617.26ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    309.455681/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=8
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r4
### toctou-conn13-cap10-r4  정원=10  VUS=200  시작=2026-12-10 23:03:17
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     34.535503/s
res_full: 179    294.374051/s
http_req_duration: avg=505.98ms med=568.22ms p(95)=580.68ms p(99)=582.76ms max=585.76ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    328.909555/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r5
### toctou-conn13-cap10-r5  정원=10  VUS=200  시작=2026-12-10 23:03:20
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     35.94322/s
res_full: 178    290.813322/s
http_req_duration: avg=535.2ms  med=567.71ms p(95)=586.41ms p(99)=589.28ms max=594.17ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    326.756541/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=12
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r6
### toctou-conn13-cap10-r6  정원=10  VUS=200  시작=2026-12-10 23:03:23
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     32.910218/s
res_full: 178    266.273579/s
http_req_duration: avg=573.22ms med=619.12ms p(95)=636.87ms p(99)=639.19ms max=639.72ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    299.183797/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=12
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r7
### toctou-conn13-cap10-r7  정원=10  VUS=200  시작=2026-12-10 23:03:26
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     32.498107/s
res_full: 178    262.939232/s
http_req_duration: avg=565.96ms med=620.98ms p(95)=652ms    p(99)=653.96ms max=655.62ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    295.43734/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r8
### toctou-conn13-cap10-r8  정원=10  VUS=200  시작=2026-12-10 23:03:29
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     31.019758/s
res_full: 178    250.978039/s
http_req_duration: avg=609.59ms med=668.55ms p(95)=685.56ms p(99)=687.99ms max=688.37ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    281.997796/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=12
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r9
### toctou-conn13-cap10-r9  정원=10  VUS=200  시작=2026-12-10 23:03:31
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     14.051692/s
res_full: 178    113.690966/s
http_req_duration: avg=1.32s    med=1.45s    p(95)=1.51s p(99)=1.51s max=1.51s
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    127.742659/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=13
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn13-cap10-r10
### toctou-conn13-cap10-r10  정원=10  VUS=200  시작=2026-12-10 23:03:35
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     28.891907/s
res_full: 178    233.761796/s
http_req_duration: avg=659.93ms med=716.64ms p(95)=729.83ms p(99)=732.12ms max=732.64ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    262.653703/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r1
### toctou-conn25-cap10-r1  정원=10  VUS=200  시작=2026-12-10 23:03:42
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 34     21.652806/s
res_full: 166    105.71664/s
http_req_duration: avg=1.28s med=1.31s p(95)=1.43s p(99)=1.53s max=1.55s
http_req_failed: 83.00% 166 out of 200
http_reqs: 200    127.369446/s
"capacity": 10,
"reservedCount": 34,
"actualReservations": 34,
"uniqueUsers": 34,
"uniqueActiveKeys": 34,
"totalLocks": 34
app_db_connections: after_run=25 peak_total=25 peak_active=25
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r2
### toctou-conn25-cap10-r2  정원=10  VUS=200  시작=2026-12-10 23:03:46
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 34     27.563908/s
res_full: 166    134.576725/s
http_req_duration: avg=999.24ms med=1.03s    p(95)=1.12s p(99)=1.19s max=1.21s
http_req_failed: 83.00% 166 out of 200
http_reqs: 200    162.140633/s
"capacity": 10,
"reservedCount": 34,
"actualReservations": 34,
"uniqueUsers": 34,
"uniqueActiveKeys": 34,
"totalLocks": 34
app_db_connections: after_run=25 peak_total=25 peak_active=19
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r3
### toctou-conn25-cap10-r3  정원=10  VUS=200  시작=2026-12-10 23:03:50
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 34     27.638594/s
res_full: 166    134.941368/s
http_req_duration: avg=892.86ms med=927.58ms p(95)=1.03s p(99)=1.17s max=1.2s
http_req_failed: 83.00% 166 out of 200
http_reqs: 200    162.579962/s
"capacity": 10,
"reservedCount": 34,
"actualReservations": 34,
"uniqueUsers": 34,
"uniqueActiveKeys": 34,
"totalLocks": 34
app_db_connections: after_run=25 peak_total=25 peak_active=25
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r4
### toctou-conn25-cap10-r4  정원=10  VUS=200  시작=2026-12-10 23:03:54
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 33     44.603919/s
res_full: 167    225.722864/s
http_req_duration: avg=598.05ms med=636.06ms p(95)=669.3ms  p(99)=720.96ms max=728.34ms
http_req_failed: 83.50% 167 out of 200
http_reqs: 200    270.326783/s
"capacity": 10,
"reservedCount": 33,
"actualReservations": 33,
"uniqueUsers": 33,
"uniqueActiveKeys": 33,
"totalLocks": 33
app_db_connections: after_run=25 peak_total=25 peak_active=15
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r5
### toctou-conn25-cap10-r5  정원=10  VUS=200  시작=2026-12-10 23:03:57
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 34     45.437093/s
res_full: 166    221.839927/s
http_req_duration: avg=597.46ms med=666.84ms p(95)=687.67ms p(99)=728.96ms max=741.8ms
http_req_failed: 83.00% 166 out of 200
http_reqs: 200    267.27702/s
"capacity": 10,
"reservedCount": 34,
"actualReservations": 34,
"uniqueUsers": 34,
"uniqueActiveKeys": 34,
"totalLocks": 34
app_db_connections: after_run=25 peak_total=25 peak_active=24
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r6
### toctou-conn25-cap10-r6  정원=10  VUS=200  시작=2026-12-10 23:03:59
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 34     45.022349/s
res_full: 166    219.814998/s
http_req_duration: avg=615.55ms med=671.59ms p(95)=705.56ms p(99)=733.38ms max=741.22ms
http_req_failed: 83.00% 166 out of 200
http_reqs: 200    264.837347/s
"capacity": 10,
"reservedCount": 34,
"actualReservations": 34,
"uniqueUsers": 34,
"uniqueActiveKeys": 34,
"totalLocks": 34
app_db_connections: after_run=25 peak_total=25 peak_active=25
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r7
### toctou-conn25-cap10-r7  정원=10  VUS=200  시작=2026-12-10 23:04:02
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 34     46.252336/s
res_full: 166    225.820231/s
http_req_duration: avg=586.01ms med=601.37ms p(95)=678.99ms p(99)=711.52ms max=720.99ms
http_req_failed: 83.00% 166 out of 200
http_reqs: 200    272.072567/s
"capacity": 10,
"reservedCount": 34,
"actualReservations": 34,
"uniqueUsers": 34,
"uniqueActiveKeys": 34,
"totalLocks": 34
app_db_connections: after_run=25 peak_total=25 peak_active=24
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r8
### toctou-conn25-cap10-r8  정원=10  VUS=200  시작=2026-12-10 23:04:05
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 34     48.861309/s
res_full: 166    238.558155/s
http_req_duration: avg=544.25ms med=599ms    p(95)=623.79ms p(99)=679.88ms max=693.53ms
http_req_failed: 83.00% 166 out of 200
http_reqs: 200    287.419463/s
"capacity": 10,
"reservedCount": 34,
"actualReservations": 34,
"uniqueUsers": 34,
"uniqueActiveKeys": 34,
"totalLocks": 34
app_db_connections: after_run=25 peak_total=25 peak_active=19
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r9
### toctou-conn25-cap10-r9  정원=10  VUS=200  시작=2026-12-10 23:04:08
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 33     51.170185/s
res_full: 167    258.952146/s
http_req_duration: avg=526.41ms med=575.08ms p(95)=586.26ms p(99)=632.74ms max=643.27ms
http_req_failed: 83.50% 167 out of 200
http_reqs: 200    310.122331/s
"capacity": 10,
"reservedCount": 33,
"actualReservations": 33,
"uniqueUsers": 33,
"uniqueActiveKeys": 33,
"totalLocks": 33
app_db_connections: after_run=25 peak_total=25 peak_active=19
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn25-cap10-r10
### toctou-conn25-cap10-r10  정원=10  VUS=200  시작=2026-12-10 23:04:11
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 33     53.603538/s
res_full: 167    271.266392/s
http_req_duration: avg=505.45ms med=535.15ms p(95)=561.8ms  p(99)=588.13ms max=606.4ms
http_req_failed: 83.50% 167 out of 200
http_reqs: 200    324.86993/s
"capacity": 10,
"reservedCount": 33,
"actualReservations": 33,
"uniqueUsers": 33,
"uniqueActiveKeys": 33,
"totalLocks": 33
app_db_connections: after_run=25 peak_total=25 peak_active=24
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r1
### toctou-conn50-cap10-r1  정원=10  VUS=200  시작=2026-12-10 23:04:17
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 59     45.421089/s
res_full: 141    108.548703/s
http_req_duration: avg=988.93ms med=993.38ms p(95)=1.21s p(99)=1.27s max=1.28s
http_req_failed: 70.50% 141 out of 200
http_reqs: 200    153.969792/s
"capacity": 10,
"reservedCount": 59,
"actualReservations": 59,
"uniqueUsers": 59,
"uniqueActiveKeys": 59,
"totalLocks": 59
app_db_connections: after_run=50 peak_total=50 peak_active=43
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r2
### toctou-conn50-cap10-r2  정원=10  VUS=200  시작=2026-12-10 23:04:21
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 59     62.15667/s
res_full: 141    148.543906/s
http_req_duration: avg=705.07ms med=736.37ms p(95)=890.63ms p(99)=927.51ms max=937.69ms
http_req_failed: 70.50% 141 out of 200
http_reqs: 200    210.700576/s
"capacity": 10,
"reservedCount": 59,
"actualReservations": 59,
"uniqueUsers": 59,
"uniqueActiveKeys": 59,
"totalLocks": 59
app_db_connections: after_run=50 peak_total=50 peak_active=42
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r3
### toctou-conn50-cap10-r3  정원=10  VUS=200  시작=2026-12-10 23:04:24
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 58     66.57163/s
res_full: 142    162.985715/s
http_req_duration: avg=644.64ms med=672.02ms p(95)=812.91ms p(99)=857.33ms max=865.82ms
http_req_failed: 71.00% 142 out of 200
http_reqs: 200    229.557345/s
"capacity": 10,
"reservedCount": 58,
"actualReservations": 58,
"uniqueUsers": 58,
"uniqueActiveKeys": 58,
"totalLocks": 58
app_db_connections: after_run=50 peak_total=50 peak_active=37
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r4
### toctou-conn50-cap10-r4  정원=10  VUS=200  시작=2026-12-10 23:04:27
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 58     71.634034/s
res_full: 142    175.379877/s
http_req_duration: avg=585.1ms  med=608.87ms p(95)=753.02ms p(99)=791.63ms max=801.26ms
http_req_failed: 71.00% 142 out of 200
http_reqs: 200    247.013911/s
"capacity": 10,
"reservedCount": 58,
"actualReservations": 58,
"uniqueUsers": 58,
"uniqueActiveKeys": 58,
"totalLocks": 58
app_db_connections: after_run=50 peak_total=50 peak_active=49
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r5
### toctou-conn50-cap10-r5  정원=10  VUS=200  시작=2026-12-10 23:04:30
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 59     62.368287/s
res_full: 141    149.049634/s
http_req_duration: avg=649.68ms med=691.06ms p(95)=885.71ms p(99)=928.92ms max=935.28ms
http_req_failed: 70.50% 141 out of 200
http_reqs: 200    211.417921/s
"capacity": 10,
"reservedCount": 59,
"actualReservations": 59,
"uniqueUsers": 59,
"uniqueActiveKeys": 59,
"totalLocks": 59
app_db_connections: after_run=50 peak_total=50 peak_active=47
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r6
### toctou-conn50-cap10-r6  정원=10  VUS=200  시작=2026-12-10 23:04:33
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 58     65.770241/s
res_full: 142    161.023693/s
http_req_duration: avg=620.4ms  med=644.02ms p(95)=817.73ms p(99)=869.01ms max=878.36ms
http_req_failed: 71.00% 142 out of 200
http_reqs: 200    226.793934/s
"capacity": 10,
"reservedCount": 58,
"actualReservations": 58,
"uniqueUsers": 58,
"uniqueActiveKeys": 58,
"totalLocks": 58
app_db_connections: after_run=50 peak_total=50 peak_active=48
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r7
### toctou-conn50-cap10-r7  정원=10  VUS=200  시작=2026-12-10 23:04:36
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 59     70.395269/s
res_full: 141    168.232763/s
http_req_duration: avg=614.88ms med=655.74ms p(95)=781.42ms p(99)=818.17ms max=830.12ms
http_req_failed: 70.50% 141 out of 200
http_reqs: 200    238.628032/s
"capacity": 10,
"reservedCount": 59,
"actualReservations": 59,
"uniqueUsers": 59,
"uniqueActiveKeys": 59,
"totalLocks": 59
app_db_connections: after_run=50 peak_total=50 peak_active=48
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r8
### toctou-conn50-cap10-r8  정원=10  VUS=200  시작=2026-12-10 23:04:39
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 59     73.822374/s
res_full: 141    176.422961/s
http_req_duration: avg=569.84ms med=593.24ms p(95)=743.81ms p(99)=787.79ms max=796.37ms
http_req_failed: 70.50% 141 out of 200
http_reqs: 200    250.245334/s
"capacity": 10,
"reservedCount": 59,
"actualReservations": 59,
"uniqueUsers": 59,
"uniqueActiveKeys": 59,
"totalLocks": 59
app_db_connections: after_run=50 peak_total=50 peak_active=48
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r9
### toctou-conn50-cap10-r9  정원=10  VUS=200  시작=2026-12-10 23:04:42
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 59     70.071875/s
res_full: 141    167.459904/s
http_req_duration: avg=600.63ms med=611.93ms p(95)=747.18ms p(99)=804.55ms max=831.42ms
http_req_failed: 70.50% 141 out of 200
http_reqs: 200    237.531779/s
"capacity": 10,
"reservedCount": 59,
"actualReservations": 59,
"uniqueUsers": 59,
"uniqueActiveKeys": 59,
"totalLocks": 59
app_db_connections: after_run=50 peak_total=50 peak_active=39
server_log: failed_to_create=0 prisma_codes={}
== toctou-conn50-cap10-r10
### toctou-conn50-cap10-r10  정원=10  VUS=200  시작=2026-12-10 23:04:45
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 59     54.566449/s
res_full: 141    130.404564/s
http_req_duration: avg=767.9ms  med=817.36ms p(95)=1.02s p(99)=1.06s max=1.07s
http_req_failed: 70.50% 141 out of 200
http_reqs: 200    184.971013/s
"capacity": 10,
"reservedCount": 59,
"actualReservations": 59,
"uniqueUsers": 59,
"uniqueActiveKeys": 59,
"totalLocks": 59
app_db_connections: after_run=50 peak_total=50 peak_active=41
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r1
### toctou-default-cap3-r1  정원=3  VUS=200  시작=2026-12-10 23:04:54
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     16.743183/s
res_full: 185    206.499257/s
http_req_duration: avg=774.51ms med=832.28ms p(95)=871.85ms p(99)=875.85ms max=875.85ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    223.24244/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=6
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r2
### toctou-default-cap3-r2  정원=3  VUS=200  시작=2026-12-10 23:04:57
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     20.39625/s
res_full: 185    251.553752/s
http_req_duration: avg=609.12ms med=679.95ms p(95)=702.76ms p(99)=704.59ms max=706.67ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    271.950003/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r3
### toctou-default-cap3-r3  정원=3  VUS=200  시작=2026-12-10 23:05:00
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     22.917145/s
res_full: 185    282.644785/s
http_req_duration: avg=553.27ms med=604.12ms p(95)=622.62ms p(99)=623.67ms max=630.04ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    305.56193/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r4
### toctou-default-cap3-r4  정원=3  VUS=200  시작=2026-12-10 23:05:03
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     20.603682/s
res_full: 185    254.112083/s
http_req_duration: avg=599.16ms med=630.9ms  p(95)=696.62ms p(99)=699.2ms  max=701.39ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    274.715765/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=9
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r5
### toctou-default-cap3-r5  정원=3  VUS=200  시작=2026-12-10 23:05:06
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     17.461919/s
res_full: 185    215.363672/s
http_req_duration: avg=664.55ms med=734.74ms p(95)=784ms    p(99)=788.04ms max=801.8ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    232.825591/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r6
### toctou-default-cap3-r6  정원=3  VUS=200  시작=2026-12-10 23:05:09
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 13     23.413505/s
res_full: 187    336.79427/s
http_req_duration: avg=472.3ms  med=515.86ms p(95)=526.41ms p(99)=529.43ms max=530.5ms
http_req_failed: 93.50% 187 out of 200
http_reqs: 200    360.207775/s
"capacity": 3,
"reservedCount": 13,
"actualReservations": 13,
"uniqueUsers": 13,
"uniqueActiveKeys": 13,
"totalLocks": 13
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r7
### toctou-default-cap3-r7  정원=3  VUS=200  시작=2026-12-10 23:05:11
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 13     23.965965/s
res_full: 187    344.741194/s
http_req_duration: avg=460.68ms med=502.73ms p(95)=511.46ms p(99)=513.76ms max=514.28ms
http_req_failed: 93.50% 187 out of 200
http_reqs: 200    368.70716/s
"capacity": 3,
"reservedCount": 13,
"actualReservations": 13,
"uniqueUsers": 13,
"uniqueActiveKeys": 13,
"totalLocks": 13
app_db_connections: after_run=13 peak_total=13 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r8
### toctou-default-cap3-r8  정원=3  VUS=200  시작=2026-12-10 23:05:14
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     25.914488/s
res_full: 185    319.612015/s
http_req_duration: avg=494.55ms med=537.41ms p(95)=556.81ms p(99)=558.11ms max=560.69ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    345.526503/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r9
### toctou-default-cap3-r9  정원=3  VUS=200  시작=2026-12-10 23:05:17
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     22.728633/s
res_full: 185    280.319807/s
http_req_duration: avg=558.44ms med=611.5ms  p(95)=630.74ms p(99)=632.59ms max=633.77ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    303.04844/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=8
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r10
### toctou-default-cap3-r10  정원=3  VUS=200  시작=2026-12-10 23:05:19
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     24.147096/s
res_full: 185    297.814189/s
http_req_duration: avg=526.29ms med=580ms    p(95)=591.14ms p(99)=593.06ms max=597.17ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    321.961285/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=3
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r11
### toctou-default-cap3-r11  정원=3  VUS=200  시작=2026-12-10 23:05:22
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     21.876174/s
res_full: 185    269.806141/s
http_req_duration: avg=584.06ms med=610.25ms p(95)=663.04ms p(99)=664.69ms max=669.33ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    291.682314/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r12
### toctou-default-cap3-r12  정원=3  VUS=200  시작=2026-12-10 23:05:25
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     23.825979/s
res_full: 185    293.853739/s
http_req_duration: avg=520.89ms med=529.72ms p(95)=594.66ms p(99)=597.03ms max=599.93ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    317.679718/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=3
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r13
### toctou-default-cap3-r13  정원=3  VUS=200  시작=2026-12-10 23:05:28
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     25.539418/s
res_full: 185    314.986156/s
http_req_duration: avg=487.15ms med=537.76ms p(95)=560.18ms p(99)=562.39ms max=562.63ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    340.525574/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r14
### toctou-default-cap3-r14  정원=3  VUS=200  시작=2026-12-10 23:05:31
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     25.978979/s
res_full: 185    320.407406/s
http_req_duration: avg=491.14ms med=530.82ms p(95)=539.9ms  p(99)=542.49ms max=543.69ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    346.386385/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r15
### toctou-default-cap3-r15  정원=3  VUS=200  시작=2026-12-10 23:05:34
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     21.300652/s
res_full: 185    262.70804/s
http_req_duration: avg=594.52ms med=603.42ms p(95)=675.02ms p(99)=682.06ms max=682.58ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    284.008692/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r16
### toctou-default-cap3-r16  정원=3  VUS=200  시작=2026-12-10 23:05:36
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     23.518071/s
res_full: 185    290.056214/s
http_req_duration: avg=530.38ms med=587.9ms  p(95)=610.66ms p(99)=612.85ms max=620.53ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    313.574286/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r17
### toctou-default-cap3-r17  정원=3  VUS=200  시작=2026-12-10 23:05:39
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 14     21.860763/s
res_full: 186    290.435854/s
http_req_duration: avg=539.64ms med=581.45ms p(95)=605.83ms p(99)=608.8ms  max=615.18ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    312.296617/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r18
### toctou-default-cap3-r18  정원=3  VUS=200  시작=2026-12-10 23:05:42
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 14     23.862293/s
res_full: 186    317.027604/s
http_req_duration: avg=493.02ms med=543.98ms p(95)=553.77ms p(99)=557.69ms max=559.52ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    340.889896/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=13 peak_total=13 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r19
### toctou-default-cap3-r19  정원=3  VUS=200  시작=2026-12-10 23:05:45
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     24.96389/s
res_full: 185    307.887973/s
http_req_duration: avg=502.39ms med=553.04ms p(95)=563.34ms p(99)=569.5ms  max=570.03ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    332.851863/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r20
### toctou-default-cap3-r20  정원=3  VUS=200  시작=2026-12-10 23:05:48
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 14     22.173307/s
res_full: 186    294.588224/s
http_req_duration: avg=543.87ms med=578.44ms p(95)=612.75ms p(99)=614.83ms max=615.35ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    316.761531/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r21
### toctou-default-cap3-r21  정원=3  VUS=200  시작=2026-12-10 23:05:50
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 14     23.39885/s
res_full: 186    310.870437/s
http_req_duration: avg=495.21ms med=550.69ms p(95)=564.87ms p(99)=567.02ms max=568.15ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    334.269287/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=13 peak_total=13 peak_active=6
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r22
### toctou-default-cap3-r22  정원=3  VUS=200  시작=2026-12-10 23:05:53
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     25.596047/s
res_full: 185    315.684575/s
http_req_duration: avg=485.35ms med=502.66ms p(95)=557.12ms p(99)=558.9ms  max=560.19ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    341.280621/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=3
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r23
### toctou-default-cap3-r23  정원=3  VUS=200  시작=2026-12-10 23:05:56
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 14     21.603545/s
res_full: 186    287.018523/s
http_req_duration: avg=544.37ms med=562.13ms p(95)=616.88ms p(99)=621.06ms max=621.17ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    308.622067/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r24
### toctou-default-cap3-r24  정원=3  VUS=200  시작=2026-12-10 23:05:59
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 14     21.68988/s
res_full: 186    288.165552/s
http_req_duration: avg=539.31ms med=606.87ms p(95)=617.48ms p(99)=620.24ms max=621.1ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    309.855432/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r25
### toctou-default-cap3-r25  정원=3  VUS=200  시작=2026-12-10 23:06:02
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     19.445671/s
res_full: 185    239.829946/s
http_req_duration: avg=629.52ms med=686.99ms p(95)=699.98ms p(99)=703.36ms max=708.01ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    259.275618/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=13
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r26
### toctou-default-cap3-r26  정원=3  VUS=200  시작=2026-12-10 23:06:05
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     21.631341/s
res_full: 185    266.786533/s
http_req_duration: avg=579.54ms med=648.72ms p(95)=661.73ms p(99)=663.21ms max=664.81ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    288.417874/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r27
### toctou-default-cap3-r27  정원=3  VUS=200  시작=2026-12-10 23:06:08
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     22.35702/s
res_full: 185    275.736582/s
http_req_duration: avg=560.64ms med=618.36ms p(95)=641.11ms p(99)=650.11ms max=650.64ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    298.093602/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r28
### toctou-default-cap3-r28  정원=3  VUS=200  시작=2026-12-10 23:06:11
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 14     24.180986/s
res_full: 186    321.261667/s
http_req_duration: avg=475.89ms med=536.42ms p(95)=546.3ms  p(99)=554.22ms max=564.53ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    345.442653/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=13 peak_total=13 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r29
### toctou-default-cap3-r29  정원=3  VUS=200  시작=2026-12-10 23:06:13
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 15     25.691953/s
res_full: 185    316.867418/s
http_req_duration: avg=483.1ms  med=542.06ms p(95)=556.82ms p(99)=559.8ms  max=564.14ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    342.559371/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap3-r30
### toctou-default-cap3-r30  정원=3  VUS=200  시작=2026-12-10 23:06:16
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 14     21.067157/s
res_full: 186    279.892226/s
http_req_duration: avg=557.41ms med=583.66ms p(95)=639.59ms p(99)=641.19ms max=644.85ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    300.959383/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r1
### toctou-default-cap10-r1  정원=10  VUS=200  시작=2026-12-10 23:06:19
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 19     28.32949/s
res_full: 181    269.875672/s
http_req_duration: avg=572.52ms med=581.07ms p(95)=641.93ms p(99)=643.28ms max=645.27ms
http_req_failed: 90.50% 181 out of 200
http_reqs: 200    298.205163/s
"capacity": 10,
"reservedCount": 19,
"actualReservations": 19,
"uniqueUsers": 19,
"uniqueActiveKeys": 19,
"totalLocks": 19
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r2
### toctou-default-cap10-r2  정원=10  VUS=200  시작=2026-12-10 23:06:22
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     32.199383/s
res_full: 178    260.522283/s
http_req_duration: avg=552.81ms med=636.19ms p(95)=644.7ms  p(99)=646.91ms max=647.43ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    292.721666/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=9
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r3
### toctou-default-cap10-r3  정원=10  VUS=200  시작=2026-12-10 23:06:25
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     33.624835/s
res_full: 178    272.055485/s
http_req_duration: avg=539.93ms med=606.94ms p(95)=622.42ms p(99)=626.13ms max=629.95ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    305.68032/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=8
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r4
### toctou-default-cap10-r4  정원=10  VUS=200  시작=2026-12-10 23:06:27
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     33.203712/s
res_full: 179    283.02212/s
http_req_duration: avg=524.1ms  med=585.51ms p(95)=594.65ms p(99)=599.23ms max=599.37ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    316.225832/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r5
### toctou-default-cap10-r5  정원=10  VUS=200  시작=2026-12-10 23:06:30
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     35.224539/s
res_full: 179    300.247259/s
http_req_duration: avg=499.36ms med=550.99ms p(95)=573.88ms p(99)=575.65ms max=576.22ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    335.471798/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r6
### toctou-default-cap10-r6  정원=10  VUS=200  시작=2026-12-10 23:06:33
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     27.5745/s
res_full: 179    235.039783/s
http_req_duration: avg=631.38ms med=703.15ms p(95)=723.66ms p(99)=725.12ms max=729.23ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    262.614283/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r7
### toctou-default-cap10-r7  정원=10  VUS=200  시작=2026-12-10 23:06:36
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     22.083631/s
res_full: 178    178.676648/s
http_req_duration: avg=793.66ms med=812.86ms p(95)=946.65ms p(99)=951.55ms max=951.55ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    200.760279/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=10
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r8
### toctou-default-cap10-r8  정원=10  VUS=200  시작=2026-12-10 23:06:39
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     35.439788/s
res_full: 178    286.740106/s
http_req_duration: avg=511.86ms med=572.01ms p(95)=587.51ms p(99)=589.32ms max=594.69ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    322.179895/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r9
### toctou-default-cap10-r9  정원=10  VUS=200  시작=2026-12-10 23:06:42
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 17     24.650038/s
res_full: 183    265.350413/s
http_req_duration: avg=556.44ms med=576.84ms p(95)=588.74ms p(99)=641.51ms max=648.88ms
http_req_failed: 91.50% 183 out of 200
http_reqs: 200    290.000451/s
"capacity": 10,
"reservedCount": 17,
"actualReservations": 17,
"uniqueUsers": 17,
"uniqueActiveKeys": 17,
"totalLocks": 17
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r10
### toctou-default-cap10-r10  정원=10  VUS=200  시작=2026-12-10 23:06:45
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     35.733173/s
res_full: 178    289.113856/s
http_req_duration: avg=498.36ms med=559.39ms p(95)=584.25ms p(99)=585.49ms max=589.74ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    324.84703/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r11
### toctou-default-cap10-r11  정원=10  VUS=200  시작=2026-12-10 23:06:48
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     37.530333/s
res_full: 178    303.654516/s
http_req_duration: avg=457.67ms med=483.34ms p(95)=496.17ms p(99)=499.64ms max=502.98ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    341.18485/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r12
### toctou-default-cap10-r12  정원=10  VUS=200  시작=2026-12-10 23:06:51
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     30.055133/s
res_full: 178    243.173352/s
http_req_duration: avg=605.74ms med=691.21ms p(95)=701.05ms p(99)=704.53ms max=705.31ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    273.228486/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=12
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r13
### toctou-default-cap10-r13  정원=10  VUS=200  시작=2026-12-10 23:06:54
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     35.844548/s
res_full: 178    290.01498/s
http_req_duration: avg=500.09ms med=550.62ms p(95)=575.8ms  p(99)=576.98ms max=580.11ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    325.859528/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=6
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r14
### toctou-default-cap10-r14  정원=10  VUS=200  시작=2026-12-10 23:06:56
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     33.272819/s
res_full: 179    283.611172/s
http_req_duration: avg=531.49ms med=556.97ms p(95)=608.63ms p(99)=610.72ms max=610.95ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    316.883991/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r15
### toctou-default-cap10-r15  정원=10  VUS=200  시작=2026-12-10 23:06:59
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     35.046781/s
res_full: 178    283.56032/s
http_req_duration: avg=522.43ms med=543.49ms p(95)=596.71ms p(99)=598.88ms max=600.01ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    318.607101/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=9
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r16
### toctou-default-cap10-r16  정원=10  VUS=200  시작=2026-12-10 23:07:02
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     33.137002/s
res_full: 178    268.108468/s
http_req_duration: avg=546.31ms med=555.07ms p(95)=638.46ms p(99)=641.27ms max=641.51ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    301.245469/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r17
### toctou-default-cap10-r17  정원=10  VUS=200  시작=2026-12-10 23:07:05
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     34.924784/s
res_full: 179    297.692204/s
http_req_duration: avg=494.15ms med=547.8ms  p(95)=569.48ms p(99)=571.89ms max=575.23ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    332.616987/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r18
### toctou-default-cap10-r18  정원=10  VUS=200  시작=2026-12-10 23:07:08
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     34.743811/s
res_full: 179    296.149625/s
http_req_duration: avg=503.28ms med=551.39ms p(95)=576.05ms p(99)=578.17ms max=578.68ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    330.893435/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r19
### toctou-default-cap10-r19  정원=10  VUS=200  시작=2026-12-10 23:07:10
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     34.029849/s
res_full: 179    290.063949/s
http_req_duration: avg=514.02ms med=578.24ms p(95)=587.8ms  p(99)=590.68ms max=596.57ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    324.093797/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=6
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r20
### toctou-default-cap10-r20  정원=10  VUS=200  시작=2026-12-10 23:07:13
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     33.613266/s
res_full: 178    271.961876/s
http_req_duration: avg=546.65ms med=582.3ms  p(95)=628.66ms p(99)=631.91ms max=632.97ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    305.575142/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=10
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r21
### toctou-default-cap10-r21  정원=10  VUS=200  시작=2026-12-10 23:07:16
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     33.274179/s
res_full: 179    283.622766/s
http_req_duration: avg=511.92ms med=518.82ms p(95)=598.04ms p(99)=600.67ms max=601.72ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    316.896945/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=6
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r22
### toctou-default-cap10-r22  정원=10  VUS=200  시작=2026-12-10 23:07:19
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     35.835556/s
res_full: 178    289.94223/s
http_req_duration: avg=498.2ms  med=561.91ms p(95)=583.02ms p(99)=584.74ms max=586.84ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    325.777786/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r23
### toctou-default-cap10-r23  정원=10  VUS=200  시작=2026-12-10 23:07:22
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     33.81337/s
res_full: 178    273.580907/s
http_req_duration: avg=541.23ms med=601.88ms p(95)=612.96ms p(99)=615.52ms max=625.2ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    307.394277/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=7
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r24
### toctou-default-cap10-r24  정원=10  VUS=200  시작=2026-12-10 23:07:25
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     34.715006/s
res_full: 178    280.875961/s
http_req_duration: avg=516.78ms med=534.46ms p(95)=598.31ms p(99)=602.21ms max=603.4ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    315.590967/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=6
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r25
### toctou-default-cap10-r25  정원=10  VUS=200  시작=2026-12-10 23:07:27
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     32.904984/s
res_full: 179    280.475812/s
http_req_duration: avg=520.53ms med=593.51ms p(95)=602.4ms  p(99)=604.7ms  max=607.27ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    313.380796/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r26
### toctou-default-cap10-r26  정원=10  VUS=200  시작=2026-12-10 23:07:30
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 19     30.778048/s
res_full: 181    293.201405/s
http_req_duration: avg=506.47ms med=569.07ms p(95)=581.38ms p(99)=586.33ms max=589.13ms
http_req_failed: 90.50% 181 out of 200
http_reqs: 200    323.979453/s
"capacity": 10,
"reservedCount": 19,
"actualReservations": 19,
"uniqueUsers": 19,
"uniqueActiveKeys": 19,
"totalLocks": 19
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r27
### toctou-default-cap10-r27  정원=10  VUS=200  시작=2026-12-10 23:07:33
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 21     35.951068/s
res_full: 179    306.440052/s
http_req_duration: avg=489.31ms med=542.58ms p(95)=549.49ms p(99)=551.03ms max=552.02ms
http_req_failed: 89.50% 179 out of 200
http_reqs: 200    342.391119/s
"capacity": 10,
"reservedCount": 21,
"actualReservations": 21,
"uniqueUsers": 21,
"uniqueActiveKeys": 21,
"totalLocks": 21
app_db_connections: after_run=13 peak_total=13 peak_active=6
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r28
### toctou-default-cap10-r28  정원=10  VUS=200  시작=2026-12-10 23:07:36
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     37.359562/s
res_full: 178    302.27282/s
http_req_duration: avg=491.03ms med=548.72ms p(95)=555.91ms p(99)=558.52ms max=561.82ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    339.632382/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r29
### toctou-default-cap10-r29  정원=10  VUS=200  시작=2026-12-10 23:07:39
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 20     32.011468/s
res_full: 180    288.10321/s
http_req_duration: avg=523.52ms med=548.16ms p(95)=595.5ms  p(99)=597.06ms max=598.09ms
http_req_failed: 90.00% 180 out of 200
http_reqs: 200    320.114678/s
"capacity": 10,
"reservedCount": 20,
"actualReservations": 20,
"uniqueUsers": 20,
"uniqueActiveKeys": 20,
"totalLocks": 20
app_db_connections: after_run=13 peak_total=13 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== toctou-default-cap10-r30
### toctou-default-cap10-r30  정원=10  VUS=200  시작=2026-12-10 23:07:41
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 22     37.156545/s
res_full: 178    300.630226/s
http_req_duration: avg=487.42ms med=504.21ms p(95)=560.17ms p(99)=560.75ms max=561.52ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    337.78677/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
app_db_connections: after_run=13 peak_total=13 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== check-current-cap3-vu1-r1
### check-current-cap3-vu1-r1  정원=3  VUS=1  시작=2026-12-10 23:14:01
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 1      15.98302/s
http_req_duration: avg=54.63ms med=54.63ms p(95)=54.63ms p(99)=54.63ms max=54.63ms
http_req_failed: 0.00%  0 out of 1
http_reqs: 1      15.98302/s
"capacity": 3,
"reservedCount": 1,
"actualReservations": 1,
"uniqueUsers": 1,
"uniqueActiveKeys": 1,
"totalLocks": 1
app_db_connections: after_run=2 peak_total=2 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r1
### current-default-cap3-r1  정원=3  VUS=200  시작=2026-12-10 23:14:04
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      3.519789/s
res_full: 197    231.132789/s
http_req_duration: avg=751.27ms med=782.65ms p(95)=816.83ms p(99)=820.09ms max=821.18ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    234.652578/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r2
### current-default-cap3-r2  정원=3  VUS=200  시작=2026-12-10 23:14:07
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.34719/s
res_full: 197    285.465502/s
http_req_duration: avg=584.12ms med=640.89ms p(95)=657.39ms p(99)=661.48ms max=666.57ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    289.812693/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=5
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r3
### current-default-cap3-r3  정원=3  VUS=200  시작=2026-12-10 23:14:09
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.312011/s
res_full: 197    283.155374/s
http_req_duration: avg=588.1ms  med=617.56ms p(95)=656.9ms  p(99)=657.77ms max=670.39ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    287.467385/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r4
### current-default-cap3-r4  정원=3  VUS=200  시작=2026-12-10 23:14:12
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.871263/s
res_full: 197    319.879608/s
http_req_duration: avg=517.82ms med=564.31ms p(95)=577.57ms p(99)=581.13ms max=584.36ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    324.750871/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r5
### current-default-cap3-r5  정원=3  VUS=200  시작=2026-12-10 23:14:15
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.27031/s
res_full: 197    346.083677/s
http_req_duration: avg=484.47ms med=527.33ms p(95)=536.15ms p(99)=538.18ms max=544.49ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    351.353987/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r6
### current-default-cap3-r6  정원=3  VUS=200  시작=2026-12-10 23:14:18
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.060431/s
res_full: 197    332.301624/s
http_req_duration: avg=494.71ms med=548.3ms  p(95)=560.52ms p(99)=563.53ms max=567.57ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    337.362055/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r7
### current-default-cap3-r7  정원=3  VUS=200  시작=2026-12-10 23:14:21
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.52095/s
res_full: 197    296.875692/s
http_req_duration: avg=544.36ms med=589.86ms p(95)=601.48ms p(99)=603.87ms max=617.76ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    301.396642/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=12
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r8
### current-default-cap3-r8  정원=3  VUS=200  시작=2026-12-10 23:14:24
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.445864/s
res_full: 197    291.945058/s
http_req_duration: avg=566.3ms  med=609.82ms p(95)=619.16ms p(99)=621.25ms max=622.91ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    296.390922/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r9
### current-default-cap3-r9  정원=3  VUS=200  시작=2026-12-10 23:14:27
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.623719/s
res_full: 197    303.624194/s
http_req_duration: avg=558.25ms med=603.07ms p(95)=617.9ms  p(99)=619.48ms max=621.18ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    308.247913/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=9
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r10
### current-default-cap3-r10  정원=3  VUS=200  시작=2026-12-10 23:14:29
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.834134/s
res_full: 197    317.441441/s
http_req_duration: avg=514.05ms med=569.54ms p(95)=586.35ms p(99)=587.42ms max=587.66ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    322.275575/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r11
### current-default-cap3-r11  정원=3  VUS=200  시작=2026-12-10 23:14:32
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.638777/s
res_full: 197    304.613016/s
http_req_duration: avg=533.96ms med=594.15ms p(95)=623.1ms  p(99)=626.11ms max=627.89ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    309.251793/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r12
### current-default-cap3-r12  정원=3  VUS=200  시작=2026-12-10 23:14:35
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.032015/s
res_full: 197    330.435675/s
http_req_duration: avg=494.56ms med=545.33ms p(95)=563.69ms p(99)=566.75ms max=569.67ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    335.467691/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r13
### current-default-cap3-r13  정원=3  VUS=200  시작=2026-12-10 23:14:38
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.223497/s
res_full: 197    277.342953/s
http_req_duration: avg=555.74ms med=547.35ms p(95)=640.18ms p(99)=645.1ms  max=645.91ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    281.56645/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r14
### current-default-cap3-r14  정원=3  VUS=200  시작=2026-12-10 23:14:41
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.344514/s
res_full: 197    350.956392/s
http_req_duration: avg=464.22ms med=510.05ms p(95)=525.68ms p(99)=531.7ms  max=532.22ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    356.300905/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r15
### current-default-cap3-r15  정원=3  VUS=200  시작=2026-12-10 23:14:43
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.510108/s
res_full: 197    361.830451/s
http_req_duration: avg=449.95ms med=494.72ms p(95)=517.68ms p(99)=520.39ms max=523.04ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    367.340559/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r16
### current-default-cap3-r16  정원=3  VUS=200  시작=2026-12-10 23:14:46
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.334157/s
res_full: 197    350.276336/s
http_req_duration: avg=481.16ms med=518.97ms p(95)=528.22ms p(99)=534.19ms max=535.36ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    355.610493/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r17
### current-default-cap3-r17  정원=3  VUS=200  시작=2026-12-10 23:14:49
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.322367/s
res_full: 197    349.502093/s
http_req_duration: avg=468.28ms med=515.43ms p(95)=527.94ms p(99)=533.43ms max=534.68ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    354.824459/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r18
### current-default-cap3-r18  정원=3  VUS=200  시작=2026-12-10 23:14:51
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.311884/s
res_full: 197    348.813697/s
http_req_duration: avg=467.69ms med=521.46ms p(95)=538.29ms p(99)=540.86ms max=546.49ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    354.125581/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r19
### current-default-cap3-r19  정원=3  VUS=200  시작=2026-12-10 23:14:54
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.463746/s
res_full: 197    358.786014/s
http_req_duration: avg=457.4ms  med=473.64ms p(95)=518.12ms p(99)=520.72ms max=521.38ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    364.24976/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r20
### current-default-cap3-r20  정원=3  VUS=200  시작=2026-12-10 23:14:57
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.665671/s
res_full: 197    372.04573/s
http_req_duration: avg=444.36ms med=488.21ms p(95)=507.55ms p(99)=511.26ms max=512.83ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    377.711401/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r21
### current-default-cap3-r21  정원=3  VUS=200  시작=2026-12-10 23:14:59
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.15681/s
res_full: 197    338.630523/s
http_req_duration: avg=485.15ms med=533.57ms p(95)=553.82ms p(99)=556.22ms max=556.82ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    343.787333/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r22
### current-default-cap3-r22  정원=3  VUS=200  시작=2026-12-10 23:15:02
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.407143/s
res_full: 197    355.069025/s
http_req_duration: avg=459.61ms med=510.89ms p(95)=531.1ms  p(99)=539.37ms max=539.37ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    360.476167/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r23
### current-default-cap3-r23  정원=3  VUS=200  시작=2026-12-10 23:15:05
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.626483/s
res_full: 197    369.472356/s
http_req_duration: avg=447.87ms med=496.74ms p(95)=508.1ms  p(99)=511.61ms max=512.17ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    375.098839/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r24
### current-default-cap3-r24  정원=3  VUS=200  시작=2026-12-10 23:15:07
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.810518/s
res_full: 197    381.557339/s
http_req_duration: avg=406.56ms med=438.12ms p(95)=476.78ms p(99)=479.49ms max=480.62ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    387.367857/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=8
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r25
### current-default-cap3-r25  정원=3  VUS=200  시작=2026-12-10 23:15:10
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.571877/s
res_full: 197    365.886592/s
http_req_duration: avg=457.21ms med=496.43ms p(95)=509.21ms p(99)=514.67ms max=519.47ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    371.458469/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r26
### current-default-cap3-r26  정원=3  VUS=200  시작=2026-12-10 23:15:13
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      5.643755/s
res_full: 197    370.606572/s
http_req_duration: avg=439.96ms med=485.82ms p(95)=495.67ms p(99)=503.83ms max=504.39ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    376.250327/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r27
### current-default-cap3-r27  정원=3  VUS=200  시작=2026-12-10 23:15:15
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.966392/s
res_full: 197    326.126436/s
http_req_duration: avg=511.01ms med=562.44ms p(95)=573.72ms p(99)=575.81ms max=578ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    331.092828/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r28
### current-default-cap3-r28  정원=3  VUS=200  시작=2026-12-10 23:15:18
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.171578/s
res_full: 197    273.93363/s
http_req_duration: avg=593.52ms med=635.82ms p(95)=645.37ms p(99)=656.8ms  max=658.31ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    278.105208/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=12
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r29
### current-default-cap3-r29  정원=3  VUS=200  시작=2026-12-10 23:15:21
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.926584/s
res_full: 197    323.512352/s
http_req_duration: avg=510.26ms med=550.78ms p(95)=566.56ms p(99)=568.18ms max=569.17ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    328.438936/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap3-r30
### current-default-cap3-r30  정원=3  VUS=200  시작=2026-12-10 23:15:24
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":3}
res_created: 3      4.253218/s
res_full: 197    279.29468/s
http_req_duration: avg=557.41ms med=604.73ms p(95)=643.8ms  p(99)=649.96ms max=656.65ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    283.547899/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r1
### current-default-cap10-r1  정원=10  VUS=200  시작=2026-12-10 23:15:27
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     17.247464/s
res_full: 190    327.701807/s
http_req_duration: avg=486.9ms  med=539.73ms p(95)=547.36ms p(99)=548.85ms max=552.36ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    344.94927/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r2
### current-default-cap10-r2  정원=10  VUS=200  시작=2026-12-10 23:15:30
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     14.249531/s
res_full: 190    270.741082/s
http_req_duration: avg=578.65ms med=624.81ms p(95)=645.23ms p(99)=650.82ms max=652.99ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    284.990613/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=12
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r3
### current-default-cap10-r3  정원=10  VUS=200  시작=2026-12-10 23:15:32
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.693613/s
res_full: 190    317.178646/s
http_req_duration: avg=508.86ms med=555.23ms p(95)=574.45ms p(99)=575.72ms max=576.38ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    333.872259/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r4
### current-default-cap10-r4  정원=10  VUS=200  시작=2026-12-10 23:15:35
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.695706/s
res_full: 190    317.218415/s
http_req_duration: avg=501.3ms  med=553.88ms p(95)=568.46ms p(99)=573.05ms max=573.97ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    333.914121/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r5
### current-default-cap10-r5  정원=10  VUS=200  시작=2026-12-10 23:15:38
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     17.234212/s
res_full: 190    327.450033/s
http_req_duration: avg=478.57ms med=530.96ms p(95)=542.28ms p(99)=545.03ms max=550.6ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    344.684245/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r6
### current-default-cap10-r6  정원=10  VUS=200  시작=2026-12-10 23:15:41
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     17.429823/s
res_full: 190    331.166632/s
http_req_duration: avg=485.35ms med=535.19ms p(95)=545.93ms p(99)=549.81ms max=551.15ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    348.596455/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r7
### current-default-cap10-r7  정원=10  VUS=200  시작=2026-12-10 23:15:43
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     15.812257/s
res_full: 190    300.432876/s
http_req_duration: avg=518.2ms  med=561.04ms p(95)=585.91ms p(99)=588.03ms max=589.51ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    316.245133/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r8
### current-default-cap10-r8  정원=10  VUS=200  시작=2026-12-10 23:15:46
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.565787/s
res_full: 190    314.749944/s
http_req_duration: avg=496.8ms  med=555.43ms p(95)=567.33ms p(99)=570.05ms max=574.06ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    331.315731/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r9
### current-default-cap10-r9  정원=10  VUS=200  시작=2026-12-10 23:15:49
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     17.48441/s
res_full: 190    332.203782/s
http_req_duration: avg=486.5ms  med=529.56ms p(95)=542.48ms p(99)=544.66ms max=546.53ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    349.688192/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r10
### current-default-cap10-r10  정원=10  VUS=200  시작=2026-12-10 23:15:52
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     15.503116/s
res_full: 190    294.559212/s
http_req_duration: avg=532.82ms med=599.23ms p(95)=616.56ms p(99)=618.74ms max=620.46ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    310.062329/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r11
### current-default-cap10-r11  정원=10  VUS=200  시작=2026-12-10 23:15:55
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     18.490851/s
res_full: 190    351.326164/s
http_req_duration: avg=448.4ms  med=495.96ms p(95)=511.59ms p(99)=511.59ms max=514.1ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    369.817015/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r12
### current-default-cap10-r12  정원=10  VUS=200  시작=2026-12-10 23:15:57
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.39616/s
res_full: 190    311.527042/s
http_req_duration: avg=493.78ms med=558.38ms p(95)=577.4ms  p(99)=580.22ms max=582.29ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    327.923202/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r13
### current-default-cap10-r13  정원=10  VUS=200  시작=2026-12-10 23:16:00
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     17.714572/s
res_full: 190    336.576872/s
http_req_duration: avg=490.32ms med=508.62ms p(95)=518.26ms p(99)=520.35ms max=526.81ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    354.291444/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r14
### current-default-cap10-r14  정원=10  VUS=200  시작=2026-12-10 23:16:03
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.603763/s
res_full: 190    315.471503/s
http_req_duration: avg=514.24ms med=556.2ms p(95)=572.29ms p(99)=575.29ms max=576.29ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    332.075266/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r15
### current-default-cap10-r15  정원=10  VUS=200  시작=2026-12-10 23:16:06
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     15.652171/s
res_full: 190    297.391253/s
http_req_duration: avg=535.26ms med=573.43ms p(95)=609.62ms p(99)=615.25ms max=617.8ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    313.043424/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=4
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r16
### current-default-cap10-r16  정원=10  VUS=200  시작=2026-12-10 23:16:08
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     17.078343/s
res_full: 190    324.488516/s
http_req_duration: avg=489.99ms med=538.61ms p(95)=553.49ms p(99)=555.1ms  max=556.32ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    341.566859/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r17
### current-default-cap10-r17  정원=10  VUS=200  시작=2026-12-10 23:16:11
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.612234/s
res_full: 190    315.632444/s
http_req_duration: avg=512.72ms med=554.33ms p(95)=575.42ms p(99)=579.19ms max=580.74ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    332.244678/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r18
### current-default-cap10-r18  정원=10  VUS=200  시작=2026-12-10 23:16:14
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.382182/s
res_full: 190    311.261456/s
http_req_duration: avg=487.37ms med=499.27ms p(95)=577.64ms p(99)=578.96ms max=580ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    327.643638/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r19
### current-default-cap10-r19  정원=10  VUS=200  시작=2026-12-10 23:16:17
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     15.568217/s
res_full: 190    295.79613/s
http_req_duration: avg=520.19ms med=574.98ms p(95)=596.82ms p(99)=598.83ms max=602.73ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    311.364347/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r20
### current-default-cap10-r20  정원=10  VUS=200  시작=2026-12-10 23:16:20
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.770718/s
res_full: 190    318.643638/s
http_req_duration: avg=508.69ms med=555.39ms p(95)=564.07ms p(99)=566ms    max=576.29ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    335.414356/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r21
### current-default-cap10-r21  정원=10  VUS=200  시작=2026-12-10 23:16:23
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     13.372849/s
res_full: 190    254.084135/s
http_req_duration: avg=625.68ms med=679.71ms p(95)=692.55ms p(99)=695.62ms max=700.16ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    267.456984/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=11
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r22
### current-default-cap10-r22  정원=10  VUS=200  시작=2026-12-10 23:16:26
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     17.196245/s
res_full: 190    326.728657/s
http_req_duration: avg=485.57ms med=525.26ms p(95)=549.81ms p(99)=552.8ms  max=553.31ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    343.924902/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r23
### current-default-cap10-r23  정원=10  VUS=200  시작=2026-12-10 23:16:28
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     15.999831/s
res_full: 190    303.99679/s
http_req_duration: avg=515.24ms med=565.84ms p(95)=587.87ms p(99)=590.03ms max=591.09ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    319.996621/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r24
### current-default-cap10-r24  정원=10  VUS=200  시작=2026-12-10 23:16:31
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.009936/s
res_full: 190    304.188792/s
http_req_duration: avg=527.98ms med=577.75ms p(95)=594.35ms p(99)=598.55ms max=599.57ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    320.198728/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r25
### current-default-cap10-r25  정원=10  VUS=200  시작=2026-12-10 23:16:34
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.857638/s
res_full: 190    320.29513/s
http_req_duration: avg=493.64ms med=548.1ms  p(95)=559.32ms p(99)=567.2ms  max=572.88ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    337.152768/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=1
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r26
### current-default-cap10-r26  정원=10  VUS=200  시작=2026-12-10 23:16:37
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.333699/s
res_full: 190    310.340277/s
http_req_duration: avg=517.81ms med=565.66ms p(95)=578.92ms p(99)=580.31ms max=581.51ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    326.673975/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r27
### current-default-cap10-r27  정원=10  VUS=200  시작=2026-12-10 23:16:40
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.69589/s
res_full: 190    317.221911/s
http_req_duration: avg=500.71ms med=560.6ms  p(95)=572.12ms p(99)=575.7ms  max=579.36ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    333.917801/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r28
### current-default-cap10-r28  정원=10  VUS=200  시작=2026-12-10 23:16:43
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     18.074995/s
res_full: 190    343.424904/s
http_req_duration: avg=469.33ms med=513.66ms p(95)=526.12ms p(99)=528.24ms max=528.8ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    361.499899/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=0
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r29
### current-default-cap10-r29  정원=10  VUS=200  시작=2026-12-10 23:16:45
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.379016/s
res_full: 190    311.201298/s
http_req_duration: avg=511.28ms med=553.23ms p(95)=578.24ms p(99)=589.12ms max=594.15ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    327.580313/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-default-cap10-r30
### current-default-cap10-r30  정원=10  VUS=200  시작=2026-12-10 23:16:48
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     17.099676/s
res_full: 190    324.893845/s
http_req_duration: avg=475.7ms  med=530.39ms p(95)=547.79ms p(99)=549.71ms max=551.65ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    341.993521/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=14 peak_total=14 peak_active=2
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r1
### current-conn50-cap10-r1  정원=10  VUS=200  시작=2026-12-10 23:16:56
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     10.367199/s
res_full: 190    196.97678/s
http_req_duration: avg=864.76ms med=899.29ms p(95)=949.96ms p(99)=957.06ms max=960.99ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    207.343979/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=26
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r2
### current-conn50-cap10-r2  정원=10  VUS=200  시작=2026-12-10 23:17:00
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     13.836407/s
res_full: 190    262.891726/s
http_req_duration: avg=619.61ms med=644.07ms p(95)=704.94ms p(99)=710.02ms max=715.41ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    276.728133/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=23
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r3
### current-conn50-cap10-r3  정원=10  VUS=200  시작=2026-12-10 23:17:02
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     14.650443/s
res_full: 190    278.358424/s
http_req_duration: avg=588.14ms med=624.79ms p(95)=669.96ms p(99)=673.56ms max=674.97ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    293.008867/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=48
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r4
### current-conn50-cap10-r4  정원=10  VUS=200  시작=2026-12-10 23:17:05
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     15.822322/s
res_full: 190    300.624111/s
http_req_duration: avg=535.71ms med=556.33ms p(95)=612.91ms p(99)=622.01ms max=624ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    316.446433/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=48
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r5
### current-conn50-cap10-r5  정원=10  VUS=200  시작=2026-12-10 23:17:08
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     16.688487/s
res_full: 190    317.08125/s
http_req_duration: avg=512.29ms med=546.28ms p(95)=586.25ms p(99)=594.54ms max=594.81ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    333.769737/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=42
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r6
### current-conn50-cap10-r6  정원=10  VUS=200  시작=2026-12-10 23:17:11
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     13.631529/s
res_full: 190    258.999059/s
http_req_duration: avg=623.64ms med=663.84ms p(95)=714.41ms p(99)=723.71ms max=725.28ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    272.630588/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=43
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r7
### current-conn50-cap10-r7  정원=10  VUS=200  시작=2026-12-10 23:17:14
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     14.443618/s
res_full: 190    274.428744/s
http_req_duration: avg=579.12ms med=607.8ms  p(95)=649.36ms p(99)=655.04ms max=656.73ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    288.872362/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=21
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r8
### current-conn50-cap10-r8  정원=10  VUS=200  시작=2026-12-10 23:17:17
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     13.685681/s
res_full: 190    260.027943/s
http_req_duration: avg=620.63ms med=658.19ms p(95)=716.79ms p(99)=721.66ms max=723.08ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    273.713625/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=50
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r9
### current-conn50-cap10-r9  정원=10  VUS=200  시작=2026-12-10 23:17:19
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     13.52707/s
res_full: 190    257.014327/s
http_req_duration: avg=628.79ms med=679.3ms  p(95)=726.7ms  p(99)=733.22ms max=734.22ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    270.541397/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=50
server_log: failed_to_create=0 prisma_codes={}
== current-conn50-cap10-r10
### current-conn50-cap10-r10  정원=10  VUS=200  시작=2026-12-10 23:17:22
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-24","time":"07:00","capacity":10}
res_created: 10     15.658465/s
res_full: 190    297.510836/s
http_req_duration: avg=538.36ms med=571.57ms p(95)=620.05ms p(99)=625.36ms max=626.91ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    313.169302/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
app_db_connections: after_run=50 peak_total=50 peak_active=48
server_log: failed_to_create=0 prisma_codes={}
```
