import React, { ReactNode, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MemberProfilePatch, OwnMemberProfile } from '../../../../types';
import {
    CRAFT_MAX,
    INTRO_MAX,
    WEEK_NOTE_MAX,
    callsignProblem,
    decodeWeek,
    encodeWeek,
    utcOffsetLabel,
} from '../../../../lib/memberProfile';
import { profileRefusal, useProfileActions } from '../../../../hooks/useProfileActions';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Field, { TextInput } from '../../../shared/ui/surface/Field';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import RankInsignia from '../../../shared/ui/surface/RankInsignia';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import Switch from '../../../shared/ui/surface/Switch';
import { useFieldSave, type FieldSaveState } from '../../../shared/ui/surface/useFieldSave';
import { cx } from '../../../shared/ui/surface/cx';
import SelfProfilePrompts from './SelfProfilePrompts';
import WeekStrip from './WeekStrip';
import { ownAfterPatch, parseLanguages, sevenDays, type ProfilePerson, type ProfilePromptKey } from './profileModel';

/**
 * The member's side of their profile.
 *
 * Two halves, drawn differently so nobody has to be told which is which: SET BY THE ORG (rank,
 * unit, position, RSI handle — read-only, each with the word for who sets it; the handle's Change
 * goes to Settings) beside SET BY YOU (a card per field). Each field saves itself: a line on a
 * pause, Enter or leaving it, a switch or a day as it is picked, each sending only its own key,
 * with no Save and no toast. Over-length is refused in words here and by the server, never cut
 * short. Every field starts empty and hidden.
 */

type SwitchKey = 'introShown' | 'weekShown' | 'tzShown' | 'languagesShown' | 'craftShown';

export interface ProfileEditorProps {
    /** The member's own profile (the record's `profile` key for self), as last saved. */
    own: OwnMemberProfile;
    /** The issued half; null when it could not be resolved (the SET BY THE ORG block is then not drawn). */
    person: ProfilePerson | null;
    /** The member's app timezone (their own, from their session) — for the offset preview only. */
    timezone: string | null;
    now: Date;
    /** A save the server accepted, with the profile as it now stands. */
    onSaved: (next: OwnMemberProfile) => void;
    /** Opens the Settings tab (the RSI handle and the app timezone live there). */
    onOpenSettings?: () => void;
}

/** Characters as the database counts them (code points), so the editor refuses what 012 would. */
const charCount = (s: string): number => Array.from(s).length;

const CARD = 'flex flex-col gap-3 rounded-[13px] border border-line bg-panel px-4 py-4 min-w-0';
const TITLE = 'block font-mono font-medium text-[10.5px] tracking-[0.14em] uppercase text-faint';

function IssuedRow({ label, value, owner }: { label: string; value: ReactNode; owner: ReactNode }) {
    return (
        <div className="grid grid-cols-[84px_minmax(0,1fr)_auto] items-center gap-3 px-[13px] py-[11px] border-b border-line-2 last:border-b-0 min-h-11">
            <MonoLabel as="dt" size="sm" tone="faint">{label}</MonoLabel>
            <dd className="min-w-0 text-[12.5px] leading-[1.35] text-ink-2 break-words">{value}</dd>
            <dd className="shrink-0 text-right">{owner}</dd>
        </div>
    );
}

const ownerWord = (w: string) => <MonoLabel size="xs" tone="dim">{w}</MonoLabel>;

const lostSave = (s: FieldSaveState): boolean => s.status === 'failed' || s.status === 'stale';

/** The over-length refusal in words (the typed value is kept, never cut short). */
const tooLong = (max: number) => (text: string): string | null => {
    const n = charCount(text.trim());
    return n > max ? `${n} of ${max} characters.` : null;
};

const trimmedIs = (stored: string) => (text: string): boolean => text.trim() === stored;
const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

interface SelfTextFieldProps {
    label: string;
    hint?: string;
    /** The stored value as the box shows it. */
    stored: string;
    /** The refusal in words for what is typed, before any request; null when it may go. */
    problem: (text: string) => string | null;
    /** True when what is typed says what is stored: nothing to send. */
    same: (text: string) => boolean;
    /** One write of this field's own key. */
    send: (text: string) => Promise<unknown>;
    inputRef?: React.Ref<HTMLInputElement>;
    placeholder?: string;
    mono?: boolean;
    /** Remove beside the field: empties it and sends that now. */
    removable?: boolean;
}

