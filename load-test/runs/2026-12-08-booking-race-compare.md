# 2026-12-08 예약 정원 검사 전후 비교 (조건부 UPDATE vs 조회 후 증가)

## 계획

**왜:** 정원 검사를 DB 의 조건부 UPDATE 하나로 하는 지금 코드와, 정원 검사를 앱에서 "조회 → 비교 → 증가" 로 나눈 판을
같은 조건에서 재서 초과 예약이 몇 건 생기는지 출력 원본과 함께 남긴다. 이전 기록(2026-11-11, 2026-11-23)은 모두 정원 10팀이고
지금 코드만 쟀다. 조회 후 증가 판으로 잰 출력은 저장소에 없었다.

**알아 둘 것:** 정원은 처음 도입한 커밋(cd06e2f, 2026-05-09)부터 조건부 UPDATE 로 검사했다. 조회 후 증가 구조는
이 저장소의 어느 커밋에도 없었다. 이번 임시 판은 지난 코드를 되살린 것이 아니라, 비교를 위해 만든 판이다.

**변경의 종류:** 새 확인 방법이 필요한 변경. 앱 코드는 커밋하지 않는다.
- 인증은 Firebase Auth 에뮬레이터. 실제 Firebase 프로젝트에 사용자를 만들지 않는다.
- DB 는 로컬 Docker dev DB(`gym_reservation_dev`, 측정 전에 이름을 출력해 확인). 운영(Supabase)·Vercel 에는 요청을 보내지 않는다.

**바꾼 것**
- `load-test/setup/slot.mjs`: `prepare [정원]` 으로 정원을 받는다. 빼면 지금처럼 10.
- 이 파일.

**임시 판 (지울 로컬 브랜치에만 두고 커밋·푸시하지 않음)**

`src/lib/server/db-reservation-repository.ts` 의 `reserveSlot`(슬롯 카운터를 1 올리는 함수)에서 조건부 UPDATE 를 아래로 바꿨다.
앞의 `ensureReservationSlot`(슬롯 행이 없으면 만드는 upsert)은 그대로 뒀다.

```ts
const slot = await tx.reservationSlot.findUniqueOrThrow({ where: { gymId_sport_date_time: key } }); // 조회
if (slot.isClosed || slot.reservedCount >= slot.capacity) {                                       // 앱에서 비교
  throw new ReservationSlotFullError(key);
}
await tx.reservationSlot.update({                                                                  // 조건 없는 증가
  where: { gymId_sport_date_time: key },
  data: { reservedCount: { increment: 1 } },
});
```

지금 코드는 `UPDATE reservation_slots SET reserved_count = reserved_count + 1 WHERE <슬롯> AND is_closed = false AND reserved_count < capacity`
한 문장이고, 바뀐 행이 1이 아니면 마감으로 되돌린다.

**임시 판이 경쟁을 재현하는지 먼저 확인한 것:** 앞의 upsert 가 이미 있는 슬롯 행을 잠그면, 트랜잭션들이 거기서
한 줄로 서서 조회 후 증가도 초과를 내지 않는다. 그래서 테스트 DB 에서 같은 upsert(`update: {}`)를 연 트랜잭션 안에서 실행하고,
다른 연결로 같은 행에 `SELECT ... FOR UPDATE NOWAIT` 를 보냈다.
- Prisma 쿼리 로그: upsert 가 보낸 SQL 은 `SELECT` 3개뿐이었다. `INSERT ... ON CONFLICT` 나 `UPDATE` 는 없었다.
- 다른 연결의 `FOR UPDATE NOWAIT` 가 바로 성공했다. upsert 는 행 잠금을 잡지 않는다.
- 그래서 조회를 upsert 앞으로 옮긴 두 번째 판은 재지 않았다.

**실행 환경 (명령에서만 주는 값, 파일에 쓰지 않음)**
- `PAYMENT_PROVIDER=none`, `SLACK_WEBHOOK_URL=http://127.0.0.1:9/`(닿지 않는 주소), `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099`.
- 환경 값 파일은 원래 폴더의 `.env.local` 을 `npx dotenv -e <경로>` 로 이름만 넘겼다(작업 폴더에는 `.env*` 가 없다).

