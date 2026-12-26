import React, { createContext, ReactNode, use, useCallback, useId, useState } from 'react';
import ActionButton from './ActionButton';
import Modal from './Modal';
import MonoLabel from './MonoLabel';
import Panel from './Panel';
import StatusChip from './StatusChip';
import Switch from './Switch';
import { cx } from './cx';

/** The two lines either consequence form may add under its headline. */
interface SettingConsequenceBase {
    /** The number a reader would wrongly assume, ruled out: "Not the 412 who can list". */
    not?: string;
    /**
     * A rule that holds whichever way the switch sits and is not a setting: "Stock below your
     * own minimum levels still cannot be listed. That rule is not a setting." It is read as
     * sentences, so it renders as prose at the 12px floor — never as a mono microlabel.
     */
    alsoTrue?: string;
}

/** Part 4 of a setting, counted: the consequence of flipping it, in people. */
export interface SettingConsequenceCounted extends SettingConsequenceBase {
    /** Humans affected by flipping. A count of people — never of roles, channels or rows. */
    count: number;
    /** Who they are, named by what they hold: "everyone holding marketplace:sell_as_org". */
    who: string;
    /**
     * What they gain or lose, as an ability: "the ability to commit org stock". Defaults to
     * "this" — the setting itself — when the name already says it.
     */
    what?: string;
}

/**
 * Part 4 of a setting, in words: for a consequence whose audience CANNOT be counted — strangers,
 * anyone holding an address — named instead of numbered. It renders as the headline sentence
 * "<audience> gains <gains>." (`loses` while the switch is on) in the card AND in the confirm,
 * where the counted form's number would sit. It is not a way past the count: a knowable number
 * is counted, and "nobody" is the counted form's honest zero, not this.
 */
export interface SettingConsequenceWorded extends SettingConsequenceBase {
    /** Who gains or loses, as a group the reader can picture: "Anyone with the address". */
    audience: string;
    /** What they gain (or, flipping off, lose): "this page, exactly as previewed". */
    gains: string;
}

/** Part 4 of a setting: counted in people, or — only when the audience is uncountable — in words. */
export type SettingConsequence = SettingConsequenceCounted | SettingConsequenceWorded;

/** The counted form is the one that carries `count`; the worded form never does. */
const isCounted = (c: SettingConsequence): c is SettingConsequenceCounted => 'count' in c;

/** Part 5 of a setting: a place the setting lands. A control only when it can open. */
export interface SettingLink {
    /** The place as a breadcrumb: "Marketplace › Listings". */
    label: string;
    onOpen?: () => void;
    href?: string;
}

/**
 * How a setting draws. `card` is the six parts as a Panel. `compact` is Admin 1m's row for a page that
 * holds many settings: the same parts and the same confirm, on one row of a list.
 */
export type SettingDensity = 'card' | 'compact';

/**
 * Compact only — what the row's state chip adds to On / Off (1m): `in-use` while it is on and its
 * place holds records ("ON · IN USE"), `never-on` while it is off and its record says it has never
 * been switched on ("OFF · NEVER TURNED ON"). The caller derives it from facts it was given and says
 * nothing it does not know; a note that does not fit the switch's state is not drawn.
 */
export type SettingStateNote = 'in-use' | 'never-on';

/**
 * The root is a `region` named by the question (`aria-label={name}`); both are fixed after the
 * spread, so `role` and `aria-label` are not props — a loosely typed spread cannot rename the
 * region or turn it into an alert.
 */
