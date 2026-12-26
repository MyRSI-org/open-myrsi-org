import React, { useEffect, useId, useRef, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { INTEL_SUMMARY_MAX } from '../../../../lib/intelVocab';
import { ActionButton, Modal, MonoLabel, Panel, SubjectChip, TextArea } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import type { ActionButtonVariant } from '../../../shared/ui/surface/ActionButton';
import ChoiceCard from '../../../shared/ui/surface/ChoiceCard';
import type { StandingKey } from '../../../shared/ui/surface/StandingMark';
import { STANDING_TEXT, standingHue, type StandingHue } from '../../../shared/ui/surface/intelMeasure';
import { cx } from '../../../shared/ui/surface/cx';
import { ENCOUNTER_WORDS, NEW_FILE_RULE, encounterWhat } from '../flowsModel';
import { intelAct, useIntelReader, wordsOf } from '../intelClient';
import PlaceStep from '../file/PlaceStep';
import SubjectPicker from '../file/SubjectPicker';
import { NO_SUBJECT, boundedPlace, placePayload, subjectChosen, subjectPayload, type FilePlace, type SubjectPick } from '../file/subjectPick';
import { keepSightingDraft, sightingDraftFor } from './sightingDraft';

/**
 * What the door the member came through already knows ("subject, location from context, timestamp"). Every field is
 * optional: the Intelligence header and ⌘K open the gesture empty.
 */
export interface EncounterContext {
    /** Who it probably was: one tap to confirm. */
    suggest?: { id: string | null; handle: string; kind: 'person' | 'org'; standing?: StandingKey | null; why?: string };
    /** Where, from what the member is on. */
    place?: FilePlace;
    /** Where the place came from, said under it. */
    placeFrom?: string;
    /** The incident it came from: the writer reads it through the request's own gate (this org's, a board reader's). */
    requestId?: string;
    /** When it happened, when the door knows better than now (the debrief: the op's end). */
    occurredAt?: string;
}

/** 1l's "We think it was" card wears the subject's hue (its standing's); a subject with no word sits in the quiet well. */
const SUGGEST_PANEL: Readonly<Record<StandingHue, string>> = Object.freeze({
    risk: 'border-risk/35 bg-risk/5', caution: 'border-caution/35 bg-caution/5', warn: 'border-warn/35 bg-warn/5',
    info: 'border-info/30 bg-info/5', ok: 'border-ok/30 bg-ok/5', dim: 'border-line bg-well', neutral: 'border-line bg-well',
});
/** Its Yes is the card's one filled act: in the hue where the kit has that fill (risk, ok), else the primary fill. */
const yesVariant = (hue: StandingHue): ActionButtonVariant => (hue === 'risk' ? 'alarm' : hue === 'ok' ? 'affirm' : 'primary');

/** What a filed encounter answers: its record (the filer's own take-back) and who it was logged on. */
export interface LoggedSighting { id: string | null; handle: string }

interface SightingForm {
    /** The form's fields (who, what happened, a line, where, the note), drawn by the sheet or the docked card. */
    fields: React.ReactNode;
    ready: boolean;
    busy: boolean;
    dirty: boolean;
    /** Why the last filing did not go through, in the server's words; said inside the sheet or the card. */
    problem: string | null;
    /** Files it through the one writer, `intel:log_encounter`; null when it did not go through (the problem says why). */
    submit: () => Promise<LoggedSighting | null>;
}

/**
 * Enter in a field never files (a half-typed handle would make a subject): the form files on its button alone. A text box
 * keeps its new line; a control that answers Enter itself (a list's pick) has already had it.
 */
const holdEnter = (e: React.KeyboardEvent<HTMLElement>): void => {
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && e.target instanceof HTMLInputElement) e.preventDefault();
};

/**
 * The encounter's one form (Intelligence 1l): who, one tap for what happened, a line, where; no classification, no threat
 * level. The header's sheet and Collection's docked card both draw it, so the two never drift. `keep` (the docked card):
 * what was typed is kept when the card leaves the screen unfiled, and is there again when it comes back.
 */
