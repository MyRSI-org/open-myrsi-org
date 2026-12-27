# Your server on myrsi.org

If you like, your server can tell myrsi.org that it exists. It is off until you switch it on, in two places: your server's settings and the Admin console. Nothing is sent before that.

**Contents:** [What it does](#what-it-does) · [Connecting](#connecting) · [What is sent](#what-is-sent) · [Alliances](#alliances) · [Turning it off](#turning-it-off) · [When the page says something is wrong](#when-the-page-says-something-is-wrong)

---

## What it does

Connected, your server counts as one of the self-hosted orgs on the front page of myrsi.org. That starts a day after you connect, and only from a Discord account at least a month old. The page gives the number once five servers take part. Three switches, all off at first, add more:

| Switch | What it does |
|---|---|
| **Count our members** | One number, without clients, for the total of all self-hosted servers. It is never shown as yours, and all the servers of one account count for 2,000 at most. While few servers take part, somebody could guess roughly what yours adds |
| **Show our card on the public list of orgs** | Your name, logo, text and links on myrsi.org, where anyone can see them |
| **Show our card to orgs looking for allies** | The same card in the Alliances directory of the orgs on myrsi.org |

A new or changed card is looked at on myrsi.org before it is shown. Nobody on myrsi.org can sign in to your server. Your org can also have [alliances](#alliances) with orgs there. For an org on a server of its own see [Linking with another org](./partner-orgs.md).

## Connecting

You need a public `https://` address without a port, set as `APP_URL`, and the Admin role.

1. Set `MYRSI_LINK` to `on` in your server's settings and restart.
2. On myrsi.org, sign in with Discord, open **Self-hosted servers** and press **Generate code**. You do not need an org there.
3. In your Admin console, open **Connections**, find **myrsi.org**, paste the code and press **Connect**. A code lasts 30 minutes.

Only use a code you generated yourself. With another person's code, your server is theirs on myrsi.org. The page always shows whose account it is connected to.

## What is sent

Your server's address, and what you switched on. The page shows all of it under **What is sent**. It goes out when you flip a switch, every eight hours, and when you press **Send now**. Two messages are at least a minute apart: what you press in between goes out when the minute is over.

- The card comes from **Branding**: name, about, the first three focus areas, recruiting, RSI org and Discord invite. What you change there goes with the next message.
- Only a logo you uploaded to your own server is sent, made small. One that is an address on another site is not.
- If something cannot be read when a message is due, nothing is sent and your server tries again.
- While your site is [closed for a while](./looking-after-it.md#closing-the-site-for-a-while), only what you take back is sent.

## Alliances

Your org and one on myrsi.org can be allies: messages, joint operations and intelligence, each only as far as both sides switch it on. All of it goes through myrsi.org, which can read it. Orgs on myrsi.org see your org under the name and tag in **Branding**.

1. In **Admin console › Connections**, switch on **Alliances with orgs on myrsi.org**. **Requests from other orgs** decides whether others may ask you. If the page says that the database needs an update, see [Updating](./looking-after-it.md#updating).
2. Open **Alliances, Partners** and press **Add a partner**, then **On myrsi.org**. Find the org by name, or enter the invitation it sent you. Sending a request needs **Sign for the org**.
3. When they accept, joint operations are on for both. Everything else is off until you switch it on, on the partner's page under **Sharing**.

Good to know:

- Levels go by number. The partner's page shows what a level is called on both sides.
- An operation goes to an ally when you invite it, and never one with a PIN or one still in planning. Its situation text stays home.
- Members are named to an ally only on joint operations: its leader and roster on yours, whoever answered on theirs. Somebody who leaves, is banned for good or may not see the operation any more is taken off there too, as soon as your server gets through. On your own roster they stay until you take them off.
- Messages go out under the name of your org. Who wrote one is shown on your side only.
- Your members see an ally's operations for 30 days without word from myrsi.org. After 75 days without word you are told, and after 90 the alliance is over.
- **End alliance** asks their server to close the intelligence you shared, unless you switch that off. Whatever somebody has read or copied cannot be taken back.
- **On hold** means that nothing of yours goes out until somebody who may sign presses **Resume**. That happens when this database was restored from a backup, or when the server has a new key. Look through what is shared first.
- Two servers cannot use one connection. If a test copy does, both stop, and the page says **Another copy of this server is using the same connection**. Switch the copy off, or press **Connect again** on the real one.

## Turning it off

Flip a switch off, or press **Disconnect** to end all of it, your alliances there too. myrsi.org deletes what it had. If it cannot be reached, the page says **myrsi.org has not confirmed yet** and your server keeps trying. You can also press **Remove** on your myrsi.org account.

- **Press Disconnect before you empty `MYRSI_LINK`.** Without it, your server goes quiet, and myrsi.org stops showing it after 30 days and deletes it after 90.
- **If your server is down for a while,** you need not do anything: it keeps its place on myrsi.org for 30 days.
- **If the address changes,** press **Connect again** at the new one, with a new code. Your alliances stay. Until then your server sends nothing.
- **On a test copy, leave `MYRSI_LINK` empty,** and do not press **Disconnect** there: it would take your real server off myrsi.org.
- **If somebody may have seen a backup or your settings,** press **Disconnect**, wait until it is confirmed, and connect again with a new code. Your server then has a new key, and the old one is worth nothing. This ends your alliances there.

## When the page says something is wrong

| What it says | What to do |
|---|---|
| This code does not work | Generate a new one. A code is good for 30 minutes, and a newer one replaces it |
| myrsi.org could not reach this server | Your address has to open from outside your network, with a valid certificate |
| Something else answered | `APP_URL` is not this server's address, or a sign-in page in front of it answers first. `/api/myrsi-link` has to get through |
| Check this server's clock | It is more than five minutes off. Let the machine set its time by itself |
| myrsi.org does not know this server any more | It was removed there. Connect again with a new code |
| This server's address changed | If you moved, press **Connect again** with a new code. On a test copy, press nothing |
| Another copy of this server is using the same connection | Switch the copy off, or press **Connect again** here with a new code |
| myrsi.org asks whether this server replaces another one | Answer on your myrsi.org account. A yes keeps the alliances, on hold until you resume them |
| Update this server to keep its alliances on myrsi.org | Install the newest version |
| The database needs an update first | See [Updating](./looking-after-it.md#updating) |
| This server has to be connected again | Its key was replaced by a try to connect that did not go through. Connect again with a new code |
| The saved key cannot be opened | `SECRETS_ENCRYPTION_KEY` was changed. See [Changing the encryption key](./looking-after-it.md#changing-the-encryption-key), or connect again with a new code |
