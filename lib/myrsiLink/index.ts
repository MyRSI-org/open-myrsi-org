// What the Admin role does at the myrsi.org card: connect with a code, flip a switch, send now, disconnect. Everybody else is told only
// that it is not for them. Each act is written down, and never with a name, an address or a code.
import { isAdmin, mustBeAdmin } from '../adminRole.js';
import { securityAudit } from '../audit.js';
import { refusedDenial, type RenderableDenial } from '../errors.js';
import { THE_ORG_ID } from '../installation.js';
import { LINK_VERSION, isLinkCode, type LinkState } from '../selfHostLink.js';
import { ALLY_SWITCHES, allyDesk, switchAllies } from '../myrsiAlly/desk.js';
import { connectedAgain, endAllies } from '../myrsiAlly/leave.js';
import type { AllyDesk } from '../myrsiAlly/types.js';
import { whileProving } from './proof.js';
import { alone, nextSlot, sendOne } from './run.js';
import { buildState } from './state.js';
import { SWITCHES, changeConnection, forgetConnection, pairToConnect, readConnection, readPair, settlePair, startConnection, type Connection } from './store.js';
import { linkIsOn, ownAddress, say } from './wire.js';
import { CONNECT_WORDS } from './words.js';

export interface MyrsiLinkView {
    mayChange: boolean;
    /** Switched on in the server's settings. */
    on?: boolean;
    /** Something is connected, whether or not anything can be sent. Switched off, only at the address it was connected with: a copy is told nothing of it. */
    kept?: boolean;
    /** This server's address, or null when APP_URL is none that can be connected. */
    address?: string | null;
    /** The connection as the card tells it; null when there is none that sends. */
    connection?: Pick<Connection, 'address' | 'account' | 'switches' | 'said' | 'card' | 'reason' | 'owed' | 'nextAt'> & {
        sentAt: number | null;
        /** How long until the next message, by this server's clock. */
        dueIn: number;
    };
    /** Why the paste box is there. */
    offer?: 'first' | 'leaving' | 'stopped' | 'key' | 'gone' | null;
    /** What the next message says; null when it cannot be read now, and at another address, where there is none. */
    preview?: LinkState | null;
    /** Its alliances with orgs there. Null: they could not be read. */
    allies?: AllyDesk | null;
}

const ON_ITS_WAY = 'Another message to myrsi.org is on its way. Try again in a minute.';
const fields = (userId: number) => ({ organizationId: THE_ORG_ID, userId });
const refuse = (words: string, userId: number, httpStatus = 409): RenderableDenial =>
    refusedDenial(words, { auditEvent: 'myrsi_link.refused', httpStatus, clientCode: 'MYRSI_LINK', fields: fields(userId) });
const written = (event: string, action: string, userId: number, more: Record<string, unknown> = {}): void =>
    securityAudit({ event: `myrsi_link.${event}`, outcome: 'allowed', organizationId: THE_ORG_ID, actorUserId: userId, action, ...more });

async function begin(userId: number): Promise<void> {
    await mustBeAdmin(userId, 'myrsi_link.denied');
    if (!linkIsOn()) throw refuse("This is switched off in the server's settings. Set MYRSI_LINK to on and restart.", userId);
}

/** What somebody pressed, onto the connection as it stands: a message is owed from then on. Null where `change` finds nothing to do. */
async function press(userId: number, change: (is: Connection) => Pick<Connection, 'switches' | 'back'> | null): Promise<Connection | null> {
    const c = await readConnection();
    if (!c || c.stopped || c.owed === 'leave') throw refuse('This server is not connected to myrsi.org.', userId);
    if (typeof await readPair(c) === 'string') throw refuse('The saved key for myrsi.org cannot be opened, so nothing can be sent. Connect again with a new code.', userId);
    // A switch off too: its message would carry this address's own card and count
    if (c.address !== ownAddress()) throw refuse("This server's address is not the one it was connected with, so nothing is sent.", userId);
    const now = Date.now();
    return changeConnection((is) => {
        const to = is.connectedAt !== c.connectedAt || is.stopped || is.owed === 'leave' ? null : change(is);
        if (!to) return null;
        const owed = to.back.length > 0 ? 'off' : 'change';
        return { ...is, ...to, rev: is.rev + 1, owed, owedSince: owed === is.owed ? is.owedSince : now, nextAt: now };
    });
}
/** One that is on its way already is followed by this one. */
const sendPressed = (): Promise<boolean> => sendOne((is) => is.owed !== null);

// ── The card ───────────────────────────────────────────────────────────────────────────────────────────────────────────

async function view(): Promise<MyrsiLinkView> {
    const c = await readConnection();
    if (!linkIsOn()) return { mayChange: true, on: false, kept: c !== null && c.address === ownAddress() };
    const base = { mayChange: true, on: true, kept: c !== null, address: ownAddress(), ...(c === null ? {} : { allies: await allyDesk().catch(() => null) }) };
    if (!c) return { ...base, offer: 'first' };
    const { address, account, switches, said, card, reason, owed, nextAt } = c;
    const shown = { ...base, connection: { address, account, switches, said, card, reason, owed, nextAt, sentAt: c.okTime || null, dueIn: Math.max(0, nextAt - Date.now()) } };
    if (c.stopped) return { ...shown, offer: 'stopped' };
    const pair = await readPair(c);
    if (typeof pair === 'string') return { ...shown, offer: pair === 'unreadable' ? 'key' : 'gone' };
    if (owed === 'leave') return { ...shown, offer: 'leaving' };
    return { ...shown, offer: null, preview: address !== base.address ? null : await buildState(switches).then((s) => s.state, () => null) };
}

