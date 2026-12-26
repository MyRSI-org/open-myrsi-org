import { HOLDERS_SHOWN, ASKABLE_VIEWS, accessOf, askTargetOf, type AskTarget, type MyAccessAsk, type PermissionHoldersAnswer } from '../../../lib/accessAsks';
import { moduleOn } from '../../../lib/modules';
import type { ViewGateContext } from '../../../lib/navManifest';

/**
 * What a held row says, pure. The tray's row for a widget the member cannot open and the followed link's card
 * (components/layout/HeldCard.tsx) draw the same model from the same two reads: who holds it (`permission_holders`) and
 * the member's own asks (`my_access_asks`).
 *
 * A read that failed, or a name the server could not read whole, is said in words and never drawn as nobody; the Ask
 * button waits for both reads and is hidden while either cannot be stated.
 */

export type HoldersRead = { status: 'loading' } | { status: 'failed' } | { status: 'ok'; answer: PermissionHoldersAnswer };
export type AsksRead = { status: 'loading' } | { status: 'failed' } | { status: 'ok'; asks: readonly MyAccessAsk[] };

export interface HeldPerson { id: number; name: string; avatarUrl: string | null }

export type HeldHolders =
    | { kind: 'loading' }
    | { kind: 'unavailable' }
    | { kind: 'nobody' }
    | { kind: 'named'; people: HeldPerson[]; more: boolean };

export type HeldAskState =
    | { kind: 'loading' }
    | { kind: 'unavailable' }
    | { kind: 'none' }
    | { kind: 'open'; id: string; at: string }
    | { kind: 'declined'; at: string; words: string; againAt: string | null }
    | { kind: 'cooling'; againAt: string };

export interface HeldRowModel {
    holders: HeldHolders;
    ask: HeldAskState;
    /** Ask for access (or Ask again) is offered: both reads stated, nothing open, nothing cooling. */
    mayAsk: boolean;
}

export const HELD_WORDS = Object.freeze({
    heldBy: 'Held by',
    andOthers: 'and others',
    holdersUnavailable: 'Could not read who holds this.',
    nobody: 'Nobody holds this yet.',
    asksUnavailable: 'Could not read your requests.',
    askedTold: 'Whoever can give it has been told.',
    ask: 'Ask for access',
    askAgain: 'Ask again',
    withdraw: 'Withdraw',
    send: 'Send',
    cancel: 'Cancel',
    reasonLabel: 'Why do you need it?',
});

/** One name, or several (any of them opens it): the holders of all of them, in member id order, at most five. */
export function holdersOf(target: AskTarget, read: HoldersRead): HeldHolders {
    if (read.status === 'loading') return { kind: 'loading' };
    if (read.status === 'failed') return { kind: 'unavailable' };
    const ids = new Set<number>();
    let more = false;
    for (const name of target.names) {
        const h = read.answer.holders[name];
        if (!h || h.state !== 'ok') return { kind: 'unavailable' };
        for (const id of h.ids) ids.add(id);
        more ||= h.more;
    }
    const sorted = [...ids].sort((a, b) => a - b);
    if (sorted.length === 0) return more ? { kind: 'unavailable' } : { kind: 'nobody' };
    const byId = new Map(read.answer.people.map((p) => [p.id, p] as const));
    const shown = sorted.slice(0, HOLDERS_SHOWN);
    const people = shown.flatMap((id) => {
        const p = byId.get(id);
        return p ? [{ id: p.id, name: p.name, avatarUrl: p.avatarUrl ?? null }] : [];
    });
    // A holder the answer could not name is one more than the screen can show, never a gap.
    more ||= sorted.length > HOLDERS_SHOWN || people.length < shown.length;
    if (people.length === 0) return { kind: 'unavailable' };
    return { kind: 'named', people, more };
}

const later = (iso: string | undefined, nowMs: number): string | null => {
    if (typeof iso !== 'string') return null;
    const at = Date.parse(iso);
    return Number.isFinite(at) && at > nowMs ? iso : null;
};

/**
 * The member's latest ask for this access (the read is newest first), as the row states it. Per access, never per key: an ask
 * made through a twin key (the People Ops widget and the People Ops page) is this row's ask too, as the server holds it.
 */
export function askStateOf(target: AskTarget, read: AsksRead, nowMs: number): HeldAskState {
    if (read.status === 'loading') return { kind: 'loading' };
    if (read.status === 'failed') return { kind: 'unavailable' };
    const access = accessOf(target);
    const latest = read.asks.find((a) => {
        const asked = askTargetOf(a.key);
        return asked !== null && accessOf(asked) === access;
    });
    if (!latest) return { kind: 'none' };
    if (latest.status === 'open') return { kind: 'open', id: latest.id, at: latest.at };
    const againAt = later(latest.askAgainAt, nowMs);
    if (latest.status === 'declined') return { kind: 'declined', at: latest.at, words: latest.words ?? '', againAt };
    if (latest.status === 'withdrawn' && againAt !== null) return { kind: 'cooling', againAt };
    return { kind: 'none' };
}

export function heldRowModel(target: AskTarget, holders: HoldersRead, asks: AsksRead, nowMs: number): HeldRowModel {
    const h = holdersOf(target, holders);
    const ask = askStateOf(target, asks, nowMs);
    const stated = h.kind === 'named' || h.kind === 'nobody';
    const free = ask.kind === 'none' || (ask.kind === 'declined' && ask.againAt === null);
    return { holders: h, ask, mayAsk: stated && free };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "3 Nov" in the viewer's zone (UTC when it has none or the zone is not one the browser knows). */
export function dayMonthWords(iso: string, timeZone?: string | null): string {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    const partsIn = (tz: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'numeric', timeZone: tz }).formatToParts(ms);
    let parts: Intl.DateTimeFormatPart[];
    try {
        parts = partsIn(timeZone || 'UTC');
    } catch {
        parts = partsIn('UTC');
    }
    const day = Number(parts.find((p) => p.type === 'day')?.value) || '';
    const month = MONTHS[Number(parts.find((p) => p.type === 'month')?.value) - 1] ?? '';
    return `${day} ${month}`.trim();
}

/** Is the switch this target rides on (Government on its own switch; no module, always)? */
export function askModuleOn(target: AskTarget, gate: Pick<ViewGateContext, 'features' | 'governmentsEnabled'>): boolean {
    if (target.module === undefined) return true;
    if (target.module === 'government') return gate.governmentsEnabled === true;
    return moduleOn(gate.features, target.module);
}

/**
 * The followed link's card. A refused view offers the ask only when it is on ASKABLE_VIEWS (its gate asks nameable names
 * alone), its module is on and the viewer is not a Client (by the role id). Else null: the refusal stays what it was.
 */
export function heldViewTarget(view: string, gate: ViewGateContext): AskTarget | null {
    if (gate.isClient) return null;
    if (!Object.prototype.hasOwnProperty.call(ASKABLE_VIEWS, view)) return null;
    const target = ASKABLE_VIEWS[view];
    return askModuleOn(target, gate) ? target : null;
}
