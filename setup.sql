-- MyRSI v16 setup
--
-- Paste this whole file into the SQL editor of your Supabase project and run it. It is the same file for a new install and for an
-- upgrade from any 15.x version. It changes none of your data: it only lets your MyRSI server do the rest, once, when an admin says so.
-- Then open your MyRSI site and follow the steps there.
--
-- Before an upgrade: make a backup, and try it on a copy of your project first if you can. We cannot account for changes made in your own fork.

DO $$
DECLARE v text;
BEGIN
  IF to_regclass('public.settings') IS NOT NULL THEN
    EXECUTE $q$SELECT value #>> '{}' FROM public.settings WHERE key = 'schema_version' LIMIT 1$q$ INTO v;
    IF v LIKE '16.%' THEN RAISE EXCEPTION 'This database is already on v16. Nothing was changed.'; END IF;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS myrsi_setup;
REVOKE ALL ON SCHEMA myrsi_setup FROM PUBLIC, anon, authenticated, service_role;
DROP TABLE IF EXISTS myrsi_setup.parts;
CREATE TABLE myrsi_setup.parts (kind text NOT NULL, n integer NOT NULL, body text NOT NULL, PRIMARY KEY (kind, n));
ALTER TABLE myrsi_setup.parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON myrsi_setup.parts FROM PUBLIC, anon, authenticated, service_role;

-- Takes one piece of the database file from your server. Nothing in it runs here.
CREATE OR REPLACE FUNCTION public.myrsi_setup_part(p_kind text, p_n integer, p_body text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_kind NOT IN ('install', 'upgrade') OR p_n NOT BETWEEN 0 AND 99 OR length(p_body) > 200000 THEN
    RAISE EXCEPTION 'That is not part of the setup.';
  END IF;
  IF p_n = 0 THEN DELETE FROM myrsi_setup.parts WHERE kind = p_kind; END IF;
  INSERT INTO myrsi_setup.parts VALUES (p_kind, p_n, p_body) ON CONFLICT (kind, n) DO UPDATE SET body = excluded.body;
END $$;

-- Runs the file, whole or not at all, and only if it is letter for letter the one published with this release. A rehearsal runs all of it on
-- your real data and then puts everything back. When the real run succeeds, all of this removes itself.
CREATE OR REPLACE FUNCTION public.myrsi_setup_run(p_kind text, p_rehearse boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions SET statement_timeout = '300s' AS $$
DECLARE v text;
BEGIN
  IF NOT pg_try_advisory_xact_lock(160010, 1) THEN RAISE EXCEPTION 'It is already running. Give it a minute.'; END IF;
  SELECT string_agg(body, '' ORDER BY n) INTO v FROM myrsi_setup.parts WHERE kind = p_kind;
  IF v IS NULL OR encode(sha256(convert_to(v, 'UTF8')), 'hex') IS DISTINCT FROM
     (CASE p_kind WHEN 'install' THEN 'e05bc577eee1770de517d1390a97583600591c61663aa36914a7b574521ef278' WHEN 'upgrade' THEN '5d06ecdd7a10dcc6e88e386919500eb5c6458c32fd4355a8bb44a8450c5a8eff' END) THEN
    RAISE EXCEPTION 'The database file did not arrive whole, or it is not the one this setup was made for. Nothing was changed.';
  END IF;
  IF p_rehearse IS DISTINCT FROM false THEN
    BEGIN
      EXECUTE v;
      RAISE EXCEPTION USING ERRCODE = 'MR001', MESSAGE = 'rehearsed';
    EXCEPTION WHEN SQLSTATE 'MR001' THEN
      RETURN 'rehearsed';
    END;
  END IF;
  EXECUTE v;
  DROP FUNCTION IF EXISTS public.myrsi_setup_part(text, integer, text);
  DROP FUNCTION IF EXISTS public.myrsi_setup_run(text, boolean);
  DROP SCHEMA IF EXISTS myrsi_setup CASCADE;
  NOTIFY pgrst, 'reload schema';
  RETURN 'done';
END $$;

REVOKE ALL ON FUNCTION public.myrsi_setup_part(text, integer, text), public.myrsi_setup_run(text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.myrsi_setup_part(text, integer, text), public.myrsi_setup_run(text, boolean) TO service_role;
NOTIFY pgrst, 'reload schema';

SELECT 'Ready. Now open your MyRSI site and follow the steps there.' AS result;