function useSightingForm(context: EncounterContext | undefined, testId: string, keep = false): SightingForm {
    const { can, reader } = useIntelReader();
    const baseId = useId();
    const [kept] = useState(() => (keep ? sightingDraftFor(reader.id) : null));
    const suggest = context?.suggest && context.suggest.handle.trim() !== '' ? context.suggest : null;
    // A suggestion stands until the member says it was someone else; it files only once they confirm it (1l: "Tap to
    // confirm, or search for someone else").
    const [onSuggestion, setOnSuggestion] = useState(suggest !== null);
    const [confirmed, setConfirmed] = useState(false);
    const [who, setWho] = useState<SubjectPick>(kept?.who ?? NO_SUBJECT);
    const [what, setWhat] = useState<string | null>(kept?.what ?? null);
    const [line, setLine] = useState(kept?.line ?? '');
    const [place, setPlace] = useState<FilePlace>(() => (kept ? kept.place : boundedPlace(context?.place)));
    // The door's place is said as the door's only until the member changes it.
    const [placeKept, setPlaceKept] = useState(kept === null);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    const fromSuggestion = onSuggestion && suggest !== null;
    const suggestHue: StandingHue = standingHue(suggest?.standing);
    const suggestText = suggestHue === 'neutral' || suggestHue === 'dim' ? 'text-ink-2' : STANDING_TEXT[suggestHue];
    const ready = fromSuggestion ? confirmed : subjectChosen(who);
    const subject = (): Record<string, unknown> => (fromSuggestion && suggest
        ? (suggest.id ? { subjectId: suggest.id } : { handle: suggest.handle.trim(), subjectKind: suggest.kind })
        : subjectPayload(who));
    const handleOf = (): string => (fromSuggestion && suggest ? suggest.handle.trim() : who.picked ? who.picked.handle : who.handle.trim());
    const submit = async (): Promise<LoggedSighting | null> => {
        if (!ready || busy) return null;
        setBusy(true);
        setProblem(null);
        try {
            const r = await intelAct<{ id?: unknown } | null>('intel:log_encounter', {
                ...subject(),
                what: encounterWhat(what, line),
                ...placePayload(place),
                ...(context?.requestId ? { requestId: context.requestId } : {}),
                ...(context?.occurredAt ? { occurredAt: context.occurredAt } : {}),
            });
            setBusy(false);
            if (keep) keepSightingDraft(null);
            return { id: typeof r?.id === 'string' ? r.id : null, handle: handleOf() };
        } catch (err) {
            setProblem(wordsOf(err, "It wasn't logged. Try again."));
            setBusy(false);
            return null;
        }
    };

    const fields = (
        <div className="flex flex-col gap-4" onKeyDown={holdEnter}>
            {fromSuggestion && suggest ? (
                <section aria-label="Who it was" className="flex flex-col gap-2.5" data-testid={`${testId}-suggested`} data-hue={suggestHue}>
                    <div className={cx('flex flex-col gap-3 rounded-[11px] border px-3.5 py-3.5', SUGGEST_PANEL[suggestHue])} data-testid={`${testId}-suggested-card`}>
                        <h3 className={cx('font-mono text-[9.5px] font-bold uppercase leading-none tracking-[0.16em]', suggestText)}>We think it was</h3>
                        <SubjectChip density="card" link="none" peek={false} subject={{ id: suggest.id, handle: suggest.handle, kind: suggest.kind, ...(suggest.standing !== undefined ? { standing: suggest.standing } : {}) }} />
                        {suggest.why && <p className={cx('text-[12.5px] leading-[1.5] text-pretty', suggestText)}>{suggest.why}</p>}
                    </div>
                    <div className="flex flex-col gap-2">
                        <ActionButton
                            variant={yesVariant(suggestHue)}
                            aria-pressed={confirmed}
                            className="w-full"
                            icon={<i className={cx('fa-solid text-[11px]', confirmed ? 'fa-circle-check' : 'fa-check')} aria-hidden="true" />}
                            onClick={() => setConfirmed(true)}
                            data-testid={`${testId}-confirm`}
                        >
                            Yes, that was them
                        </ActionButton>
                        <ActionButton variant="ghost" className="w-full" icon={<i className="fa-solid fa-magnifying-glass text-[11px]" aria-hidden="true" />} onClick={() => { setOnSuggestion(false); setConfirmed(false); }}>
                            Someone else
                        </ActionButton>
                    </div>
                    {/* A suggestion that names no file files by handle, which can open one: the picker's rule (Terms 4.7), on the
                        same test the payload uses. */}
                    {!suggest.id && <p className="text-[12px] text-mute" data-testid={`${testId}-suggested-rule`}>{NEW_FILE_RULE}</p>}
                </section>
            ) : (
                <SubjectPicker value={who} onChange={setWho} readsIndex={can('intel:view')} label="RSI handle or org name" showFileLine={false} testId={`${testId}-subject`} />
            )}
            <ChoiceCard
                name={`${baseId}-what`}
                legend="What happened"
                legendStyle="label"
                variant="chip"
                chipCase="sentence"
                options={ENCOUNTER_WORDS.map((w) => ({ value: w, title: w }))}
                value={what}
                onChange={(v) => setWhat(v)}
            />
            <TextArea value={line} onChange={(e) => setLine(e.target.value)} rows={2} maxLength={INTEL_SUMMARY_MAX - 40} placeholder="Add a line if you want (optional)" aria-label="Add a line" />
            <div className="flex flex-col gap-1.5">
                <PlaceStep place={place} onPlace={(p) => { setPlace(p); setPlaceKept(false); }} />
                {place && placeKept && context?.placeFrom && <MonoLabel as="p" size="xs" tone="faint" className="tracking-[0.08em]" data-testid={`${testId}-place-from`}>{context.placeFrom}</MonoLabel>}
            </div>
            <p className="text-center text-[11.5px] text-faint">No classification, no threat level. It goes live as unverified and waits for an officer.</p>
        </div>
    );
    const dirty = who.picked !== null || who.handle !== '' || what !== null || line !== '' || confirmed || onSuggestion !== (suggest !== null) || !placeKept;
    const typed = who.picked !== null || who.handle !== '' || what !== null || line !== '' || !placeKept;
    useEffect(() => {
        if (!keep) return;
        keepSightingDraft(typed ? { owner: reader.id, who, what, line, place } : null);
    }, [keep, typed, reader.id, who, what, line, place]);
    return { fields, ready, busy, dirty, problem, submit };
}

