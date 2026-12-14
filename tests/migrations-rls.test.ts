import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// 모든 테이블은 RLS 켬 + 정책 0개 + FORCE 안 씀이다(docs/ops-runbook.md 3절).
// 새 테이블 마이그레이션에 ENABLE ROW LEVEL SECURITY 를 빠뜨려 운영에서 4개 테이블이 꺼져 있었다
// (2026-12-05 확인, 20261205120000_enable_rls_missing_tables 로 고침).
// CI 와 로컬 DB 사용자는 superuser 라 RLS 를 건너뛰므로, DB 테스트로는 이 누락을 잡지 못한다.
// 그래서 DB 없이 마이그레이션 파일만 읽어 검사한다.
// 운영 DB 를 콘솔에서 손으로 바꾼 것은 여기서 보이지 않는다. 그것은 runbook 3절 점검 SQL (2) 로 본다.

const MIGRATIONS_DIR = fileURLToPath(new URL("../prisma/migrations", import.meta.url));

// 의도적으로 RLS 를 끈 테이블과 그 이유. 지금은 없다.
// 되돌리는 마이그레이션(DISABLE)을 넣을 때는 같은 커밋에서 여기에 테이블과 이유를 적는다.
const RLS_EXEMPT: Record<string, string> = {};

type Migration = { name: string; sql: string };

