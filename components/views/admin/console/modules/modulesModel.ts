/**
 * The Modules page's words, as pure functions of `console_modules`. Nothing here counts: every number is the
 * server's, and where the server could not say, the words say so.
 */
import type { ConsoleBlock, ConsoleModuleRow, ConsoleModules, DutyMode, DutyModePreview } from '../../../../../types';
import { modeAtLeast } from '../../../../../lib/duty';
import { moduleOn, type ModuleSpec } from '../../../../../lib/modules';
import type { SettingConsequence, SettingStateNote } from '../../../../shared/ui';
import { grouped } from '../shell/consoleNav';

/** Where the page's read of `console_modules` stands: still out, answered, or failed. */
export type FiguresState = 'loading' | 'ok' | 'error';

/** "How many people" said when the count could not be had — never a zero. */
export const NOT_COUNTED = 'How many people that is could not be counted.';

/**
 * The people who hold `perm`, as part 4 says them: counted from the server's holders, named where it could not count —
 * past the cap, a walk that failed, a read that never came — and, while the read is still out, named with nothing
 * claimed either way (no number, and nothing that says it failed). When the whole read failed the page's notice says
 * so once, so the rows do not repeat it. The audience is said in words: the page's footnote names the permission, so a
 * raw key never reads as prose on the row.
 */
function holdersConsequence(perm: string, audience: string, what: string, holders: ConsoleBlock<number | 'many'> | null | undefined, figures: FiguresState): SettingConsequence {
    if (holders && holders.state === 'ok' && typeof holders.data === 'number') {
        return { count: holders.data, who: `everyone holding ${perm}`, what };
    }
    if (holders && holders.state === 'ok' && holders.data === 'many') {
        return { audience, gains: 'it', not: 'That is more people than this page counts.' };
    }
    if (holders === undefined && figures !== 'ok') return { audience, gains: 'it' };
    return { audience, gains: 'it', not: NOT_COUNTED };
}

/**
 * Part 4, in people: counted from the server's holders, or said in words where it could not count. While the read
 * is still out nothing is claimed either way: the people are named, the number is not, and nothing says it failed.
 */
export function moduleConsequence(spec: ModuleSpec, row: ConsoleModuleRow | undefined, figures: FiguresState = 'ok'): SettingConsequence {
    // No row: the figures were not read (yet), so neither who can open it nor how many are known. Said, never guessed.
    // Still out, or the whole read failed (the page's notice says so once): named, never counted, never repeated.
    const audience = `Everyone who can open ${spec.name}`;
    if (row === undefined) return figures === 'ok' ? { audience, gains: 'it', not: NOT_COUNTED } : { audience, gains: 'it' };
    const perm = row.viewPermission;
    if (perm === null) return { audience: 'Every member', gains: spec.name };
    return holdersConsequence(perm, audience, spec.name, row.holders, 'ok');
}

/** The duty control's permission: Duty shifts' switch reaches its holders (lib/db/console.ts counts them). */
export const DUTY_CONTROL_PERMISSION = 'user:toggle_duty';

/**
 * Duty shifts' part 4: the server's count of the people holding the duty control (`console_modules` `duty`) —
 * never the roster this browser holds, which is "no one" when it did not load and a capped number past the cap.
 * Not read yet, failed, or past the cap: said in words, as a module's is.
 */
export function dutyConsequence(duty: ConsoleModules['duty'], figures: FiguresState): SettingConsequence {
    const perm = duty?.permission ?? DUTY_CONTROL_PERMISSION;
    // An answer that carries no duty block (a server before it) is no count: said in words, as a failed read is.
    return holdersConsequence(perm, 'Everyone with the duty control', 'the duty control', duty?.holders, figures);
}

/**
 * The four rows of Duty shifts, in the ladder's order. Each says what a member does, what the org gets and what it
 * demands; Watches' demand is the bad tone (`DUTY_MODE_DEMAND`).
 */
export interface DutyModeRow {
    mode: DutyMode;
    /** The mode's name; `plus` draws the "+" of a superset before it. */
    name: string;
    plus: boolean;
    /** Who it suits, under the name. */
    who: string;
    member: string;
    gets: string;
    /** The demand; `demandLead` is drawn in the demand's tone ahead of it. */
    demandLead?: string;
    demand: string;
}