/**
 * Log an encounter (Intelligence 1l, "thirty seconds after a respawn"): who, one tap for what happened, where, and file it.
 * No classification, no threat level, no form: it goes live as UNVERIFIED and waits for an officer. On a phone the kit Modal
 * is the bottom sheet. Its doors: the Intelligence header and ⌘K (empty), the MDT peek (the subject suggested, in its hue,
 * confirmed with one tap), the live op's strip and the debrief (the op's place). The dispatch strip's SEEN NOW files without
 * the sheet (`useSeenNow`, 1l: "one tap, no form"); Collection docks the same form on its page (`SightingCard`). Every door
 * files through the one writer, `intel:log_encounter`. A refusal is said inside the sheet, which stays open.
 */
export default function LogSightingModal({ open, onClose, onLogged, context }: { open: boolean; onClose: () => void; onLogged?: () => void; context?: EncounterContext }) {
    const { addToast } = useNotification();
    const discardQuestion = useDiscardQuestion();
    const form = useSightingForm(context, 'intel-sighting');
    const submit = async () => {
        const done = await form.submit();
        if (!done) return;
        addToast('Encounter logged', <i className="fa-solid fa-fingerprint" />, '', { variant: 'success', description: 'It waits for an officer to accept it.' });
        onLogged?.();
        onClose();
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            title="Log an encounter"
            dirty={form.dirty}
            confirmDiscard={discardQuestion}
            eyebrow="Intelligence"
            size="confirm"
            busy={form.busy}
            refusal={form.problem}
            onSubmit={() => { void submit(); }}
            data-testid="intel-sighting-modal"
            bodyClassName="max-sm:max-h-none"
            footer={(
                <ActionButton variant="primary" type="submit" loading={form.busy} disabled={!form.ready} className="w-full" icon={<i className="fa-solid fa-paper-plane text-[11px]" aria-hidden="true" />} data-testid="intel-sighting-submit">
                    File it
                </ActionButton>
            )}
        >
            {form.fields}
        </Modal>
    );
}

/** How long the docked card's receipt (and its Undo) stays before the card opens empty again (1l: 8 s). */
export const SIGHTING_RECEIPT_MS = 8000;

/** Focus is the card's to move when it is inside the card or nowhere (on the page's body), never when it went elsewhere. */
const focusIsIn = (el: HTMLElement | null): boolean => {
    const at = document.activeElement;
    return at === null || at === document.body || (el?.contains(at) ?? false);
};

/**
 * Collection's docked sighting card (1l, the board's right column): the encounter's form on the page instead of in a pop-up,
 * for a member who may log one (intel:create, the header's own Log sighting gate; the caller draws it only for them). Filed,
 * it folds to a one-line receipt with Undo (the filer's own take-back, `intel:withdraw_report`) for eight seconds, then opens
 * empty. A refusal is said in the card. The keyboard's focus follows the card: filed from it, to Undo (or the receipt); the
 * receipt folded under it, to the empty form's first field. Focus that has gone elsewhere on the page stays there.
 */
