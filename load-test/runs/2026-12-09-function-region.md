# 2026-12-09 서버 함수 지역 변경 전후 측정 (iad1 → icn1)

## 계획

**왜:** `vercel.json` 에 지역 설정이 없어서 운영 서버 함수가 Vercel 기본 지역인 미국 동부(`iad1`)에서 돌았다. DB(Supabase)는 서울이다(`docs/ops-runbook.md:7`).
그래서 DB 를 부를 때마다 미국과 서울을 오갔다. `vercel.json` 에 `"regions": ["icn1"]` 을 넣고(5aa65b6, PR #23 → `dev`, PR #24 → main a28ab00), 운영에서 같은 요청의 응답 시간을 전후로 쟀다.

**변경의 종류:** 되돌릴 수 없는 변경(운영 배포). 측정은 운영에 읽기 요청만 보냈다.
- 보낸 것: GET 3종과 인증 헤더 없는 `POST /api/reservations`(401, DB·Firebase 를 쓰기 전에 끝남, `src/lib/server/auth.ts:16-22`).
- 요청마다 새 연결, 요청 사이 1.1초(초당 1건 이하), 네 종류를 차례로 30회씩, 전후 각 120건.
- 슬롯 조회 API 는 그 슬롯에 만료된 결제 선점이 있으면 정리한다(`src/lib/server/db-reservation-repository.ts:294-299`). 모든 방문자에게 앱이 하는 일이다. 대상 슬롯에 그런 선점이 있었는지는 확인 안 함.

**되돌리는 방법:** `regions` 줄을 지우는 커밋을 배포하거나, Vercel 대시보드 Deployments 에서 이전 운영 배포를 Promote. 데이터 변경 없음.

## 환경

| 항목 | 값 |
| --- | --- |
| 대상 | 운영 `https://gym-reservation-web-95bi.vercel.app` (Vercel Hobby, Supabase 서울) |
| 고치기 전 | main 의 `vercel.json` 에 `regions` 없음. 측정 2026-12-09 20:33:03~20:39:20 KST |
| 고친 뒤 | main a28ab00(`regions: ["icn1"]`). root 가 CI·Vercel Production 배포 성공을 확인한 뒤 측정. 2026-12-09 20:54:09~20:57:10 KST |
| 측정 PC | Windows 10, 한국. `curl` 8.23.0(Git Bash, Schannel) |
| 요약 | Node v24.22.1 로 중앙값·p95(가장 가까운 순위 방식)·최소·최대 |
| 요청 | ① `POST /api/reservations` 인증 없음 → 401 ② `GET /api/reservation-slots?gymId=jongno-culture-sports-center&sport=농구&date=2026-12-21` ③ `GET /` ④ `GET /gyms` |

측정 스크립트(파일로 남기지 않고 아래에 옮김):

```bash
# 요청마다: curl -s -o /dev/null -D <헤더 파일> -X <메서드> --max-time 30 \
#   -w "%{http_code} %{time_connect} %{time_appconnect} %{time_starttransfer} %{time_total}" <주소>
# 헤더에서 X-Vercel-Id 의 앞 세 부분과 X-Vercel-Cache 를 뽑아 한 줄로 기록, sleep 1.1
```

## 결과

### 요약 (각 30회, ms)

| 요청 | 지역(`X-Vercel-Id`) 전 → 후 | 첫 바이트 중앙값 전 → 후 | 첫 바이트 p95 전 → 후 | 전체 중앙값 전 → 후 |
| --- | --- | ---: | ---: | ---: |
| ① 401 (DB 안 씀) | `icn1::iad1`×30 → `icn1::icn1`×30 | 258 → 81 | 281 → 297 | 260 → 82 |
| ② 슬롯 조회 (DB 읽기) | `icn1::iad1`×30 → `icn1::icn1`×30 | **3,329 → 141** | 3,526 → 187 | 3,331 → 142 |
| ③ `/` | `icn1::iad1`×30 → `icn1::icn1`×30 | 273 → 89 | 347 → 141 | **1,623 → 124** |
| ④ `/gyms` | `icn1::iad1`×30 → `icn1::icn1`×30 | 270 → 83 | 307 → 148 | **1,612 → 119** |

- 응답 코드는 전후 모두 ① 401×30, ②③④ 200×30. `X-Vercel-Cache` 는 모두 MISS.
- 서울 가장자리(`icn1`)까지의 TLS 연결은 전후 모두 중앙값 40~45ms 다. 바뀐 것은 그 뒤(함수 실행과 DB)다.
- ① 의 p95(297ms)·최대(401ms)는 고친 뒤 첫 요청이 401ms 였던 영향이다(원본 `post401 1`). 새 배포 뒤 함수 첫 기동으로 본다(추정).

### 나눠 본 시간 (첫 바이트 - TLS 끝, 중앙값, ms)

| | 전 | 후 |
| --- | ---: | ---: |
| ① 401: 가장자리 → 함수 → 가장자리 | 214 | 34 |
| ② 슬롯 조회 | 3,287 | 96 |
| ② - ① (DB 몫으로 봄) | 3,073 | 62 |

- ① 의 차이 180ms 를 서울 가장자리 ↔ `iad1` 왕복 1번으로 본다(추정).
- 그렇게 보면 고치기 전 DB 몫 3,073ms 는 미국 ↔ 서울 왕복 약 17번이다. 고친 뒤 62ms 를 17로 나누면 왕복 1번에 약 3.6ms 다. 두 값이 서로 맞는다.
- 코드로 센 슬롯 조회의 DB 쿼리는 4개다: 체육관 조회와 종목 조회(Prisma `include` 로 2개, 추정), 만료 선점 조회 1, 슬롯 조회 1(`src/lib/db-gym-repository.ts:18-21`, `db-reservation-repository.ts:252,300`). 나머지 약 13번의 왕복은 아래 "왕복 17번의 정체" 절에서 로컬로 재현했다. `pgbouncer=true` 이면 Prisma 가 쿼리마다 BEGIN·DEALLOCATE ALL·COMMIT 을 더해 왕복이 17번이 된다.

### 확인한 것과 추정한 것

확인한 것
- 고치기 전 운영 함수는 `iad1`, 고친 뒤 `icn1` 에서 돈다(각 120건 모두).
- 같은 방법·같은 수로, 슬롯 조회 첫 바이트 중앙값이 3,329ms 에서 141ms 로(약 24분의 1), `/`·`/gyms` 전체 시간 중앙값이 약 1.6초에서 0.12초로 줄었다.
- 전후 모든 응답이 같은 코드였다(401·200).

추정한 것 (확인 안 함)
- 고치기 전 DB 몫이 왕복 약 17번이라는 것. ① 의 차이를 왕복 1번으로 본 계산이다.
- 쿼리 4개를 넘는 왕복의 정체는 로컬 재현으로 설명했지만, 운영 주소에 `pgbouncer=true` 가 있는지는 주소를 열지 않아 확인하지 않았다(아래 절).
- `/`·`/gyms` 의 고치기 전 1.6초가 서버에서 DB 를 읽는 부분 때문이라는 것. 첫 바이트가 빠르고 나머지가 늦게 왔다. 페이지 코드는 확인하지 않았다.

### 이 결과로 할 수 있는 말과 없는 말

- 할 수 있는 말: 서버 함수가 DB 와 다른 대륙에서 돌고 있었다. 지역을 DB 와 같은 서울로 옮기자, 같은 운영 요청의 응답이 슬롯 조회 3.3초 → 0.14초, 홈·체육관 목록 1.6초 → 0.12초가 됐다(각 30회 중앙값, 읽기만).
- 없는 말: 몰릴 때의 처리량이나 정원 정합성. 이번 측정은 한 번에 1건씩 보냈다. 지역 간 거리가 슬롯 행 잠금 시간에 주는 영향은 재지 않았다. 결제·로그인·cron 이 새 지역에서 정상인지도 이 측정으로는 말할 수 없다.

## 출력 원본

열: 이름 회차 시각(KST) 상태 TCP연결(s) TLS끝(s) 첫바이트(s) 전체(s) X-Vercel-Id앞부분 X-Vercel-Cache

### 고치기 전

```text
# name i time code connect tls ttfb total vercel_id_prefix cache
post401 1 20:33:03 401 0.017825 0.044670 0.262507 0.263038 icn1::iad1::n9rpd MISS
post401 2 20:33:04 401 0.011288 0.031315 0.250830 0.254761 icn1::iad1::vsvvd MISS
post401 3 20:33:06 401 0.013799 0.035403 0.258668 0.259582 icn1::iad1::jg2qh MISS
post401 4 20:33:08 401 0.026569 0.047384 0.259923 0.260424 icn1::iad1::j24rn MISS
post401 5 20:33:10 401 0.015567 0.051065 0.266395 0.266735 icn1::iad1::cjdc7 MISS
post401 6 20:33:11 401 0.020322 0.046521 0.260670 0.262239 icn1::iad1::jg2qh MISS
post401 7 20:33:13 401 0.014687 0.038398 0.270484 0.272568 icn1::iad1::7lj9s MISS
post401 8 20:33:15 401 0.015009 0.035522 0.245567 0.246051 icn1::iad1::n28d7 MISS
post401 9 20:33:16 401 0.017937 0.041122 0.259585 0.260079 icn1::iad1::px6x6 MISS
post401 10 20:33:18 401 0.022218 0.052122 0.263244 0.265566 icn1::iad1::wpgcm MISS
post401 11 20:33:20 401 0.007566 0.037779 0.249738 0.250118 icn1::iad1::7lj9s MISS
post401 12 20:33:21 401 0.017804 0.036746 0.257984 0.258501 icn1::iad1::mf4mx MISS
post401 13 20:33:23 401 0.015638 0.044545 0.252772 0.254272 icn1::iad1::st8fh MISS
post401 14 20:33:24 401 0.014669 0.040176 0.255785 0.258030 icn1::iad1::j24rn MISS
post401 15 20:33:26 401 0.015257 0.035940 0.240958 0.243330 icn1::iad1::j24rn MISS
post401 16 20:33:28 401 0.040310 0.065818 0.272643 0.274877 icn1::iad1::st8fh MISS
post401 17 20:33:30 401 0.011104 0.028613 0.237265 0.237743 icn1::iad1::5jt47 MISS
post401 18 20:33:31 401 0.013911 0.035442 0.247569 0.249514 icn1::iad1::zwjsc MISS
post401 19 20:33:33 401 0.016705 0.043877 0.278344 0.279813 icn1::iad1::cs25d MISS
post401 20 20:33:34 401 0.027668 0.057052 0.271215 0.271659 icn1::iad1::7p8df MISS
post401 21 20:33:36 401 0.016744 0.042895 0.261368 0.261898 icn1::iad1::5jt47 MISS
post401 22 20:33:38 401 0.014688 0.034628 0.252364 0.252863 icn1::iad1::vsvvd MISS
post401 23 20:33:39 401 0.016762 0.038873 0.249261 0.249764 icn1::iad1::7p8df MISS
post401 24 20:33:41 401 0.012569 0.037344 0.254559 0.262578 icn1::iad1::r54pf MISS
post401 25 20:33:43 401 0.031792 0.057164 0.280690 0.288736 icn1::iad1::5jt47 MISS
post401 26 20:33:45 401 0.015647 0.035506 0.241291 0.241725 icn1::iad1::9xblj MISS
post401 27 20:33:46 401 0.031825 0.049127 0.258291 0.258894 icn1::iad1::r54pf MISS
post401 28 20:33:48 401 0.013891 0.032590 0.294388 0.295117 icn1::iad1::5qqdd MISS
post401 29 20:33:50 401 0.024201 0.046847 0.270874 0.271432 icn1::iad1::wfzpf MISS
post401 30 20:33:51 401 0.013303 0.029515 0.234825 0.235414 icn1::iad1::9xblj MISS
slots 1 20:33:56 200 0.024825 0.049614 3.368457 3.370110 icn1::iad1::jg2qh MISS
slots 2 20:34:01 200 0.027637 0.046415 3.201705 3.202123 icn1::iad1::7p8df MISS
slots 3 20:34:05 200 0.027305 0.059958 3.220161 3.222179 icn1::iad1::5jt47 MISS
slots 4 20:34:10 200 0.014563 0.036014 3.362075 3.362722 icn1::iad1::jg2qh MISS
slots 5 20:34:15 200 0.015175 0.039429 3.195187 3.202606 icn1::iad1::r54pf MISS
slots 6 20:34:19 200 0.016324 0.038549 3.200939 3.201391 icn1::iad1::7p8df MISS
slots 7 20:34:24 200 0.026873 0.047692 3.213990 3.214711 icn1::iad1::xnlp5 MISS
slots 8 20:34:29 200 0.026582 0.053823 3.379625 3.381830 icn1::iad1::zwjsc MISS
slots 9 20:34:33 200 0.021584 0.040072 3.197681 3.202669 icn1::iad1::cs25d MISS
slots 10 20:34:38 200 0.018135 0.036188 3.206240 3.206787 icn1::iad1::j24rn MISS
slots 11 20:34:43 200 0.041018 0.070732 3.418135 3.419780 icn1::iad1::cs25d MISS
slots 12 20:34:47 200 0.017107 0.041565 3.202572 3.203155 icn1::iad1::vsvvd MISS
slots 13 20:34:52 200 0.017343 0.033726 3.185060 3.185588 icn1::iad1::7lj9s MISS
slots 14 20:34:57 200 0.028878 0.062671 3.226961 3.227574 icn1::iad1::r54pf MISS
slots 15 20:35:02 200 0.017810 0.037463 3.369038 3.369874 icn1::iad1::cjdc7 MISS
slots 16 20:35:06 200 0.014204 0.037575 3.197902 3.199918 icn1::iad1::n28d7 MISS
slots 17 20:35:12 200 0.028963 0.059302 4.463725 4.464199 icn1::iad1::mf4mx MISS
slots 18 20:35:17 200 0.031275 0.047871 3.484757 3.498944 icn1::iad1::vsvvd MISS
slots 19 20:35:22 200 0.018130 0.042993 3.324798 3.325339 icn1::iad1::bwp6h MISS
slots 20 20:35:27 200 0.015998 0.037220 3.515888 3.516579 icn1::iad1::j24rn MISS
slots 21 20:35:31 200 0.029815 0.057754 3.327898 3.328366 icn1::iad1::wpgcm MISS
slots 22 20:35:36 200 0.018027 0.041886 3.328675 3.330678 icn1::iad1::qtn99 MISS
slots 23 20:35:41 200 0.020695 0.038821 3.492502 3.494145 icn1::iad1::7lj9s MISS
slots 24 20:35:46 200 0.015784 0.040006 3.322635 3.330301 icn1::iad1::7lj9s MISS
slots 25 20:35:50 200 0.015265 0.048186 3.347723 3.355676 icn1::iad1::n9rpd MISS
slots 26 20:35:55 200 0.015550 0.045349 3.339611 3.341176 icn1::iad1::b66rb MISS
slots 27 20:36:00 200 0.033665 0.062463 3.521015 3.521573 icn1::iad1::bwp6h MISS
slots 28 20:36:05 200 0.029437 0.052552 3.351770 3.352308 icn1::iad1::qtn99 MISS
slots 29 20:36:10 200 0.018401 0.059322 3.352662 3.353188 icn1::iad1::lwwl2 MISS
slots 30 20:36:15 200 0.035623 0.059035 3.525561 3.533601 icn1::iad1::4fdmt MISS
home 1 20:36:20 200 0.019521 0.047789 1.355829 4.075243 icn1::iad1::7p8df MISS
home 2 20:36:23 200 0.015713 0.044373 0.286025 1.628877 icn1::iad1::7lj9s MISS
home 3 20:36:26 200 0.027788 0.042752 0.269352 1.615596 icn1::iad1::b66rb MISS
home 4 20:36:29 200 0.032895 0.052332 0.346643 1.840300 icn1::iad1::vsvvd MISS
home 5 20:36:32 200 0.012736 0.036952 0.276440 1.602768 icn1::iad1::5jt47 MISS
home 6 20:36:35 200 0.025747 0.045641 0.266418 1.796385 icn1::iad1::vsvvd MISS
home 7 20:36:38 200 0.013702 0.028528 0.256065 1.591291 icn1::iad1::b66rb MISS
home 8 20:36:42 200 0.021099 0.043072 0.267840 1.780452 icn1::iad1::cjdc7 MISS
home 9 20:36:45 200 0.017583 0.033495 0.276782 1.607869 icn1::iad1::9xblj MISS
home 10 20:36:48 200 0.013654 0.061920 0.326737 1.833447 icn1::iad1::bwp6h MISS
home 11 20:36:51 200 0.025351 0.048693 0.272625 1.823414 icn1::iad1::st8fh MISS
home 12 20:36:54 200 0.013914 0.044418 0.289020 1.619865 icn1::iad1::5qqdd MISS
home 13 20:36:57 200 0.015004 0.030340 0.241089 1.578671 icn1::iad1::st8fh MISS
home 14 20:37:00 200 0.028284 0.047884 0.270454 1.606109 icn1::iad1::qtn99 MISS
home 15 20:37:03 200 0.018606 0.043951 0.265167 1.782078 icn1::iad1::j24rn MISS
home 16 20:37:06 200 0.015808 0.040976 0.279860 1.807727 icn1::iad1::n4x2l MISS
home 17 20:37:09 200 0.037654 0.061002 0.290772 1.627888 icn1::iad1::f2bm4 MISS
home 18 20:37:12 200 0.018708 0.044200 0.270806 1.607036 icn1::iad1::bwp6h MISS
home 19 20:37:15 200 0.028688 0.049869 0.285701 1.619141 icn1::iad1::7p8df MISS
home 20 20:37:18 200 0.031256 0.058420 0.287580 1.624702 icn1::iad1::n9rpd MISS
home 21 20:37:21 200 0.014597 0.032042 0.248235 1.586851 icn1::iad1::5qqdd MISS
home 22 20:37:24 200 0.013808 0.034349 0.304862 1.801366 icn1::iad1::px6x6 MISS
home 23 20:37:27 200 0.029125 0.045596 0.284166 1.630247 icn1::iad1::7p8df MISS
home 24 20:37:30 200 0.027330 0.045557 0.276577 1.617212 icn1::iad1::qtn99 MISS
home 25 20:37:34 200 0.018389 0.044634 0.265442 1.622877 icn1::iad1::st8fh MISS
home 26 20:37:36 200 0.014641 0.033772 0.257502 1.590654 icn1::iad1::vsvvd MISS
home 27 20:37:39 200 0.015460 0.040619 0.258651 1.607201 icn1::iad1::f2bm4 MISS
home 28 20:37:43 200 0.018988 0.041857 0.268085 1.791488 icn1::iad1::xnlp5 MISS
home 29 20:37:46 200 0.017312 0.042499 0.263772 1.629031 icn1::iad1::zwjsc MISS
home 30 20:37:49 200 0.014888 0.038500 0.272799 1.600445 icn1::iad1::4fdmt MISS
gyms 1 20:37:52 200 0.012130 0.029545 0.251472 1.598400 icn1::iad1::7p8df MISS
gyms 2 20:37:55 200 0.016450 0.038362 0.256955 1.586644 icn1::iad1::n9rpd MISS
gyms 3 20:37:58 200 0.015714 0.040567 0.262067 1.809943 icn1::iad1::f2bm4 MISS
gyms 4 20:38:01 200 0.030687 0.062151 0.281190 1.612766 icn1::iad1::r54pf MISS
gyms 5 20:38:04 200 0.021212 0.045725 0.280739 1.611666 icn1::iad1::lwwl2 MISS
gyms 6 20:38:07 200 0.020555 0.046332 0.279151 1.612291 icn1::iad1::r54pf MISS
gyms 7 20:38:10 200 0.014963 0.032477 0.250154 1.587034 icn1::iad1::f2bm4 MISS
gyms 8 20:38:13 200 0.016745 0.034102 0.285123 1.594377 icn1::iad1::n28d7 MISS
gyms 9 20:38:16 200 0.016639 0.041747 0.264121 1.791327 icn1::iad1::n9rpd MISS
gyms 10 20:38:19 200 0.017820 0.036778 0.269921 1.600323 icn1::iad1::f2bm4 MISS
gyms 11 20:38:22 200 0.014651 0.033442 0.256731 1.597895 icn1::iad1::f2bm4 MISS
gyms 12 20:38:25 200 0.027960 0.058468 0.285883 1.630863 icn1::iad1::bwp6h MISS
gyms 13 20:38:28 200 0.027445 0.048858 0.274832 1.709435 icn1::iad1::qtn99 MISS
gyms 14 20:38:31 200 0.019647 0.046866 0.272884 1.799682 icn1::iad1::wfzpf MISS
gyms 15 20:38:34 200 0.016415 0.031257 0.244679 1.599343 icn1::iad1::lwwl2 MISS
gyms 16 20:38:38 200 0.015335 0.037464 0.617484 1.972891 icn1::iad1::xnlp5 MISS
gyms 17 20:38:41 200 0.017311 0.035546 0.254055 1.599781 icn1::iad1::xnlp5 MISS
gyms 18 20:38:44 200 0.026485 0.048054 0.257107 1.590753 icn1::iad1::n9rpd MISS
gyms 19 20:38:47 200 0.018633 0.056955 0.275249 1.805597 icn1::iad1::xnlp5 MISS
gyms 20 20:38:50 200 0.013587 0.038605 0.261219 1.602148 icn1::iad1::jg2qh MISS
gyms 21 20:38:53 200 0.017804 0.063950 0.292699 1.627347 icn1::iad1::mf4mx MISS
gyms 22 20:38:56 200 0.014255 0.032818 0.254010 1.589826 icn1::iad1::bwp6h MISS
gyms 23 20:38:59 200 0.020016 0.039236 0.277954 1.615602 icn1::iad1::cs25d MISS
gyms 24 20:39:02 200 0.019727 0.043832 0.307235 1.632880 icn1::iad1::vsvvd MISS
gyms 25 20:39:05 200 0.015368 0.036195 0.259885 1.802475 icn1::iad1::wpgcm MISS
gyms 26 20:39:08 200 0.019589 0.046343 0.263633 1.603129 icn1::iad1::n4x2l MISS
gyms 27 20:39:11 200 0.021681 0.057069 0.269720 1.604651 icn1::iad1::vsvvd MISS
gyms 28 20:39:14 200 0.027583 0.061414 0.307004 1.631246 icn1::iad1::r54pf MISS
gyms 29 20:39:17 200 0.030518 0.062787 0.279367 1.613168 icn1::iad1::zwjsc MISS
gyms 30 20:39:20 200 0.027643 0.064335 0.302395 1.835666 icn1::iad1::7p8df MISS
```

### 고친 뒤

```text
# name i time code connect tls ttfb total vercel_id_prefix cache
post401 1 20:54:09 401 0.023454 0.050536 0.400937 0.401435 icn1::icn1::n4x2l MISS
post401 2 20:54:10 401 0.026825 0.055288 0.189515 0.189998 icn1::icn1::n4x2l MISS
post401 3 20:54:12 401 0.015309 0.040533 0.084160 0.086343 icn1::icn1::9xblj MISS
post401 4 20:54:13 401 0.036334 0.058730 0.090414 0.091052 icn1::icn1::4fdmt MISS
post401 5 20:54:15 401 0.020255 0.044934 0.104016 0.104515 icn1::icn1::cs25d MISS
post401 6 20:54:16 401 0.016495 0.036581 0.070900 0.071370 icn1::icn1::cs25d MISS
post401 7 20:54:18 401 0.025983 0.049246 0.082123 0.082674 icn1::icn1::mf4mx MISS
post401 8 20:54:19 401 0.016717 0.041839 0.124472 0.124892 icn1::icn1::n4x2l MISS
post401 9 20:54:21 401 0.011437 0.028757 0.060836 0.061275 icn1::icn1::st8fh MISS
post401 10 20:54:22 401 0.029191 0.048210 0.104325 0.104911 icn1::icn1::7lj9s MISS
post401 11 20:54:24 401 0.039365 0.082236 0.112057 0.112727 icn1::icn1::9xblj MISS
post401 12 20:54:25 401 0.018401 0.044593 0.081305 0.081885 icn1::icn1::zwjsc MISS
post401 13 20:54:27 401 0.015596 0.039956 0.063975 0.064496 icn1::icn1::qtn99 MISS
post401 14 20:54:28 401 0.013369 0.032134 0.066750 0.067398 icn1::icn1::cs25d MISS
post401 15 20:54:30 401 0.039184 0.075356 0.101200 0.101900 icn1::icn1::lwwl2 MISS
post401 16 20:54:31 401 0.017504 0.039966 0.071960 0.072464 icn1::icn1::b66rb MISS
post401 17 20:54:33 401 0.020457 0.057557 0.094119 0.094618 icn1::icn1::wpgcm MISS
post401 18 20:54:34 401 0.028526 0.065654 0.094601 0.096646 icn1::icn1::cs25d MISS
post401 19 20:54:36 401 0.029573 0.054931 0.092448 0.093106 icn1::icn1::n9rpd MISS
post401 20 20:54:37 401 0.015374 0.044386 0.076479 0.077825 icn1::icn1::cs25d MISS
post401 21 20:54:39 401 0.021890 0.037372 0.069798 0.070323 icn1::icn1::qtn99 MISS
post401 22 20:54:40 401 0.015156 0.032587 0.065596 0.066081 icn1::icn1::cjdc7 MISS
post401 23 20:54:41 401 0.015868 0.034608 0.072728 0.073423 icn1::icn1::b66rb MISS
post401 24 20:54:43 401 0.018022 0.037008 0.068127 0.068984 icn1::icn1::7p8df MISS
post401 25 20:54:44 401 0.019600 0.037450 0.077302 0.077816 icn1::icn1::cs25d MISS
post401 26 20:54:46 401 0.014614 0.037461 0.074078 0.074689 icn1::icn1::cs25d MISS
post401 27 20:54:47 401 0.011698 0.030478 0.053094 0.053703 icn1::icn1::xnlp5 MISS
post401 28 20:54:49 401 0.014110 0.044971 0.086823 0.087479 icn1::icn1::cjdc7 MISS
post401 29 20:54:51 401 0.017559 0.038275 0.297454 0.298832 icn1::icn1::7p8df MISS
post401 30 20:54:52 401 0.026510 0.045650 0.074670 0.075246 icn1::icn1::cjdc7 MISS
slots 1 20:54:54 200 0.014654 0.033381 0.328842 0.329372 icn1::icn1::bwp6h MISS
slots 2 20:54:55 200 0.016103 0.042332 0.141418 0.141828 icn1::icn1::n9rpd MISS
slots 3 20:54:57 200 0.028565 0.047181 0.149065 0.149601 icn1::icn1::n28d7 MISS
slots 4 20:54:58 200 0.016220 0.042462 0.135554 0.136083 icn1::icn1::5jt47 MISS
slots 5 20:55:00 200 0.017791 0.036408 0.145923 0.146502 icn1::icn1::j24rn MISS
slots 6 20:55:01 200 0.017293 0.036828 0.128206 0.128886 icn1::icn1::jg2qh MISS
slots 7 20:55:03 200 0.017661 0.043038 0.136737 0.137384 icn1::icn1::jg2qh MISS
slots 8 20:55:04 200 0.027370 0.049892 0.155319 0.155890 icn1::icn1::zwjsc MISS
slots 9 20:55:06 200 0.015726 0.031850 0.126018 0.126589 icn1::icn1::xnlp5 MISS
slots 10 20:55:07 200 0.017985 0.037622 0.133596 0.134149 icn1::icn1::qtn99 MISS
slots 11 20:55:09 200 0.014390 0.053953 0.163645 0.164270 icn1::icn1::xnlp5 MISS
slots 12 20:55:11 200 0.015823 0.039977 0.135818 0.137463 icn1::icn1::n28d7 MISS
slots 13 20:55:12 200 0.016518 0.034289 0.126408 0.128397 icn1::icn1::cs25d MISS
slots 14 20:55:14 200 0.031583 0.051882 0.142412 0.142892 icn1::icn1::st8fh MISS
slots 15 20:55:15 200 0.026050 0.049552 0.142879 0.143509 icn1::icn1::qtn99 MISS
slots 16 20:55:17 200 0.016482 0.049412 0.146248 0.153513 icn1::icn1::9xblj MISS
slots 17 20:55:18 200 0.023002 0.085887 0.187086 0.194751 icn1::icn1::f2bm4 MISS
slots 18 20:55:20 200 0.037709 0.055561 0.161345 0.169304 icn1::icn1::n28d7 MISS
slots 19 20:55:22 200 0.019001 0.036660 0.133303 0.140792 icn1::icn1::px6x6 MISS
slots 20 20:55:23 200 0.015045 0.041980 0.138950 0.140774 icn1::icn1::f2bm4 MISS
slots 21 20:55:25 200 0.017456 0.042954 0.141722 0.149253 icn1::icn1::f2bm4 MISS
slots 22 20:55:26 200 0.013406 0.039294 0.131149 0.138849 icn1::icn1::n4x2l MISS
slots 23 20:55:28 200 0.016375 0.035291 0.133700 0.134826 icn1::icn1::5qqdd MISS
slots 24 20:55:29 200 0.017260 0.036981 0.128643 0.129252 icn1::icn1::jg2qh MISS
slots 25 20:55:31 200 0.027413 0.046803 0.140506 0.141038 icn1::icn1::f2bm4 MISS
slots 26 20:55:32 200 0.017983 0.049147 0.141750 0.142366 icn1::icn1::mf4mx MISS
slots 27 20:55:34 200 0.043941 0.068010 0.172149 0.172861 icn1::icn1::9xblj MISS
slots 28 20:55:35 200 0.024471 0.049531 0.144532 0.146740 icn1::icn1::5jt47 MISS
slots 29 20:55:37 200 0.042560 0.060370 0.152237 0.153072 icn1::icn1::n9rpd MISS
slots 30 20:55:38 200 0.012955 0.030468 0.129434 0.130114 icn1::icn1::px6x6 MISS
home 1 20:55:40 200 0.012285 0.029727 0.138947 0.180733 icn1::icn1::7lj9s MISS
home 2 20:55:41 200 0.020009 0.054577 0.140870 0.162841 icn1::icn1::vsvvd MISS
home 3 20:55:43 200 0.026855 0.061004 0.110535 0.186050 icn1::icn1::5qqdd MISS
home 4 20:55:45 200 0.017139 0.036501 0.078311 0.109331 icn1::icn1::n4x2l MISS
home 5 20:55:46 200 0.017639 0.035509 0.083220 0.116021 icn1::icn1::xnlp5 MISS
home 6 20:55:48 200 0.029126 0.056464 0.095038 0.132788 icn1::icn1::wpgcm MISS
home 7 20:55:49 200 0.011301 0.037819 0.076076 0.112663 icn1::icn1::qtn99 MISS
home 8 20:55:51 200 0.018145 0.037498 0.118123 0.150626 icn1::icn1::st8fh MISS
home 9 20:55:52 200 0.012026 0.027752 0.086048 0.142447 icn1::icn1::jg2qh MISS
home 10 20:55:54 200 0.023873 0.058386 0.112939 0.157961 icn1::icn1::n9rpd MISS
home 11 20:55:55 200 0.022747 0.050867 0.085275 0.124218 icn1::icn1::j24rn MISS
home 12 20:55:57 200 0.008642 0.037146 0.073316 0.109026 icn1::icn1::wpgcm MISS
home 13 20:55:58 200 0.015184 0.035420 0.072574 0.105378 icn1::icn1::5qqdd MISS
home 14 20:56:00 200 0.024810 0.057827 0.102843 0.136238 icn1::icn1::px6x6 MISS
home 15 20:56:01 200 0.013539 0.048394 0.099318 0.120238 icn1::icn1::5jt47 MISS
home 16 20:56:03 200 0.015649 0.045114 0.082007 0.118738 icn1::icn1::mf4mx MISS
home 17 20:56:04 200 0.017682 0.046970 0.081258 0.114618 icn1::icn1::cjdc7 MISS
home 18 20:56:06 200 0.021731 0.052662 0.109266 0.130357 icn1::icn1::b66rb MISS
home 19 20:56:07 200 0.015317 0.033210 0.071599 0.110093 icn1::icn1::lwwl2 MISS
home 20 20:56:09 200 0.012925 0.042505 0.086074 0.112198 icn1::icn1::bwp6h MISS
home 21 20:56:11 200 0.017794 0.042255 0.084092 0.119248 icn1::icn1::n9rpd MISS
home 22 20:56:12 200 0.022814 0.039161 0.079642 0.114518 icn1::icn1::n28d7 MISS
home 23 20:56:14 200 0.020661 0.056434 0.104299 0.150198 icn1::icn1::5qqdd MISS
home 24 20:56:15 200 0.014842 0.059427 0.111157 0.140303 icn1::icn1::mf4mx MISS
home 25 20:56:17 200 0.020868 0.048621 0.088784 0.122263 icn1::icn1::j24rn MISS
home 26 20:56:18 200 0.023637 0.043431 0.203300 0.234037 icn1::icn1::qtn99 MISS
home 27 20:56:20 200 0.026888 0.057727 0.110055 0.149736 icn1::icn1::vsvvd MISS
home 28 20:56:21 200 0.017129 0.032963 0.068619 0.106331 icn1::icn1::xnlp5 MISS
home 29 20:56:23 200 0.018162 0.048649 0.107630 0.141238 icn1::icn1::n4x2l MISS
home 30 20:56:24 200 0.028573 0.057143 0.105761 0.133118 icn1::icn1::r54pf MISS
gyms 1 20:56:26 200 0.015958 0.033144 0.086531 0.128693 icn1::icn1::j24rn MISS
gyms 2 20:56:27 200 0.014747 0.036837 0.076801 0.106799 icn1::icn1::n4x2l MISS
gyms 3 20:56:29 200 0.013874 0.040494 0.078015 0.117441 icn1::icn1::wpgcm MISS
gyms 4 20:56:30 200 0.014710 0.040429 0.085571 0.118621 icn1::icn1::wpgcm MISS
gyms 5 20:56:32 200 0.016330 0.033272 0.073674 0.103855 icn1::icn1::wfzpf MISS
gyms 6 20:56:33 200 0.017305 0.034953 0.075438 0.111617 icn1::icn1::n9rpd MISS
gyms 7 20:56:35 200 0.016505 0.030867 0.178869 0.215762 icn1::icn1::wpgcm MISS
gyms 8 20:56:36 200 0.022902 0.047982 0.089235 0.122182 icn1::icn1::wfzpf MISS
gyms 9 20:56:38 200 0.030513 0.061125 0.114992 0.148253 icn1::icn1::bwp6h MISS
gyms 10 20:56:40 200 0.030204 0.065937 0.098151 0.137289 icn1::icn1::st8fh MISS
gyms 11 20:56:41 200 0.016671 0.032990 0.074227 0.109869 icn1::icn1::lwwl2 MISS
gyms 12 20:56:43 200 0.027443 0.053070 0.094975 0.124049 icn1::icn1::lwwl2 MISS
gyms 13 20:56:44 200 0.045267 0.062739 0.092773 0.124988 icn1::icn1::r54pf MISS
gyms 14 20:56:46 200 0.017000 0.050723 0.093914 0.130292 icn1::icn1::mf4mx MISS
gyms 15 20:56:47 200 0.015279 0.034051 0.072158 0.099060 icn1::icn1::lwwl2 MISS
gyms 16 20:56:49 200 0.013873 0.031833 0.069904 0.119191 icn1::icn1::st8fh MISS
gyms 17 20:56:50 200 0.017275 0.045663 0.082658 0.127221 icn1::icn1::n4x2l MISS
gyms 18 20:56:52 200 0.016649 0.039736 0.076276 0.110121 icn1::icn1::f2bm4 MISS
gyms 19 20:56:53 200 0.015876 0.043474 0.087579 0.121007 icn1::icn1::n9rpd MISS
gyms 20 20:56:55 200 0.028463 0.058375 0.096532 0.157084 icn1::icn1::j24rn MISS
gyms 21 20:56:56 200 0.016021 0.031878 0.082949 0.121455 icn1::icn1::lwwl2 MISS
gyms 22 20:56:58 200 0.015761 0.040782 0.081742 0.137174 icn1::icn1::5jt47 MISS
gyms 23 20:56:59 200 0.040803 0.074315 0.147920 0.180070 icn1::icn1::qtn99 MISS
gyms 24 20:57:01 200 0.018527 0.041403 0.081010 0.111736 icn1::icn1::cjdc7 MISS
gyms 25 20:57:02 200 0.019224 0.061697 0.100412 0.127232 icn1::icn1::jg2qh MISS
gyms 26 20:57:04 200 0.012658 0.031560 0.065880 0.099532 icn1::icn1::lwwl2 MISS
gyms 27 20:57:05 200 0.015231 0.033425 0.066619 0.100416 icn1::icn1::xnlp5 MISS
gyms 28 20:57:07 200 0.017583 0.043517 0.078947 0.108247 icn1::icn1::px6x6 MISS
gyms 29 20:57:08 200 0.017828 0.036680 0.084856 0.118365 icn1::icn1::r54pf MISS
gyms 30 20:57:10 200 0.013806 0.031758 0.070479 0.101036 icn1::icn1::9xblj MISS
```

## 왕복 17번의 정체 (로컬 재현, 2026-12-09 추가)

### 결론

- 슬롯 조회 1번이 DB 와 주고받는 왕복은, 연결 주소에 `pgbouncer=true` 가 있으면 **17번**, 없으면 4번이다(연결이 이미 열려 있을 때).
- `pgbouncer=true` 이면 Prisma 가 트랜잭션 밖의 쿼리마다 `BEGIN` → `DEALLOCATE ALL` → 쿼리 → `COMMIT` 으로 감싼다. 쿼리 4개가 문장 13개, 왕복 17번이 된다.
- 중계에 왕복 180ms 지연을 넣으면 연결이 열린 요청이 3,326~3,364ms 다. 운영에서 고치기 전 슬롯 조회의 첫 바이트 중앙값 3,329ms 와 같은 크기다.
- 그래서 고치기 전의 약 3.07초는 "쿼리마다 감싸는 문장 때문에 늘어난 왕복 17번 × 미국↔서울 거리" 로 설명된다고 본다. 운영 주소에 `pgbouncer=true` 가 실제로 있는지는 주소를 열지 않아 **확인 안 함**이다. 다만 Supabase 의 Prisma 안내(https://supabase.com/docs/guides/database/prisma)가 transaction pooler 주소에 이 옵션을 붙이라고 하고, 측정값이 이 경우와 맞는다.
- 요청마다 연결을 새로 맺지는 않는 것으로 본다. 새 연결이면 왕복이 22번(로컬, TLS 제외)으로 늘고 180ms 지연에서 4,298ms 다. 운영 30회 중 이 크기는 최대값 1건(4,464ms)뿐이고 나머지는 3.2~3.5초였다(추정).

### 방법

- 로컬 Docker dev DB(`gym_reservation_dev`, PostgreSQL 17.11), Prisma Client 6.19.3, Node v24.22.1. 주소는 원래 폴더의 `.env.local` 을 이름으로만 넘겼다(호스트 localhost, DB 이름만 확인).
- Prisma 와 DB 사이에 Node TCP 중계를 두고, "클라이언트가 보냄 → 서버가 답함" 으로 방향이 바뀐 횟수를 왕복 1번으로 셌다. TCP 연결 맺기(SYN)와 TLS 는 세지 않는다(로컬 DB 는 TLS 없음).
- 쿼리는 슬롯 조회 경로의 Prisma 호출 3개를 그대로 옮겼다(`src/lib/db-gym-repository.ts:18-21`, `src/lib/server/db-reservation-repository.ts:252,300`). 앱 서버를 띄우지 않았다. 앱의 Prisma 설정(`src/lib/server/prisma-client.ts`)은 로그 수준만 정하므로 쿼리 모양은 같다고 본다.
- 같은 Prisma 클라이언트로 4번 연달아 불렀다. 1번째는 새 연결을 포함한다. 주소에 `pgbouncer=true` 를 붙인 경우와 뺀 경우, 지연 0ms 와 한 방향 90ms(왕복 180ms, 위 "나눠 본 시간" 의 ① 차이) 두 가지.

### 결과

| `pgbouncer` | 지연(왕복) | 요청 | 왕복 | 새 연결 | Prisma 로그 문장 | 시간 |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| 없음 | 0 | 1번째 | 12 | 1 | 4 | 57ms |
| 없음 | 0 | 2~4번째 | 4 | 0 | 4 | 4~5ms |
| `true` | 0 | 1번째 | 22 | 1 | 13 | 47ms |
| `true` | 0 | 2~4번째 | 17 | 0 | 13 | 10ms |
| `true` | 180ms | 1번째 | 22 | 1 | 13 | 4,298ms |
| `true` | 180ms | 2~4번째 | 17 | 0 | 13 | 3,326 / 3,328 / 3,364ms |
| 없음 | 180ms | 1번째 | 12 | 1 | 4 | 2,344ms |
| 없음 | 180ms | 2~4번째 | 4 | 0 | 4 | 777 / 771 / 780ms |

`pgbouncer=true` 일 때 요청 하나의 Prisma 로그 문장(13개):

```text
BEGIN
DEALLOCATE ALL
SELECT "public"."gyms" ...
SELECT "public"."gym_sports" ...
COMMIT
BEGIN
DEALLOCATE ALL
SELECT "public"."payments" ...
COMMIT
BEGIN
DEALLOCATE ALL
SELECT "public"."reservation_slots" ...
COMMIT
```

### 확인한 것과 추정한 것 (이 절)

확인한 것
- 로컬에서 `pgbouncer=true` 일 때 슬롯 조회 쿼리 3호출이 왕복 17번, 문장 13개다. 없을 때는 왕복 4번, 문장 4개다.
- 왕복 180ms 를 넣으면 17번 쪽이 3.33~3.36초다.

추정한 것 (확인 안 함)
- 운영 주소에 `pgbouncer=true` 가 있다는 것(주소를 열지 않음). 운영 pooler(Supavisor)가 로컬 Postgres 와 같은 왕복으로 답한다는 것.
- 운영 함수가 요청마다 연결을 새로 맺지 않는다는 것(운영 시간 분포로 본 추정).
- 예약 생성·결제 준비의 왕복 수는 이번에 다시 세지 않았다. 대화형 트랜잭션 안에서도 같은 감싸기가 생기는지는 모른다.

### 남은 후보 (이번에 하지 않음)

- 함수가 서울로 옮겨져 지금은 왕복 17번이 약 62ms 다(위 표). 줄일 필요가 있는지는 몰릴 때 측정에서 판단한다.
- 줄이는 길은 `pgbouncer=true` 없이 prepared statement 를 쓸 수 있는 연결 방식을 찾는 것이다(예: pooler 의 prepared statement 지원, session 모드). Prisma·Supabase 문서로 확인하지 않았다. 연결 설정은 운영 환경 변수라 바꾸려면 따로 계획과 승인이 필요하다.

### 측정 스크립트와 출력 원본

스크립트(스크래치 폴더에서 실행, 저장소에 두지 않음):

```js
// 슬롯 조회(GET /api/reservation-slots)가 DB 와 주고받는 왕복 수를 센다.
// Prisma 와 Postgres 사이에 TCP 중계를 두고, "클라이언트가 보냄 → 서버가 답함" 으로 방향이 바뀐 횟수를 왕복 1번으로 센다.
// 중계에 한 방향 지연(DELAY_MS)을 넣으면 먼 DB 를 흉내 낸다.
//
// 사용(작업 폴더에서, DB 주소는 dotenv 로 이름만 넘김. 주소 값은 출력하지 않는다):
//   dotenv -e <.env.local> -- node <이 파일> <작업 폴더> <pgbouncer 0|1> <DELAY_MS> <반복 수>
//
// 쿼리는 src 의 슬롯 조회 경로를 그대로 옮겼다:
//   src/lib/db-gym-repository.ts:18-21            gym.findFirst + include sports
//   src/lib/server/db-reservation-repository.ts:252 payment.findMany (만료 선점 조회, limit 50)
//   src/lib/server/db-reservation-repository.ts:300 reservationSlot.findMany
import net from "node:net";
import { createRequire } from "node:module";

const [workdir, pgbouncerArg, delayArg, repeatArg] = process.argv.slice(2);
const require = createRequire(`${workdir}/package.json`);
const { PrismaClient } = require("@prisma/client");

const PGBOUNCER = pgbouncerArg === "1";
const DELAY_MS = Number(delayArg ?? 0);
const REPEAT = Number(repeatArg ?? 4);

const upstream = new URL(process.env.DATABASE_URL);
const UP_HOST = upstream.hostname;
const UP_PORT = Number(upstream.port || 5432);

// ── 중계 ──────────────────────────────────────────────
const counters = { connections: 0, roundTrips: 0 };
const later = (fn) => (DELAY_MS > 0 ? setTimeout(fn, DELAY_MS) : fn());

const server = net.createServer((client) => {
  counters.connections += 1;
  const up = net.connect(UP_PORT, UP_HOST);
  let last = null; // "c" 클라이언트가 마지막으로 보냄, "s" 서버가 마지막으로 보냄
  client.on("data", (buf) => {
    last = "c";
    later(() => up.write(buf));
  });
  up.on("data", (buf) => {
    if (last === "c") counters.roundTrips += 1;
    last = "s";
    later(() => client.write(buf));
  });
  const close = () => { client.destroy(); up.destroy(); };
  client.on("error", close); up.on("error", close);
  client.on("close", close); up.on("close", close);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const proxyPort = server.address().port;

const viaProxy = new URL(upstream.href);
viaProxy.hostname = "127.0.0.1";
viaProxy.port = String(proxyPort);
if (PGBOUNCER) viaProxy.searchParams.set("pgbouncer", "true");

// ── Prisma ────────────────────────────────────────────
const prisma = new PrismaClient({
  datasources: { db: { url: viaProxy.href } },
  log: [{ emit: "event", level: "query" }],
});
let statements = [];
prisma.$on("query", (e) => statements.push(e.query.replace(/\s+/g, " ").slice(0, 70)));

const gymId = "jongno-culture-sports-center";
const sport = "농구";
const date = "2026-12-21";

async function slotRead() {
  const now = new Date();
  const gym = await prisma.gym.findFirst({
    where: { id: gymId, isActive: true },
    include: { sports: true },
  });
  if (!gym) throw new Error("체육관이 없습니다(dev DB seed 확인)");
  await prisma.payment.findMany({
    where: { status: "pending", expiresAt: { lte: now }, gymId, sport, date: { in: [date] } },
    orderBy: { expiresAt: "asc" },
    take: 50,
    select: { id: true },
  });
  await prisma.reservationSlot.findMany({ where: { gymId, sport, date } });
}

console.log(`pgbouncer=${PGBOUNCER} 지연(한 방향)=${DELAY_MS}ms`);
for (let i = 1; i <= REPEAT; i += 1) {
  const before = { ...counters };
  statements = [];
  const t0 = performance.now();
  await slotRead();
  const ms = Math.round(performance.now() - t0);
  console.log(
    `요청 ${i}: 왕복 ${counters.roundTrips - before.roundTrips}, 새 연결 ${counters.connections - before.connections}, ` +
      `Prisma 로그 문장 ${statements.length}, ${ms}ms`,
  );
  if (i === 1 || i === 2) for (const s of statements) console.log(`    ${s}`);
}
await prisma.$disconnect();
server.close();
```

지연 0ms:

```text
pgbouncer=false 지연(한 방향)=0ms
요청 1: 왕복 12, 새 연결 1, Prisma 로그 문장 4, 57ms
    SELECT "public"."gyms"."id", "public"."gyms"."name", "public"."gyms"."
    SELECT "public"."gym_sports"."gym_id", "public"."gym_sports"."sport" F
    SELECT "public"."payments"."id" FROM "public"."payments" WHERE ("publi
    SELECT "public"."reservation_slots"."gym_id", "public"."reservation_sl
요청 2: 왕복 4, 새 연결 0, Prisma 로그 문장 4, 5ms
    SELECT "public"."gyms"."id", "public"."gyms"."name", "public"."gyms"."
    SELECT "public"."gym_sports"."gym_id", "public"."gym_sports"."sport" F
    SELECT "public"."payments"."id" FROM "public"."payments" WHERE ("publi
    SELECT "public"."reservation_slots"."gym_id", "public"."reservation_sl
요청 3: 왕복 4, 새 연결 0, Prisma 로그 문장 4, 4ms
요청 4: 왕복 4, 새 연결 0, Prisma 로그 문장 4, 4ms

pgbouncer=true 지연(한 방향)=0ms
요청 1: 왕복 22, 새 연결 1, Prisma 로그 문장 13, 47ms
    BEGIN
    DEALLOCATE ALL
    SELECT "public"."gyms"."id", "public"."gyms"."name", "public"."gyms"."
    SELECT "public"."gym_sports"."gym_id", "public"."gym_sports"."sport" F
    COMMIT
    BEGIN
    DEALLOCATE ALL
    SELECT "public"."payments"."id" FROM "public"."payments" WHERE ("publi
    COMMIT
    BEGIN
    DEALLOCATE ALL
    SELECT "public"."reservation_slots"."gym_id", "public"."reservation_sl
    COMMIT
요청 2: 왕복 17, 새 연결 0, Prisma 로그 문장 13, 10ms
    BEGIN
    DEALLOCATE ALL
    SELECT "public"."gyms"."id", "public"."gyms"."name", "public"."gyms"."
    SELECT "public"."gym_sports"."gym_id", "public"."gym_sports"."sport" F
    COMMIT
    BEGIN
    DEALLOCATE ALL
    SELECT "public"."payments"."id" FROM "public"."payments" WHERE ("publi
    COMMIT
    BEGIN
    DEALLOCATE ALL
    SELECT "public"."reservation_slots"."gym_id", "public"."reservation_sl
    COMMIT
요청 3: 왕복 17, 새 연결 0, Prisma 로그 문장 13, 10ms
요청 4: 왕복 17, 새 연결 0, Prisma 로그 문장 13, 10ms

```

지연 한 방향 90ms(문장 목록 줄은 뺌):

```text
pgbouncer=true 지연(한 방향)=90ms
요청 1: 왕복 22, 새 연결 1, Prisma 로그 문장 13, 4298ms
요청 2: 왕복 17, 새 연결 0, Prisma 로그 문장 13, 3326ms
요청 3: 왕복 17, 새 연결 0, Prisma 로그 문장 13, 3328ms
요청 4: 왕복 17, 새 연결 0, Prisma 로그 문장 13, 3364ms

pgbouncer=false 지연(한 방향)=90ms
요청 1: 왕복 12, 새 연결 1, Prisma 로그 문장 4, 2344ms
요청 2: 왕복 4, 새 연결 0, Prisma 로그 문장 4, 777ms
요청 3: 왕복 4, 새 연결 0, Prisma 로그 문장 4, 771ms
요청 4: 왕복 4, 새 연결 0, Prisma 로그 문장 4, 780ms

```