/**
 * One line of the member's own profile that saves as it is typed: a pause of 800 ms, Enter or leaving it sends this
 * field's own key, and the line under it says where the save stands. A value refused in words here is never sent; a
 * refusal from the server keeps what was typed and offers Try again. A new read replaces what is typed only where the box
 * still holds the words last sent and saved, and they read differently now: words typed after a send (waiting, or refused
 * here) and words never sent stay put, and so do the spaces typed. While the box holds words refused here the line offers
 * no Try again: it would send older words than the ones on screen.
 */
function SelfTextField({ label, hint, stored, problem, same, send, inputRef, placeholder, mono = false, removable = false }: SelfTextFieldProps) {
    const [sent, setSent] = useState<string | null>(null);
    const save = useFieldSave<string>((text: string) => {
        setSent(text);
        return send(text);
    });
    const [draft, setDraft] = useState<string | null>(null);
    const [seen, setSeen] = useState(stored);
    if (seen !== stored) {
        setSeen(stored);
        if (!save.held && draft !== null && draft === sent && !same(draft)) setDraft(null);
    }
    const text = draft ?? stored;
    const refusal = draft !== null ? problem(draft) : null;
    const type = (next: string) => {
        setDraft(next);
        if (problem(next) !== null || (!save.held && same(next))) save.drop();
        else save.change(next);
    };
    const remove = () => {
        setDraft('');
        save.commit('');
    };
    const line = <SaveLine state={save.state} onRetry={refusal === null ? save.retry : undefined} />;
    return (
        <div className="flex flex-col gap-2 min-w-0">
            <Field label={label} hint={hint} error={refusal ?? undefined}>
                <TextInput
                    ref={inputRef}
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    spellCheck={mono ? false : undefined}
                    placeholder={placeholder}
                    value={text}
                    onChange={(e) => type(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save.flush(); } }}
                    onBlur={save.flush}
                    className={mono ? 'font-mono' : undefined}
                />
            </Field>
            {removable && stored !== '' ? (
                <div className="flex items-center justify-between gap-2 flex-wrap">
                    {line}
                    <ActionButton variant="ghost" size="sm" onClick={remove}>Remove</ActionButton>
                </div>
            ) : line}
        </div>
    );
}

/**
 * A choice that saves as it is chosen: the control shows the pick at once and keeps it while the write is out; a
 * refusal puts the stored value back and says why beside it, with Try again. No success toast and no saved line: the
 * control is the answer.
 */
function useChoiceSave<T>(stored: T, send: (value: T) => Promise<unknown>) {
    const save = useFieldSave<T>(send);
    const [picked, setPicked] = useState<{ value: T } | null>(null);
    const refused = lostSave(save.state);
    const shown = save.held && !refused && picked !== null ? picked.value : stored;
    const pick = (value: T) => {
        setPicked({ value });
        save.commit(value);
    };
    const line = refused ? <SaveLine state={save.state} onRetry={save.retry} /> : null;
    return { shown, pick, line };
}