**순서**
1. Docker dev DB 이름 확인, 에뮬레이터 실행, 토큰 200개 발급.
2. 지금 코드로 `npm run build` → `next start -p 3100`. 1명 확인 실행 1회.
3. 정원 3 × 3회, 정원 10 × 3회. 회마다 `slot.mjs prepare <정원>` → `VUS=200 k6 run load-test/booking-stress.js` → `slot.mjs verify`.
4. 서버 종료, 임시 판으로 다시 빌드·실행, 3을 같은 횟수로.
5. 정리.

## 환경

| 항목 | 값 |
| --- | --- |
| 실행일 | 2026-12-08 (KST). 첫 회 시작 00:48:20, 마지막 회 시작 00:50:29. 임시 판 빌드는 그 사이 |
| 코드 | e39acfb(`feat/race`, origin/dev b9355dd + 테스트 커밋) + `slot.mjs` 정원 인자(커밋 전). 임시 판은 그 위에 `reserveSlot` 변경 |
| 앱 | Next.js 16.2.9 프로덕션 빌드(`next start -p 3100`), Prisma Client 6.19.3, `PAYMENT_PROVIDER=none` |
| Node | v24.22.1 |
| k6 | v1.8.2(grafana/k6 GitHub releases 의 `k6-v1.8.2-windows-amd64.zip`). SHA256 `c763b4796147bf796f3b7890b84a87a5042a010905db75097af1e61857fdd0c2` 가 릴리스 `k6-v1.8.2-checksums.txt` 의 값과 같음 |
| DB | PostgreSQL 17.11 (Docker, 로컬 dev DB `gym_reservation_dev`, `max_connections` 100) |
| 인증 | Firebase Auth 에뮬레이터(firebase-tools 15.37.0), firebase-admin 13.10.0, 사용자 토큰 200개 |
| PC | Windows 10, 논리 프로세서 6개. k6·서버·DB·에뮬레이터가 모두 이 PC 에서 실행 |
| 대상 슬롯 | jongno-culture-sports-center / 농구 / 2026-12-21 / 07:00 |
| 동시 요청 | 서로 다른 사용자 200명이 한꺼번에 1번씩(`booking-stress.js` 기본 MODE) |

## 결과

### 요약

| 판 | 정원 | 회 | 확정(201) | 마감(409) | 초과 | 평균 | 중앙값 | p95 | 최대 | DB 불변식 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 지금 | 3 | 1 | 3 | 197 | 0 | 716.40ms | 715.52ms | 804.05ms | 808.50ms | 정상 |
| 지금 | 3 | 2 | 3 | 197 | 0 | 524.28ms | 549.24ms | 583.85ms | 592.42ms | 정상 |
| 지금 | 3 | 3 | 3 | 197 | 0 | 506.19ms | 547.30ms | 576.05ms | 585.66ms | 정상 |
| 지금 | 10 | 1 | 10 | 190 | 0 | 496.71ms | 529.61ms | 557.11ms | 565.11ms | 정상 |
| 지금 | 10 | 2 | 10 | 190 | 0 | 568.94ms | 617.12ms | 642.97ms | 645.51ms | 정상 |
| 지금 | 10 | 3 | 10 | 190 | 0 | 502.15ms | 545.29ms | 557.35ms | 565.03ms | 정상 |
| 조회 후 증가 | 3 | 1 | 15 | 185 | 12 | 824.41ms | 840.13ms | 863.38ms | 866.00ms | 정원 초과 |
| 조회 후 증가 | 3 | 2 | 14 | 186 | 11 | 560.48ms | 582.24ms | 628.04ms | 631.87ms | 정원 초과 |
| 조회 후 증가 | 3 | 3 | 15 | 185 | 12 | 603.78ms | 650.46ms | 678.52ms | 681.03ms | 정원 초과 |
| 조회 후 증가 | 10 | 1 | 22 | 178 | 12 | 582.67ms | 641.99ms | 654.23ms | 660.06ms | 정원 초과 |
| 조회 후 증가 | 10 | 2 | 22 | 178 | 12 | 567.91ms | 609.46ms | 633.93ms | 637.43ms | 정원 초과 |
| 조회 후 증가 | 10 | 3 | 22 | 178 | 12 | 531.84ms | 586.36ms | 605.54ms | 610.04ms | 정원 초과 |

