-- MyRSI, open edition: goes back from 16.0.10-open to the 15.x database it was upgraded from.
--
-- READ THIS FIRST
-- 1. MyRSI is again as it was the moment before the upgrade. Everything done in it since is no longer there: members, requests, operations,
--    money, settings. It is not thrown away: it is set aside in a schema named "undone_v16", which MyRSI 15.x does not look at.
-- 2. Secret votes come back with their results, but without the time of each vote. For a finished vote the mark that stopped a member voting
--    twice is gone too.
-- 3. Pictures and files added since stay in storage. A bucket the upgrade made stays too.
-- 4. Everyone signs in again. What you closed to somebody since the upgrade is open again: a member you removed or banned, an API key or a
--    partner link you ended. Do that again on 15.x.
-- 5. Try it on a copy first, and make a backup. We cannot account for changes made in your own fork.
-- 6. It works only while the safety copy is there: about a month, and not for a very large database.
--
-- How to use it: stop your MyRSI server. Paste this whole file into the SQL Editor of your Supabase project and press Run once. Then start
-- the 15.x version you had. It is all or nothing. If it stops with an error, nothing was changed.
--
-- This file is generated. Changes made here by hand are lost with the next release.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = 0;
SET LOCAL client_min_messages = warning;
SET LOCAL search_path = '';

DO $$
DECLARE
 r record;
 v text;
BEGIN
 IF to_regclass('before_v16.upgrade_info') IS NULL OR to_regclass('before_v16.undo_steps') IS NULL THEN
  RAISE EXCEPTION 'There is no safety copy in this database, so there is nothing to go back to. Use your own backup. Nothing was changed.';
 END IF;
 IF NOT (SELECT kept FROM before_v16.upgrade_info) THEN
  RAISE EXCEPTION 'The safety copy is no longer whole: it was removed, or the database was too large to keep one. Use your own backup. Nothing was changed.';
 END IF;
 IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.settings') AND attname = 'organization_id' AND NOT attisdropped) THEN
  EXECUTE 'SELECT value #>> ''{}'' FROM public.settings WHERE key = ''schema_version''' INTO v;
 END IF;
 IF v IS DISTINCT FROM '16.0.10-open' OR (SELECT to_version FROM before_v16.upgrade_info) <> '16.0.10-open' THEN
  RAISE EXCEPTION 'This file goes back from 16.0.10-open, and this database is on %. Nothing was changed.', coalesce(v, 'another version');
 END IF;
 IF to_regnamespace('undone_v16') IS NOT NULL THEN
  RAISE EXCEPTION 'A schema named "undone_v16" is already there, from an earlier time this file ran. Remove it first: run  SELECT undone_v16.remove();  until it says all is gone. Nothing was changed.';
 END IF;
 BEGIN
  FOR r IN SELECT name FROM before_v16.made WHERE kind = 'table' ORDER BY 1 LOOP
   EXECUTE format('LOCK TABLE public.%s IN ACCESS EXCLUSIVE MODE', r.name);
  END LOOP;
 EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
  RAISE EXCEPTION 'Something is using the database right now, most likely your MyRSI server. Stop it, wait a minute and run this again. Nothing was changed.';
 END;
END $$;

-- Anything outside a schema that still leans on something in it
CREATE FUNCTION before_v16.leaners(p_schema text) RETURNS text LANGUAGE sql SET search_path = '' AS $$
 WITH inside AS (
  SELECT 'pg_class'::regclass AS c, oid AS o FROM pg_class WHERE relnamespace = to_regnamespace(p_schema)
  UNION ALL SELECT 'pg_type'::regclass, oid FROM pg_type WHERE typnamespace = to_regnamespace(p_schema)
  UNION ALL SELECT 'pg_proc'::regclass, oid FROM pg_proc WHERE pronamespace = to_regnamespace(p_schema)
 ), leans AS (
  SELECT DISTINCT d.classid, d.objid, d.objsubid FROM pg_depend d JOIN inside i ON i.c = d.refclassid AND i.o = d.refobjid
  WHERE d.deptype IN ('n', 'a') AND NOT EXISTS (SELECT 1 FROM inside x WHERE x.c = d.classid AND x.o = d.objid)
 )
 SELECT string_agg(DISTINCT pg_describe_object(l.classid, l.objid, 0), '; ') FROM leans l
  LEFT JOIN pg_attrdef ad ON l.classid = 'pg_attrdef'::regclass AND ad.oid = l.objid
  LEFT JOIN pg_constraint k ON l.classid = 'pg_constraint'::regclass AND k.oid = l.objid
  LEFT JOIN pg_trigger t ON l.classid = 'pg_trigger'::regclass AND t.oid = l.objid
  LEFT JOIN pg_policy p ON l.classid = 'pg_policy'::regclass AND p.oid = l.objid
  LEFT JOIN pg_rewrite w ON l.classid = 'pg_rewrite'::regclass AND w.oid = l.objid
  LEFT JOIN pg_index i ON l.classid = 'pg_class'::regclass AND i.indexrelid = l.objid
  LEFT JOIN pg_class o ON o.oid = coalesce(ad.adrelid, nullif(k.conrelid, 0), t.tgrelid, p.polrelid, w.ev_class, i.indrelid)
  WHERE coalesce(o.relnamespace, 0) <> to_regnamespace(p_schema) AND l.classid <> 'pg_namespace'::regclass
   AND NOT (l.classid = 'pg_class'::regclass AND EXISTS (SELECT 1 FROM pg_class tt WHERE tt.oid = l.objid AND tt.relkind = 't'))
   AND NOT EXISTS (SELECT 1 FROM pg_class tt JOIN pg_index ti ON ti.indrelid = tt.oid WHERE tt.relkind = 't' AND ti.indexrelid = l.objid)
