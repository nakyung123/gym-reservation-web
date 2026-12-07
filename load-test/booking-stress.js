// 예약 생성 단계별 부하 측정 — 정원 10팀 슬롯 하나에 동시 요청을 VUS 명만큼 한꺼번에 보낸다.
//
// booking-race.js 와 같은 요청을 보내지만, 동시 요청 수를 바꿔 가며 처음 깨지는 지점을 찾는 용도라
// 임계값으로 실패 처리하지 않고 응답을 종류별로 센다. 정합성은 실행 뒤 slot.mjs verify 로 DB 에서 본다.
//
// 사용:
//   한꺼번에 몰림: VUS=500 BASE=http://localhost:3100 k6 run load-test/booking-stress.js
//   일정 속도:     MODE=rate RATE=300 DURATION=30s BASE=http://localhost:3100 k6 run load-test/booking-stress.js
// 준비: tokens.json(mint-tokens.mjs 출력), target.json(slot.mjs prepare 출력, 또는 prepare-many 출력인 배열)
//
// 일정 속도(MODE=rate)는 서버가 늦어져도 초당 RATE 건을 계속 보낸다. 응답을 기다리는 VU 가 모자라
// 보내지 못한 요청은 k6 가 dropped_iterations 로 센다. 토큰과 대상 슬롯은 요청마다 무작위로 고른다.

import http from "k6/http";
import { Counter } from "k6/metrics";
import { SharedArray } from "k6/data";

const MODE = __ENV.MODE || "burst";
if (MODE !== "burst" && MODE !== "rate") {
  throw new Error(`MODE 는 burst 또는 rate 여야 합니다: ${MODE}`);
}

function readPositiveInt(name) {
  const n = Number(__ENV[name]);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${name} 환경 변수에 1 이상의 정수를 주세요.`);
  }
  return n;
}

const VUS = MODE === "burst" ? readPositiveInt("VUS") : 0;
const RATE = MODE === "rate" ? readPositiveInt("RATE") : 0;
const DURATION = __ENV.DURATION || "30s";
// 일정 속도에서 동시에 응답을 기다릴 수 있는 최대 VU 수.
const RATE_MAX_VUS = 5000;

const tokens = new SharedArray("tokens", () =>
  JSON.parse(open("./tokens.json")).userTokens,
);
if (MODE === "burst" && tokens.length < VUS) {
  throw new Error(`토큰이 ${tokens.length}개라 VUS ${VUS}명을 채울 수 없습니다.`);
}
const targetsRaw = JSON.parse(open("./target.json"));
const targets = Array.isArray(targetsRaw) ? targetsRaw : [targetsRaw];
if (targets.length === 0) throw new Error("target.json 에 대상 슬롯이 없습니다.");

function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

const created = new Counter("res_created");
const full = new Counter("res_full");
const duplicate = new Counter("res_duplicate");
const rejected = new Counter("res_rejected");
// 서버가 바쁨(503 + status busy, DB 연결 대기 실패). 예상한 응답이라 본문을 찍지 않는다.
const busy = new Counter("res_busy");
const unauthorized = new Counter("res_401");
// busy 를 뺀 5xx.
const serverError = new Counter("res_5xx");
const connError = new Counter("res_conn_error");
const other = new Counter("res_other");

const scenarios =
  MODE === "burst"
    ? {
        // VUS 명이 각 1회씩, 단계적으로 늘리지 않고 한꺼번에 출발한다.
        herd: {
          executor: "per-vu-iterations",
          vus: VUS,
          iterations: 1,
          maxDuration: "300s",
        },
      }
    : {
        // 초당 RATE 건을 DURATION 동안 일정하게 보낸다.
        steady: {
          executor: "constant-arrival-rate",
          rate: RATE,
          timeUnit: "1s",
          duration: DURATION,
          preAllocatedVUs: Math.min(RATE * 2, RATE_MAX_VUS),
          maxVUs: RATE_MAX_VUS,
        },
      };

export const options = {
  scenarios,
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};

export default function bookingStress() {
  const token = MODE === "burst" ? tokens[__VU - 1] : pickRandom(tokens);
  const target = pickRandom(targets);
  const res = http.post(
    `${__ENV.BASE}/api/reservations`,
    JSON.stringify(target),
    {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      // 한꺼번에 몰림은 서버가 늦게라도 답하는지 보려고 길게 기다린다.
      // 일정 속도는 기다리는 VU 가 쌓이지 않게 30초로 끊는다.
      timeout: MODE === "burst" ? "180s" : "30s",
      tags: { name: "POST /api/reservations" },
    },
  );

  // status 0 = 응답을 받지 못함(연결 거부, 시간 초과, 연결 끊김).
  if (res.status === 0) {
    connError.add(1);
    console.error(`연결 실패: ${res.error_code} ${res.error}`);
    return;
  }

  let status = "";
  try {
    status = JSON.parse(res.body).status || "";
  } catch {
    status = "";
  }

  if (res.status === 201 && status === "created") created.add(1);
  else if (res.status === 409 && status === "full") full.add(1);
  else if (res.status === 409 && status === "duplicate") duplicate.add(1);
  else if (res.status === 422 && status === "rejected") rejected.add(1);
  else if (res.status === 503 && status === "busy") busy.add(1);
  else {
    if (res.status === 401) unauthorized.add(1);
    else if (res.status >= 500) serverError.add(1);
    else other.add(1);
    console.error(`예상 밖 응답 ${res.status}: ${String(res.body).slice(0, 200)}`);
  }
}
