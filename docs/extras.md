# Optional extras

The Discord bot, voice, AI, and game data from UEX: items, commodities and places. Your site works without any of them, and you can add one at any time.

**Set up the site first:** [`DEPLOYMENT_GUIDE.md`](../DEPLOYMENT_GUIDE.md).

**Contents:** [Keys for the extras](#keys-for-the-extras) · [The Discord bot](#the-discord-bot) · [Voice with LiveKit](#voice-with-livekit) · [Star Comms](#star-comms) · [AI](#ai) · [UEX: items, commodities and places](#uex-items-commodities-and-places)

---

## Keys for the extras

The bot, LiveKit, Star Comms, the AI features and UEX each need keys of your own. There are two places for them, and one is enough:

- **In the app.** Someone with the Admin role opens the Admin console and types them in. The bot, voice and AI are under **Connections**, UEX is under **Server, Data & maintenance**. They work at once, and are stored encrypted. The app never shows a saved secret again.
- **In your server's settings.** The names are in each section below. Restart after a change.

A value in the server's settings always wins. The app then says **Set in the server's settings**, and it can only be changed there.

## The Discord bot

Invite the bot as in [step 2](../DEPLOYMENT_GUIDE.md#2-discord). Then open **Connections, Discord** and enter the **Bot token** and the **Server ID** (in the settings: `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID`). On the same page:

- choose the channel for each kind of notice;
- match your Discord roles to ranks;
- press **Turn on** under **Commands and voice** for `/onduty`, `/offduty`, `/nets`, `/dispatch` and `/move`. This needs an https `APP_URL`.

## Voice with LiveKit

Make a project at [livekit.io](https://livekit.io) or run your own LiveKit server. Enter its address (it starts with `wss://`), API key and API secret under **Connections, Radio**: all three, or none. In the settings they are `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`. Give this org a project of its own.

## Star Comms

[Star Comms](https://star-comms.org) is a separate, paid voice network. If your org has its own shard:

1. In Star Comms, make an **Owner API key**. It starts with `scok_` and is shown once.
2. Under **Connections, Radio**, enter the shard's address (a public `https://` one) and that key: both, or neither. In the settings they are `STARCOMMS_BASE_URL` and `STARCOMMS_API_KEY`.
3. In **Modules**, switch on **Star Comms**.

Voice itself stays in the Star Comms app.

## AI

Make a key in [Google AI Studio](https://aistudio.google.com), enter it under **Connections, AI** (in the settings: `GEMINI_API_KEY`), and switch AI on there. On a free key, Google may use what is sent to improve its products. Use a paid key for anything sensitive.

## UEX: items, commodities and places

Get a free key at [uexcorp.space](https://uexcorp.space). Enter it under **Server, Data & maintenance** (in the settings: `UEX_API_KEY`), and press **Update** under **Game data** on the same page. Update again after each game patch.