export async function myrsiLink(userId: number): Promise<MyrsiLinkView> {
    return (await isAdmin(userId)) ? view() : { mayChange: false };
}

// ── The acts ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function connectMyrsi(userId: number, raw: unknown): Promise<MyrsiLinkView> {
    await begin(userId);
    const code = typeof raw === 'string' ? raw.trim() : '';
    if (!isLinkCode(code)) throw refuse('That is not a whole code. Copy it again from your myrsi.org account.', userId, 400);
    const address = ownAddress();
    if (address === null) throw refuse('APP_URL has to be the https address people open, without a port or a path. Set it, restart and try again.', userId);

    let leaves = false;
    let otherKey = false;
    const answer = await alone(async () => {
        const had = await readConnection();
        // A working connection stays as it is until the code is taken: a wrong one costs nothing
        const works = had !== null && !had.stopped && had.owed !== 'leave' && typeof await readPair(had) !== 'string';
        const pair = await pairToConnect(had, works && (await allyDesk()).paused === 'two_copies');
        const time = Math.max(Date.now(), (had?.okTime ?? 0) + 1);
        const said = await whileProving(pair.id, () => say('connect', pair, time, JSON.stringify({ v: LINK_VERSION, code, publicKey: pair.publicKey, address })));
        if (said?.ok) {
            const now = Date.now();
            await startConnection((was) => {
                // What was owed before is owed no longer, but a Disconnect pressed meanwhile holds for this one
                leaves = was?.owed === 'leave' && was.rev !== had?.rev;
                // Connected again, at another address or with another key: what it tells myrsi.org stays, and goes out now
                const kept = works && was !== null ? { switches: was.switches, back: was.back, rev: was.rev + 1 } : null;
                const owes = kept !== null && (kept.back.length > 0 || SWITCHES.some((s) => kept.switches[s]));
                return {
                    address, id: pair.id, account: said.account ?? null, connectedAt: now, switches: { members: false, orgs: false, directory: false }, back: [], rev: 0, ...kept, okTime: time,
                    said: { what: 'ok', at: now }, card: null, reason: null, unknown: 0, stopped: false,
                    ...(leaves ? { owed: 'leave', owedSince: now, nextAt: now } : owes ? { owed: kept!.back.length > 0 ? 'off' : 'change', owedSince: now, nextAt: now } : { owed: null, owedSince: null, nextAt: nextSlot(pair.id, now) }),
                };
            });
            await settlePair(pair.id);
            otherKey = had !== null && had.id !== pair.id;
        }
        return said ?? 'unreachable' as const;
    });
    if (answer === null) throw refuse(ON_ITS_WAY, userId);
    if (answer === 'unreachable') throw refuse('myrsi.org could not be reached. Try again in a minute with the same code.', userId, 502);
    if (!answer.ok) throw refuse(CONNECT_WORDS[answer.code], userId, 422);
    written('connected', 'admin:connect_myrsi', userId);
    if (leaves) await sendOne((c) => c.owed === 'leave');
    else {
        await connectedAgain(otherKey);
        await sendPressed();
    }
    return view();
}

export async function switchMyrsi(userId: number, which: unknown, on: unknown): Promise<MyrsiLinkView> {
    await begin(userId);
    const ally = ALLY_SWITCHES.find((n) => n === which);
    if (ally && typeof on === 'boolean') {
        if (await switchAllies(ally, on)) written('switched', 'admin:switch_myrsi', userId, { what: ally, on });
        return view();
    }
    const name = SWITCHES.find((n) => n === which);
    if (!name || typeof on !== 'boolean') throw refuse('Choose what to switch.', userId, 400);
    const pressed = await press(userId, ({ switches, back }) => (switches[name] === on ? null : {
        switches: { ...switches, [name]: on },
        back: on ? back.filter((n) => n !== name) : [...back, name],
    }));
    if (pressed) {
        written('switched', 'admin:switch_myrsi', userId, { what: name, on });
        await sendPressed();
    }
    return view();
}

export async function sendMyrsi(userId: number): Promise<MyrsiLinkView> {
    await begin(userId);
    if (await press(userId, ({ switches, back }) => ({ switches, back }))) {
        written('sent', 'admin:send_myrsi', userId);
        await sendPressed();
    }
    return view();
}

/** `gone`: whether myrsi.org confirmed it. False with nothing kept here means that only a person can remove it there. */
export async function disconnectMyrsi(userId: number): Promise<MyrsiLinkView & { gone: boolean }> {
    await begin(userId);
    written('disconnected', 'admin:disconnect_myrsi', userId);
    const now = Date.now();
    const leaves = await changeConnection((c) => ({ ...c, rev: c.rev + 1, back: [], owed: 'leave', owedSince: c.owed === 'leave' ? c.owedSince : now, nextAt: now }));
    // Without its key this server cannot tell myrsi.org anything, and stopped it need not: they said that they do not know it. Then it is
    // only cleared here. While a new code is on its way nothing is, and the new connection leaves
    const cleared = await alone(async () => {
        const c = await readConnection();
        const speaks = c !== null && typeof await readPair(c) !== 'string';
        if (speaks && !c.stopped) return null;
        await endAllies();
        await forgetConnection();
        return { gone: speaks };
    });
    // Nothing here to leave, and a first code is on its way: it may connect yet
    if (cleared === null && leaves === null) throw refuse(ON_ITS_WAY, userId);
    if (cleared === null) await sendOne((c) => c.owed === 'leave');
    return { ...await view(), gone: cleared === null ? (await readConnection()) === null : cleared.gone };
}