export function SightingCard({ onLogged }: { onLogged?: () => void }) {
    const { addToast } = useNotification();
    const { can } = useIntelReader();
    const headId = useId();
    const [round, setRound] = useState(0);
    const [receipt, setReceipt] = useState<LoggedSighting | null>(null);
    const [undoing, setUndoing] = useState(false);
    // A refused Undo, said in the receipt, which then stays until the member moves on (the fold waits).
    const [refused, setRefused] = useState<string | null>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const receiptRef = useRef<HTMLDivElement>(null);
    const undoRef = useRef<HTMLElement>(null);
    // Set as the card swaps what it shows, only while focus is in the card (or nowhere): the swap unmounts what held it.
    const moveFocusRef = useRef(false);
    const show = (next: LoggedSighting | null) => {
        moveFocusRef.current = focusIsIn(bodyRef.current);
        setRefused(null);
        setReceipt(next);
    };
    useEffect(() => {
        if (!moveFocusRef.current) return;
        moveFocusRef.current = false;
        if (receipt) (undoRef.current ?? receiptRef.current)?.focus();
        else bodyRef.current?.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    }, [receipt]);
    useEffect(() => {
        if (!receipt || refused !== null) return undefined;
        const t = setTimeout(() => {
            moveFocusRef.current = focusIsIn(bodyRef.current);
            setReceipt(null);
        }, SIGHTING_RECEIPT_MS);
        return () => clearTimeout(t);
    }, [receipt, refused]);
    const undo = async (id: string) => {
        setUndoing(true);
        try {
            await intelAct('intel:withdraw_report', { reportId: id });
            addToast('Encounter taken back', null, '', { variant: 'success', description: 'It stays on the file as withdrawn.' });
            show(null);
            onLogged?.();
        } catch (err) {
            // Where else it can be taken back is said only to a member who can open the subject's file (intel:view).
            setRefused(wordsOf(err, can('intel:view') ? "It was not taken back. Try again, or withdraw it from the subject's file." : 'It was not taken back. Try again.'));
        } finally {
            setUndoing(false);
        }
    };
    return (
        <Panel
            as="section"
            aria-labelledby={headId}
            padding="sm"
            data-testid="intel-sighting-card"
        >
            <div className="mb-3.5 flex items-center gap-2">
                <i className="fa-solid fa-fingerprint text-[12px] text-accent" aria-hidden="true" />
                <MonoLabel as="h3" id={headId} size="sm" tone="accent" weight="bold">Log a sighting</MonoLabel>
            </div>
            <div ref={bodyRef}>
                {receipt ? (
                    <div ref={receiptRef} tabIndex={-1} className="flex flex-wrap items-center gap-2" role="status" data-testid="intel-sighting-receipt">
                        <MonoLabel size="xs" tone="warn">Unverified</MonoLabel>
                        <span className="min-w-0 flex-1 text-[13px] text-ink-2">{receipt.handle ? `Logged on ${receipt.handle}.` : 'Logged.'}</span>
                        {receipt.id && (
                            <ActionButton ref={undoRef} size="sm" variant="link" loading={undoing} onClick={() => { if (receipt.id) void undo(receipt.id); }} data-testid="intel-sighting-undo">{refused === null ? 'Undo' : 'Try again'}</ActionButton>
                        )}
                        {refused !== null && (
                            <>
                                <p role="alert" className="w-full text-[12.5px] text-risk" data-testid="intel-sighting-undo-refused">{refused}</p>
                                <ActionButton size="sm" variant="link" onClick={() => show(null)} data-testid="intel-sighting-next">Log another</ActionButton>
                            </>
                        )}
                    </div>
                ) : (
                    <DockedSighting key={round} onLogged={(r) => { show(r); setRound((n) => n + 1); onLogged?.(); }} />
                )}
            </div>
        </Panel>
    );
}

function DockedSighting({ onLogged }: { onLogged: (r: LoggedSighting) => void }) {
    const form = useSightingForm(undefined, 'intel-sighting-card', true);
    return (
        <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
                e.preventDefault();
                void form.submit().then((r) => { if (r) onLogged(r); });
            }}
        >
            {form.fields}
            {form.problem && <p role="alert" className="text-[12.5px] text-risk" data-testid="intel-sighting-card-problem">{form.problem}</p>}
            <ActionButton variant="primary" type="submit" loading={form.busy} disabled={!form.ready} className="w-full" icon={<i className="fa-solid fa-paper-plane text-[11px]" aria-hidden="true" />} data-testid="intel-sighting-card-submit">
                File it
            </ActionButton>
        </form>
    );
}
