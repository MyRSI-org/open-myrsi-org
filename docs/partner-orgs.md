# Linking with another org

This page is about an org on a server of its own. For one on myrsi.org see [Alliances](./myrsi-org.md#alliances).

Two orgs that each run their own server can link them. You then see each other's card, and share only what you both switch on. Nothing is shared before that.

**Contents:** [What each side needs](#what-each-side-needs) · [Pairing](#pairing) · [Sharing](#sharing) · [When an address changes](#when-an-address-changes) · [Ending it](#ending-it) · [Taking something back](#taking-something-back)

---

## What each side needs

- MyRSI on a server of its own, on 15.x or v16. A partner on 15.x needs nothing new.
- A public `https://` address, set as `APP_URL`. A server that only works on your home network cannot be linked.
- The **Alliances** module, switched on in **Modules**.
- Someone who may sign for the org. In v16 that is the permission **Sign for the org**. The Admin role has it.

## Pairing

Agree on a time, because the codes last 15 minutes. Both sides do steps 1 to 3:

1. Open **Alliances, Partners** and press **Add a partner**, then **Their own server**.
2. Press **Generate code** and send the code to the other side in private. It works once. Do not post it in a channel.
3. Enter **Their address** and **Their code**, and press **Add partner**.
4. When both sides have added each other, **one** of you opens the partner's page and presses **Connect**. If both press it, that works too.

Enter their address exactly as they give it to you: the one set as `APP_URL` on their server. If the partner is on 15.x, check it letter by letter. Somebody who owns an address that looks like theirs could pass your calls on, and get the key to what you share. Between two v16 servers, **Connect** notices that and tells you.

If a code runs out before that, press **New codes** on the partner's page and both swap codes again.

On a partner's 15.x server the same thing is in the Admin panel under alliances: **Generate Pairing Code**, then their address and code, then **Connect**.

## Sharing

On the partner's page, under **Sharing**, switch on what they may see: intelligence reports, advisories, bulletins marked for allies, joint operations, the roster and the fleet summary. **Classification limit** sets the highest level that goes out, and **Accept up to** the highest that comes in.

Good to know:

- Members see what a partner sent as that partner's. It is never passed on to another partner.
- Reports and advisories about your own members stay home, and so do reports nobody has accepted yet. The roster goes only if you switch it on.
- An operation with a PIN, or one still in planning, is not shared.
- For a joint operation, invite the partner from the operation. They see the invitation and say yes or no.
- You see a partner under the name you gave it. What it calls itself comes second, and those who manage partners are warned if it uses your name or another partner's.
- Pictures from a partner's server are not shown, so your members' browsers fetch nothing from it.
- News arrives within a few minutes. The card, the roster and the fleet follow every six hours. **Sync now** asks at once.

## When an address changes

A partner is known by its address. If either server moves to a new one, the link stops until you pair again:

1. The side that moved finishes [Moving to a new domain](./looking-after-it.md#moving-to-a-new-domain) first.
2. The other side presses **End partnership** on their entry, then **Pair again** there, and enters the new address. That way what they sent before stays theirs, and what they withdraw later is still closed. Do not add them as a new partner: the old records would then stand on their own.
3. Both swap new codes, and one presses **Connect**, as above.

On 15.x, press **Revoke** and add the new address as a new partner. Records already received stay.

## Ending it

Press **End partnership**. Their access stops at once. Joint operations end on both sides: your server tells theirs, and if it does not answer, theirs hides your operations once yours has refused it a few times. The intelligence they sent you stays, and what you sent them stays with them. The roster and fleet they shared are deleted here.

**Pair again** starts over with new codes. Nothing is shared until you switch it on again. You may also delete the entry: added again at the same address, a partner goes on with what it sent before.

## Taking something back

- **An operation** goes from their server within seconds when you remove the partner from it, switch joint operations off, or lower the level below it.
- **Intelligence** you withdraw, close, delete or stop sharing is closed on a v16 server at its next look, within a few minutes, and opened again if you share it again. If you share many thousands of records, it takes one look longer.
- **A record you change after it was sent**: on a v16 server a higher level, a marker you add and a new end of a bulletin reach their copy at its next look. Other changes do not: not new words, not a lower level, not a marker you remove. If the words must change, close the record and write a new one. A marker they do not have closes their copy until they add it.
- **On a record a partner sent you,** its level and markers hold while it shares it. If you lower the level or take a marker off, it comes back at the next look. A bulletin you end or renew yourself stays as you set it.
- **What a partner sent and you delete** stays deleted on your server, though they still share it, and also if you end the partnership and pair again.
- **A partner on 15.x** keeps the intelligence it already has as it was sent, whatever you withdraw or change. Ask them to remove it.
- Whatever somebody has read, copied or backed up cannot be taken back.