export default function ProfileEditor({ own, person, timezone, now, onSaved, onOpenSettings }: ProfileEditorProps) {
    const { updateProfile } = useProfileActions();
    const baseId = useId();
    const weekId = `${baseId}-week`;
    const weekHintId = `${baseId}-week-hint`;
    const orgTitleId = `${baseId}-org`;
    const youTitleId = `${baseId}-you`;
    const tzTitleId = `${baseId}-tz`;

    const callsignRef = useRef<HTMLInputElement>(null);
    const introRef = useRef<HTMLInputElement>(null);
    // Each save builds on what the one before it left (the tab may not have drawn it yet), and reports to the tab as it is
    // drawn when the write lands, never as it was when the field queued: a record read landing between two chained writes
    // moves the tab's base, and the later write's answer must be held over that new base.
    const ownRef = useRef(own);
    const onSavedRef = useRef(onSaved);
    useLayoutEffect(() => {
        ownRef.current = own;
        onSavedRef.current = onSaved;
    });
    // One profile write at a time across every field: a member's first save creates their row, and two first saves out
    // together would both try to create it (the second refused). A field's write waits behind another field's; a refusal
    // never holds the next one up.
    const writesRef = useRef<Promise<unknown>>(Promise.resolve());

    /**
     * One write of one field: the patch carries that field's own key and nothing else (a PATCH: an unsent key is never
     * written, so one field can never overwrite another's). The saved profile goes to the tab; a refusal is thrown in the
     * server's words without the transport's "(ref: …)", for the field's own line.
     */
    const sendPatch = useCallback((patch: MemberProfilePatch): Promise<void> => {
        const write = async (): Promise<void> => {
            let returned: OwnMemberProfile | null;
            try {
                returned = await updateProfile(patch);
            } catch (e) {
                const { message } = profileRefusal(e);
                throw new Error(message === 'Try again.' ? '' : message, { cause: e });
            }
            const next = returned ?? ownAfterPatch(ownRef.current, patch, timezone, now);
            ownRef.current = next;
            onSavedRef.current(next);
        };
        const run = writesRef.current.then(write);
        writesRef.current = run.catch(() => undefined);
        return run;
    }, [updateProfile, timezone, now]);

    const switchSend = (key: SwitchKey) => (value: boolean) => {
        const patch: MemberProfilePatch = {};
        patch[key] = value;
        return sendPatch(patch);
    };
    const introShown = useChoiceSave(own.introShown, switchSend('introShown'));
    const weekShown = useChoiceSave(own.weekShown, switchSend('weekShown'));
    const tzShown = useChoiceSave(own.tzShown, switchSend('tzShown'));
    const languagesShown = useChoiceSave(own.languagesShown, switchSend('languagesShown'));
    const craftShown = useChoiceSave(own.craftShown, switchSend('craftShown'));

    // ── Callsign (no hide switch: it is shown with the name) ─────────────────────────────────
    const storedCallsign = own.callsign ?? '';
    const callsignProblemOf = (text: string): string | null => {
        const t = text.trim();
        return t !== '' && t !== storedCallsign ? callsignProblem(t) : null;
    };

    // ── Usual week: the seven days are a choice, the note a line ───────────────────
    const weekDays = useChoiceSave<number | null>(own.raw.weekDays ?? null, (encoded) => sendPatch({ weekDays: encoded }));

    // ── Languages: typed with commas, stored as the list ────────────────────────────
    const storedLanguages = own.raw.languages;
    const languagesSame = (text: string): boolean => JSON.stringify(parseLanguages(text).list) === JSON.stringify(storedLanguages);
    const sendLanguages = (text: string) => {
        const list = parseLanguages(text).list;
        return sendPatch({ languages: list.length > 0 ? list : null });
    };

    // ── Timezone offset (derived on the server from the app timezone; the zone never ships) ──
    const offsetNow = own.utcOffset ?? utcOffsetLabel(timezone, now);

    const onPick = (key: ProfilePromptKey) => {
        const target = key === 'callsign'
            ? callsignRef.current
            : key === 'intro'
                ? introRef.current
                : document.getElementById(`${weekId}-d0`);
        target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        target?.focus();
    };

    const switchRow = (choice: { shown: boolean; pick: (v: boolean) => void; line: ReactNode }) => (
        <div className="flex flex-col gap-1">
            <Switch label="Show on my profile" checked={choice.shown} onChange={choice.pick} />
            {choice.line}
        </div>
    );

    // Laid out by the editor's OWN width, never the viewport's (the sidebar, a rail or an HR mount
    // narrow it by a different amount at every screen). The two halves sit side by side only once
    // SET BY YOU keeps a full-width column beside the org's 320 px; SET BY YOU splits its cards in
    // two only when each card still holds its switch row and seven day buttons.
    return (
        <div className="@container/editor flex flex-col gap-[14px] min-w-0" data-testid="profile-editor">
            <SelfProfilePrompts own={own} onPick={onPick} />

            <div className="grid gap-[14px] items-start @3xl/editor:grid-cols-[minmax(0,320px)_minmax(0,1fr)] min-w-0">
                {person && (
                    <section aria-labelledby={orgTitleId} className="flex flex-col gap-2.5 min-w-0">
                        <MonoLabel as="h3" id={orgTitleId} size="xs" tone="accent" weight="bold">Set by the org</MonoLabel>
                        <dl className="rounded-[13px] border border-line bg-panel overflow-hidden">
                            <IssuedRow
                                label="Rank"
                                value={person.chip.rank ? (
                                    <span className="flex min-w-0 items-center gap-2">
                                        <RankInsignia src={person.chip.rank.iconUrl} size="sm" align="start" />
                                        <span className="min-w-0">{person.chip.rank.name}</span>
                                    </span>
                                ) : '·'}
                                owner={ownerWord('People Ops')}
                            />
                            <IssuedRow label="Unit" value={person.chip.unit?.name ?? '·'} owner={ownerWord('Org Chart')} />
                            <IssuedRow label="Position" value={person.positions.length > 0 ? person.positions.join(' · ') : '·'} owner={ownerWord('People Ops')} />
                            <IssuedRow
                                label="RSI handle"
                                value={person.rsiHandle ? <span className="font-mono">@{person.rsiHandle}</span> : '·'}
                                owner={onOpenSettings
                                    ? <ActionButton variant="link" onClick={onOpenSettings} aria-label="Change RSI handle">Change</ActionButton>
                                    : ownerWord('Settings')}
                            />
                        </dl>
                    </section>
                )}

                <section aria-labelledby={youTitleId} className={cx('@container/you flex flex-col gap-2.5 min-w-0', !person && '@3xl/editor:col-span-2')}>
                    <MonoLabel as="h3" id={youTitleId} size="xs" tone="accent" weight="bold">Set by you</MonoLabel>
                    <div className="grid gap-[14px] @xl/you:grid-cols-2 min-w-0">
                        {/* Callsign */}
                        <div className={CARD} data-testid="profile-card-callsign">
                            <SelfTextField
                                label="Callsign"
                                hint="2 to 24 letters or numbers. Shown with your name."
                                stored={storedCallsign}
                                problem={callsignProblemOf}
                                same={trimmedIs(storedCallsign)}
                                send={(text) => sendPatch({ callsign: orNull(text) })}
                                inputRef={callsignRef}
                                mono
                                removable
                            />
                        </div>

                        {/* About you */}
                        <div className={CARD} data-testid="profile-card-intro">
                            <SelfTextField
                                label="About you"
                                hint="One line. 160 characters."
                                stored={own.raw.intro ?? ''}
                                problem={tooLong(INTRO_MAX)}
                                same={trimmedIs(own.raw.intro ?? '')}
                                send={(text) => sendPatch({ intro: orNull(text) })}
                                inputRef={introRef}
                            />
                            {switchRow(introShown)}
                        </div>

                        {/* Usual week */}
                        <div className={CARD} data-testid="profile-card-week">
                            <div className="flex flex-col gap-1.5">
                                <span className={TITLE} aria-hidden="true">Usual week</span>
                                <WeekStrip
                                    id={weekId}
                                    days={decodeWeek(weekDays.shown)}
                                    onChange={(next) => weekDays.pick(encodeWeek(sevenDays(next)))}
                                    describedBy={weekHintId}
                                />
                                <div id={weekHintId} className="text-[12px] text-mute">Tap a day once for usually, twice for sometimes.</div>
                                {weekDays.line}
                            </div>
                            <SelfTextField
                                label="Note"
                                stored={own.raw.weekNote ?? ''}
                                problem={tooLong(WEEK_NOTE_MAX)}
                                same={trimmedIs(own.raw.weekNote ?? '')}
                                send={(text) => sendPatch({ weekNote: orNull(text) })}
                                placeholder="Evenings, most weekends"
                            />
                            {switchRow(weekShown)}
                        </div>

                        {/* Languages */}
                        <div className={CARD} data-testid="profile-card-languages">
                            <SelfTextField
                                label="Languages"
                                hint="Separate them with commas. Up to 8."
                                stored={storedLanguages.join(', ')}
                                problem={(text) => (languagesSame(text) ? null : parseLanguages(text).problem)}
                                same={languagesSame}
                                send={sendLanguages}
                                placeholder="English, German"
                            />
                            {switchRow(languagesShown)}
                        </div>

                        {/* Craft */}
                        <div className={CARD} data-testid="profile-card-craft">
                            <SelfTextField
                                label="Craft"
                                hint="What you do. One line, 120 characters."
                                stored={own.raw.craft ?? ''}
                                problem={tooLong(CRAFT_MAX)}
                                same={trimmedIs(own.raw.craft ?? '')}
                                send={(text) => sendPatch({ craft: orNull(text) })}
                                placeholder="Salvage pilot, field medic"
                            />
                            {switchRow(craftShown)}
                        </div>

                        {/* Timezone offset */}
                        <section aria-labelledby={tzTitleId} className={CARD} data-testid="profile-card-tz">
                            <div className="flex flex-col gap-1.5">
                                <div className="flex items-center gap-3">
                                    <h4 id={tzTitleId} className={cx(TITLE, 'flex-1')}>Timezone</h4>
                                    {offsetNow && <span className="font-mono text-[12px] text-ink tabular-nums" data-testid="profile-offset">{offsetNow}</span>}
                                </div>
                                <div className="text-[12px] text-mute">Shows your offset, like UTC+1.</div>
                                {!own.hasTimezone && (
                                    <p className="text-[12px] text-ink-2" data-testid="profile-tz-missing">
                                        Set your app timezone in{' '}
                                        {onOpenSettings
                                            ? <ActionButton variant="link" onClick={onOpenSettings} className="align-baseline">Settings</ActionButton>
                                            : 'Settings'}
                                        .
                                    </p>
                                )}
                            </div>
                            {switchRow(tzShown)}
                        </section>
                    </div>
                    <p className="text-[12px] text-mute">Nothing here is required.</p>
                </section>
            </div>
        </div>
    );
}
