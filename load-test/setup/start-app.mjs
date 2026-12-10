// 부하 측정용 서버(next start)를 DB 연결 수를 정해 띄운다.
//
//   node load-test/setup/start-app.mjs <환경 값 파일> <연결 수|default> [포트]
//   예) node load-test/setup/start-app.mjs C:/nakyung/gym-reservation-web/.env.local 13 3100
//
// - 환경 값 파일은 이 프로세스 안에서만 읽고 값을 화면·파일에 쓰지 않는다(dotenv -e 로 넘기는 것과 같은 방식).
// - DATABASE_URL 에 connection_limit(Prisma 연결 풀 크기)과 application_name=loadtest-app 을 붙인다.
//   default 면 connection_limit 을 붙이지 않는다(Prisma 기본값: 물리 CPU × 2 + 1).
//   application_name 은 pg_stat_activity 에서 이 서버가 연 연결만 세려고 붙인다.
// - DB 가 로컬(localhost·127.0.0.1)이고 이름이 _dev 로 끝날 때만 띄운다(운영·테스트 DB 보호).
// - 측정 조건을 고정한다: 결제 끔, Slack 은 닿지 않는 로컬 주소, 인증은 Auth 에뮬레이터.
//   (Windows 사용자 환경 변수에 실제 Slack webhook 이 있어서, 비워 두지 않고 여기서 덮어쓴다.)

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import dotenv from "dotenv";

const [, , envFile, limitArg, portArg = "3100"] = process.argv;
if (!envFile || !limitArg) {
  console.error("사용: node load-test/setup/start-app.mjs <환경 값 파일> <연결 수|default> [포트]");
  process.exit(2);
}
if (limitArg !== "default" && !/^[1-9]\d*$/.test(limitArg)) {
  console.error(`연결 수는 1 이상의 정수 또는 default 여야 합니다: ${limitArg}`);
  process.exit(2);
}

const fileEnv = dotenv.parse(readFileSync(envFile));
if (!fileEnv.DATABASE_URL) {
  console.error("환경 값 파일에 DATABASE_URL 이 없습니다.");
  process.exit(2);
}

const url = new URL(fileEnv.DATABASE_URL);
const dbName = url.pathname.replace(/^\//, "");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || !dbName.endsWith("_dev")) {
  console.error(`로컬 _dev DB 가 아니라서 멈춥니다(DB 이름: ${dbName}).`);
  process.exit(2);
}
// localhost 는 IPv4(127.0.0.1)로 고정한다. 2026-12-10 측정 중 Docker Desktop 의 IPv6(::1) 포트 전달이 연결만 받고
// 응답을 넘기지 않게 되어, localhost 를 ::1 로 잇는 Prisma 가 "Can't reach database server" 로 실패했다.
if (url.hostname === "localhost") url.hostname = "127.0.0.1";
const hadLimit = url.searchParams.has("connection_limit");
url.searchParams.delete("connection_limit");
if (limitArg !== "default") url.searchParams.set("connection_limit", limitArg);
url.searchParams.set("application_name", "loadtest-app");

const env = {
  ...process.env,
  ...fileEnv,
  DATABASE_URL: url.toString(),
  PAYMENT_PROVIDER: "none",
  SLACK_WEBHOOK_URL: "http://127.0.0.1:9/",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
};

console.log(
  `[start-app] DB=${dbName} host=${url.hostname} connection_limit=${limitArg}` +
    ` (파일에 원래 connection_limit 있음: ${hadLimit}) application_name=loadtest-app port=${portArg}`,
);

const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, "start", "-p", portArg], {
  env,
  stdio: "inherit",
});
child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
