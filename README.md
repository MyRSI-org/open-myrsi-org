<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/banner-light.webp">
    <img src="docs/images/banner-dark.webp" alt="My RSI Org: run your org like an ops center. One site for your whole Star Citizen org, on your own server." width="100%">
  </picture>
</p>

<h1 align="center">My RSI Org</h1>

<p align="center">
  <strong>Run your org like an ops center, not a Discord channel.</strong><br>
  A self-hosted operations platform for a single Star Citizen organization: personnel, ops, dispatch, intel, fleet and more, all in one place.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-16.1.1--open-0b62c4?style=flat-square" alt="Version 16.1.1-open">
  <img src="https://img.shields.io/badge/Node-%E2%89%A524.22.3-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 24.22.3 or newer">
  <img src="https://img.shields.io/badge/Supabase-Postgres-3ecf8e?style=flat-square&logo=supabase&logoColor=white" alt="Supabase">
  <img src="https://img.shields.io/badge/license-Noncommercial-f59e0b?style=flat-square" alt="Noncommercial license">
</p>

---

> **Already running 15.x?** Read [`UPGRADE_TO_V16.md`](./UPGRADE_TO_V16.md) first. The old way of updating, running `schema.sql` again, does not work for this release and is refused.
>
> **Coming from myrsi.org?** Your org can come along: export it at manage.myrsi.org and import it into a new server, before anybody else uses it. See [`docs/import.md`](./docs/import.md).

## What is this?

Most Star Citizen orgs run on a sprawl of Discord channels, pinned messages, and a spreadsheet someone's afraid to touch. **My RSI Org** replaces that with one self-hosted site your whole org actually logs into.

One deployment runs one org. No subscription, no fee per member, and your data sits in your own database. You host it, you own it.

**Built by an org leader, for org leaders.**

## Take a look

An operation while it runs: who is ready, what you do right now, the order that was given, and the log.

![A live operation](docs/images/operation.webp)

| | |
|---|---|
| ![The dashboard](docs/images/home.webp) **Your evening on one page.** What is on, what waits for you, who is on duty | ![The dispatch board](docs/images/dispatch.webp) **Dispatch.** Calls for help on the left, crews that can take them on the right |
| ![An operation's plan](docs/images/plan.webp) **The plan.** Phases with times, and a task for each person | ![The roster](docs/images/people.webp) **Your people.** Units, ranks, who is free and who is out |
| ![A subject in Intelligence](docs/images/intelligence.webp) **Intelligence.** What is known about someone, and how that was worked out | ![The treasury](docs/images/treasury.webp) **The treasury.** What you have, where it went, and what needs a signature |

It has a light side too, and works on a phone:

<p align="center">
  <img src="docs/images/fleet.webp" alt="The fleet page in light mode" width="74%">
  <img src="docs/images/phone.webp" alt="Service requests on a phone" width="21%">
</p>

<p align="center"><sub>Northlight Rescue and everyone in it are made up.</sub></p>

## What's inside

| | |
|---|---|
| **People Ops** | Roster, ranks, units, positions, recruiting, onboarding, vetting and casework |
| **Requests and Dispatch** | Service requests, a dispatch board, duty and crews |
| **Operations** | Plan, fill seats, run it live, debrief it, pay it out. Social events and repeating operations too |
| **Intelligence** | One file for each person and org, advisories, bulletins, clearances |
| **Academy** | Courses, runs with an instructor, and certificates |
| **Fleet and Logistics** | Ships, loans and bookings, warehouse, quartermaster, blueprints |
| **Finances** | A treasury with approvals and statements |
| **Government** | Elections, laws, orders, and a court if you want one |
| **Marketplace** | Trading between your members |
| **Alliances** | Link up with other orgs, on a server of their own or on myrsi.org |
| **Wiki and public page** | Your org's own handbook, and a page for visitors |
| **Voice** | LiveKit in the browser, or your org's own [Star Comms](https://star-comms.org) |
| **Your look** | Your logo and colour, light and dark, computer and phone |

Most modules can be switched on and off in the Admin console, under **Modules**.

## What you need

- A **Supabase** project. The free plan is enough to start.
- **Somewhere to run it**: a small VPS, a home server, or a host like Coolify.
- A **Discord application**, so that members can sign in.
- A **domain name** with https.

Voice, AI and UEX game data are optional and use keys of your own.

## Start here

| You want to | Read |
|---|---|
| Set up a new org | [`DEPLOYMENT_GUIDE.md`](./DEPLOYMENT_GUIDE.md) |
| Move from 15.x to v16 | [`UPGRADE_TO_V16.md`](./UPGRADE_TO_V16.md) |
| Bring your org over from myrsi.org | [`docs/import.md`](./docs/import.md) |
| Add the bot, voice, AI or UEX game data | [`docs/extras.md`](./docs/extras.md) |
| Link up with another org | [`docs/partner-orgs.md`](./docs/partner-orgs.md) |
| Back up, update or move your site | [`docs/looking-after-it.md`](./docs/looking-after-it.md) |
| See what changed | [`CHANGELOG.md`](./CHANGELOG.md) |
| Report a security problem | [`SECURITY.md`](./SECURITY.md) |

A new install, in short:

1. Make a Supabase project and a Discord application.
2. Deploy this repository and fill in the settings from `.env.example`.
3. Open your site. It shows one small text to paste into Supabase, then walks you through the rest.

## How it works

- **The site** is a web app (React, Vite, Tailwind).
- **The server** (Node, Express) serves it, and does every read and every write. All permission checks happen there, never in the browser. Live updates come from it too.
- **The database** is your Supabase project. Only the server talks to it. No Supabase key is ever sent to a browser, and the database refuses the public keys.
- **Sign-in** is Discord. The first person to use the one-time code from your server's console becomes the admin.

Run one copy of the server at a time, on a host that does not put it to sleep: live updates and reminders live in it.

## For developers

```bash
npm ci                    # install exactly what the lock file says
npm run dev               # the pages alone on port 3000, without the server
npm run build             # the site, the key scan, and the server
npm run lint              # ESLint, no warnings allowed
npm run test              # Vitest
npm run typecheck         # every type, tests included (about 6 GB of memory)
npm run typecheck:light   # what ships, without the tests (2.5 GB)
```

`npm run build` does not check types, so that it fits a small server: it needs about 1 GB. Run `npm run typecheck` before you publish a change of your own.

## Security

The server is the security boundary, so we take reports seriously. Found something? Please **report it privately**: see [`SECURITY.md`](./SECURITY.md).

## License

**PolyForm Noncommercial License 1.0.0**, with one added attribution requirement. You're free to use, modify and share this software for any **noncommercial** purpose. You **can't** use it for commercial advantage or monetary compensation.

Any fork or derivative must also keep the original author credit (**"Built by Jenk0"**) on its in-app change log page. See [`LICENCE.md`](./LICENCE.md) for the full terms.

This is a *source-available* license, not an OSI-approved open-source one, since it restricts commercial use.

---

<p align="center"><sub>Built by <strong>Jenk0</strong> · o7</sub></p>
