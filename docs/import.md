# Moving an org from myrsi.org

Your org on [myrsi.org](https://myrsi.org) can move to your own server: members, roles, records, money and pictures. It works once, on a **new** server that nobody has used yet. The org on myrsi.org is not changed.

**Contents:** [Before you start](#before-you-start) · [The import](#the-import) · [What stays behind](#what-stays-behind) · [Afterwards](#afterwards) · [When something is wrong](#when-something-is-wrong)

---

## Before you start

- Set up the server with [`DEPLOYMENT_GUIDE.md`](../DEPLOYMENT_GUIDE.md) and sign in as its first admin, with the Discord account you use on myrsi.org. Invite nobody and add nothing yet. A server that is in use cannot import an org.
- Update game data first, with a [UEX key](./extras.md#uex-items-commodities-and-places). Without the ships the import is refused. Records that name an item, commodity or place your server does not know are left out, or lose that detail.
- Wait until any election or secret vote in your org is over and counted. The import refuses a file with an open one.
- Export the org at **manage.myrsi.org**, on your org's page. Only the org's owner can. The file is as private as your Admin console, and your server accepts it for 90 days.
- The limit is 100 MB of records, not counting pictures. Supabase's free plan stops at 500 MB in all, and the import needs about twice the size of the file for a while.

## The import

Open **Admin console, Server, Data & maintenance** and go to **Org import**. You need the Admin role.

1. **Database access.** Press **Copy**, paste the query into your Supabase project under **SQL Editor**, and run it. Supabase may show a warning: run it anyway. Then press **Continue**. This opens the import for 48 hours.
2. **Export file.** Press **Choose file**. If the connection drops, the upload goes on by itself. If you close the page, choose the same file again. The server keeps an upload for 24 hours.
3. **The review.** The server checks the file and shows what is included and what is not. Under **Sensitive roles** are the people who had more than an ordinary member's rights. Select the ones who keep their role. Everyone else on that list becomes a Member and loses their clearance, their government office and their command of units and fleet groups. Someone marked **Banned**, **Suspended** or **Left the org** is restored if you select them. If many records are not included because ships, items or places are missing on this server, update game data and press **Check again**.
4. **Import.** Type the org's address and press **Import**. You become Admin. The site closes, usually for a few minutes, and everyone has to sign in again. What the new server held, such as its starting roles and ranks, is replaced. This can't be undone.

The server restarts at the end. If the page says **Server offline**, start it on your host.

If the import fails, nothing is changed and the page says why.

## What stays behind

- Sealed cases, statements of closed hearings and classified advisories never leave myrsi.org. Neither do records shared with other orgs: alliances, diplomacy, marketplace contracts and ratings.
- Discord settings, voice keys and API keys. The audit log.
- Drafts, bookings, shifts, reputation, away spells and notification settings.

The review has the full list for your file, with the number of records.

## Afterwards

- Members sign in with the same Discord account and find their own records.
- Set up the bot, voice and AI again: see [`extras.md`](./extras.md). Connect again with the orgs you were allied with: see [`partner-orgs.md`](./partner-orgs.md).
- Add your Intelligence feeds again. The review lists their addresses, so copy them before you press **Import**.
- Delete the export file.
- Look through your new server before you delete the org at myrsi.org.
- To go back, keep using the org at myrsi.org: the import does not change it. What was done here since then stays here.
- To import again, start with a new Supabase project: see [Starting again from nothing](./looking-after-it.md#starting-again-from-nothing).

## When something is wrong

| What you see | What to do |
|---|---|
| `This server is already in use` | It names what is there. Delete those records and press **Check again**, or start with a new Supabase project: see [Starting again from nothing](./looking-after-it.md#starting-again-from-nothing) |
| `This server has requests.` | Somebody signed in early and sent one. Answer it, delete it under **Service requests**, and press **Check again** |
| `This release cannot import an org.` | Update your server |
| `This is not a current myrsi.org export, or the file was changed or cut off.` | Export the org again and do not open the file in an editor. A file from before 16.1.0, or from another self-hosted server, cannot be imported |
| `This file is 120 days old.` | Export the org again. 90 days is the limit |
| `The org changed during the export.` | Export the org again when nobody is changing it |
| `A vote is open in this file.` | Wait until the election or secret vote is over and counted, then export again |
| `The org needs one Client, one Member, one Dispatcher and one Admin role.` | One of the four system roles is missing at myrsi.org, or there twice. Put it right under **Roles** there and export again |
| `Another file is already uploaded.` | Press **Start over**, then choose the file |
| `This file is from a newer MyRSI version.` | Update your server, then choose the file again |
| `A proxy in front of the server refused the upload.` | Raise its limit for one request to 12 MB. In nginx that is `client_max_body_size 12m;` |
| `The database is full or read-only.` | Your Supabase project is out of room. Move it to a larger plan, or start again in a new project |
| `The pictures exceed this server's storage limit.` | Raise `MEDIA_MAX_STORAGE_BYTES` and restart |
| `This org exceeds the import limit`, or `The file's ... are not compatible with this server.` | Open an issue on GitHub and paste the message. Leave out names, and never attach the file |
| **Server offline** | Start the server on your host. The import itself is over by then |
