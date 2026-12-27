# Moving from 15.x to v16

For an org that already runs MyRSI on its own server, on **any 15.x version**. Your members, records, money, pictures, keys and settings come with you. You need no new setting and no terminal.

**Coming from myrsi.org instead?** An org can be imported into a **new** server only: see [`docs/import.md`](./docs/import.md).

**In short:** deploy v16, paste one small text into Supabase, sign in, press **Upgrade to v16**. Plan half an hour, at a quiet time.

> **Do not run `schema.sql`.** That is how you updated 15.x. In v16 it is only for empty databases. If you run it by habit it refuses, and nothing is changed.

> **Did v16 arrive before you were ready,** for example because your server updates by itself? Your site shows the setup page and is closed to everyone, but nothing in your database has changed. Either follow [the steps](#the-steps), or deploy your 15.x version again with the same settings: everything is as it was. This holds until someone presses **Upgrade to v16**.

**Contents:** [Before you start](#before-you-start) · [The steps](#the-steps) · [What changes for your members](#what-changes-for-your-members) · [What changes for you](#what-changes-for-you) · [If it stops with a message](#if-it-stops-with-a-message) · [Pasting the big file yourself](#pasting-the-big-file-yourself) · [Going back](#going-back) · [The old browser key](#the-old-browser-key) · [Your own tables](#your-own-tables)

---

## Before you start

### 1. Try it in a test environment first

Do a dry run on a copy. It costs an hour and shows you every message before it matters.

1. Make a second Supabase project.
2. Put a copy of your database in it. On a paid plan, open **Database, Backups** and restore to a new project, then run the closing lines from the next step in its SQL Editor. On the free plan, do all of the next step.
3. Run v16 somewhere else, for example on your own computer: `npm ci`, `npm run build`, `npm start`. It reads a file named `.env`. Put a copy of your settings in it, with these changes:
   - `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: the test project's.
   - `APP_URL`: `http://localhost:3000`.
   - `DISCORD_BOT_TOKEN`: `off`. Otherwise the test copy posts in your real Discord.
   - `VAPID_PRIVATE_KEY`: empty. Otherwise it sends alerts to your members' phones.
   - `MYRSI_LINK`: empty, if you use it. Otherwise the test copy could speak for your real server on [myrsi.org](./docs/myrsi-org.md).
   - `JWT_SECRET`, `SECRETS_ENCRYPTION_KEY` and, if you have it, `BALLOT_PEPPER`: **the same as your real ones**.
4. Follow [the steps](#the-steps) there. Pictures in the wiki, government pages and courses are **missing in the test copy**, because a backup holds no pictures. That is expected, and says nothing about the real upgrade: there they stay where they are. Your Discord app does not know the test address, so use the code from the server's console to get in. To sign in and look around afterwards, add `http://localhost:3000` under **OAuth2, Redirects** in the Discord Developer Portal for a while.

### 2. Make a backup

- **Paid Supabase plan:** **Database, Backups** has one for every day. Check that today's is there.
- **Free plan:** Supabase makes none. Take one with the PostgreSQL 17 tools and the connection string from **Connect, Session pooler**:

```bash
pg_dump "postgresql://postgres.abcdefgh@HOST:5432/postgres" -n public -n private -Fc -f myrsi-before-v16.dump
```

It asks for your database password. To put it into a new, empty project:

**First close the new project.** Supabase opens everything new to every visitor, and a backup does not close it again. Run these closing lines in the new project's **SQL Editor**:

```sql
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM PUBLIC, anon, authenticated;
```

**Then put the backup in:**

```bash
pg_restore --no-owner -d "postgresql://postgres.TESTPROJECT@HOST:5432/postgres" myrsi-before-v16.dump
```

A few errors about the schema "public" and about "supabase_admin" are expected. An error that names a table is not. If you forgot the closing lines, run them now: they work afterwards too.

Also keep a copy of your settings. Without `SECRETS_ENCRYPTION_KEY` a backup's saved keys cannot be read.

### 3. If you changed MyRSI yourself

We **cannot account for changes made on your own fork**. The upgrade leaves alone what it does not know, or stops and names it. Changes to the code are not carried into v16 at all. Check your own additions on the test copy.

### 4. Know how going back works

The upgrade keeps a **safety copy** of your old tables inside the same database, so you can go back with one file. Three things to know:

- It is kept for **about 30 days**, then removes itself.
- If your data is **over 200 MB, no safety copy is made**. Your own backup is then the only way back.
- Going back **loses everything done since the upgrade**.

A member you erase in those 30 days is still in the safety copy until it goes. The app cannot read it, and neither can a browser. To end it sooner, run `DROP SCHEMA before_v16 CASCADE;` in the SQL Editor. That ends the way back too.

Your database needs free space for a second copy of your data. The free plan stops at 500 MB.

### 5. Finish these if you can

- **Votes.** An election or secret motion that is open carries over, but people who have already voted in an open election cannot change their vote afterwards. Closing votes first is the simplest.
- **Keys.** Do not change `JWT_SECRET`, `SECRETS_ENCRYPTION_KEY` or `BALLOT_PEPPER` just before or during the upgrade. They are how the server recognises who has already voted in a secret motion.

---

## The steps

1. **Stop the old version.** In Coolify, the **Stop** button. On a VPS, `sudo systemctl stop` and the name of your service.
2. **Deploy v16** the way you always update. Keep your settings as they are. The build no longer needs as much memory as 15.8's.
   - If you replace the files by hand, delete the old ones first. `reset_db.sql` is gone on purpose.
   - Check `node -v`: v16 needs Node 24.22.3 or newer, the same as 15.8.
3. **Open your site.** It says **Database access**. Press **Copy**, open the **SQL Editor** in Supabase, start a new query, paste, and press **Run**. Supabase may show a warning: run it anyway. This changes none of your data. Then press **Continue** on the page. (The same text is in the file `setup.sql`.)
4. **Sign in with Discord**, as an admin of your org. If that does not work, open **Sign in with a code instead** and use the code your server printed in its console.
5. **Agree to the licence.** It has not changed.
6. **Tick that you have a backup.**
7. Press **Check my data.** This runs the whole upgrade on your real data and then puts everything back. If something stands in the way, it says what: see [the list below](#if-it-stops-with-a-message).
8. Press **Upgrade to v16.** Most orgs are done in under a minute. You can close the page: the server carries on.
9. **Read the notes.** If something in your data had to change to fit, the page lists it, and so does the Admin console.

Then the site opens by itself, for everybody.

**Afterwards:**

- In the Admin console, open **Server, Data & maintenance** and press **Update** under **Game data**.
- Look at **Server health** on the same page. A red line there says what to do.
- Once you are sure you will not go back, [delete the old browser key](#the-old-browser-key).

---

## What changes for your members

Tell them this before you start:

- **Everyone signs in again, once.** After that a sign-in lasts seven days instead of one.
- **Phone and browser alerts:** if yours stop, switch them on again under **Settings, Alerts**.
- **A vote cast in 15.x** in an election that is still open counts, but cannot be changed.
- **Two members with the same RSI handle:** if both had proven it, the one who joined first keeps it. The other has to prove theirs again. The notes say how many there are. Ask them whose it is.
- **Profile pictures** come from Discord. One that came from elsewhere is cleared, and returns when that member next signs in.
- **Caution notes** are now called advisories.
- Every screen looks new. **Help, Changelog** in the app says what is where.

## What changes for you

- **Live updates come from your own server.** Supabase Realtime is not used any more. Run one copy of the server, and if you use nginx check that it has `proxy_buffering off`.
- **These settings are no longer used.** You can delete them once you are sure you are not going back: `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET`, `MEDIA_SIGN_TTL_SECONDS`, `MEDIA_SIGN_TTL_EDITOR_SECONDS`, `SECURITY_EVENT_RETENTION_DAYS`.
- **Pictures** may be as big as before: 5 MB each and 250 MB in all. `MEDIA_MAX_UPLOAD_BYTES` and `MEDIA_MAX_STORAGE_BYTES` still change that.
- **`BALLOT_PEPPER`** may be deleted once the site has opened on v16.
- **Repair Database** is not a step any more. The upgrade does what it did.
- **Importing an org** works on a new server only, with a file exported from myrsi.org by 16.1.0 or later. See [Moving an org from myrsi.org](./docs/import.md).
- **Roles** come over with their permissions. Some acts in v16 ask for a permission of their own. Look through **People, Permission sets** once.
- **Partner orgs stay linked.** You do not pair again, and a partner still on 15.x needs to do nothing. Some things no longer go out: see [Linking with another org](./docs/partner-orgs.md).
- **Keys** for the bot, voice, AI and UEX can now be typed into the Admin console by someone with the Admin role. A value in your server's settings still wins.

---

## If it stops with a message

Whatever it says, **nothing was changed**. You can close the page, start 15.x again and take your time. Fix what it names, then press **Check again**.

### The most likely ones

| It says | Do this |
|---|---|
| Something is using the database right now, most likely your MyRSI server. Stop it, wait a minute and run this again. | The old version is still running, or a second copy of it. Stop it, wait a minute, check again |
| Something else is using the database. Stop the old MyRSI version and anything else that uses it, then try again. | The same |
| The database timed out after five minutes. | Your database is large or its plan is small. Raise the Supabase compute size for a day, or [paste the big file](#pasting-the-big-file-yourself) |
| The database file did not arrive whole, or it is not the one this setup was made for. | The text in Supabase came from another release. Copy the one the page shows, run it, check again |
| It is already running. Give it a minute. | Someone else pressed it, or it is still going. Wait |
| The database stopped responding. Nothing was changed. Try again. | Look whether the Supabase project is running, then try again |
| Unexpected database error. | The reason is in your server's console. Bring those lines when you ask for help |
| This database is already on MyRSI 16. There is nothing to do. | It is done. Reload the site |
| This database is already on v16. | The same, said by the small text |

### About your own additions

These come up only if somebody added tables, columns, views or functions to the database.

| It says | Do this |
|---|---|
| MyRSI 16 needs names your own tables already use | Rename or remove the tables it names |
| MyRSI 16 needs names your own functions already use | Rename or remove the functions it names |
| MyRSI 16 needs names your own columns already use | Rename or remove the columns it names |
| The type "…" in your database is not the one MyRSI made. | Rename or remove your type |
| These are not the plain tables MyRSI made | Someone turned the named tables into something else. Turn them back, or ask for help |
| The view "…" is your own and reads MyRSI's tables in a way this file cannot carry over. | Keep its text, drop it, upgrade, make it again |
| "…" belongs to another database role and is tied to MyRSI's tables | Remove it, or make it your own: `ALTER TABLE … OWNER TO postgres;`. Then upgrade |
| You added things to this database that lean on MyRSI's own tables in a way this file cannot carry over | Keep their text, remove what it names, upgrade, make them again |
| Your own column "…" on the table "…" could not be carried over | Copy what is in that column elsewhere, remove it, upgrade |
| Your own … could not be put on the new version | Keep its text, remove it, upgrade, make it again |

### About the database as a whole

| It says | Do this |
|---|---|
| This does not look like a whole MyRSI 15.x database. These tables are missing | Tables were deleted, or this is another project. Check `SUPABASE_URL` |
| The table "users" is not the one MyRSI 15.x made. | The same |
| This database holds no MyRSI. For a new install, use schema.sql instead of this file. | The big file was pasted into another project |
| This database already holds MyRSI 15. Run v16-upgrade.sql instead of this file. | You ran `schema.sql`. Use the site's own steps |
| This database already holds … other tables. Use a new, empty Supabase project. | For a new install only: the project is not empty |
| A schema named "before_v16" is already there, from an earlier upgrade. | A safety copy from an earlier try is in the way. If you do not need it, run `DROP SCHEMA before_v16 CASCADE;` in the SQL Editor |
| Supabase still sends the table "…" out live. | In Supabase open **Database, Publications**, turn off `supabase_realtime` for all tables, then run it again |

### About a row in your data

| It says | Do this |
|---|---|
| A row of the table "…" … does not fit version 16. | It says which row and what is wrong with it. Open that table in Supabase's **Table Editor**, put the row right, check again. If you are not sure what the row is, ask for help first |
| Something in the table "…" does not fit version 16: … Change it and run this again. | The same |

### Ask for help with these

They mean that something in your data is not as expected. Open an issue and paste the message. Leave out names and ids of members.

- The rows of the table "…" could not be carried over
- The table "…" had … rows and … arrived.
- Something still leans on the old tables
- The table "…" was not made.
- The table "…" could still be read with the public key.
- The MyRSI server could not read the table "…".
- These functions are open to the wrong role
- The organisation row is not right.

### After the upgrade

**"This part did not finish"**, followed by a step's name. The database is upgraded, and the server is doing its first work: it tries again by itself. If it does not clear in ten minutes, the reason is in the server's console. Restarting is safe.

---

## Pasting the big file yourself

You only need this if the page cannot do it, for example when it takes longer than five minutes.

1. Make sure the old version is stopped.
2. Open `v16-upgrade.sql` in a plain text editor, select all of it, and copy. It is close to 1 MB, which is as much as Supabase's editor takes.
3. Paste it into a new query in the **SQL Editor** and press **Run**, once. Wait for the line that says your database is on MyRSI 16.
4. Open your site. It asks an admin to sign in and agree to the licence, finishes its first work, and opens.
5. If you had pasted the small text from the page before, take away what it left. Run these three lines in the SQL Editor:

```sql
DROP FUNCTION IF EXISTS public.myrsi_setup_part(text, integer, text);
DROP FUNCTION IF EXISTS public.myrsi_setup_run(text, boolean);
DROP SCHEMA IF EXISTS myrsi_setup CASCADE;
```

If the editor itself gives up on time, run the file from a computer:

```bash
psql "postgresql://postgres.abcdefgh@HOST:5432/postgres" --single-transaction -v ON_ERROR_STOP=1 -f v16-upgrade.sql
```

---

## Going back

You can go back while the safety copy is there: about 30 days, and only if your data was not over 200 MB.

**What you lose:** everything done since the upgrade. Members who joined, requests, operations, money, settings. It is set aside in the database, but 15.x cannot see it.

**What is not quite as before:**

- Secret votes come back with their results, but without the time of each vote. For finished ones, the mark that stopped a member voting twice is gone too.
- Pictures added since stay in Supabase Storage.
- **Everyone signs in again.**
- What you closed to somebody since the upgrade is open again: a member you removed or banned, an API key or a partner link you ended. Do that again on 15.x.

**How:**

1. Stop v16.
2. Paste all of `v16-undo.sql` into the **SQL Editor** and press **Run**, once.
3. Deploy the 15.x version you had, with the settings you had. It needs `SUPABASE_ANON_KEY` and `SUPABASE_JWT_SECRET` again.
4. When you are sure you no longer need what was set aside, run `SELECT undone_v16.remove();` until it says all is gone.

### With your own backup instead

For when there is no safety copy. Keep to this order:

1. **Stop v16,** and leave it stopped.
2. Make a new Supabase project and put the backup in it, closing lines first: [Make a backup](#2-make-a-backup). On a paid plan you can restore under **Database, Backups** instead, into the same project or a new one.
3. Open `schema.sql` **of the 15.x version you had**, paste all of it into the SQL Editor of the project with the backup, and press **Run**. It closes the database again as your version had it, whatever happened before, and brings the live updates back. Your data stays as it is.
   Where to find the old files: [15.8.0](https://github.com/MyRSI-org/open-myrsi-org/tree/c83288f0993ebcad1bef72395e5789c7cbd13d23), [15.7.1](https://github.com/MyRSI-org/open-myrsi-org/tree/b99c1297520bcb6411caa68899126aa2f064a96a), [15.7.0](https://github.com/MyRSI-org/open-myrsi-org/tree/ec876019694e72108879c4ceb06d8b73679786d7), [15.4.1](https://github.com/MyRSI-org/open-myrsi-org/tree/c27b797e69756b60e14543971cdb6457f2620efe), [15.2.1](https://github.com/MyRSI-org/open-myrsi-org/tree/6662f93ef84df8bef48ec4a6eafae95eaddac8b2), [15.2.0](https://github.com/MyRSI-org/open-myrsi-org/tree/f80634c10cf7d5908875ce784d1f9a5c549ab967), [15.1.5](https://github.com/MyRSI-org/open-myrsi-org/tree/6a8aea0607321e7b2ad1b6f9929a4d401a75a8b0), [15.1.4](https://github.com/MyRSI-org/open-myrsi-org/tree/d2197a2af81a52118cfe088ff10684af9773bd5d), [15.1.1](https://github.com/MyRSI-org/open-myrsi-org/tree/b1bed8903cf5c6bfb729eedd4b39bb44f11e16a6), [15.1.0](https://github.com/MyRSI-org/open-myrsi-org/tree/cc68b8691edbb0fb0f1a95eb1bc001b37abf9bba).
   If you had **15.0.0**, take 15.1.5 from here on, its `schema.sql` and its files. The one of 15.0.0 cannot run twice, newer ones do not run on it, and 15.0.0 does not sign everyone out.
4. Run these lines there. They make everyone sign in again, and skip the member numbers v16 gave out. Without them, somebody still signed in from v16 could land in another member's account.

```sql
INSERT INTO public.settings (key, value) VALUES ('platformSettings', '{}') ON CONFLICT (key) DO NOTHING;
UPDATE public.settings SET value = CASE WHEN jsonb_typeof(value) = 'object' THEN value ELSE '{}' END || jsonb_build_object('force_logout_timestamp', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) WHERE key = 'platformSettings';
SELECT setval(pg_get_serial_sequence('public.users', 'id'), max(id) + 100000) FROM public.users;
```

5. Start 15.x with the address and keys of the project the backup is in.
6. In a new project, pictures in the wiki and government pages are missing until you copy them over: [Copying the pictures](./docs/looking-after-it.md#copying-the-pictures) says how, with the files of v16. Keep the old project: the logos and other public pictures still come from it.

### If the undo stops with a message

Nothing was changed:

| It says | Do this |
|---|---|
| There is no safety copy in this database, so there is nothing to go back to. | Restore your own backup |
| The safety copy is no longer whole: it was removed, or the database was too large to keep one. | Restore your own backup |
| This file goes back from … and this database is on … | Use the `v16-undo.sql` that came with the version you run |
| A schema named "undone_v16" is already there, from an earlier time this file ran. | Run `SELECT undone_v16.remove();` until it says all is gone, then try again |
| Something is using the database right now, most likely your MyRSI server. | Stop v16, wait a minute, try again |
| You added things that lean on the new version | Remove what it names |
| Something you made since stands where the old … | Rename or remove it |
| The old version could not be put back | If it names `supabase_realtime`: open **Database, Publications** in Supabase, turn that one off for all tables, and try again. Otherwise restore your own backup, and tell us what it said |

---

## The old browser key

15.x sent a Supabase key to every visitor's browser: the publishable key (`sb_publishable_…`) or the older `anon` key. v16 sends none, and after the upgrade the database refuses that key.

**Did you ever put a secret key in `SUPABASE_ANON_KEY`** (it starts with `sb_secret_`, or it was the `service_role` one)? Then every visitor was sent a key that reads and changes everything. Do not wait:

1. Make a new secret key in Supabase, put it in `SUPABASE_SERVICE_ROLE_KEY`, restart and check that the site works.
2. End the old key. If it starts with `sb_secret_`, delete it. If it is the older `service_role` key (it starts with `eyJ`), turn off the legacy keys in Supabase: that is the only way to end it.
3. Take `SUPABASE_ANON_KEY` out of your settings last.

**Server health** in the Admin console says so in red while that key is still in your settings. The line goes away with step 3, but only ending the key in Supabase makes you safe.

Otherwise, once you are sure you are **not going back**:

1. Delete `SUPABASE_ANON_KEY` and `SUPABASE_JWT_SECRET` from your server's settings.
2. In Supabase, open **Project Settings, API Keys** and delete the publishable key.
3. Turn off the legacy keys there, `anon` and `service_role`. If your server still uses the `service_role` one, first make a new secret key, put it in `SUPABASE_SERVICE_ROLE_KEY`, restart, and check that the site works.
4. Under **Realtime, Settings**, turn off **Allow public access**.
5. Under **Authentication, Sign In / Providers**, turn off **Allow new users to sign up**. MyRSI does not use Supabase's own sign-in.

Until then the key opens none of MyRSI's data. But it still lets a stranger use parts of your Supabase project that MyRSI does not guard, such as its live channels and its sign-ups.

---

## Your own tables

This is only for you if somebody added tables, views or functions of their own to the database.

In 15.x some of these could be reached with the old browser key, often without anyone knowing. The upgrade closes that, and the notes name what it closed. Nothing in them is changed, and MyRSI's server still reaches all of it.

If a website, a bot or a sheet of yours read them with that key, it now gets "permission denied". Give a bot or a server **a secret key of its own**, made under **Project Settings, API Keys**. Never put a secret key in a web page.

A database login of your own that says "permission denied for function ..." needs `GRANT EXECUTE ON FUNCTION ... TO that_login;`, with the names of the function and of that login.

If the notes name **database logins of your own**, those could read MyRSI's old tables, or had row rules on them. The tables are new ones. Give the login again what it needs, for example `GRANT SELECT ON public.units TO that_login;`, and make its row rules again.

If the notes say that something **belongs to another database role**, the upgrade was not allowed to close it. Look at it in Supabase under **Database**. It may be part of something you use, so do not drop it before you know what it is.

Going back with `v16-undo.sql` opens again what was open before. What you changed or removed since may not come back as it was: the last line of the undo names it. So it does with a link of yours to a member who joined on v16: the link is back, but those rows name nobody.
