# Looking after it

Backups, updates, and what to do when something about your server changes. For a new install see [`DEPLOYMENT_GUIDE.md`](../DEPLOYMENT_GUIDE.md), and to come from 15.x [`UPGRADE_TO_V16.md`](../UPGRADE_TO_V16.md).

**Contents:** [Backups](#backups) · [Putting a backup into a new project](#putting-a-backup-into-a-new-project) · [Copying the pictures](#copying-the-pictures) · [Room for pictures](#room-for-pictures) · [Closing the site for a while](#closing-the-site-for-a-while) · [If nobody is admin any more](#if-nobody-is-admin-any-more) · [Updating](#updating) · [Moving to a new domain](#moving-to-a-new-domain) · [Changing the encryption key](#changing-the-encryption-key) · [Rotating the session secret](#rotating-the-session-secret) · [Starting again from nothing](#starting-again-from-nothing) · [Health check](#health-check)

---

## Backups

Supabase makes a backup every day on its paid plans: **Database, Backups**. The free plan makes none. To take one yourself you need the PostgreSQL 17 tools on your computer, and the connection string from **Connect, Session pooler** in Supabase:

```bash
pg_dump "postgresql://postgres.abcdefgh@HOST:5432/postgres" -n public -n private -Fc -f myrsi.dump
```

It asks for your database password. Uploaded pictures are in Supabase **Storage** and are not in that file: they stay in your project, and [Copying the pictures](#copying-the-pictures) moves them to another one. Keep a copy of your settings too, `SECRETS_ENCRYPTION_KEY` above all.

## Putting a backup into a new project

Stop MyRSI first.

1. **Close the new project.** Supabase opens everything new to every visitor, and a backup does not close it again. Run these lines in the new project's **SQL Editor**:

   ```sql
   ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM anon, authenticated;
   ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;
   REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
   REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
   REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM PUBLIC, anon, authenticated;
   ```

2. **Put the backup in,** with the new project's connection string:

   ```bash
   pg_restore --no-owner -d "postgresql://postgres.NEWPROJECT@HOST:5432/postgres" myrsi.dump
   ```

   A few errors about the schema "public" and about "supabase_admin" are expected. An error that names a table is not.
3. If you forgot step 1, or used Supabase's own **restore to a new project**, run the lines now. They work afterwards too.
4. Put the new project's address and secret key in your settings and start MyRSI. **Server health** in the Admin console has a red line **Open database** if it is still open. For a test copy, leave `MYRSI_LINK` empty.

## Copying the pictures

Only for a backup you put back into **another** Supabase project, [closed as above](#putting-a-backup-into-a-new-project). A backup, Supabase's own too, holds no pictures. Until they are copied, the ones in your wiki, government pages and courses are missing there. Logos, ranks and other public ones still come from the old project, so do not delete it.

You need a computer with Node 24.22.3 or newer and the files of v16:

1. In the folder with the files, run `npm ci`.
2. Make a file named `.env` there with these four lines, or add the two `OLD_` ones to the file you have:

   ```
   OLD_SUPABASE_URL=the old project's URL
   OLD_SUPABASE_SERVICE_ROLE_KEY=the old project's secret key
   SUPABASE_URL=the new project's URL
   SUPABASE_SERVICE_ROLE_KEY=the new project's secret key
   ```

3. Run `npm run pictures:copy`. It says how many it copied. It takes nothing away from the old project, and you can run it again.
4. Take the two `OLD_` lines out again.

## Room for pictures

One picture may be 5 MB, and all of them together 250 MB. A picture added to a problem report may be 750 KB. To change the first two, set `MEDIA_MAX_UPLOAD_BYTES` or `MEDIA_MAX_STORAGE_BYTES`, in bytes, and restart. One picture cannot take more than 10 MB in Supabase. To go higher, raise the file size limit of the buckets `org-media` and `org-public-media` there, under **Storage**. If you go over 12 MB, raise `client_max_body_size` in nginx too.

Once a week the server deletes pictures nothing uses any more. Set `MEDIA_GC_DRY_RUN` to `true` and it only lists them in its console.

## Closing the site for a while

For when you are working on something and nobody should be in. In the Admin console, open **Server, Data & maintenance** and find **Maintenance**:

- Type a message if you like, and press **Close site**. Everyone except Admins sees your message instead of the site.
- **Open site** lets everyone back in.
- **Sign everyone out** makes every member sign in again, you too. The site stays open.

## If nobody is admin any more

If the last admin left or lost the role, restart the server. It prints a new setup code in its console, as it did on the first day. Sign in with Discord and enter it: that account becomes the admin. This works while the site is closed too.

It only happens when there is no admin at all. An admin who is banned still counts as one.

## Updating

Pull the new version and deploy it again. A release that changes the database says so in [`CHANGELOG.md`](../CHANGELOG.md), with what to do.

**From 16.1.0 to 16.1.1:** deploy it. The database does not change.

**From 16.0.10 to 16.1:** make a backup, then paste [`update-16.1.sql`](../update-16.1.sql) into the SQL Editor of your Supabase project and press **Run** once. The server may go on running, before or after the new version. Without the file everything works but alliances on myrsi.org. From 15.x you do not need it: follow [the upgrade guide](../UPGRADE_TO_V16.md).

Never run a `schema.sql` on a database that has your org in it. It is for empty databases, and it refuses.

## Moving to a new domain

Connected with [myrsi.org](./myrsi-org.md)? When you are done, press **Connect again** there. Do not press **Disconnect**: it ends your alliances on myrsi.org.

1. Point the new domain at the server.
2. In the Discord Developer Portal, add the new address under **OAuth2, Redirects**.
3. Change `APP_URL` and restart.
4. If the bot's commands are on, open **Connections, Discord** and press **Check again**.

Everyone signs in again at the new address, and turns their phone alerts on again there. Orgs you are linked with know your server by its old address: see [When an address changes](./partner-orgs.md#when-an-address-changes).

## Changing the encryption key

`SECRETS_ENCRYPTION_KEY` protects the keys saved in your database. To change it without losing them:

1. Move the present value to `SECRETS_ENCRYPTION_KEY_PREVIOUS` and put a new one in `SECRETS_ENCRYPTION_KEY`.
2. Restart. Everything keeps working.
3. In **Server, Data & maintenance**, under **Saved keys**, press **Re-encrypt keys**.
4. When it says so, empty `SECRETS_ENCRYPTION_KEY_PREVIOUS` and restart once more.

**Already changed it, and things stopped working?** Put the old value in `SECRETS_ENCRYPTION_KEY_PREVIOUS`, restart, and go on from step 3. If the old value is lost, so are the saved keys: enter them again, and pair again with each partner.

## Rotating the session secret

`JWT_SECRET` signs your members in. Change it only if someone may have seen it, or if the server refuses to start because of it.

Put a new random value in `JWT_SECRET`, made as in [Settings](../DEPLOYMENT_GUIDE.md#3-settings), and restart. Everyone signs in again. If `PUBLIC_SALT` is still empty, give it a value of its own at the same time.

## Starting again from nothing

The app has no button that empties or resets your org. A clean start is a new database:

Make a new Supabase project, put its URL and key in the settings, and restart. The setup page is there again. Delete the old project when you are sure.

To bring an org over from myrsi.org afterwards, see [Moving an org from myrsi.org](./import.md).

## Health check

`GET /healthz` answers `200` and `{"status":"ok"}` as soon as the server runs. It does not look at the database, so a short Supabase outage does not make your host restart a healthy server. Point your host's health check at it, not at `/`.
