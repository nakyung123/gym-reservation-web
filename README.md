# 서울체육예약 (gym-reservation-web)

집 근처 공공 체육시설을 검색하고 예약하는 웹 서비스. **예약 기능에 더해 운영자용 관리 콘솔과 AI 기반 운영 자동화까지** 직접 설계·구현했습니다.

[![CI](https://github.com/nakyung123/gym-reservation-web/actions/workflows/ci.yml/badge.svg)](https://github.com/nakyung123/gym-reservation-web/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-blue)
![Postgres](https://img.shields.io/badge/Postgres-Prisma_6-336791)

**배포** → https://gym-reservation-web-95bi.vercel.app

### 체험 계정

가입 없이 바로 둘러보실 수 있도록 계정을 열어 뒀습니다. 예약 생성부터 QR 입장권,
FAQ 안내봇의 내 예약 조회까지 실제로 동작합니다.

| 아이디 | 비밀번호 |
|---|---|
| `demo` | `demo123.` |

> 여러 분이 함께 쓰는 계정이라 예약 내역이 남아 있을 수 있습니다. 주기적으로 초기화합니다.
> 이 계정은 회원 탈퇴가 차단돼 있습니다.

> 대학 캡스톤에서 기획했던 공공체육관 예약 앱 아이디어를 웹으로 다시 구현한 개인 프로젝트입니다.
> 시설 정보는 서울 공공체육시설을 참고한 샘플 데이터이며, 생성된 예약은 실제 시설에 접수되지 않습니다.

---

## 화면

### FAQ 안내봇

큐레이션된 FAQ 위에서 답하고, 로그인 사용자가 자기 예약을 물으면 조회 도구를 호출해 답합니다.
도구는 uid를 파라미터로 받지 않아 모델이 다른 사람의 예약을 조회할 수 없습니다.

<img src="docs/images/06-faq-chat.png" alt="FAQ 안내봇 대화" width="380">

### 운영 자동화 (Slack · Google Sheets)

예약이 생기면 즉시 Slack으로 알리고, 매일 자정 전날 지표를 집계해 AI 브리핑을 붙여 보냅니다.
정산 데이터는 Google Sheets 원장으로 동기화합니다.

| Slack 알림 · 일일 AI 브리핑 | Google Sheets 정산 원장 |
|---|---|
| ![Slack 브리핑](docs/images/08-slack-brief.png) | ![Sheets 정산 원장](docs/images/09-sheets-ledger.png) |

### 관리자 운영 콘솔

예약 현황·이상 항목·실시간 활동을 한 화면에서 보는 대시보드와, 월별·시설별 정산 화면입니다.

| 대시보드 | 정산 |
|---|---|
| ![관리자 대시보드](docs/images/07-admin-dashboard.png) | ![정산 대시보드](docs/images/04-admin-revenue.png) |

### 사용자 화면

| 홈 | 시설 찾기 |
|---|---|
| ![홈](docs/images/01-home.jpg) | ![시설 찾기](docs/images/02-gyms.jpg) |

| 예약 생성 | QR 입장권 |
|---|---|
| ![예약 생성](docs/images/03-reserve.png) | ![QR 입장권](docs/images/05-qr-ticket.png) |

---

## 이 프로젝트에서 다룬 것

### AI · 운영 자동화

- **FAQ 안내봇** — Claude API 기반 스트리밍 챗봇. 큐레이션된 FAQ 위에서 답하고, 로그인 사용자에게는 **내 예약 조회 도구**를 호출해 답변합니다. 도구는 uid를 파라미터로 받지 않아 모델이 남의 예약을 조회할 수 없습니다.
- **일일 AI 운영 브리핑** — Vercel Cron이 전날 지표를 집계하고, Claude가 자연어 요약·이상치·탈퇴 사유 테마를 구조화 출력으로 붙여 Slack에 보냅니다. PII 스크럽과 프롬프트 인젝션 경계를 두고, API 실패 시 숫자 리포트로 폴백합니다.
- **Slack 즉시 알림** — 예약 생성·취소를 실시간 통지.
- **Google Sheets 정산 원장** — 정산 데이터를 스프레드시트로 동기화.

### 사용자 기능

- 체육관 검색·필터(지역·종목·가격), 상세 정보, 즐겨찾기
- 예약 생성·조회·취소, **QR 모바일 입장권**
- Firebase Auth 통합 로그인(이메일·Google·카카오·네이버), 이메일 인증, 비밀번호 재설정
- 1:1 문의, 공지사항 게시판, 이용 안내
- **한국어·영어 다국어**(next-intl, 쿠키 기반이라 URL 유지)

### 관리자 콘솔

예약·슬롯·시설 관리, **정산 대시보드**(recharts), 고객 관리 + 메모, 문의 관리, 배너 관리, **감사 로그**, **접속 기록**

### 품질·성능

- **테스트**: API 라우트 단위 테스트 + 도메인 규칙 테스트(Vitest, CI 에서 전체 실행)
- **k6 부하 테스트** — 정원 10팀 슬롯에 200명 동시 요청을 걸어 정합성 검증, 인덱스 성능 측정 ([load-test/](load-test/))
- DB 인덱스 추가로 관리자·정산 조회 풀스캔 제거(예약 12만건 기준 DB 계층 9.5~310배), 예약 목록 서버 페이지네이션

---

## 기술적 이슈 & 해결

각 항목의 전체 내용(원인 분석 과정, 코드, 커밋)은 **[docs/troubleshooting.md](docs/troubleshooting.md)** 에 있습니다.

| 이슈 | 요약 |
|---|---|
| **[슬롯 정원 동시성](docs/troubleshooting.md#1-슬롯-정원-동시성)** | 정원을 조회 후 증가로 나눠 검사하면 동시 요청에 초과가 난다. 처음부터 증가 조건을 `UPDATE` 문 자체에 넣고(`reserved_count < capacity`) 갱신 행 수로 판단. 막지 않는 비교용 판(배포 안 함)과 200명 동시 요청으로 비교: 정원 3에서 비교용 판 14~15팀 확정, 지금 코드 3팀(3회). **DB 불변식 4가지**로 판정 |
| **중복 예약 방지** | 애플리케이션 검사는 동시 요청에 뚫림. `activeKey` UNIQUE 제약으로 DB가 최종 방어선 |
| **챗봇 세션 격리** | 로그아웃 후에도 이전 사용자 예약이 답변됨. 서버 uid 스코프는 정상이었고 원인은 **클라이언트 대화 이력**. 확정된 로그인 주체 변경 시 이력 초기화 + 회귀 테스트 2건 |
| **예약 폼 18N 비교** | 시간대 18개마다 전체 예약을 훑어 2,000건 사용자면 36,000회 비교. 후보를 미리 좁혀 `N + 18×소수`로. **동치성 테스트**로 결과 불변 보장 |
| **인덱스 최적화와 측정** | 관리자 쿼리가 풀스캔. 인덱스 3개 추가 후 예약 12만건 기준 **DB 계층은 9.5~310배** 개선. 그런데 **HTTP는 10%만** 빨라짐 — 응답시간 대부분이 Firebase revoked 토큰 검사 왕복이었음. 계층을 분리해 재지 않았으면 오판할 뻔한 사례 |
| **AI 브리핑 PII·인젝션** | 탈퇴 사유 자유텍스트가 제3자 API로 나감. 전송 전 스크럽 + 출력 제약 + 데이터/지시 경계 명시 |
| **LLM 비용 상한** | 공개 데모라 인증이 없음. rate limit 3단(IP 분당 5 / IP 일 15 / **전역 일 30**) + fail-closed + 콘솔 지출 한도. 한도를 조이다 **질문 수와 LLM 호출 수를 혼동해 한 번 틀린 과정**까지 기록 |
| **챗봇 마크다운 렌더링** | 답변의 `**볼드**`가 별표째 노출. 프롬프트로 막는 대신 **렌더러에서 처리**(모델이 어겨도 안전) + 라이브러리 없이 파서 분리(HTML 주입 표면 회피) + 스트리밍 중 미완성 볼드 처리 |
| **[과부하 응답](docs/troubleshooting.md#9-과부하-응답)** | 한 슬롯에 초당 500건부터 DB 연결 대기 초과(Prisma `P2028`)로 500. 로그로 원인을 나눈 뒤 연결 대기 실패만 **503 "요청이 많아" + Retry-After** 로 바꿈. 같은 조건 재측정에서 500 0건, 정원 정합성 유지. 다시 눌러도 안전한 근거(시간 초과 트랜잭션이 커밋되지 않음)를 재현으로 확인 |
| **[결제 부분 실패](docs/troubleshooting.md#10-결제-부분-실패)** | 결제(토스)와 예약(우리 DB)을 한 트랜잭션으로 묶을 수 없음. 멈춘 곳별 처리 표를 먼저 정하고 자리 선점·만료, 조건부 상태 전이, 멱등키, 확정 실패 시 즉시 환불, 정리 작업의 토스 조회로 "결국 확정 또는 환불" 로 끝나게 함. 리뷰에서 나온 재준비 덮어쓰기 순서를 고치고 테스트로 재현 |

---

## 기술 스택

| 영역 | 기술 |
|---|---|
| Framework | Next.js 16 (App Router) |
| UI | React 19, Tailwind CSS 4, recharts, qrcode.react |
| Language | TypeScript |
| Database | Postgres (운영: Supabase / 로컬: Docker) |
| ORM | Prisma 6 |
| Auth | Firebase Auth (+ App Check), Firebase Admin |
| Validation | Zod |
| i18n | next-intl |
| AI | Anthropic Claude API (`@anthropic-ai/sdk`) |
| 외부 연동 | Slack Webhook, Google Sheets API, Supabase Storage |
| Test | Vitest, Testing Library, k6 |
| CI/배포 | GitHub Actions, Vercel |

---

## 실행 방법

```bash
npm install
docker compose up -d          # 로컬 Postgres
cp .env.example .env.local    # 값 채우기 (항목 설명은 .env.example 주석 참고)
npm run db:migrate:deploy
npm run db:seed
npm run dev                   # http://localhost:3000
```

환경 변수는 [`.env.example`](.env.example)에 항목별 설명이 있습니다. 실제 값은 저장소에 커밋하지 않습니다.

### 관리자 화면

`/admin`으로 진입합니다. 접근에는 두 가지가 모두 필요합니다.

1. `/admin` 페이지의 **Basic Auth** (`ADMIN_PAGE_USER` / `ADMIN_PAGE_PASSWORD`) — 1차 잠금
2. `/api/admin/*`의 **Firebase custom claim `admin: true`** — 실제 권한

claim은 `npm run admin:grant-claim`(`scripts/grant-admin-claim.mjs`)으로 부여·회수합니다. 절차는 [운영 런북](docs/ops-runbook.md) 1절.

---

## 테스트

```bash
npx tsc --noEmit --pretty false
npm run lint
npm run test:unit    # DB 없이 도는 서브셋
npm run test         # 전체 (테스트 DB 필요)
```

테스트 DB는 `.env.test.local`의 `DATABASE_URL`을 쓰며, URL에 `gym_reservation_test`가 포함되지 않으면 **즉시 실패**하도록 막아 뒀습니다(운영 DB 오작동 방지).

부하 테스트 실행 방법은 [`load-test/README.md`](load-test/README.md)에 있습니다.

---

## 문서

| 문서 | 내용 |
|---|---|
| [아키텍처](docs/architecture.md) | 계층 구성, 인증·권한, rate limit, 보안 경계, 자동화 파이프라인 |
| [트러블슈팅](docs/troubleshooting.md) | 실제로 부딪힌 문제의 원인 분석과 해결 |
| [운영 런북](docs/ops-runbook.md) | 배포·장애 대응 절차 |
| [데이터 모델](docs/data-model.md) | 테이블·관계 정의 |
| [라우트 목록](docs/routes.md) | 페이지·API 라우트 정리 |
| [결제 설계](docs/payment-design.md) | 토스 테스트 결제의 설계(구현 기준은 payment-implementation-plan.md) |
| [제품 개요](docs/product-brief.md) | 기획 배경과 범위 |
| [부하 테스트](load-test/README.md) | k6 하네스 사용법 |
| [보관 문서](docs/archive/) | 기획 단계 기록 (현재 상태와 다를 수 있음) |

---

## 향후 계획

- 예약 알림 (FCM 또는 이메일)
- 공휴일 데이터 기반 휴관일 자동 계산
