// 한꺼번에 몰림(booking-stress.js burst) 측정을 같은 조건으로 여러 회 반복한다.
//
//   node load-test/race-repeat.mjs --env-file <환경 값 파일> --k6 <k6 경로> --label <이름>
//        --capacity <정원> --runs <횟수> --out <출력 파일> [--vus 200] [--server-log <서버 로그 파일>]
//
// 회마다: slot.mjs prepare <정원> → k6 run booking-stress.js(VUS 명이 한 번씩) → slot.mjs verify
//         → 측정 서버(application_name=loadtest-app)가 연 DB 연결 수.
// k6 가 도는 동안 pg_stat_activity 를 0.2초마다 읽어 연결 수의 최대(전체·active)를 같이 남긴다.
//
// 출력 파일에는 회마다 k6 요약의 결과 줄과 verify 출력을 그대로 붙인다(2026-12-08 기록과 같은 모양).
// 같은 이름 + .jsonl 파일에 회마다 한 줄 요약(JSON)을 붙인다. 집계는 이 파일로 한다.
//
// 안전장치: 환경 값 파일의 DATABASE_URL 이 로컬(localhost·127.0.0.1)이고 DB 이름이 _dev 로 끝날 때만 돈다.
// 환경 값 파일은 이 프로세스 안에서만 읽고 값을 출력하지 않는다. 앞에 tokens.json(mint-tokens.mjs)이 있어야 한다.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

function args() {
  const out = {};
  const list = process.argv.slice(2);
  for (let i = 0; i < list.length; i += 2) {
    if (!list[i].startsWith("--")) throw new Error(`인자 형식이 틀렸습니다: ${list[i]}`);
    out[list[i].slice(2)] = list[i + 1];
  }
  for (const key of ["env-file", "k6", "label", "capacity", "runs", "out"]) {
    if (!out[key]) throw new Error(`--${key} 가 필요합니다.`);
  }
  return {
    envFile: out["env-file"],
    k6: out.k6,
    label: out.label,
    capacity: Number(out.capacity),
    runs: Number(out.runs),
    vus: Number(out.vus ?? 200),
    out: out.out,
    serverLog: out["server-log"] ?? null,
  };
}

const opt = args();
const fileEnv = dotenv.parse(readFileSync(opt.envFile));
const dbUrl = new URL(fileEnv.DATABASE_URL ?? "postgresql://x/missing");
const dbName = dbUrl.pathname.replace(/^\//, "");
if (!["localhost", "127.0.0.1"].includes(dbUrl.hostname) || !dbName.endsWith("_dev")) {
  console.error(`로컬 _dev DB 가 아니라서 멈춥니다(DB 이름: ${dbName}).`);
  process.exit(2);
}
// localhost 는 IPv4(127.0.0.1)로 고정한다(start-app.mjs 와 같은 이유). slot.mjs 에도 같은 주소를 넘긴다.
if (dbUrl.hostname === "localhost") dbUrl.hostname = "127.0.0.1";
const slotDbUrl = new URL(dbUrl);
dbUrl.searchParams.set("application_name", "loadtest-runner");
slotDbUrl.searchParams.set("application_name", "loadtest-slot");
const childEnv = { ...process.env, ...fileEnv, DATABASE_URL: slotDbUrl.toString() };
const prisma = new PrismaClient({ datasources: { db: { url: dbUrl.toString() } } });

function run(cmd, cmdArgs, { cwd = ROOT, env = childEnv } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { cwd, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function slot(command, extra = []) {
  const result = await run(process.execPath, [join(HERE, "setup", "slot.mjs"), command, ...extra]);
  if (result.code !== 0) throw new Error(`slot.mjs ${command} 실패: ${result.stderr.slice(0, 500)}`);
  return result.stdout.trim();
}

async function appConnections() {
  const rows = await prisma.$queryRaw`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE state = 'active')::int AS active
    FROM pg_stat_activity
    WHERE application_name = 'loadtest-app' AND datname = current_database()`;
  return rows[0];
}

// k6 요약에서 결과 줄만 고른다. 점선(.....)을 ':' 하나로 줄인다. 이름마다 첫 줄만 쓴다.
const METRICS = [
  "res_created", "res_full", "res_duplicate", "res_rejected", "res_busy",
  "res_401", "res_5xx", "res_conn_error", "res_other",
  "http_req_duration", "http_req_failed", "http_reqs",
];
function k6Lines(text) {
  const picked = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/\.{2,}:?/, ":");
    const name = line.split(/[:\s]/)[0];
    if (METRICS.includes(name) && !picked.has(name)) picked.set(name, line);
  }
  return METRICS.filter((m) => picked.has(m)).map((m) => picked.get(m));
}
function counter(lines, name) {
  const line = lines.find((l) => l.startsWith(`${name}:`));
  return line ? Number(line.split(":")[1].trim().split(/\s+/)[0]) : 0;
}

function serverLogCounts(fromBytes) {
  if (!opt.serverLog || !existsSync(opt.serverLog)) return null;
  const text = readFileSync(opt.serverLog).subarray(fromBytes).toString("utf8");
  const codes = {};
  for (const m of text.matchAll(/code: '(P\d{4})'/g)) codes[m[1]] = (codes[m[1]] ?? 0) + 1;
  return {
    failedToCreate: (text.match(/Failed to create reservation/g) ?? []).length,
    prismaCodes: codes,
  };
}

function stamp() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return d.toISOString().replace("T", " ").slice(0, 19);
}

