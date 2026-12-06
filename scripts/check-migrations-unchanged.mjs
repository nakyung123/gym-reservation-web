// 이미 있던 Prisma 마이그레이션 파일(prisma/migrations/<폴더>/migration.sql)이 바뀌거나 지워지거나
// 이름이 바뀌면 실패한다. 새 마이그레이션 폴더를 더하는 것은 통과한다.
//
// 이미 운영 DB 에 적용된 마이그레이션을 고치면 운영 DB 와 저장소가 어긋난다. 바꿀 것은 새
// 마이그레이션으로 더한다(docs/ops-runbook.md 6절). 이 규칙을 사람 대신 이 검사가 지킨다.
//
// 사용: node scripts/check-migrations-unchanged.mjs [base]
//   base 와 HEAD 의 공통 조상부터 HEAD 까지 바뀐 것을 본다(git diff base...HEAD).
//   base 를 빼면 origin/dev 와 비교한다(로컬에서 돌릴 때). 커밋한 변경만 본다.
//   CI(.github/workflows/ci.yml)는 PR 이면 PR 의 base 커밋, main 푸시면 푸시 전 main 커밋을 넘긴다.
import { execFileSync } from "node:child_process";

const LABEL = "[check-migrations-unchanged]";
const MIGRATION_SQL = /^prisma\/migrations\/[^/]+\/migration\.sql$/;
const STATUS_TEXT = { A: "추가", M: "수정", D: "삭제", T: "형식 변경" };

const base = process.argv[2] === undefined ? "origin/dev" : process.argv[2];

if (base.trim() === "") {
  console.error(`${LABEL} 비교할 base 가 비어 있다. 검사를 하지 못했으므로 실패로 끝낸다.`);
  process.exit(1);
}

// 브랜치를 새로 만든 푸시는 git 이 이전 커밋을 0 으로 채워 넘긴다. 비교할 대상이 없다.
if (/^0+$/.test(base)) {
  console.log(`${LABEL} 비교할 이전 커밋이 없다(새 브랜치 푸시). 검사하지 않고 통과한다.`);
  process.exit(0);
}

let output;
try {
  // --no-renames: 이름 바꾸기를 "삭제 + 추가" 로 본다. 그래서 폴더 이름을 바꾸면 삭제로 잡힌다.
  // -z: 경로에 공백이나 한글이 있어도 그대로 받는다.
  output = execFileSync(
    "git",
    ["diff", "--name-status", "--no-renames", "-z", `${base}...HEAD`, "--", "prisma/migrations"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
} catch (error) {
  const reason = error.stderr ? String(error.stderr).trim() : error.message;
  console.error(`${LABEL} ${base} 와 비교하지 못했다. 검사를 하지 못했으므로 실패로 끝낸다.`);
  console.error(`${LABEL} git: ${reason}`);
  console.error(`${LABEL} base 커밋이 받아져 있는지 본다(CI 는 checkout 의 fetch-depth: 0).`);
  process.exit(1);
}

const fields = output.split("\0").filter((field) => field !== "");
const changes = [];
for (let index = 0; index + 1 < fields.length; index += 2) {
  changes.push({ status: fields[index], path: fields[index + 1] });
}

const migrationChanges = changes.filter((change) => MIGRATION_SQL.test(change.path));
const added = migrationChanges.filter((change) => change.status === "A");
const violations = migrationChanges.filter((change) => change.status !== "A");

if (violations.length > 0) {
  console.error(`${LABEL} 이미 있던 마이그레이션 파일이 바뀌었다(${base}...HEAD):`);
  for (const change of violations) {
    console.error(`  ${STATUS_TEXT[change.status] ?? change.status}  ${change.path}`);
  }
  console.error(
    `${LABEL} 이미 적용된 마이그레이션은 고치거나 지우거나 이름을 바꾸지 않는다. ` +
      "바꿀 것은 새 마이그레이션 폴더로 더한다(docs/ops-runbook.md 6절).",
  );
  process.exit(1);
}

console.log(
  `${LABEL} 통과(${base}...HEAD): 새 마이그레이션 ${added.length}개, 이미 있던 마이그레이션 변경 0개.`,
);
for (const change of added) {
  console.log(`  추가  ${change.path}`);
}