$$;

DO $$
DECLARE
 r record;
 v text;
BEGIN
 CREATE SCHEMA undone_v16;
 REVOKE ALL ON SCHEMA undone_v16 FROM PUBLIC, anon, authenticated;
 FOR r IN SELECT sql FROM before_v16.undo_steps WHERE phase = 1 ORDER BY id LOOP
  -- Your own links, triggers and views. Where you made something else in one's place, the look below says so if it is in the way
  BEGIN EXECUTE r.sql; EXCEPTION WHEN wrong_object_type OR undefined_object OR undefined_table OR insufficient_privilege THEN NULL; END;
 END LOOP;
 FOR r IN SELECT * FROM before_v16.made WHERE kind <> 'schema' ORDER BY position(left(kind, 2) IN 'fu vi ta se ty') LOOP
  EXECUTE format('ALTER %s %I.%s SET SCHEMA undone_v16', upper(r.kind), r.home, r.name);
 END LOOP;
 v := before_v16.leaners('undone_v16');
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'You added things that lean on the new version: %. Remove them and run this again. Nothing was changed.', left(v, 800);
 END IF;
 BEGIN
  FOR r IN SELECT * FROM before_v16.moved ORDER BY kind DESC, name LOOP
   BEGIN
    EXECUTE format('ALTER %s before_v16.%I%s SET SCHEMA %I', upper(r.kind), r.name, CASE WHEN r.kind = 'function' THEN '(' || r.args || ')' ELSE '' END, r.home);
   EXCEPTION WHEN duplicate_table OR duplicate_function OR duplicate_object THEN
    RAISE EXCEPTION 'Something you made since stands where the old "%" goes: %. Rename or remove it and run this again. Nothing was changed.', r.name, SQLERRM;
   END;
  END LOOP;
  FOR r IN SELECT sql FROM before_v16.undo_steps WHERE phase = 2 ORDER BY id LOOP EXECUTE r.sql; END LOOP;
  -- A sign-in names a member by number. So no number given out since is given out again, and nobody stays signed in
  v := pg_get_serial_sequence('public.users', 'id');
  EXECUTE format('SELECT setval(%L, greatest((SELECT last_value FROM %s), (SELECT last_value FROM %s)))', v, v, pg_get_serial_sequence('undone_v16.users', 'id'));
  v := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  UPDATE public.settings SET value = CASE WHEN jsonb_typeof(value) = 'object' THEN value ELSE '{}' END || jsonb_build_object('force_logout_timestamp', v) WHERE key = 'platformSettings';
  IF NOT FOUND THEN
   INSERT INTO public.settings (key, value) VALUES ('platformSettings', jsonb_build_object('force_logout_timestamp', v));
  END IF;
 EXCEPTION WHEN OTHERS THEN
  IF SQLERRM LIKE '%Nothing was changed.' THEN
   RAISE;
  END IF;
  RAISE EXCEPTION 'The old version could not be put back: %. Nothing was changed.', SQLERRM;
 END;
 IF EXISTS (SELECT 1 FROM before_v16.made WHERE kind = 'schema') THEN
  ALTER DEFAULT PRIVILEGES IN SCHEMA private REVOKE ALL ON ROUTINES FROM service_role;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = to_regnamespace('private')) AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = to_regnamespace('private')) THEN
   DROP SCHEMA private;
  END IF;
 END IF;
 PERFORM set_config('myrsi.from', (SELECT from_version FROM before_v16.upgrade_info), true);
 -- Only our own notes are left in it, so it goes without CASCADE
 DROP FUNCTION before_v16.leaners(text);
 DROP TABLE before_v16.upgrade_info, before_v16.undo_steps, before_v16.moved, before_v16.made;
 DROP SCHEMA before_v16;
END $$;

-- Takes what was set aside away, a part at a time: all of it at once needs more locks than a small database has
CREATE FUNCTION undone_v16.remove() RETURNS text LANGUAGE plpgsql SET search_path = '' SET client_min_messages = warning AS $$
DECLARE
 r record;
 v_left int;
BEGIN
 FOR r IN SELECT format('DROP TABLE undone_v16.%I CASCADE', c.relname) AS sql FROM pg_class c WHERE c.relnamespace = 'undone_v16'::regnamespace AND c.relkind = 'r' ORDER BY c.relname LIMIT 40 LOOP
  EXECUTE r.sql;
 END LOOP;
 SELECT count(*) INTO v_left FROM pg_class WHERE relnamespace = 'undone_v16'::regnamespace AND relkind = 'r';
 IF v_left > 0 THEN
  RETURN v_left || ' tables are left. Run it again.';
 END IF;
 DROP SCHEMA undone_v16 CASCADE;
 RETURN 'All is gone.';
END $$;
REVOKE ALL ON FUNCTION undone_v16.remove() FROM PUBLIC;

NOTIFY pgrst, 'reload schema';
SELECT 'Your database is back on MyRSI ' || current_setting('myrsi.from') || '. Start the 15.x version you had. Everyone signs in again.'
 || coalesce(' These of your own did not come back as they were, most likely because you changed or removed them since: ' || (SELECT string_agg(DISTINCT x, ', ') FROM regexp_split_to_table(nullif(current_setting('myrsi.not_back', true), ''), '\n') x) || '. See "Your own tables" in UPGRADE_TO_V16.md.', '')
 || coalesce(' These links of your own are back, but some of their rows name something that is not there any more: ' || (SELECT string_agg(DISTINCT x, ', ') FROM regexp_split_to_table(nullif(current_setting('myrsi.unchecked', true), ''), '\n') x) || '.', '')
 || ' What was done since is set aside in "undone_v16". When you no longer need it, run  SELECT undone_v16.remove();  until it says all is gone.' AS result;