export const DUTY_MODE_ROWS: readonly DutyModeRow[] = [
    {
        mode: 'off', name: 'Off', plus: false, who: 'Industrial, trading',
        member: 'Nothing. No duty control, no roster, no duty column anywhere.',
        gets: 'A simpler app. Work is planned as operations and people sign up in advance.',
        demand: 'Nothing.',
    },
    {
        mode: 'availability', name: 'Availability', plus: false, who: 'The default',
        member: 'One tap: what they are up for, until when. No obligation, no rota, no crew.',
        gets: 'A live list of who can take a call and what they can do.',
        demand: 'Nothing ongoing. Members keep it current by using it.',
    },
    {
        mode: 'elements', name: 'Elements', plus: true, who: 'PMC, escort, large rescue orgs',
        member: 'The same tap, plus Form a crew or Join Rescue 1 when it matters.',
        gets: 'Dispatch tasks a crew with a hull and a net instead of guessing who arrived together.',
        demand: 'Somebody has to form them. Nothing breaks if nobody does: it falls back to availability.',
    },
    {
        mode: 'watches', name: 'Watches', plus: true, who: 'Military roleplay',
        member: 'Claims a watch in advance and is expected to be there.',
        gets: 'Cover you can see a week out, handovers, and who was on when it happened.',
        demandLead: 'Real work.', demand: 'Somebody publishes the rota and chases the gaps, every week.',
    },
];

const plural = (n: number, one: string, many: string): string => `${grouped(n)} ${n === 1 ? one : many}`;

/** Does lowering `from` to `to` end anything the preview counts (crews, or watches and their gaps)? */
export function downgradeNeedsPreview(from: DutyMode, to: DutyMode): boolean {
    return (modeAtLeast(from, 'elements') && !modeAtLeast(to, 'elements')) || (modeAtLeast(from, 'watches') && !modeAtLeast(to, 'watches'));
}

/**
 * What lowering the mode ends, in words, from `duty_mode_preview`'s counts (the server's, counted in SQL): crews stand
 * down below Elements, the next week's watches are hidden and their open gaps close below Watches. Live shifts are
 * kept and nothing is deleted, on every path. Null when the preview could not be read: the dialog says Unavailable.
 */
export function downgradeFacts(from: DutyMode, to: DutyMode, preview: DutyModePreview | null): string[] | null {
    const facts: string[] = [];
    if (downgradeNeedsPreview(from, to)) {
        if (!preview || preview.unavailable) return null;
        if (modeAtLeast(from, 'elements') && !modeAtLeast(to, 'elements')) {
            facts.push(preview.liveCrews === 0 ? 'No crew is formed.' : `${plural(preview.liveCrews, 'crew stands', 'crews stand')} down.`);
        }
        if (modeAtLeast(from, 'watches') && !modeAtLeast(to, 'watches')) {
            facts.push(preview.slotsNext7Days === 0
                ? 'No watch is set for the next week.'
                : `${plural(preview.slotsNext7Days, 'watch', 'watches')} in the next week ${preview.slotsNext7Days === 1 ? 'is' : 'are'} hidden.`);
            if (preview.openGaps > 0) facts.push(`${plural(preview.openGaps, 'open gap closes', 'open gaps close')}.`);
        }
    }
    facts.push('Nothing is deleted.');
    return facts;
}

/**
 * Who Off takes the duty control from (`on`: shifts run now) or who leaving Off gives it to, from the server's count of
 * its holders: on the row it "would" happen, in the confirm it happens. The honest zero and the uncounted are words.
 */
export function dutyControlLine(consequence: SettingConsequence, on: boolean, where: 'row' | 'confirm'): string {
    if ('count' in consequence) {
        if (consequence.count === 0) return 'No one gains or loses anything by this.';
        const would = where === 'row' ? 'would ' : '';
        const verb = on ? 'lose' : 'gain';
        const one = where === 'row' ? 'person' : `person ${verb}s`;
        const many = where === 'row' ? 'people' : `people ${verb}`;
        return where === 'row'
            ? `${plural(consequence.count, one, many)} ${would}${verb} the duty control.`
            : `${plural(consequence.count, one, many)} the duty control.`;
    }
    return `${consequence.audience} ${on ? 'loses' : 'gains'} ${consequence.gains}.${consequence.not ? ` ${consequence.not}` : ''}`;
}

/** The confirm's primary for the switch between Off and on: named by the people it reaches when they were counted. */
export function dutyFlipLabel(consequence: SettingConsequence, to: 'on' | 'off'): string {
    return 'count' in consequence && consequence.count > 0 ? `Turn ${to} for ${plural(consequence.count, 'person', 'people')}` : `Turn ${to}`;
}

