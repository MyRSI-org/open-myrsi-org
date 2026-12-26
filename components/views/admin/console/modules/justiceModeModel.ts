/**
 * The Justice mode setting's words and rules, as pure functions of `gov_justice_setup` (gov:admin). Nothing here counts:
 * every number is the server's, and where it could not say, the words say so. The write is `gov:set_justice_mode`; the server
 * decides every move again.
 */
import { JUDGING_OFFICE_BY_MODE, JUSTICE_MODES, type HearingMode, type JusticeMode } from '../../../../../lib/justice';
import type { GovJusticeSetup } from '../../../../../lib/justiceReads';
import { isGovBlock } from '../../../government/shell/useGovRead';

export interface ModeRow {
    mode: JusticeMode;
    title: string;
    /** The mono line under the title (24q: "Default", "Military · summary"). */
    tag: string;
    /** How a case is decided. */
    how: string;
    /** The offices it creates. */
    offices: string;
    /** What it demands: a lead word in risk for Court, then the sentence. */
    demands: { lead: string | null; words: string; risk: boolean };
}

const seatWords = (n: number): string => `${n} ${n === 1 ? 'seat' : 'seats'}`;
const officeLine = (mode: HearingMode): string =>
    `${JUDGING_OFFICE_BY_MODE[mode].name} office, ${seatWords(JUDGING_OFFICE_BY_MODE[mode].seats)}`;

/** The three modes as 24q draws them, each a superset of the last, Off first and the default. */
export const MODE_ROWS: readonly ModeRow[] = Object.freeze([
    {
        mode: 'off',
        title: 'Off',
        tag: 'Default',
        how: 'People Ops casework as today. An officer investigates and decides, and a ban goes through the console with its safeguards.',
        offices: 'None.',
        demands: { lead: null, words: 'Nothing.', risk: false },
    },
    {
        mode: 'tribunal',
        title: 'Tribunal',
        tag: 'Military · summary',
        how: 'A panel of three reads the case, hears the member and decides. No Advocate, no cross-examination, usually one sitting.',
        offices: `A ${officeLine('tribunal')}, appointed or elected like any other.`,
        demands: { lead: null, words: 'Three people willing to sit, and only when a case is referred.', risk: false },
    },
    {
        mode: 'court',
        title: 'Court',
        tag: 'Civil · adversarial',
        how: 'A judge presides. Someone puts the case, the member answers or is spoken for, statements are taken in turn, and the judgment is written and published.',
        offices: `A ${officeLine('court')}. An Advocate is named for each case.`,
        demands: { lead: 'Real effort.', words: 'Someone must run each hearing to its end. An abandoned trial is worse than no trial.', risk: true },
    },
] satisfies ModeRow[]);

export const MODE_FOOT = Object.freeze({
    office: "A judiciary is a branch and a judge is an office with a term, filled by the org's own rules and on the Overview with the rest. A judge's power comes with the seat and ends with the term.",
    off: 'Open cases finish. Judgments stand. No new case can be raised.',
});

export { SHOW_TRIAL_WORDS } from '../../../government/justice/justiceModel';

export const REMOVAL_SWITCH = Object.freeze({
    label: 'The court hears removal from office',
    hint: 'A case can ask for an office holder to be removed.',
});

/** `gov_justice_setup` in its shape, or null (the slot is Unavailable then, never Off). */
export function landJusticeSetup(raw: unknown): GovJusticeSetup | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Partial<GovJusticeSetup>;
    if (!(JUSTICE_MODES as readonly unknown[]).includes(r.mode)) return null;
    if (typeof r.hearsRemoval !== 'boolean' || typeof r.saved !== 'boolean') return null;
    if (!isGovBlock(r.offices) || !isGovBlock(r.judges) || !isGovBlock(r.openCases)) return null;
    if (r.offices.state === 'ok' && !Array.isArray(r.offices.data)) return null;
    const isCount = (b: { state: string; data?: unknown }) => b.state !== 'ok' || (Number.isSafeInteger(b.data) && (b.data as number) >= 0);
    if (!isCount(r.judges) || !isCount(r.openCases)) return null;
    return r as GovJusticeSetup;
}

const counted = (n: number, one: string, many: string): string => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/**
 * The confirm before a move; to a hearing mode with no judging office, what the server creates and that its seats start
 * empty. Each line is a fact the read gave, or said as not known.
 */
export function moveLines(setup: GovJusticeSetup, to: JusticeMode): string[] {
    if (to === 'off') {
        const open = setup.openCases.state === 'ok' && setup.openCases.data > 0
            ? `${counted(setup.openCases.data, 'case is', 'cases are')} being heard.`
            : null;
        return [MODE_FOOT.off, ...(open ? [open] : [])];
    }
    const office = JUDGING_OFFICE_BY_MODE[to];
    const creates = `This creates a ${office.name} office with ${seatWords(office.seats)}, in a judicial branch. Its seats start empty: a government administrator seats them.`;
    if (setup.offices.state !== 'ok') return [`If no office can judge cases yet, ${creates.charAt(0).toLowerCase()}${creates.slice(1)}`];
    if (setup.offices.data.length === 0) return [creates];
    if (setup.judges.state !== 'ok') return ['A bench is drawn from the members in seats that can judge cases.'];
    return setup.judges.data === 0
        ? ['No one sits in a seat that can judge cases yet. Seat a judge before a case can be heard.']
        : [`A bench is drawn from the ${counted(setup.judges.data, 'member', 'members')} in seats that can judge cases.`];
}

export const modeTitle = (m: JusticeMode): string => MODE_ROWS.find((r) => r.mode === m)?.title ?? m;