export interface SettingProps extends Omit<React.HTMLAttributes<HTMLElement>, 'onChange' | 'role' | 'aria-label'> {
    /** Part 1 — the plain name, phrased as the question it answers: "Can members sell things as the org?" */
    name: string;
    /**
     * Part 2 — what the setting does, in a sentence or two. Inline content only (text, spans,
     * links): it renders inside the switch's label row, which is phrasing content.
     */
    explainer: ReactNode;
    /**
     * Part 3 — what it is doing now, with live numbers: "0 of 14 live listings are the org's.
     * 412 members can list as themselves." The state word (`On.` / `Off — the org's choice.`)
     * is prefixed here; do not repeat it. Compact draws it as "Right now: …", the state in the
     * chip; empty (`''`, null) draws no line.
     */
    now: ReactNode;
    /** Part 4 — the consequence of flipping, in people. */
    consequence: SettingConsequence;
    /** Part 5 — where this lands. Compact draws only the ones that open, as "Open {label}". */
    lands: SettingLink[];
    checked: boolean;
    /**
     * Called once, with the value the viewer CONFIRMED — never on the switch's own click.
     * Awaited when it returns a promise: the switch is held disabled until it settles. A
     * rejection is the caller's to report (its own toast); here it only ends the pending state
     * and closes the confirm, and the switch stays where `checked` says.
     */
    onChange: (next: boolean) => void | Promise<void>;
    /**
     * The viewer may not change this setting. The switch is rendered OUT and part 3 still shows
     * the state: a setting you may not change shows what it is doing but offers no control. NOT
     * for an in-flight state — the pending flip is handled here.
     */
    disabled?: boolean;
    /** `card` (the default) or `compact` (Admin 1m's row) — see SettingDensity. */
    density?: SettingDensity;
    /** Compact only: the state chip's qualifier — see SettingStateNote. */
    stateNote?: SettingStateNote;
    /**
     * One more line in the confirm, under the people: what else this flip moves, such as a parent's features
     * going with it. Said for the flip the switch would make now; none draws nothing.
     */
    confirmNote?: string;
    /**
     * Compact only: marks drawn after the state chip on the title line. Inert, like the chip: it sits inside the
     * switch's label.
     */
    aside?: ReactNode;
    /** Compact only: the row heads a family, so its title is drawn one step up. */
    head?: boolean;
    /**
     * Compact only: the row as one line of an index: the switch, the name, the state chip and this one line, in place of
     * parts 2 to 5 and the nested settings, which the setting's own page draws. The consequence is still read out with
     * the switch and said again in the confirm, which is unchanged. Additive: a Setting without it draws as before.
     */
    summary?: ReactNode;
    /**
     * Settings that belong to this one — a module's own switches and fields — drawn under it.
     * Compact nests them under the row's text, one rule in; a compact Setting among them draws
     * as a nested row. Card draws them at the foot of its body. None: nothing is drawn.
     */
    children?: ReactNode;
    className?: string;
}

// Grouped digits, and the words form when a person must act.
const grouped = (n: number): string => n.toLocaleString('en-GB');
const people = (n: number): string => `${grouped(n)} ${n === 1 ? 'person' : 'people'}`;

// The honest zero: nobody is affected, said in words rather than as "0 people".
const NOBODY = 'No one gains or loses anything by this.';

const EYEBROW = 'mb-1.5';
const PROSE = 'text-[13px] leading-[1.5] text-ink-2';

/**
 * Compact (1m): the state chip's words. Registered in lib/statusVocabulary.ts — On under ok, Off
 * under neutral (an off switch is the org's choice, a settled fact) — so the hue is the list's.
 */
const SETTING_STATE_WORDS = Object.freeze({ on: 'On', onInUse: 'On · in use', off: 'Off', offNeverOn: 'Off · never turned on' });
const stateChipWord = (checked: boolean, note: SettingStateNote | undefined): string => (checked
    ? (note === 'in-use' ? SETTING_STATE_WORDS.onInUse : SETTING_STATE_WORDS.on)
    : (note === 'never-on' ? SETTING_STATE_WORDS.offNeverOn : SETTING_STATE_WORDS.off));

/** True inside a compact Setting's nested block: a compact Setting there draws as a nested row. */
const SettingNestContext = createContext(false);

/**
 * Draws compact Settings as nested rows (no row padding of their own), for a layout that hangs them under a rule of its
 * own: SettingFamily's features use the one nesting pattern a compact Setting's children use.
 */