/** Part 3: what it is doing right now, from its own records (only while it is on). '' says nothing at all. */
export function moduleNow(on: boolean, row: ConsoleModuleRow | undefined): string {
    if (!on) return '';
    const now = row?.now;
    if (now === undefined) return '';
    if (now.state !== 'ok') return 'couldn’t be counted.';
    if (now.data.length === 0) return '';
    const parts = now.data.map((f) => `${grouped(f.count)} ${f.words}`);
    return `${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`}.`;
}

/**
 * The state chip's qualifier (1m: ON · IN USE / OFF · NEVER TURNED ON / OFF), from facts the page was given:
 *  - in use: it is on and the server counted something it holds right now (any figure above zero);
 *  - never turned on: it is off and the org's record holds no switch for it at all — a module once switched on keeps
 *    `enabled` in the record (and one that arrives on can only be off by `enabled: false`), so "Off" alone is all that
 *    can be said of those. Government's switch lives in the settings the client reads without that history, so it is
 *    only ever "Off".
 * Anything else is plain On / Off: a figure that could not be read is not "in use", nor is one that holds nothing.
 */
export function moduleStateNote(
    spec: ModuleSpec,
    on: boolean,
    row: ConsoleModuleRow | undefined,
    features: Record<string, unknown> | undefined,
): SettingStateNote | undefined {
    if (on) {
        const now = row?.now;
        return now !== undefined && now.state === 'ok' && now.data.some((f) => f.count > 0) ? 'in-use' : undefined;
    }
    if (spec.source !== 'features') return undefined;
    const record = features?.[spec.key];
    // No record at all, or one that never held a switch (a sub-flag only): never turned on. A bare value (a row written
    // before the features allowlist — the exporter still reads a bare `true` as on) was a switch someone set: plain Off.
    if (record === undefined || record === null) return 'never-on';
    if (typeof record !== 'object') return undefined;
    return typeof (record as { enabled?: unknown }).enabled === 'boolean' ? undefined : 'never-on';
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isHolders = (b: unknown): boolean => {
    if (b === null) return true;
    if (!b || typeof b !== 'object') return false;
    const st = (b as { state?: unknown }).state;
    if (st === 'unavailable') return true;
    const d = (b as { data?: unknown }).data;
    return st === 'ok' && (d === 'many' || isCount(d));
};
const isNow = (b: unknown): boolean => {
    if (b === undefined) return true;
    if (!b || typeof b !== 'object') return false;
    const st = (b as { state?: unknown }).state;
    if (st === 'unavailable') return true;
    const d = (b as { data?: unknown }).data;
    return st === 'ok' && Array.isArray(d) && d.every((f) => !!f && isCount((f as { count?: unknown }).count) && typeof (f as { words?: unknown }).words === 'string');
};

/** `duty` absent (an older server), or the permission and its holders block. */
const isDuty = (d: unknown): boolean => d === undefined || (!!d && typeof d === 'object'
    && typeof (d as { permission?: unknown }).permission === 'string'
    && (d as { holders?: unknown }).holders !== null && isHolders((d as { holders?: unknown }).holders));

/** `console_modules` in its shape, or null: the page still draws every switch, without the server's figures. */
export function landConsoleModules(raw: unknown): ConsoleModules | null {
    if (!raw || typeof raw !== 'object') return null;
    const mods = (raw as { modules?: unknown }).modules;
    if (!Array.isArray(mods)) return null;
    if (!isDuty((raw as { duty?: unknown }).duty)) return null;
    const ok = mods.every((m) => !!m && typeof m === 'object'
        && typeof (m as { key?: unknown }).key === 'string'
        && typeof (m as { on?: unknown }).on === 'boolean'
        && ((m as { viewPermission?: unknown }).viewPermission === null || typeof (m as { viewPermission?: unknown }).viewPermission === 'string')
        && isHolders((m as { holders?: unknown }).holders)
        && isNow((m as { now?: unknown }).now));
    return ok ? raw as ConsoleModules : null;
}

/**
 * Whether a module's own page holds settings of its own for this viewer right now. The ONE answer the index's Settings
 * and the page's nested block both read (moduleSettings.tsx), so they cannot drift: only while the module is on (its own
 * settings mean nothing while it is off), and only those the viewer may change. A parent with features (Logistics) and
 * Duty shifts are decided by the page: their own page always holds more.
 */
export function hasOwnSettings(spec: ModuleSpec, on: boolean, may: { canChange: boolean; justice: boolean }): boolean {
    if (!on) return false;
    switch (spec.key) {
        case 'operations':
        case 'marketplace':
        case 'blueprints':
            return true;
        case 'starcomms':
        case 'intel':
            return may.canChange;
        case 'government':
            return may.justice;
        default:
            return false;
    }
}

/* A parent switch and its features, read as one family -----------------------. */

type Features = Record<string, { enabled?: boolean } | undefined> | undefined;

/** "Quartermaster", "Quartermaster and Warehouse", "Quartermaster, Warehouse and Blueprints". */
export function namesList(names: readonly string[]): string {
    if (names.length <= 1) return names[0] ?? '';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A child's OWN switch, its parent aside: what `moduleOn` reads for it while the parent is on. */
export function ownSwitchOn(features: Features, child: ModuleSpec): boolean {
    if (!child.parent) return moduleOn(features, child.key);
    return moduleOn({ ...(features ?? {}), [child.parent]: { enabled: true } }, child.key);
}

/**
 * The family's state at a glance, as its chip draws it on the parent's title line: how many of its features are on
 * now, and the hue that says what that means. All on is ok, some is info. None while the parent is on is warn: the
 * parent then opens nothing for anyone, and the next step is one of the switches under it.
 */
export function familyState(features: Features, children: readonly ModuleSpec[]): { label: string; tone: 'ok' | 'info' | 'warn'; on: number } {
    const on = children.filter((c) => moduleOn(features, c.key)).length;
    const tone = on === 0 ? 'warn' : on === children.length ? 'ok' : 'info';
    return { label: `${on} of ${children.length} on`, tone, on };
}

/** The family's count alone ("3 of 3 on"). */
export function familySummary(features: Features, children: readonly ModuleSpec[]): string {
    return familyState(features, children).label;
}

/**
 * The parent's confirm line: what its flip moves besides itself. Turning it off takes the features that are on now;
 * turning it on brings back the ones whose own switch is on. Nothing to name, no line.
 */
export function parentConfirmNote(features: Features, parent: ModuleSpec, children: readonly ModuleSpec[]): string | undefined {
    if (moduleOn(features, parent.key)) {
        const going = children.filter((c) => moduleOn(features, c.key)).map((c) => c.name);
        if (going.length === 0) return undefined;
        return `${namesList(going)} ${going.length === 1 ? 'goes' : 'go'} with it.`;
    }
    const back = children.filter((c) => ownSwitchOn(features, c)).map((c) => c.name);
    if (back.length === 0) return undefined;
    return `${namesList(back)} ${back.length === 1 ? 'comes' : 'come'} back with it.`;
}

/**
 * The parent's line: what it does, and while it is off what it holds, by name only. Its features are not drawn while
 * it is off (hidden, never greyed), so this is where an owner looking for Warehouse finds it.
 */
export function parentExplainer(parent: ModuleSpec, children: readonly ModuleSpec[], on: boolean): string {
    return on || children.length === 0 ? parent.does : `${parent.does} Holds ${namesList(children.map((c) => c.name))}.`;
}

/**
 * Who a parent's flip reaches. With none of its features' own switches on it opens nothing for anyone (the nav offers
 * Logistics only while a feature is on), so nobody gains or loses anything. Otherwise the server's figure, which for a
 * parent is the union of its own holders and its features' (lib/db/console.ts familyHolders).
 */
export function parentConsequence(features: Features, parent: ModuleSpec, children: readonly ModuleSpec[], row: ConsoleModuleRow | undefined, figures: FiguresState): SettingConsequence {
    if (!children.some((c) => ownSwitchOn(features, c))) return { count: 0, who: '' };
    return moduleConsequence(parent, row, figures);
}

/**
 * A feature's confirm line: turning off the last feature that is on while the parent has no switch of its own (it
 * reads the OR of its features then) takes the parent with it, and that is said.
 */
export function childConfirmNote(features: Features, child: ModuleSpec, parent: ModuleSpec, children: readonly ModuleSpec[]): string | undefined {
    if (!moduleOn(features, child.key)) return undefined;
    if (typeof features?.[parent.key]?.enabled === 'boolean') return undefined;
    const others = children.filter((c) => c.key !== child.key && ownSwitchOn(features, c));
    return others.length === 0 ? `${parent.name} goes off with it.` : undefined;
}

/**
 * The write a switch makes: `{ key: { enabled } }`, that key alone. A feature's flip never stores its parent: a
 * parent with no switch of its own keeps reading the OR of its features, so the switch, the nav and the server
 * agree, and a tab holding stale switches cannot rewrite a parent another admin changed.
 */
export function switchPatch(spec: ModuleSpec, next: boolean): Record<string, { enabled: boolean }> {
    return { [spec.key]: { enabled: next } };
}
