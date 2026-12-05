-- 아래 네 테이블은 만든 마이그레이션에 RLS 를 켜는 문장이 빠져 있었다.
--   notice_views      (20260621050327_notice_views)
--   inquiries         (20260703165701_add_inquiry)
--   voc_posts         (20260703212111_add_voc_posts)
--   admin_access_logs (20260710064243_add_admin_access_log)
-- 2026-12-05 운영 점검 SQL (docs/ops-runbook.md 3절 (2)) 에서 네 테이블이 꺼진 것을 확인했다.
--
-- 다른 테이블과 같은 deny-default 다(20260526124231_enable_rls_deny_default).
-- RLS 켬 + 정책 0개 = anon / authenticated PostgREST 직접 접근은 모두 거부된다.
-- Prisma 는 table owner / BYPASSRLS 역할(Supabase pooler "postgres")로 접근하므로 영향이 없다.
-- FORCE ROW LEVEL SECURITY 는 붙이지 않는다(owner 도 적용 대상이 되어 Prisma 트래픽이 막힌다).
--
-- 이미 켜진 테이블에 실행하면 아무것도 바뀌지 않는다. 기존 마이그레이션 파일은 이미 운영에
-- 적용됐으므로 고치지 않고 이 마이그레이션을 더한다.

ALTER TABLE "admin_access_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "inquiries"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notice_views"      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "voc_posts"         ENABLE ROW LEVEL SECURITY;