- 초과 = `slot.mjs verify` 의 reservedCount − capacity.
- 응답 시간은 k6 `http_req_duration`. k6 는 409 를 실패로 세서 `http_req_failed` 가 마감 비율과 같게 나온다(오류가 아니다).
- 409 duplicate, 422, 401, 5xx, 연결 실패, 그 외 응답은 12회 모두 0건(k6 카운터에 나타나지 않음).
- 1명 확인 실행(지금 코드, 정원 3): 확정 1, 불변식 정상.
- 서버 로그: 두 판 모두 Prisma 오류(`P20xx`, `Failed to create reservation`) 0줄.
- Slack: 확정한 예약 수만큼 알림이 `bad port` 로 실패했다(지금 판 40건 = 1 + 9 + 30, 임시 판 110건 = 44 + 66). 실제 Slack 전송 없음.

### DB 불변식 (`slot.mjs verify`)

| 판 | 정원 | 회 | capacity | reservedCount | actualReservations | uniqueUsers | uniqueActiveKeys | totalLocks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 지금 | 3 | 1·2·3 | 3 | 3 | 3 | 3 | 3 | 3 |
| 지금 | 10 | 1·2·3 | 10 | 10 | 10 | 10 | 10 | 10 |
| 조회 후 증가 | 3 | 1 | 3 | 15 | 15 | 15 | 15 | 15 |
| 조회 후 증가 | 3 | 2 | 3 | 14 | 14 | 14 | 14 | 14 |
| 조회 후 증가 | 3 | 3 | 3 | 15 | 15 | 15 | 15 | 15 |
| 조회 후 증가 | 10 | 1·2·3 | 10 | 22 | 22 | 22 | 22 | 22 |

임시 판에서 깨진 불변식은 `reservedCount <= capacity` 하나다. 증가를 `reserved_count + 1` 로 했기 때문에 카운터와 실제 예약 수는 맞았다.
사용자 중복과 중복 키도 없었다(서로 다른 사용자 200명이 1번씩 보냈다).

### 확인한 것과 추정한 것

확인한 것
- 지금 코드: 정원 3·10 모두 3회씩, 200명 중 정원만큼만 확정됐다. 초과 0, 네 불변식 모두 정상.
- 조회 후 증가 판: 정원 3 에서 확정 15 / 14 / 15건(초과 12 / 11 / 12), 정원 10 에서 22 / 22 / 22건(초과 12). 6회 모두 초과가 났다.
- upsert(`update: {}`)는 SELECT 만 보내고 행 잠금을 잡지 않는다(위 "먼저 확인한 것").
- 같은 조건 3회에서 확정 건수의 차이는 최대 1건이었다.

추정한 것 (확인 안 함)
- 초과가 정원과 상관없이 11~12건으로 거의 같았다. 같은 순간에 조회를 마친 트랜잭션 수가 앱의 DB 연결 수(2026-11-23 측정에서 최대 13개,
  Prisma 기본값 물리 CPU × 2 + 1 로 본다)에 묶여 있어서라고 본다. 연결 수를 바꿔 가며 재지는 않았다. 연결이 더 많은 환경
  (서버리스 인스턴스 여러 개)에서는 초과가 더 클 수 있다.
  - 2026-12-10 후속 측정에서 확인했다(`2026-12-10-booking-race-connections.md`). 연결 수 1 / 5 / 13 / 25 / 50 에서 조회 후 증가 판의
    초과 최대값은 0 / 4 / 12 / 24 / 49 건으로, 매번 "연결 수 − 1"이었다(각 10회).
- 응답 시간은 두 판이 비슷했다(중앙값 0.53~0.84s). 한 회 200건이라 차이를 말할 표본이 아니다.

### 이 결과로 할 수 있는 말과 없는 말

- 할 수 있는 말: 이 PC 에서 정원 3팀 슬롯에 200명이 동시에 요청하면, 정원 검사를 조회 후 증가로 나눈 판은 15건(정원의 5배)까지
  확정했고(초과 11~12건, 3회), 조건부 UPDATE 인 지금 코드는 3건만 확정했다(초과 0, 3회). 정원 10 에서도 같은 차이가 났다(22건 대 10건).
- 없는 말: "예전 코드에서 초과가 났다". 조회 후 증가 판은 이 비교를 위해 만든 판이고, 배포된 적이 없다.
  운영(Vercel 서버리스 + Supabase)에서의 초과 건수도 이 측정으로 말할 수 없다.

### CI 동시성 테스트 (같은 작업에서 추가)

