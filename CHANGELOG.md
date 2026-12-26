# Change log, for whoever runs the server

What your members will notice is in the app, under **Help, Changelog**. This file is for you: what a release needs from you, and what changed under the hood.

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

- **Importing an org.** It returns in the next release, for orgs exported from the hosted service as well.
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
