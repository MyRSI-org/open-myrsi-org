# Setting up MyRSI v16

For a new org on your own server. It takes about half an hour, and most of it is copying keys from one page to another.

- **Already on 15.x?** Stop here and follow [`UPGRADE_TO_V16.md`](./UPGRADE_TO_V16.md) instead.
- **Coming from myrsi.org?** Follow this guide up to step 5, then [`docs/import.md`](./docs/import.md), before you invite anybody.

**Contents:** [What you need](#what-you-need) · [1. Supabase](#1-supabase) · [2. Discord](#2-discord) · [3. Settings](#3-settings) · [4. Deploy](#4-deploy) · [5. The setup page](#5-the-setup-page) · [6. First things to do](#6-first-things-to-do) · [What next](#what-next) · [When something is wrong](#when-something-is-wrong)

---

## What you need

| | |
|---|---|
| A Supabase project | [supabase.com](https://supabase.com). The free plan is enough to start |
| Somewhere to run the server | A VPS, a home server, or a host like Coolify, with Node 24.22.3 or newer |
| A domain name | For example `ops.yourdomain.com`, pointed at your server, with https |
| A Discord account | To make the application your members sign in with |

Run **one** copy of the server, on a host that does not put it to sleep. Live updates, reminders and scheduled work live in it.

---

## 1. Supabase

1. Make a new, empty project. Any region near your server is fine.
2. Open **Project Settings**, then **API Keys**. You need two things from Supabase:
   - the **project URL**, like `https://abcdefgh.supabase.co`;
   - a **secret key**. It starts with `sb_secret_`. The older `service_role` key works too.

The secret key can read and change everything. It goes in your server's settings and nowhere else. You do not need the publishable (or `anon`) key.

You do not run any SQL yet. The setup page tells you when.

---

## 2. Discord

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and press **New Application**.
2. Under **OAuth2**, copy the **Client ID**, and press **Reset Secret** to get the **Client Secret**.
3. On the same page, under **Redirects**, add your site's address exactly, with no slash at the end: `https://ops.yourdomain.com`.

**If you want the bot** (posts in your channels, role sync, commands):

4. Under **Bot**, press **Reset Token** and copy the token.
5. In Discord, switch on **Settings, Advanced, Developer Mode**. Then right-click your server and choose **Copy Server ID**.
6. Invite the bot. Put your Client ID in place of `YOUR-CLIENT-ID`, open this address and choose your server:

   ```
   https://discord.com/oauth2/authorize?client_id=YOUR-CLIENT-ID&scope=bot+applications.commands&permissions=8876411984
   ```

   Discord shows what it asks for: Manage Channels, Manage Roles, Manage Events, View Channels, Send Messages, Embed Links, Add Reactions, Read Message History, Mention Everyone, Connect and Move Members. Leave them all ticked: without one, the part that needs it does not work.

---

## 3. Settings

Your server reads its settings from **environment variables**. On a host like Coolify you type them into a page. On a VPS you copy `.env.example` to `.env` and fill that in. `.env.example` explains every one.

**You need these:**

| Setting | What goes in it |
|---|---|
| `NODE_ENV` | `production` |
| `APP_URL` | Your site's address, with no slash at the end: `https://ops.yourdomain.com` |
| `SUPABASE_URL` | The project URL from step 1 |
| `SUPABASE_SERVICE_ROLE_KEY` | The secret key from step 1 |
| `JWT_SECRET` | A long random value. It signs your members in |
| `SECRETS_ENCRYPTION_KEY` | Another long random value. It protects the keys saved in the database |
| `PUBLIC_SALT` | A third one. It hides the real ids on your public page |
| `DISCORD_CLIENT_ID` | From step 2 |
| `DISCORD_CLIENT_SECRET` | From step 2 |

Make the three random values yourself, a different one each. A new install refuses short or simple ones. Any of these will do:

- **A password manager:** let it make a password of 64 letters and digits, without symbols.
- **Windows:** open PowerShell and run `[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')`
- **Linux or a Mac:** run `openssl rand -hex 32`

**Keep a copy of `SECRETS_ENCRYPTION_KEY` somewhere safe.** Without it, keys saved in the database cannot be read again.

**Behind a proxy or Coolify, set this too:**

| Setting | What goes in it |
|---|---|
| `TRUST_PROXY_HOPS` | How many proxies stand in front of the server. `1` for Coolify, Caddy, nginx or Traefik. `0` when people reach the server directly |

If this is too low, your whole org counts as one visitor and shares one limit. If it is too high, a visitor can pretend to be someone else.

**Cloudflare in front as well?** Let the server accept only Cloudflare, then set `TRUST_CF_PROXY=1`. Until then many of your visitors share one address and its limits.

`TRUST_CF_PROXY=1` is only for a server that can be reached **through Cloudflare and no other way**, for example through a Cloudflare Tunnel. If people can also reach it directly, leave it empty.

**If you want the bot:** `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID` (the server ID). You can also add them later in the app: see [Keys for the extras](./docs/extras.md#keys-for-the-extras).

**If you want alerts on phones and browsers:** they need a pair of keys. You can add them after the first start:

1. Run `npx web-push generate-vapid-keys`. In Coolify, do it under **Terminal** of the running app. On a VPS, do it in the app's folder after `npm ci`.
2. Put what it prints in `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, and `mailto:` with your address in `VAPID_SUBJECT`. Restart.

A value set here always wins over one saved in the app. Restart the server after a change.

---

## 4. Deploy

### With Coolify

1. **New Resource**, then your repository, branch `main`.
2. **Build Pack**: Nixpacks. Leave the install, build and start commands empty: `npm ci`, `npm run build` and `npm start` are found by themselves.
3. **Ports Exposes**: `3000`.
4. **Domains**: `https://ops.yourdomain.com`. Coolify gets the certificate.
5. **Environment Variables**: the settings from step 3, with `TRUST_PROXY_HOPS=1`. For `NODE_ENV`, untick **Available at Buildtime**, or the tools that build the site are not installed.
6. **Health Check**: path `/healthz`, port `3000`.
7. Press **Deploy**.

### On a plain VPS

You need Node 24.22.3 or newer (`node -v` tells you), git, and a web server for https.

```bash
git clone https://github.com/MyRSI-org/open-myrsi-org.git myrsi
cd myrsi
cp .env.example .env      # then fill it in
npm ci
npm run build
npm start                 # reads .env. Ctrl+C stops it
```

Keep it running with systemd. Save this as `/etc/systemd/system/myrsi.service`, with your own user and folder:

```ini
[Unit]
Description=MyRSI
After=network-online.target

[Service]
User=myrsi
WorkingDirectory=/home/myrsi/myrsi
ExecStart=/usr/bin/npm start
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now myrsi
journalctl -u myrsi -f     # the server's console, where the setup code appears
```

For https, [Caddy](https://caddyserver.com) is the least work. This is the whole file:

```
ops.yourdomain.com {
    reverse_proxy localhost:3000
}
```

With **nginx**, live updates and picture uploads need these lines in the `location` that points at the server:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 1h;
    client_max_body_size 12m;
}
```

Close port 3000 to the outside, so that nobody goes around the proxy.

### How big a server

The build needs about 1 GB of free memory and takes under a minute on most machines. The running server needs much less. A VPS with 2 GB is comfortable. On one with 1 GB, add 2 GB of swap first.

---

## 5. The setup page

Open your site. Until it is set up, every visitor sees the setup page.

1. **Database access.** Press **Copy**. In Supabase open the **SQL Editor**, start a new query, paste, and press **Run**. Supabase may show a warning: run it anyway. Then press **Continue** on the page. (The same text is in the file `setup.sql`.)
2. **The code.** Your server printed a one-time code in its console, like `SETUP-1A2B3C4D5E6F7A8B`. In Coolify it is under **Logs**. Type it in.
3. **The licence.** Read it and agree. Setup cannot go on without it.
4. **Check the database.** This tries the whole install and puts everything back.
5. **Install MyRSI.** It takes a few seconds. The site then opens by itself.
6. **Sign in with Discord.** The app asks for the setup code again, already filled in on the same browser. The first Discord account that uses it becomes the admin.

If the page cannot see the code in your RSI profile, for example because the RSI site is down, press **Verify later**. You are in, and the app asks you to prove your handle at your next visit.

The setup code stops working once it has made an admin. **Lost it?** Restart the server: it prints a new one for as long as there is no admin.

---

## 6. First things to do

Open the **Admin console** from the menu.

If you bring an org over from myrsi.org, do that first: see [`docs/import.md`](./docs/import.md). It replaces what you set up here.

1. **Branding, Identity**: your name, logo and colour.
2. **Server, Data & maintenance, Game data**: press **Update**. Items, commodities and places require a free UEX key first: see [UEX](./docs/extras.md#uex-items-commodities-and-places).
3. **Modules**: switch on what you want. Academy, Finances, Government, Logistics and Marketplace start off.
4. **People, Permission sets**: what each role may do.

New people sign in with Discord and start as clients, who can only ask your org for help. Make them members under **People, Clients**.

---

## What next

| | |
|---|---|
| [`docs/import.md`](./docs/import.md) | Moving an org from myrsi.org to this server |
| [`docs/extras.md`](./docs/extras.md) | The Discord bot, voice, AI, and UEX game data |
| [`docs/partner-orgs.md`](./docs/partner-orgs.md) | Linking with another org that runs its own server |
| [`docs/myrsi-org.md`](./docs/myrsi-org.md) | Showing your org on myrsi.org, if you like. Off until you set `MYRSI_LINK` |
| [`docs/looking-after-it.md`](./docs/looking-after-it.md) | Backups, updates, a new domain, changing keys, and getting back in without an admin |

---

## When something is wrong

**The reason is almost always in the server's console.** In Coolify that is **Logs**, on a VPS `journalctl -u myrsi`.

| What you see | What to do |
|---|---|
| The build says `vite: not found` | The build tools were not installed, because `NODE_ENV=production` was set during the build. Untick **Available at Buildtime** for it, or run `npm ci --include=dev` |
| The build stops without a reason, or says `Killed` or `heap out of memory` | The server ran out of memory. Close what else is running, or add 2 GB of swap |
| `Startup aborted: JWT_SECRET is not configured` or `shorter than 16 characters` | Set it to a random value, made as in [Settings](#3-settings) |
| `Startup aborted: SECRETS_ENCRYPTION_KEY is not set` or `shorter than 32 characters` | The same. If you had one before, use that one |
| The setup page asks for stronger keys | `JWT_SECRET` or `SECRETS_ENCRYPTION_KEY` is short or simple. The page names it. Make a new one as in [Settings](#3-settings) and restart. Only a new install asks for this |
| The page says **MyRSI cannot reach its database** | Check that the Supabase project is running (free ones are paused after a week without use), then `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` |
| The page keeps asking for the paste in Supabase | You ran it in another project, or with an error. Run it again and read what Supabase says under it |
| Discord says **Invalid OAuth2 redirect_uri** | The address under **OAuth2, Redirects** is not exactly yours. No slash at the end, and `https`, not `http` |
| You sign in, and are signed out at once | The site is open on `http` while `APP_URL` says `https`. Use the https address, or for a server on your own network set `APP_URL` to its `http` address |
| Discord sign-in says the client secret is wrong | Press **Reset Secret** in the Developer Portal and put the new one in `DISCORD_CLIENT_SECRET`. If nothing is set there, the one saved in the app is used: set it here and restart to get back in |
| Pages do not update until you reload | The proxy holds the live stream back. In nginx, `proxy_buffering off`. Also check that only one copy of the server runs |
| Everyone is told to slow down | `TRUST_PROXY_HOPS` is `0` behind a proxy. Set it to `1`. With Cloudflare in front as well: let the server accept only Cloudflare, then set `TRUST_CF_PROXY=1` |
| The voice server does not connect after you changed its address | Reload the page. A page that was already open keeps the old address |
| A picture will not upload | The page says why. Over 5 MB, or no room left: see [Room for pictures](./docs/looking-after-it.md#room-for-pictures). If it says nothing, the proxy has a limit of its own. In nginx, `client_max_body_size 12m` |
| Pictures in the wiki are missing | The database was put into another Supabase project. See [Copying the pictures](./docs/looking-after-it.md#copying-the-pictures) |
| A partner does not connect | Both sides need the other's address and a code from the last 15 minutes. See [Pairing](./docs/partner-orgs.md#pairing) |
| Links in Discord posts go to the wrong address | `APP_URL` is wrong or empty |
| UEX answers `403`, or a page that says "Just a moment" | Set `UEX_API_BASE` to `https://api.uexcorp.uk/2.0` and restart |
| UEX answers `429` | Set `UEX_REQUEST_DELAY_MS` to `1200` and restart |
| Your host's health check fails | It must ask for `/healthz` on port 3000 |

Something looks off in your data after an update? Open the console's **Home** and run **Health check**. If it finds something it can put right, it offers **Repair**.