`src/lib/server/db-reservation-repository.test.ts` 에 동시 예약 테스트 2개를 더했다(e39acfb). 테스트가 별도 연결로 슬롯 행을 잠그고,
예약 3건의 트랜잭션이 모두 그 잠금을 기다리는 것을 `pg_stat_activity` 로 확인한 뒤 풀어서, 트랜잭션이 실제로 겹친 상태에서 판정한다.
로컬 테스트 DB 에서 20회씩 돌린 결과:

| 코드 | 새 테스트 2개 | 기존 동시성 테스트 2개(Promise.all 2건) |
| --- | --- | --- |
| 지금 코드 | 20/20 통과 | 20/20 통과 |
| 정원 조건(`reserved_count < capacity`) 삭제 | 정원 테스트 20/20 실패 | 마지막 1자리 테스트 20/20 실패 |
| 조회 후 증가(위 임시 판) | 정원 테스트 20/20 실패 | 마지막 1자리 테스트 20/20 실패 |
| 예약 잠금 행 생성 삭제 | 두 테스트 20/20 실패 | 두 테스트 20/20 실패 |

기존 테스트도 이 PC 에서는 매번 고장을 잡았다. 새 테스트는 트랜잭션이 겹친 것을 DB 상태로 확인한 뒤 판정해서,
실행 순서나 CI 러너의 CPU 수에 따라 겹치지 않고 지나가는 경우를 없앤다. 테스트는 시간이 지나기를 기다리지 않고 재시도하지 않는다.
3건이 정해진 시간(10초) 안에 잠금 앞에 모이지 않으면 관측한 수와 함께 실패한다.

### 정리

- `slot.mjs clean`: 테스트 예약 22건 삭제, 슬롯 카운터 0. 뒤이은 `verify` 에서 actualReservations 0, totalLocks 0.
- DB 직접 확인(`gym_reservation_dev`): `k6load-` 예약 0, 예약 잠금 0.
- 임시 판 로컬 브랜치 `tmp/race-toctou` 삭제(푸시하지 않음). 작업 폴더의 앱 코드는 원래대로(`git status` 에 `slot.mjs` 만 남음).
- `tokens.json`, `target.json` 삭제. 서버·에뮬레이터 종료, 포트 3100·9099·4400·4500 닫힘 확인. 에뮬레이터 사용자는 에뮬레이터와 함께 사라졌다.
- 대상 슬롯 capacity 10 은 dev DB 에 남아 있다(마지막 회가 정원 10).

## 출력 원본

회마다 k6 요약과 `slot.mjs verify` 출력에서 결과 줄만 그대로 옮겼다(k6 진행 표시와 로고는 뺐다).
`http_req_failed` 의 비율은 409 를 실패로 센 값이다.

