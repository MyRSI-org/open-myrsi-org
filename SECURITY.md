# Security Policy

Thanks for helping keep **My RSI Org** and the orgs that host it safe. This app holds real org data: rosters, intel, comms and alliance keys. We take security seriously and are grateful for responsible reports.

## Reporting a vulnerability

**Please report security issues privately. Do not open a public GitHub issue, pull request or discussion**: that tells attackers about the problem before it can be fixed.

Instead, email **hello@myrsi.org** with:

- what the problem is and what it leads to;
- the steps to reproduce it (a proof of concept, requests or screenshots help a lot);
- the file, address or feature, if you know it;
- a suggested fix, if you have one.

You can also use GitHub's **Security, Report a vulnerability**, if it is enabled on the repository.

### What to expect

This is a noncommercial project, looked after on a best-effort basis. There is **no bug bounty**, but real reports get real attention:

- we aim to answer within **5 days**;
- we keep you up to date while it is looked at and fixed;
- with your consent, we are happy to credit you once a fix is out.

Please give us reasonable time to fix and release before you publish anything.

## Safe harbor

If you make a genuine effort to follow this policy, we treat your research as **authorised**, we will **not** pursue or support legal action against you for it, and we will work with you to understand and resolve the issue.

To stay within it:

- report privately, and give us reasonable time;
- test only **your own** installation, or the source in this repository;
- use the **minimum** access needed to show the flaw. Do not read, change, copy out or destroy data that is not yours, and do not degrade a service for others;
- stop and tell us if you come across anyone's personal data.

### Where it ends

This covers **only** the code here and a deployment **you control**. It does **not** cover any other org's live server. Those belong to other people, and we cannot give permission for them.

Going beyond good-faith research is **not authorised**, is not protected here, and may be against the law: entering a deployment you do not own, taking or exposing other people's data, using a flaw for gain, extortion, or publishing at a time chosen to harm users. (This is not legal advice.)

## Scope

**In scope**, the application code in this repository, for example:

- sign-in and sessions (Discord sign-in, the session cookie);
- the setup page, the one-time code, and the upgrade it runs (`lib/setup/`, `setup.sql`);
- the permission check of every act (`api/services.ts`) and of every read (`api/query.ts`), and what is taken out of an answer;
- the live updates (`api/live.ts`, `lib/live/`);
- API keys, partner feeds, and the link between allied servers;
- any way to get data across the server's boundary, gain a permission, or skip a check.

**Out of scope**:

- **your own** configuration: a leaked Supabase secret key, missing https, an exposed setup code, a proxy set up wrongly;
- flaws in Supabase, Discord, LiveKit, Star Comms, Gemini or UEX themselves. Report those to them;
- floods of traffic, tricking people, and anything that needs an admin's account or access to the machine.

## How it is built to hold

- **The server is the boundary.** Every read and every act is checked there. The browser hides what you may not use, and that is all it does.
- **No Supabase key reaches a browser.** The server alone speaks to the database, with the secret key. The database refuses the public keys: no table, view or function of ours answers them.
- **Live updates carry ids, not content.** The browser then asks the server, which checks again. The one exception is the board of a live operation: its changes carry the drawing itself, and go only to people who may open that operation, checked again every 30 seconds.
- **Saved keys are encrypted** with `SECRETS_ENCRYPTION_KEY`, and never shown again.
- **Addresses given by members or partners** are fetched only over https, and never at a private address.

A way around any of these is in scope, and we would like to hear about it.

## Keeping your own server safe

- Keep the Supabase **secret key** in the server's settings and nowhere else.
- Use a long random `JWT_SECRET`, `SECRETS_ENCRYPTION_KEY` and `PUBLIC_SALT`, one each.
- Serve the site over **https**.
- Set `TRUST_PROXY_HOPS` to the number of proxies you really have.
- Close the server's own port to the outside when a proxy stands in front of it.
- Look now and then at **Server, Audit log** in the Admin console, and at who holds the Admin role. That log lists changes. Attempts the server refused are in its own console, and for 90 days in the table `security_events` in Supabase.
- Look at **Server, Data & maintenance, Server health**: a red line there says what is wrong and what to do.

See [`DEPLOYMENT_GUIDE.md`](./DEPLOYMENT_GUIDE.md).

## Supported versions

Fixes land on the latest release. If you run an older one, **update before you report**: it may already be fixed. 15.x no longer gets fixes.