// 테이블 이름: 따옴표 이름 또는 따옴표 없는 이름. public 스키마 접두사는 있어도 되고 없어도 된다.
const TABLE_NAME = String.raw`(?:"?public"?\s*\.\s*)?("[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)`;
// 같은 모양이지만 이름을 따로 잡지 않는다(DROP TABLE 의 이름 목록 전체를 한 번에 잡을 때 쓴다).
const TABLE_NAME_NO_CAPTURE = String.raw`(?:"?public"?\s*\.\s*)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)`;
// 1번 묶음은 IF NOT EXISTS(있으면 문자열, 없으면 undefined), 2번 묶음이 테이블 이름이다.
const CREATE_TABLE = new RegExp(
  String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?${TABLE_NAME}`,
  "gi",
);
// DROP TABLE [IF EXISTS] a, b [CASCADE]: 1번 묶음이 이름 목록이다.
const DROP_TABLE = new RegExp(
  String.raw`\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(${TABLE_NAME_NO_CAPTURE}(?:\s*,\s*${TABLE_NAME_NO_CAPTURE})*)`,
  "gi",
);
// ALTER TABLE 로 시작할 때만 잡는다. RENAME COLUMN, ALTER INDEX ... RENAME TO 는 잡지 않는다.
const RENAME_TABLE = new RegExp(
  String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${TABLE_NAME}\s+RENAME\s+TO\s+${TABLE_NAME}`,
  "gi",
);
// DO 블록의 EXECUTE '...' 문자열 안에 있어도 잡힌다(_prisma_migrations 를 켜는 마이그레이션 형식).
const RLS_SWITCH = new RegExp(
  String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${TABLE_NAME}\s+(ENABLE|DISABLE)\s+ROW\s+LEVEL\s+SECURITY\b`,
  "gi",
);
// NO FORCE ROW LEVEL SECURITY 는 FORCE 를 끄는 문장이라 허용한다.
const FORCE_RLS = /(?<!\bNO\s+)\bFORCE\s+ROW\s+LEVEL\s+SECURITY\b/i;
const CREATE_POLICY = /\bCREATE\s+POLICY\b/i;

// 주석 안의 문장은 실행되지 않으므로 지운다. 지금 마이그레이션 주석에 "FORCE ROW LEVEL SECURITY는
// 추가하지 않는다" 같은 문장이 있어서, 지우지 않으면 잘못 잡힌다.
function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

// Postgres 규칙: 따옴표 이름은 그대로, 따옴표 없는 이름은 소문자로 바뀐다.
function normalizeTableName(raw: string): string {
  return raw.startsWith('"') ? raw.slice(1, -1) : raw.toLowerCase();
}

function tableNamesIn(list: string): string[] {
  return [...list.matchAll(new RegExp(TABLE_NAME, "g"))].map((match) => normalizeTableName(match[1]));
}

// migrations 는 적용 순서(폴더 이름 순서)여야 한다. 한 파일 안에서는 문장이 나온 순서대로
// DB 가 하는 일을 따라 한다: 지운 테이블은 RLS 상태와 함께 빠지고(같은 이름으로 다시 만들면
// 켜는 문장이 다시 필요하다), 이름을 바꾸면 RLS 상태도 새 이름으로 옮겨 간다. 마지막 상태로 판정한다.
// CREATE TABLE 은 RLS 를 꺼짐으로 둔다(새 테이블은 RLS 가 꺼져 있다). 그래서 테이블을 만들기 전에
// 실행된 ENABLE(조건부 DO 블록, ALTER TABLE IF EXISTS)은 DB 에서 아무 일도 하지 않은 것으로 본다.
// 단 CREATE TABLE IF NOT EXISTS 가 이미 만든 테이블을 만나면 DB 는 아무것도 하지 않으므로 상태를 그대로 둔다.
function analyzeRls(migrations: Migration[], exempt: Record<string, string>) {
  const createdTables = new Set<string>();
  const rlsEnabled = new Map<string, boolean>();

  for (const migration of migrations) {
    const sql = stripComments(migration.sql);
    const steps: { index: number; apply: () => void }[] = [];

    for (const match of sql.matchAll(CREATE_TABLE)) {
      const ifNotExists = match[1] !== undefined;
      const table = normalizeTableName(match[2]);
      steps.push({
        index: match.index,
        apply: () => {
          if (ifNotExists && createdTables.has(table)) return;
          createdTables.add(table);
          rlsEnabled.set(table, false);
        },
      });
    }
    for (const match of sql.matchAll(DROP_TABLE)) {
      const tables = tableNamesIn(match[1]);
      steps.push({
        index: match.index,
        apply: () => {
          for (const table of tables) {
            createdTables.delete(table);
            rlsEnabled.delete(table);
          }
        },
      });
    }
    for (const match of sql.matchAll(RENAME_TABLE)) {
      const from = normalizeTableName(match[1]);
      const to = normalizeTableName(match[2]);
      steps.push({
        index: match.index,
        apply: () => {
          if (createdTables.delete(from)) createdTables.add(to);
          if (rlsEnabled.has(from)) {
            rlsEnabled.set(to, rlsEnabled.get(from) === true);
            rlsEnabled.delete(from);
          }
        },
      });
    }
    for (const match of sql.matchAll(RLS_SWITCH)) {
      const table = normalizeTableName(match[1]);
      const enabled = match[2].toUpperCase() === "ENABLE";
      steps.push({ index: match.index, apply: () => rlsEnabled.set(table, enabled) });
    }

    steps.sort((left, right) => left.index - right.index).forEach((step) => step.apply());
  }

  return {
    createdTables,
    tablesWithoutRls: [...createdTables]
      .filter((table) => rlsEnabled.get(table) !== true && !(table in exempt))
      .sort(),
    unknownExemptions: Object.keys(exempt)
      .filter((table) => !createdTables.has(table))
      .sort(),
  };
}

function migrationsMatching(migrations: Migration[], pattern: RegExp): string[] {
  return migrations
    .filter((migration) => pattern.test(stripComments(migration.sql)))
    .map((migration) => migration.name);
}

function readMigrations(): Migration[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"),
    }));
}

describe("prisma/migrations 의 RLS", () => {
  const migrations = readMigrations();
  const result = analyzeRls(migrations, RLS_EXEMPT);

  it("마이그레이션 파일을 실제로 읽었다(경로가 틀려 빈 목록으로 통과하는 것을 막는다)", () => {
    expect(result.createdTables.has("reservations")).toBe(true);
  });

  it("CREATE TABLE 한 모든 테이블에 RLS 가 켜져 있다", () => {
    // 실패하면 아래 목록의 테이블을 켜는 새 마이그레이션을 더한다:
    //   ALTER TABLE "<테이블>" ENABLE ROW LEVEL SECURITY;
    expect(result.tablesWithoutRls).toEqual([]);
  });

  it("FORCE ROW LEVEL SECURITY 를 쓰지 않는다(owner 인 Prisma 트래픽이 막힌다)", () => {
    expect(migrationsMatching(migrations, FORCE_RLS)).toEqual([]);
  });

  it("정책(CREATE POLICY)을 만들지 않는다(정책 0개 = 공개 API 로 아무것도 못 읽음)", () => {
    expect(migrationsMatching(migrations, CREATE_POLICY)).toEqual([]);
  });

  it("예외 목록의 테이블은 실제로 만든 테이블이다(낡은 예외를 지우게 한다)", () => {
    expect(result.unknownExemptions).toEqual([]);
  });
});

describe("RLS 판정 규칙", () => {
  const tablesWithoutRls = (...sqls: string[]) =>
    analyzeRls(
      sqls.map((sql, index) => ({ name: `m${index}`, sql })),
      {},
    ).tablesWithoutRls;

  it("RLS 를 켜지 않은 테이블을 찾는다", () => {
    expect(tablesWithoutRls(`CREATE TABLE "t" ("id" TEXT);`)).toEqual(["t"]);
  });

  it("주석 안의 문장은 세지 않는다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "t" ("id" TEXT);
-- ALTER TABLE "t" ENABLE ROW LEVEL SECURITY;
/* ALTER TABLE "t" ENABLE ROW LEVEL SECURITY; */`,
      ),
    ).toEqual(["t"]);
  });

  it("다른 마이그레이션에서 켜도 인정한다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "t" ("id" TEXT);`,
        `ALTER TABLE "t" ENABLE ROW LEVEL SECURITY;`,
      ),
    ).toEqual([]);
  });

  it("켠 뒤 나중 마이그레이션에서 끄면 꺼진 것으로 본다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "t" ("id" TEXT);
ALTER TABLE "t" ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE "t" DISABLE ROW LEVEL SECURITY;`,
      ),
    ).toEqual(["t"]);
  });

  it("대소문자, IF NOT EXISTS, ONLY, 스키마 접두사가 달라도 같은 테이블로 본다", () => {
    expect(
      tablesWithoutRls(
        `create table if not exists public.events ("id" TEXT);`,
        `alter table only "public"."events" enable row level security;`,
      ),
    ).toEqual([]);
  });

  it("따옴표 이름은 대소문자를 지키고, 따옴표 없는 이름은 소문자로 본다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "Mixed" ("id" TEXT);`,
        `ALTER TABLE Mixed ENABLE ROW LEVEL SECURITY;`,
      ),
    ).toEqual(["Mixed"]);
  });

  it("DO 블록의 EXECUTE 문자열로 켠 것도 인정한다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "t" ("id" TEXT);
DO $$ BEGIN EXECUTE 'ALTER TABLE "t" ENABLE ROW LEVEL SECURITY'; END $$;`,
      ),
    ).toEqual([]);
  });

  it("지운 뒤 같은 이름으로 다시 만들면 RLS 가 꺼진 새 테이블로 본다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "t" ("id" TEXT);
ALTER TABLE "t" ENABLE ROW LEVEL SECURITY;`,
        `DROP TABLE "t";
CREATE TABLE "t" ("id" TEXT);`,
      ),
    ).toEqual(["t"]);
  });

  it("이름을 바꾼 뒤 새 이름으로 끄면 꺼진 것으로 본다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "a" ("id" TEXT);
ALTER TABLE "a" ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE "a" RENAME TO "b";
ALTER TABLE "b" DISABLE ROW LEVEL SECURITY;`,
      ),
    ).toEqual(["b"]);
  });

  it("한 파일 안에서도 문장 순서대로 본다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "t" ("id" TEXT);
ALTER TABLE "t" ENABLE ROW LEVEL SECURITY;
DROP TABLE "t";
CREATE TABLE "t" ("id" TEXT);`,
      ),
    ).toEqual(["t"]);
  });

  it("지운 테이블은 RLS 를 요구하지 않는다", () => {
    expect(
      tablesWithoutRls(`CREATE TABLE "t" ("id" TEXT);`, `DROP TABLE IF EXISTS "t";`),
    ).toEqual([]);
  });

  it("이름을 바꿔도 켜 둔 RLS 는 유지된다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "a" ("id" TEXT);
ALTER TABLE "a" ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE "a" RENAME TO "b";`,
      ),
    ).toEqual([]);
  });

  it("한 문장으로 여러 테이블을 지워도 모두 뺀다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "a" ("id" TEXT);
CREATE TABLE b ("id" TEXT);`,
        `DROP TABLE IF EXISTS "a", public.b CASCADE;`,
      ),
    ).toEqual([]);
  });

  it("테이블을 만들기 전에 조건부로 켠 것(DO 블록)은 인정하지 않는다", () => {
    expect(
      tablesWithoutRls(
        `DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 't') THEN
    EXECUTE 'ALTER TABLE "t" ENABLE ROW LEVEL SECURITY';
  END IF;
END $$;`,
        `CREATE TABLE "t" ("id" TEXT);`,
      ),
    ).toEqual(["t"]);
  });

  it("테이블을 만들기 전에 ALTER TABLE IF EXISTS 로 켠 것은 인정하지 않는다", () => {
    expect(
      tablesWithoutRls(
        `ALTER TABLE IF EXISTS "t" ENABLE ROW LEVEL SECURITY;`,
        `CREATE TABLE "t" ("id" TEXT);`,
      ),
    ).toEqual(["t"]);
  });

  it("CREATE TABLE IF NOT EXISTS 로 처음 만든 테이블에 RLS 가 없으면 찾는다", () => {
    // "IF NOT EXISTS 면 검사에서 뺀다" 로 잘못 고치면 이 테스트가 실패한다.
    expect(tablesWithoutRls(`CREATE TABLE IF NOT EXISTS "t" ("id" TEXT);`)).toEqual(["t"]);
  });

  it("CREATE TABLE IF NOT EXISTS 가 이미 있는 테이블을 만나면 켜 둔 RLS 를 유지한다", () => {
    expect(
      tablesWithoutRls(
        `CREATE TABLE "t" ("id" TEXT);
ALTER TABLE "t" ENABLE ROW LEVEL SECURITY;`,
        `CREATE TABLE IF NOT EXISTS "t" ("id" TEXT);`,
      ),
    ).toEqual([]);
  });

  it("예외 목록의 테이블은 빼고, 만든 적 없는 예외는 따로 알린다", () => {
    const result = analyzeRls([{ name: "m0", sql: `CREATE TABLE "t" ("id" TEXT);` }], {
      t: "시험용",
      gone: "시험용",
    });
    expect(result.tablesWithoutRls).toEqual([]);
    expect(result.unknownExemptions).toEqual(["gone"]);
  });

  it("FORCE 와 CREATE POLICY 는 주석이 아닐 때만 잡는다. NO FORCE 는 허용한다", () => {
    const migrations: Migration[] = [
      { name: "comment", sql: `-- FORCE ROW LEVEL SECURITY 는 쓰지 않는다. CREATE POLICY 도.` },
      { name: "no-force", sql: `ALTER TABLE "t" NO FORCE ROW LEVEL SECURITY;` },
      { name: "force", sql: `ALTER TABLE "t" FORCE ROW LEVEL SECURITY;` },
      { name: "policy", sql: `CREATE POLICY "p" ON "t" FOR SELECT USING (true);` },
    ];
    expect(migrationsMatching(migrations, FORCE_RLS)).toEqual(["force"]);
    expect(migrationsMatching(migrations, CREATE_POLICY)).toEqual(["policy"]);
  });
});