```text
== check-current-cap3-vu1
### check-current-cap3-vu1  정원=3  VUS=1  시작=2026-12-08 00:48:20
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":3}
res_created: 1      5.364752/s
http_req_duration: avg=174.85ms med=174.85ms p(95)=174.85ms p(99)=174.85ms max=174.85ms
http_req_failed: 0.00%  0 out of 1
http_reqs: 1      5.364752/s
"capacity": 3,
"reservedCount": 1,
"actualReservations": 1,
"uniqueUsers": 1,
"uniqueActiveKeys": 1,
"totalLocks": 1
== current-cap3-r1
### current-cap3-r1  정원=3  VUS=200  시작=2026-12-08 00:48:29
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":3}
res_created: 3      3.591124/s
res_full: 197    235.817126/s
http_req_duration: avg=716.4ms  med=715.52ms p(95)=804.05ms p(99)=806.82ms max=808.5ms 
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    239.40825/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
== current-cap3-r2
### current-cap3-r2  정원=3  VUS=200  시작=2026-12-08 00:48:33
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":3}
res_created: 3      4.813983/s
res_full: 197    316.11821/s
http_req_duration: avg=524.28ms med=549.24ms p(95)=583.85ms p(99)=587.09ms max=592.42ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    320.932192/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
== current-cap3-r3
### current-cap3-r3  정원=3  VUS=200  시작=2026-12-08 00:48:37
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":3}
res_created: 3      4.958442/s
res_full: 197    325.604389/s
http_req_duration: avg=506.19ms med=547.3ms  p(95)=576.05ms p(99)=583.1ms  max=585.66ms
http_req_failed: 98.50% 197 out of 200
http_reqs: 200    330.562831/s
"capacity": 3,
"reservedCount": 3,
"actualReservations": 3,
"uniqueUsers": 3,
"uniqueActiveKeys": 3,
"totalLocks": 3
== current-cap10-r1
### current-cap10-r1  정원=10  VUS=200  시작=2026-12-08 00:48:41
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":10}
res_created: 10     16.874937/s
res_full: 190    320.623806/s
http_req_duration: avg=496.71ms med=529.61ms p(95)=557.11ms p(99)=562.12ms max=565.11ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    337.498743/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
== current-cap10-r2
### current-cap10-r2  정원=10  VUS=200  시작=2026-12-08 00:48:45
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":10}
res_created: 10     14.912849/s
res_full: 190    283.344123/s
http_req_duration: avg=568.94ms med=617.12ms p(95)=642.97ms p(99)=643.97ms max=645.51ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    298.256971/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
== current-cap10-r3
### current-cap10-r3  정원=10  VUS=200  시작=2026-12-08 00:48:50
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":10}
res_created: 10     17.0132/s
res_full: 190    323.250801/s
http_req_duration: avg=502.15ms med=545.29ms p(95)=557.35ms p(99)=559.97ms max=565.03ms
http_req_failed: 95.00% 190 out of 200
http_reqs: 200    340.264001/s
"capacity": 10,
"reservedCount": 10,
"actualReservations": 10,
"uniqueUsers": 10,
"uniqueActiveKeys": 10,
"totalLocks": 10
== toctou-cap3-r1
### toctou-cap3-r1  정원=3  VUS=200  시작=2026-12-08 00:50:08
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":3}
res_created: 15     16.83422/s
res_full: 185    207.622041/s
http_req_duration: avg=824.41ms med=840.13ms p(95)=863.38ms p(99)=864.56ms max=866ms   
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    224.45626/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
== toctou-cap3-r2
### toctou-cap3-r2  정원=3  VUS=200  시작=2026-12-08 00:50:12
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":3}
res_created: 14     21.351772/s
res_full: 186    283.673536/s
http_req_duration: avg=560.48ms med=582.24ms p(95)=628.04ms p(99)=630.02ms max=631.87ms
http_req_failed: 93.00% 186 out of 200
http_reqs: 200    305.025307/s
"capacity": 3,
"reservedCount": 14,
"actualReservations": 14,
"uniqueUsers": 14,
"uniqueActiveKeys": 14,
"totalLocks": 14
== toctou-cap3-r3
### toctou-cap3-r3  정원=3  VUS=200  시작=2026-12-08 00:50:17
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":3}
res_created: 15     21.022704/s
res_full: 185    259.280017/s
http_req_duration: avg=603.78ms med=650.46ms p(95)=678.52ms p(99)=680.19ms max=681.03ms
http_req_failed: 92.50% 185 out of 200
http_reqs: 200    280.302721/s
"capacity": 3,
"reservedCount": 15,
"actualReservations": 15,
"uniqueUsers": 15,
"uniqueActiveKeys": 15,
"totalLocks": 15
== toctou-cap10-r1
### toctou-cap10-r1  정원=10  VUS=200  시작=2026-12-08 00:50:21
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":10}
res_created: 22     32.075647/s
res_full: 178    259.521146/s
http_req_duration: avg=582.67ms med=641.99ms p(95)=654.23ms p(99)=656.07ms max=660.06ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    291.596793/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
== toctou-cap10-r2
### toctou-cap10-r2  정원=10  VUS=200  시작=2026-12-08 00:50:25
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":10}
res_created: 22     32.833929/s
res_full: 178    265.656337/s
http_req_duration: avg=567.91ms med=609.46ms p(95)=633.93ms p(99)=635.86ms max=637.43ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    298.490266/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
== toctou-cap10-r3
### toctou-cap10-r3  정원=10  VUS=200  시작=2026-12-08 00:50:29
{"gymId":"jongno-culture-sports-center","sport":"농구","date":"2026-12-21","time":"07:00","capacity":10}
res_created: 22     34.702587/s
res_full: 178    280.775477/s
http_req_duration: avg=531.84ms med=586.36ms p(95)=605.54ms p(99)=607.52ms max=610.04ms
http_req_failed: 89.00% 178 out of 200
http_reqs: 200    315.478064/s
"capacity": 10,
"reservedCount": 22,
"actualReservations": 22,
"uniqueUsers": 22,
"uniqueActiveKeys": 22,
"totalLocks": 22
```