async function oneRun(index) {
  const label = `${opt.label}-r${index}`;
  const out = [`== ${label}`, `### ${label}  정원=${opt.capacity}  VUS=${opt.vus}  시작=${stamp()}`];

  const target = await slot("prepare", [String(opt.capacity)]);
  writeFileSync(join(ROOT, "load-test", "target.json"), target);
  out.push(target);

  const logFrom = opt.serverLog && existsSync(opt.serverLog) ? statSync(opt.serverLog).size : 0;
  let sampling = true;
  const peak = { total: 0, active: 0 };
  const sampler = (async () => {
    while (sampling) {
      const c = await appConnections();
      peak.total = Math.max(peak.total, c.total);
      peak.active = Math.max(peak.active, c.active);
      await new Promise((r) => setTimeout(r, 200));
    }
  })();

  const k6 = await run(opt.k6, ["run", "--no-color", join("load-test", "booking-stress.js")], {
    env: { ...process.env, VUS: String(opt.vus), BASE: "http://localhost:3100" },
  });
  sampling = false;
  await sampler;
  const lines = k6Lines(k6.stdout);
  if (lines.length === 0) throw new Error(`k6 요약을 찾지 못했습니다: ${k6.stderr.slice(0, 500)}`);
  out.push(...lines);

  const verify = JSON.parse(await slot("verify"));
  for (const key of ["capacity", "reservedCount", "actualReservations", "uniqueUsers", "uniqueActiveKeys", "totalLocks"]) {
    out.push(`"${key}": ${verify[key]},`.replace(/,$/, key === "totalLocks" ? "" : ","));
  }

  // 서버 로그가 다 써질 때까지 잠깐 둔다(응답 뒤 after() 알림 실패 로그 등).
  await new Promise((r) => setTimeout(r, 500));
  const after = await appConnections();
  const log = serverLogCounts(logFrom);
  out.push(`app_db_connections: after_run=${after.total} peak_total=${peak.total} peak_active=${peak.active}`);
  if (log) {
    out.push(`server_log: failed_to_create=${log.failedToCreate} prisma_codes=${JSON.stringify(log.prismaCodes)}`);
  }

  appendFileSync(opt.out, `${out.join("\n")}\n`);
  const summary = {
    label: opt.label,
    run: index,
    capacity: opt.capacity,
    vus: opt.vus,
    created: counter(lines, "res_created"),
    full: counter(lines, "res_full"),
    duplicate: counter(lines, "res_duplicate"),
    rejected: counter(lines, "res_rejected"),
    busy: counter(lines, "res_busy"),
    unauthorized: counter(lines, "res_401"),
    serverError: counter(lines, "res_5xx"),
    connError: counter(lines, "res_conn_error"),
    other: counter(lines, "res_other"),
    verify,
    // 초과 = reservedCount − capacity. 정원보다 적게 찬 경우(1명 확인 실행)는 0.
    overbooked: Math.max(0, verify.reservedCount - verify.capacity),
    invariantsOk:
      verify.reservedCount <= verify.capacity &&
      verify.actualReservations === verify.reservedCount &&
      verify.uniqueUsers === verify.actualReservations &&
      verify.uniqueActiveKeys === verify.actualReservations,
    connections: { afterRun: after.total, peakTotal: peak.total, peakActive: peak.active },
    serverLog: log,
  };
  appendFileSync(`${opt.out}.jsonl`, `${JSON.stringify(summary)}\n`);
  console.log(
    `${label}: 확정 ${summary.created} 마감 ${summary.full} 초과 ${summary.overbooked}` +
      ` 불변식 ${summary.invariantsOk ? "정상" : "깨짐"} 연결 ${after.total}(최대 ${peak.total}, active ${peak.active})` +
      (summary.serverError || summary.connError || summary.unauthorized || summary.busy
        ? ` 5xx ${summary.serverError} 연결실패 ${summary.connError} 401 ${summary.unauthorized} busy ${summary.busy}`
        : ""),
  );
}

try {
  console.log(`[race-repeat] DB=${dbName} label=${opt.label} 정원=${opt.capacity} 회=${opt.runs} VUS=${opt.vus}`);
  for (let i = 1; i <= opt.runs; i += 1) {
    await oneRun(i);
    await new Promise((r) => setTimeout(r, 1000));
  }
} finally {
  await prisma.$disconnect();
}
