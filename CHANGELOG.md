# Change log, for whoever runs the server

What your members will notice is in the app, under **Help, Changelog**. This file is for you: what a release needs from you, and what changed under the hood.

## 16.1.1-open: Roster and catalogue fixes

**Coming from 16.1.0:** deploy it. There is nothing to paste: the database is the same, and Server health goes on saying Database 16.1.0. If you use UEX game data, press **Update** once afterwards under **Admin console, Server, Data & maintenance, Game data**. From 16.0.10, paste `update-16.1.sql` as described for 16.1.0 below.

### Fixed

- **The roster loads when a member has an invalid role.** One such member used to hide everyone. They now show with no permissions, the server log names the role, and an admin can set a new one.
- **Game data updates take items that changed in a game update.** Items with a new UUID were refused at every update and could leave others in the same run unwritten. Two commodities that share a short name at UEX are both kept now.
- **Search in items, commodities and locations keeps every character.** Punctuation and names in any alphabet are found as typed.
- **Deleting a location, item or commodity stops when its uses could not be counted.** It used to read a failed count as none.

## 16.1.0-open: Connected

**Coming from 16.0.10:** make a backup, then paste [`update-16.1.sql`](./update-16.1.sql) into the SQL Editor of your Supabase project and run it once. See [Updating](./docs/looking-after-it.md#updating). A new server and one that comes from 15.x do not need it.

### New

- **A connection to myrsi.org**, to list your org there. Off until you set `MYRSI_LINK` to `on` and connect. See [`docs/myrsi-org.md`](./docs/myrsi-org.md).
- **Alliances with orgs on myrsi.org.** Messages, joint operations and intelligence, for a server that is connected to myrsi.org. Off until an admin switches it on under **Admin console, Connections**. See [`docs/myrsi-org.md`](./docs/myrsi-org.md#alliances).
- **An org can move here from myrsi.org.** Export it at manage.myrsi.org and import the file into a new server, under **Admin console, Server, Data & maintenance, Org import**. See [`docs/import.md`](./docs/import.md).

### Changed

- **A bulletin leaves your org only when it was posted with Share with allies.** Partners who read your feed with a key used to get every bulletin their level allows.
- The wording of the whole app is shorter. **Needs you** is now **Action required**, and **We also use** is **External links**.

## 16.0.10-open: the v16 relaunch

**Coming from 15.x:** follow [`UPGRADE_TO_V16.md`](./UPGRADE_TO_V16.md). Do not run `schema.sql`.

### What you need to do

- Deploy, paste one small text into Supabase, sign in, press **Upgrade to v16**. It works from any 15.x version.
- No new setting is needed. Everyone signs in once more.
- Try it on a copy first, and make a backup.

### New

- **The upgrade runs from your browser.** It can be checked on your real data first, it is all or nothing, and it keeps a safety copy for about 30 days. `v16-undo.sql` goes back.
- **Live updates come from your own server.** No Supabase key reaches a browser any more, and the database refuses the public ones.
- **Setup shows the licence** and asks for your agreement, on new installs and upgrades.
- **The console fetches the lists of the game** (ships, items, commodities, places) with one button.
- **Keys can be entered in the console.** The Admin role adds the bot, LiveKit, Star Comms, Gemini and UEX keys there. A value in the server's settings wins.
- **Close the site for a while**, with a message, under **Server, Data & maintenance**.
- **A site without an admin can be recovered.** Restart it, and it prints a new setup code.
- **`npm run pictures:copy`** brings the pictures along when you put a backup into a new Supabase project.
- **`TRUST_PROXY_HOPS` is checked at work:** the log says so when a proxy stands in front and it is `0`.

### Changed

- `npm run build` makes the site and the server without checking types, so it needs far less memory. `npm run typecheck` checks them.
- A sign-in lasts seven days instead of one.
- Alliances have pages of their own. Links made in 15.8 keep working, and partners may run 15.x or v16.
- `BALLOT_PEPPER` is only read during the upgrade.
- A new install refuses a short or simple `JWT_SECRET` or `SECRETS_ENCRYPTION_KEY`. A server that already holds an org starts as before, and **Server health** says so.
- `PUBLIC_SALT` no longer falls back to `JWT_SECRET`. If it is empty, the server derives a value of its own.

### Removed

- **Importing an org.** It is back since 16.1.0, for orgs exported from myrsi.org.
- **Reset to a Fresh Install and Wipe Everything**, and the file `reset_db.sql`. To start again from nothing, use a new Supabase project: see [Starting again from nothing](./docs/looking-after-it.md#starting-again-from-nothing).
- The settings `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET`, `MEDIA_SIGN_TTL_SECONDS`, `MEDIA_SIGN_TTL_EDITOR_SECONDS` and `SECURITY_EVENT_RETENTION_DAYS`. If they are still set, they do nothing.
- **Resetting only the finances or only the quartermaster.** Money and stock records are kept for good in v16.

### Security

- The only way into the database is your server's secret key.
- The upgrade signs everyone out once, and closes your own tables, views and functions to the old browser key. The notes name them.
- **Server health** says in red when a secret key was once sent to browsers, when sign-in cookies go unprotected, when the session key is weak, and when a restored backup left the database open.
- One member can upload three pictures at a time.
- Secret votes no longer keep the time they were cast, in the safety copy either.
- Votes, payouts, roles and marks on a member's own record have stricter rules. The app's own change log lists them.

### Known limits

- Run one copy of the server at a time, on a host that does not put it to sleep.
- If your data is over 200 MB, the upgrade makes no safety copy.

## 15.8.0-open and earlier

These releases are listed in the app, under **Help, Changelog, Previous releases**.