export function SettingNest({ children }: { children: ReactNode }) {
    return <SettingNestContext value>{children}</SettingNestContext>;
}

/**
 * One setting — six parts, all mandatory, one owner. A module that draws its own settings row
 * is a defect.
 *
 *   1 PLAIN NAME the question, as the switch's own label 2 explainer what it does, under the name
 *   3 WHAT IT IS DOING NOW the state word + live numbers 4 CONSEQUENCE, IN PEOPLE the count of
 *   humans who gain or lose by flipping it, and who they are 5 WHERE THIS LANDS the places, as
 *   links when they can open 6 —: there is NO save bar. The switch takes effect on change, after
 *   a consequence confirm; a multi-field card saves per card.
 *
 * The flip: toggling the switch does not call `onChange`. It opens the kit Modal (warn, confirm
 * size) whose body is the consequence in people again, and whose primary reads
 * "Turn on for 6 people". Confirm → `await onChange(next)` with the switch held disabled, then
 * close. Cancel or Esc → nothing changes. The confirm is shown even when nobody is affected —
 * the settled call says a consequence confirm before it flips, without exception — and then
 * says so: "No one gains or loses anything by this."
 *
 * Part 4 has a second, words-only form for the switch whose audience cannot be counted —
 * publishing a page to anyone holding its address. Its headline, "<audience> gains <gains>."
 * (`loses` while on), takes the number's place in the card, in the switch's own consequence line
 * AND in the confirm, so a switch that hands strangers a page never tells the admin nobody is
 * affected. Its primary reads "Turn on" / "Turn off": there is no count to name.
 *
 * Three rules keep the confirm honest:
 * - It is persistent: a stray backdrop click never closes it (a double-click on the switch
 *   would otherwise open it and close it again at once). Esc and the X still cancel.
 * - A question `checked` has already answered is dropped. If `checked` changes under an open
 *   confirm — the caller applied it, or another admin's realtime `settings_update` landed
 *   first — the dialog would contradict the switch and confirm a no-op, so it goes, and
 *   `onChange` is never called with the stale value. So does a question the viewer may no
 *   longer ask: `disabled` arriving under an open confirm (the permission withdrawn by another
 *   admin) closes it, and `onChange` is never called.
 * - While `onChange` is out, Esc and the X close the DIALOG without recalling the change (it
 *   cannot be recalled): the switch stays held until the promise settles and then shows what
 *   `checked` says. A hung save must never leave an uncloseable dialog.
 *
 * Never "upgrade to unlock": a switch that is off is the org's choice, and part 3 says
 * exactly that — `Off — the org's choice.` No copy here, in any state, offers a purchase.
 *
 * `disabled` means the viewer may not change it: the switch is rendered out and the state
 * still shows. The pending state while `onChange` is out is the Switch's own `disabled`, which
 * is for exactly that — a state the viewer can only wait through.
 *
 * COMPACT is the same six parts and the same confirm on one row of a list, for a page of many
 * settings (the console's Modules).
 *
 *   [switch]  Name  [ON · IN USE]            the name is the switch's label; the chip is the state
 *             What it does.                  part 2, inside the label (a tap on it flips the switch)
 *             Right now: 3 live.  Open Ops   part 3 with part 5's doors — only places that open
 *           ▍ 61 people would lose Ops — …   part 4: in the warn hue behind a rule when the flip takes
 *                                            something from somebody, quiet when it gives, reaches nobody,
 *                                            or is not this viewer's to make (`disabled`)
 *             ┃ nested settings             `children`, one rule in (a module's sub-switches, its fields)
 *
 * The rows stack in whatever the page frames them in (a Panel, dividers between); a compact Setting
 * among another's `children` drops its row padding and nests. The chip says only On or Off (and
 * `stateNote`), so the list it sits in says once, in its explainer, that an off switch is the
 * org's choice. The row has no "Where this lands" place without a door: its name already says
 * where it is.
 */
export default function Setting({
    name,
    explainer,
    now,
    consequence,
    lands,
    checked,
    onChange,
    disabled = false,
    density = 'card',
    stateNote,
    confirmNote,
    aside,
    head = false,
    summary,
    children,
    className = '',
    ...rest
}: SettingProps) {
    // The value the viewer asked for, held until they confirm or cancel; null = no question open.
    const [ask, setAsk] = useState<boolean | null>(null);
    // True while `onChange` is out. The switch and the confirm's buttons are held for the
    // duration — whether or not the confirm is still on screen.
    const [busy, setBusy] = useState(false);
    const nested = use(SettingNestContext);

    // A question is open only while it still asks for a change. Once `checked` catches up with `ask` there is
    // nothing left to ask: the dialog would read "Turn on" over a switch already on, and confirming it would call
    // `onChange` with a no-op. So the question is DROPPED, not hidden — a stale `ask` left behind would resurface
    // the dialog unbidden the moment `checked` flipped back. This is React's "adjust state on a prop change" form: a
    // conditional set during render (never in an effect), which re-renders before commit, so the contradiction is
    // not painted for even one frame. It cannot loop: the next pass sees `ask === null`. A question the viewer may
    // no longer ask goes the same way: another admin withdrew the permission the write sits on while the confirm was
    // open, so the switch is rendered out (`disabled`) — a live "Turn off" must not outlive it. A write already out
    // is not recalled: `busy` holds the region until it settles.
    if (ask !== null && (ask === checked || disabled)) setAsk(null);

    const { not, alsoTrue } = consequence;
    const counted = isCounted(consequence) ? consequence : null;
    // Flipping it OFF takes the ability away from the people who hold it; flipping it ON gives it.
    const verb = checked ? 'lose' : 'gain';
    const stateWord = checked ? 'On.' : 'Off. The org’s choice.';
    // The words-only headline: ONE sentence, the same in the card, in the switch's own line and
    // in the confirm — "Anyone with the address gains this page, exactly as previewed." It
    // follows the switch like the counted verb does: flipping off, the audience loses it.
    const wordedLine = isCounted(consequence)
        ? null
        : `${consequence.audience} ${checked ? 'loses' : 'gains'} ${consequence.gains}.`;

    // Closes the question. Mid-flight this closes the DIALOG only: the change is already on its
    // way and cannot be recalled, so `busy` — and with it the held switch — outlives the dialog
    // until `onChange` settles. Refusing to close here would leave a hung save uncloseable.
    const cancel = useCallback(() => setAsk(null), []);

    const confirm = useCallback(async () => {
        // No question, one `checked` has already answered (dropped above; guarded here too so
        // a stale closure can never confirm a no-op), one the viewer may no longer ask, or one already in flight.
        if (ask === null || ask === checked || disabled || busy) return;
        setBusy(true);
        try {
            await onChange(ask);
        } catch {
            // The caller reports its own failure; the switch stays where `checked` says.
        } finally {
            setBusy(false);
            setAsk(null);
        }
    }, [ask, checked, disabled, busy, onChange]);

    // "Turn on for 6 people" names the count; the honest zero and the worded form have none to name.
    const confirmLabel = counted !== null && counted.count > 0
        ? `Turn ${ask ? 'on' : 'off'} for ${people(counted.count)}`
        : `Turn ${ask ? 'on' : 'off'}`;

    // The one-line consequence: the switch's own line, read out as its description.
    const oneLine = wordedLine ?? (
        counted === null || counted.count === 0
            ? NOBODY
            : `${people(counted.count)} would ${verb} ${counted.what ?? 'this'}.`
    );

    /**
     * The headline of part 4, as the card draws it (`would gain`) and as the confirm does
     * (`gain`). The counted form's markup is unchanged: the number in its own tabular span,
     * then the sentence; the honest zero as words; the worded form as its one sentence. The
     * compact row's number takes its line's hue rather than the ink.
     */
    const headline = (where: 'card' | 'confirm' | 'compact'): ReactNode => {
        if (wordedLine !== null) return wordedLine;
        if (counted === null || counted.count === 0) return NOBODY;
        const { count, who, what = 'this' } = counted;
        const would = where === 'confirm' ? '' : 'would ';
        // The compact row (and its confirm) says the people only: the console page's footnote already names the
        // permission, and a raw key read as prose is noise. The card names who they are, after a comma.
        const whom = density === 'compact' ? '' : `, ${who}`;
        return (
            <>
                <span className={where === 'compact' ? 'font-semibold tabular-nums' : 'text-ink font-semibold tabular-nums'}>{grouped(count)}</span>
                {` ${count === 1 ? 'person' : 'people'} ${would}${verb} ${what}${whom}.`}
            </>
        );
    };

    // Rendered only while a question is open — and after the reset above, an open question is one
    // `checked` has not yet answered (ask !== null implies ask !== checked).
    const confirmDialog = ask !== null && (
        <Modal
            open
            onClose={cancel}
            tone="warn"
            size="confirm"
            eyebrow="Takes effect now"
            title={`Turn ${ask ? 'on' : 'off'}: ${name}`}
            // Always persistent, not only while busy: a consequence confirm must not
            // dismiss on a stray backdrop click — a double-click on the switch lands its
            // second press on the backdrop. Esc and the X still reach `cancel`.
            persistent
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={cancel} disabled={busy}>
                        {`Keep it ${checked ? 'on' : 'off'}`}
                    </ActionButton>
                    <ActionButton variant="primary" onClick={() => { void confirm(); }} loading={busy}>
                        {confirmLabel}
                    </ActionButton>
                </>
            )}
        >
            <p>{headline('confirm')}</p>
            {not ? <p className="mt-1 text-mute">{not}</p> : null}
            {confirmNote ? <p className="mt-1 text-mute" data-setting-confirm-note="">{confirmNote}</p> : null}
        </Modal>
    );

    if (density === 'compact') {
        return (
            <CompactSetting
                rest={rest}
                className={className}
                nested={nested}
                name={name}
                explainer={explainer}
                now={now}
                lands={lands}
                checked={checked}
                disabled={disabled}
                busy={busy}
                chip={<><StatusChip word={stateChipWord(checked, stateNote)} size="sm" />{aside}</>}
                head={head}
                summary={summary}
                headline={headline('compact')}
                // The line warns when the flip — the viewer's to make — takes something from somebody; giving, reaching
                // nobody, or a switch this viewer may not flip (it is said, not offered) is quiet.
                warns={!disabled && checked && (counted === null || counted.count > 0)}
                not={not}
                alsoTrue={alsoTrue}
                onAsk={setAsk}
                confirmDialog={confirmDialog}
            >
                {children}
            </CompactSetting>
        );
    }

    const header = disabled ? (
        // The same two lines the Switch's text column carries, so the card reads identically
        // whether or not this viewer may flip it. No control: nothing here can be activated.
        <div className="min-h-11 flex flex-col justify-center gap-[3px]">
            <span className="text-[13px] leading-[1.2] text-ink">{name}</span>
            <span className="text-[12px] leading-[1.4] text-mute">{explainer}</span>
        </div>
    ) : (
        <Switch
            label={name}
            hint={explainer}
            consequence={oneLine}
            checked={checked}
            onChange={setAsk}
            disabled={busy}
        />
    );

    return (
        // role, aria-label and aria-busy sit AFTER the spread: the region's role and name are
        // fixed (the doc on SettingProps), and its busy state is this component's to report.
        <Panel as="section" header={header} className={className} {...rest} role="region" aria-label={name} aria-busy={busy || undefined}>
            <div className="flex flex-col gap-[18px]">
                <div>
                    <MonoLabel as="div" size="xs" tone="faint" className={EYEBROW}>What it is doing now</MonoLabel>
                    <p className={PROSE}>
                        <span className="font-semibold text-ink">{stateWord}</span>
                        {' '}
                        {now}
                    </p>
                </div>

                <div>
                    <MonoLabel as="div" size="xs" tone="faint" className={EYEBROW}>Consequence, in people</MonoLabel>
                    <p className={PROSE}>{headline('card')}</p>
                    {not ? <p className="text-[12px] leading-[1.5] text-mute">{not}</p> : null}
                    {/* Two sentences, read as prose: 12px is the floor for anything read as a sentence. */}
                    {alsoTrue ? <p className="mt-1.5 text-[12px] leading-[1.5] text-mute">{alsoTrue}</p> : null}
                </div>

                {lands.length > 0 && (
                    <div>
                        <MonoLabel as="div" size="xs" tone="faint" className={EYEBROW}>Where this lands</MonoLabel>
                        <ul className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                            {lands.map((land) => (
                                <li key={land.label}>
                                    {land.href !== undefined ? (
                                        <ActionButton variant="link" size="sm" href={land.href} onClick={land.onOpen}>{land.label}</ActionButton>
                                    ) : land.onOpen ? (
                                        <ActionButton variant="link" size="sm" onClick={land.onOpen}>{land.label}</ActionButton>
                                    ) : (
                                        // A place with no way to open it is named, not offered.
                                        <span className="text-[12px] text-ink-2">{land.label}</span>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {children != null && children !== false && <div className="border-t border-line-2 pt-[18px] flex flex-col gap-3">{children}</div>}
            </div>

            {confirmDialog}
        </Panel>
    );
}

/** Nothing to say: a `now` the caller left empty draws no "Right now" line. */
const isEmpty = (node: ReactNode): boolean => node === null || node === undefined || node === false || node === '';

/**
 * The compact row (Admin 1m). Its own component so the ids it needs never touch the card's: the card
 * draws exactly as it did before compact existed. Everything it says comes from Setting.
 */
function CompactSetting({
    rest, className, nested, name, explainer, now, lands, checked, disabled, busy, chip, head, summary, headline, warns, not, alsoTrue, onAsk, confirmDialog, children,
}: {
    rest: Omit<React.HTMLAttributes<HTMLElement>, 'onChange' | 'role' | 'aria-label'>;
    className: string;
    nested: boolean;
    name: string;
    explainer: ReactNode;
    now: ReactNode;
    lands: SettingLink[];
    checked: boolean;
    disabled: boolean;
    busy: boolean;
    chip: ReactNode;
    head: boolean;
    summary?: ReactNode;
    headline: ReactNode;
    warns: boolean;
    not?: string;
    alsoTrue?: string;
    onAsk: (next: boolean) => void;
    confirmDialog: ReactNode;
    children?: ReactNode;
}) {
    const consequenceId = useId();
    // The doors: a place that opens. One that cannot is not drawn — the row's name already says where it is,
    // and a place-name with no door reads as a link that broke (a control only when it can open).
    const doors = lands.filter((land) => land.href !== undefined || land.onOpen !== undefined);
    const hasNow = !isEmpty(now);
    const hasNested = !isEmpty(children);
    // The warn hue is kept for the moment it matters: while the viewer points at or focuses THIS row's switch (a
    // nested row's switch is its own). At rest a taking flip is marked by its rule alone, so amber is not wallpaper.
    const [hot, setHot] = useState(false);
    const heat = { onPointerEnter: () => setHot(true), onPointerLeave: () => setHot(false), onFocus: () => setHot(true), onBlur: () => setHot(false) };

    if (summary !== undefined) {
        // The index line: the name, the chip and one line; the consequence stays the switch's description (read out, not drawn).
        const line = isEmpty(summary) ? undefined : summary;
        return (
            <section {...rest} className={cx(nested ? '' : 'px-[18px] py-3', className)} data-setting-density="compact" data-setting-summary="" role="region" aria-label={name} aria-busy={busy || undefined}>
                {disabled ? (
                    <div className="flex items-start gap-3">
                        <span aria-hidden="true" className="w-10 flex-none" />
                        <div className="min-w-0 flex-1 flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                <span className={cx(head ? 'text-[15px] leading-[1.25]' : 'text-[13.5px] leading-[1.3]', 'font-semibold text-ink')}>{name}</span>
                                {chip}
                            </div>
                            {line !== undefined && <span className="text-[12px] leading-[1.5] text-mute">{line}</span>}
                        </div>
                    </div>
                ) : (
                    <Switch layout="title" titleSize={head ? 'head' : 'row'} label={name} aside={chip} hint={line} checked={checked} onChange={onAsk} disabled={busy} describedBy={consequenceId} />
                )}
                <p id={consequenceId} className="sr-only">
                    {headline}
                    {not ? ` ${not}` : null}
                </p>
                {confirmDialog}
            </section>
        );
    }

    return (
        // As the card: role, name and busy state after the spread, so a loosely typed spread cannot rename the region.
        <section
            {...rest}
            className={cx(nested ? '' : 'px-[18px] py-[14px]', className)}
            data-setting-density="compact"
            role="region"
            aria-label={name}
            aria-busy={busy || undefined}
        >
            {disabled ? (
                // The viewer may not change it: no switch, the track's column kept so the names stay in one line.
                <div className="flex items-start gap-3">
                    <span aria-hidden="true" className="w-10 flex-none" />
                    <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <span className={cx(head ? 'text-[15px] leading-[1.25]' : 'text-[13.5px] leading-[1.3]', 'font-semibold text-ink')}>{name}</span>
                            {chip}
                        </div>
                        <span className="text-[12px] leading-[1.5] text-mute">{explainer}</span>
                    </div>
                </div>
            ) : (
                <div {...heat}>
                    <Switch layout="title" titleSize={head ? 'head' : 'row'} label={name} aside={chip} hint={explainer} checked={checked} onChange={onAsk} disabled={busy} describedBy={consequenceId} />
                </div>
            )}
            {/* 1m's pitch: 6px between lines, each at the 12px prose floor and 1m's line height. */}
            <div className="mt-1.5 pl-[52px] flex flex-col gap-1.5">
                {(hasNow || doors.length > 0) && (
                    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] leading-[1.4] text-faint" data-setting-now="">
                        {hasNow && (
                            <span>
                                {'Right now: '}
                                <span className="font-semibold text-ink-2">{now}</span>
                            </span>
                        )}
                        {doors.map((land) => (land.href !== undefined ? (
                            <ActionButton key={land.label} variant="link" size="sm" className="max-md:min-h-11" href={land.href} onClick={land.onOpen}>{`Open ${land.label}`}</ActionButton>
                        ) : (
                            <ActionButton key={land.label} variant="link" size="sm" className="max-md:min-h-11" onClick={land.onOpen}>{`Open ${land.label}`}</ActionButton>
                        )))}
                    </p>
                )}
                <p
                    id={consequenceId}
                    data-setting-consequence={warns ? 'warn' : 'quiet'}
                    data-hot={warns && hot ? 'true' : undefined}
                    className={warns
                        ? cx('border-l-2 pl-2.5 text-[12px] leading-[1.4] transition-colors duration-150', hot ? 'border-warn/60 text-warn-soft' : 'border-line-strong text-mute')
                        : 'text-[12px] leading-[1.4] text-faint transition-colors duration-150'}
                >
                    {headline}
                    {not ? ` ${not}` : null}
                    {alsoTrue ? ` ${alsoTrue}` : null}
                </p>
            </div>
            {hasNested && (
                <SettingNestContext value>
                    {/* One rule in, under the row's text. Each nested thing is padded here, so a nested compact Setting
                        brings no padding of its own; they enter with the row's switch (folded under reduced motion). */}
                    <div className="mt-3 ml-0 pl-3 sm:ml-[52px] sm:pl-4 border-l-2 border-line-2 flex flex-col divide-y divide-line-2 [&>*]:py-3 [&>*:first-child]:pt-1 [&>*:last-child]:pb-1 transition-[opacity,translate] duration-200 starting:opacity-0 starting:-translate-y-1">
                        {children}
                    </div>
                </SettingNestContext>
            )}
            {confirmDialog}
        </section>
    );
}
