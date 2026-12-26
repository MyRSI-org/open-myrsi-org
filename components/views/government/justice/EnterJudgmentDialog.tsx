import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import apiService from '../../../../services/apiService';
import { CONDUCT_SANCTION_TYPES, SUSPENSION_MAX_DAYS, SUSPENSION_MIN_DAYS, SUSPENSION_PRIVILEGE_WORDS } from '../../../../lib/sanctions';
import { DISSENT_MAX, JUDGMENT_BODY_MAX, SIGNATURES_TO_ENTER, type AppealOutcome, type JudgmentFinding } from '../../../../lib/justice';
import type { GovCaseRecord } from '../../../../lib/justiceReads';
import {
    ActionButton, Banner, Chip, Field, MonoLabel, SanctionList, Segmented, Select, TextArea, TextInput, hrSanctionLines, type PageCrumb, type SanctionLine,
} from '../../../shared/ui';
import GovFormPage from '../shell/GovFormPage';
import { useLeaveForm } from '../shell/useLeaveForm';
import { BlockSkeleton } from '../shell/states';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { FINDING_WORDS, caseTitle } from './justiceModel';
import {
    APPEAL_CHOICES, APPEAL_SENTENCE, COURT_LINE, FINDING_CHOICES, FINDING_SENTENCE, NO_REMEDY_PARAMS, SANCTION_LABEL, deskWords, goesToDesk,
    draftRefusalWords, judgmentInput, labelOf, landJudgmentPreview, lineSummary, type JudgmentPreviewView, type PreviewLine, type RemedyParams,
} from './judgmentModel';

/**
 * Enter judgment, opened from the case record by its live bench only (the record's `may.enterJudgment`; the server checks
 * the bench again, recusal included, at every read and act). A page of the case with its own address with its commit band
 * at the foot: the finding as a Segmented (Not proven · Proven · Proven, no sanction) with the "no sanction" sentence (an
 * appeal first says whether it upholds or replaces); Proven draws the kit SanctionList in two columns, "The app does
 * these" and "These are recommendations", with only what `gov:preview_judgment` offers (no fine while Finances is off, its
 * accounts listed; a suspension only for a module that is on); each chosen line says what it will do in the SERVER's words
 * before the click; the judgment text in the serif (required); the band says what the app will do and what goes to which
 * desk. A Court enters in one act. A Tribunal's judge signs: two signatures on the same text enter it; the others read the
 * draft and Sign or Dissent, and a new version voids every signature on the old one (said before saving it). Every refusal
 * is the server's own words. The page decides nothing.
 */

export interface EnterJudgmentDialogProps {
    record: GovCaseRecord;
    meId: number | null;
    /** Back to the case (Cancel, Close and the crumbs ask first while a judgment is being written). */
    onClose: () => void;
    /** The crumbs before the page's own (Government, Cases, the case). */
    crumbs?: readonly PageCrumb[];
    icon?: string;
    bodyClassName?: string;
    /** After a write the record reads again. */
    onDone: () => void;
}

type PreviewState =
    | { key: string; status: 'loading' }
    | { key: string; status: 'ok'; view: JudgmentPreviewView }
    | { key: string; status: 'refused'; words: string };

const PREVIEW_DELAY_MS = 250;
const UNREAD = "Couldn't read what this judgment would do. Try again.";
const messageOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (n: number, max: number) => <span className="font-mono text-[11px] text-faint">{`${n} / ${max}`}</span>;

/** Names a judge by the bench the record read (a judge who has since left reads as such). */
function namesOf(ids: readonly number[], record: GovCaseRecord, meId: number | null): string {
    return ids.map((id) => (id === meId ? 'you' : record.bench.find((b) => b.person?.id === id)?.person?.name ?? 'a judge who has left the bench')).join(', ');
}

/** Each line with a key of its own (two lines may say the same thing: a suspension of kit and of listings). */
function keyed(lines: readonly PreviewLine[]): Array<{ l: PreviewLine; key: string }> {
    const seen = new Map<string, number>();
    return lines.map((l) => {
        const base = `${l.kind}:${l.words}`;
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        return { l, key: `${base}:${n}` };
    });
}

function LinesSaid({ lines, testId }: { lines: readonly PreviewLine[]; testId: string }) {
    const { now, desks } = lineSummary(lines);
    const grid = (
        <div className="grid min-w-0 gap-x-6 gap-y-2 md:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1">
                <MonoLabel as="h4" size="xs" tone="ok" weight="bold">The app will do</MonoLabel>
                {now.length === 0
                    ? <p className="text-[12.5px] text-dim">Nothing.</p>
                    : (
                        <ul className="flex flex-col gap-0.5">
                            {keyed(now).map(({ l, key }) => <li key={key} className="text-[12.5px] leading-snug text-ink-2" data-said-line={l.kind}><span className="font-semibold text-ink">{labelOf(l.kind)}</span>{`: ${l.words}.`}</li>)}
                        </ul>
                    )}
            </div>
            <div className="flex min-w-0 flex-col gap-1">
                <MonoLabel as="h4" size="xs" tone="warn" weight="bold">Goes to a desk</MonoLabel>
                {desks.length === 0
                    ? <p className="text-[12.5px] text-dim">Nothing.</p>
                    : (
                        <ul className="flex flex-col gap-0.5">
                            {keyed(desks).map(({ l, key }) => (
                                <li key={key} className="text-[12.5px] leading-snug text-ink-2" data-said-line={l.kind}>
                                    <span className="font-semibold text-ink">{labelOf(l.kind)}</span>{`: ${deskWords(l.desk)}.`}
                                </li>
                            ))}
                        </ul>
                    )}
            </div>
        </div>
    );
    // Under md the band folds to one line (the sheet stays the form's), the lines a tap away; from md they are drawn.
    const said = `The app will do ${now.length === 0 ? 'nothing' : now.length === 1 ? '1 thing' : `${now.length} things`}. ${desks.length === 0 ? 'Nothing goes' : desks.length === 1 ? '1 goes' : `${desks.length} go`} to a desk.`;
    return (
        <>
            <details className="md:hidden" data-testid={`${testId}-phone`}>
                <summary className="cursor-pointer text-[12.5px] text-ink-2 max-md:min-h-11 max-md:py-2.5">{said}</summary>
                <div className="pt-2">{grid}</div>
            </details>
            <div className="hidden md:block" data-testid={testId}>{grid}</div>
        </>
    );
}

export default function EnterJudgmentDialog({ record, meId, onClose, onDone, crumbs = [], icon = 'fa-landmark', bodyClassName }: EnterJudgmentDialogProps) {
    const { rpcAction } = useData();
    const people = useMembers();
    const ranks = useMemo(() => (people.ranks ?? []).map((r) => ({ id: r.id, name: r.name })), [people.ranks]);
    const units = useMemo(() => (people.units ?? []).map((u) => ({ id: u.id, name: u.name })), [people.units]);
    const { addToast, confirm } = useNotification();
    const c = record.case;
    const tribunal = c.mode === 'tribunal';
    const isAppeal = c.basis === 'appeal';
    const isDispute = c.basis === 'subject';

    const [outcome, setOutcome] = useState<AppealOutcome | null>(null);
    const [finding, setFinding] = useState<JudgmentFinding | null>(null);
    const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
    const [params, setParams] = useState<RemedyParams>(NO_REMEDY_PARAMS);
    const [unticked, setUnticked] = useState<ReadonlySet<string>>(() => new Set());
    const [body, setBody] = useState('');
    const [composing, setComposing] = useState(false);
    const [dissenting, setDissenting] = useState(false);
    const [dissent, setDissent] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [nonce, setNonce] = useState(0);
    const [view, setView] = useState<JudgmentPreviewView | null>(null);
    const [seats, setSeats] = useState<Array<{ id: number; name: string }> | 'unread' | null>(null);

    // What this case offers for the finding (the last preview that landed), in the kit's order.
    const offered = useMemo(() => new Set<string>((view?.offers ?? []).map((o) => o.kind)), [view]);
    const effective: RemedyParams = {
        ...params,
        accountId: params.accountId || (view?.accounts[0] ? String(view.accounts[0].id) : ''),
        privilege: params.privilege || view?.privileges[0] || '',
    };
    const seatPick = offered.has('seat_removal') && c.kind !== 'office_removal';
    const kit = hrSanctionLines({ rankApplies: false });
    const available = (kind: string): boolean => {
        switch (kind) {
            case 'fine': return (view?.accounts.length ?? 0) > 0;
            case 'suspension': return (view?.privileges.length ?? 0) > 0;
            case 'seat_removal': return c.kind === 'office_removal' || (Array.isArray(seats) && seats.length > 0);
            case 'rank_demotion': return ranks.length > 0;
            case 'unit_transfer': return units.length > 0;
            default: return true;
        }
    };
    const drawnKinds = [...kit.map((l) => l.kind), 'order_revoke', 'election_void'].filter((k) => offered.has(k) && available(k));
    const picks = drawnKinds.filter((k) => chosen.has(k));
    const { input, complete } = judgmentInput(c, { outcome, finding, chosen: picks, params: effective, unticked: [...unticked] });
    const inputJson = JSON.stringify(input);
    const key = `${inputJson}#${nonce}`;

    // The server's preview of exactly these picks: what each line will do and its desk, before the click.
    const [preview, setPreview] = useState<PreviewState>({ key: '', status: 'loading' });
    const firstRef = useRef(true);
    useEffect(() => {
        let live = true;
        const ask = () => {
            rpcAction('gov:preview_judgment', JSON.parse(inputJson) as Record<string, unknown>).then((raw: unknown) => {
                if (!live) return;
                const landed = landJudgmentPreview(raw);
                if (landed) setView(landed);
                setPreview(landed ? { key, status: 'ok', view: landed } : { key, status: 'refused', words: UNREAD });
            }, (err: unknown) => {
                if (live) setPreview({ key, status: 'refused', words: messageOf(err, UNREAD) });
            });
        };
        const wait = firstRef.current ? 0 : PREVIEW_DELAY_MS;
        firstRef.current = false;
        const t = setTimeout(ask, wait);
        return () => { live = false; clearTimeout(t); };
    }, [inputJson, key, rpcAction]);
    const current: PreviewState = preview.key === key ? preview : { key, status: 'loading' };

    // A Proven finding starts with the lines the case ticks first (a removal's seat), beside any ticked since they were drawn
    // (this runs a commit later).
    const seededRef = useRef(false);
    useEffect(() => {
        if (seededRef.current || !view || view.offers.length === 0) return;
        seededRef.current = true;
        setChosen((prev) => new Set([...view.offers.filter((o) => o.preselected).map((o) => o.kind), ...prev]));
    }, [view]);

    // The accused's live seats, for removal from an office outside a removal case (whose seat is the case's own).
    const accusedId = c.accused?.id ?? null;
    useEffect(() => {
        if (!seatPick || seats !== null || accusedId === null) return undefined;
        let live = true;
        apiService.getStateSubset(`gov_member_seats&id=${accusedId}`).then((data: unknown) => {
            if (!live) return;
            const rows = isObj(data) && Array.isArray(data.seats) ? data.seats : [];
            setSeats(rows.flatMap((s) => (isObj(s) && Number.isSafeInteger(s.holderId) && isObj(s.office) && typeof s.office.name === 'string'
                ? [{ id: s.holderId as number, name: s.office.name }] : [])));
        }, () => { if (live) setSeats('unread'); });
        return () => { live = false; };
    }, [seatPick, seats, accusedId]);

    const draft = view?.draft ?? null;
    const reviewing = tribunal && draft !== null && !composing;
    const mine = draft && meId !== null ? (draft.signed.includes(meId) ? 'signed' : draft.dissented.includes(meId) ? 'dissented' : null) : null;
    const said = current.status === 'ok' ? current.view.lines : null;
    const saidOf = (kind: string): PreviewLine | undefined => said?.find((l) => l.kind === kind);

    const set = (k: keyof RemedyParams) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setParams((p) => ({ ...p, [k]: e.target.value }));
    const detailOf = (kind: string): React.ReactNode => {
        switch (kind) {
            case 'conduct': return (
                <Field label="Entry type">
                    <Select value={effective.type} onChange={set('type')} data-testid="judgment-conduct-type">{CONDUCT_SANCTION_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</Select>
                </Field>
            );
            case 'fine': return (
                <div className="grid gap-2 sm:grid-cols-2">
                    <Field label="Amount (aUEC)"><TextInput inputMode="numeric" value={params.amount} onChange={set('amount')} data-testid="judgment-fine-amount" /></Field>
                    <Field label="Owed to">
                        <Select value={effective.accountId} onChange={set('accountId')} data-testid="judgment-fine-account">
                            {(view?.accounts ?? []).map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                        </Select>
                    </Field>
                </div>
            );
            case 'suspension': return (
                <div className="grid gap-2 sm:grid-cols-2">
                    <Field label="Privilege">
                        <Select value={effective.privilege} onChange={set('privilege')} data-testid="judgment-suspension-privilege">
                            {(view?.privileges ?? []).map((p) => <option key={p} value={p}>{SUSPENSION_PRIVILEGE_WORDS[p]}</option>)}
                        </Select>
                    </Field>
                    <Field label={`Days (${SUSPENSION_MIN_DAYS} to ${SUSPENSION_MAX_DAYS})`}><TextInput inputMode="numeric" value={params.days} onChange={set('days')} data-testid="judgment-suspension-days" /></Field>
                </div>
            );
            case 'seat_removal': return c.kind === 'office_removal' ? undefined : (
                <Field label="Office">
                    <Select value={params.holderId} onChange={set('holderId')} data-testid="judgment-seat">
                        <option value="">Choose a seat</option>
                        {(Array.isArray(seats) ? seats : []).map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
                    </Select>
                </Field>
            );
            case 'rank_demotion': return (
                <Field label="To rank">
                    <Select value={params.toRankId} onChange={set('toRankId')} data-testid="judgment-rank"><option value="">Choose a rank</option>{ranks.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}</Select>
                </Field>
            );
            case 'unit_transfer': return (
                <Field label="To unit">
                    <Select value={params.toUnitId} onChange={set('toUnitId')} data-testid="judgment-unit"><option value="">Choose a unit</option>{units.map((u) => <option key={u.id} value={String(u.id)}>{u.name}</option>)}</Select>
                </Field>
            );
            default: return undefined;
        }
    };
    // Each chosen line says what it will do in the server's words once its preview has landed; before that, the kit's.
    const told = (l: SanctionLine): SanctionLine => {
        const line = chosen.has(l.key) ? saidOf(l.kind) : undefined;
        return line ? { ...l, consequence: line.words, split: goesToDesk(line) ? 'recommends' : 'applies' } : l;
    };
    const lines: SanctionLine[] = kit.filter((l) => drawnKinds.includes(l.kind)).map((l) => told({ ...l, detail: detailOf(l.kind) }));
    const courtLines: SanctionLine[] = (['order_revoke', 'election_void'] as const).filter((k) => drawnKinds.includes(k))
        .map((k) => told({ key: k, kind: k, split: 'recommends', label: SANCTION_LABEL[k], icon: COURT_LINE[k].icon, consequence: COURT_LINE[k].consequence }));
    const peopleOpsLines: SanctionLine[] = (view?.peopleOps ?? []).map((r) => {
        const base = kit.find((l) => l.kind === r.kind);
        const kept = !unticked.has(r.sanctionId);
        return {
            key: r.sanctionId, kind: r.kind, split: base?.split ?? 'applies', label: labelOf(r.kind), icon: base?.icon,
            consequence: kept ? 'Stays as People Ops decided.' : `${saidOf(r.kind)?.words ?? 'Undone by this judgment'}.`,
        };
    });

    const findingShown = !isAppeal || outcome === 'replaced';
    const trimmed = body.trim();
    const ready = complete && trimmed.length > 0 && current.status === 'ok' && !busy;
    const dirty = !reviewing && (body !== '' || finding !== null || outcome !== null) && !busy;
    const askDiscard = useCallback(() => confirm({ title: 'Discard this judgment?', message: 'What you wrote is not kept.', confirmText: 'Discard' }), [confirm]);
    const leave = useLeaveForm(dirty, askDiscard, onClose);
    const voids = draft ? draft.signed.length + draft.dissented.length : 0;
    // A draft line a switch has turned off since it was drafted (a fine, a suspension): the server refuses a sign of that
    // version, so Sign is not offered and the band says why; its other lines are still said.
    const blocked = draft ? draftRefusalWords(draft.lines) : null;

    const run = async (act: () => Promise<unknown>, done: (answer: unknown) => void) => {
        setBusy(true);
        setRefusal(null);
        try {
            done(await act());
            onDone();
        } catch (err) {
            setRefusal(messageOf(err, "That wasn't done. Try again."));
            setNonce((n) => n + 1);
        } finally {
            setBusy(false);
        }
    };
    const toastOf = (answer: unknown) => {
        const entered = isObj(answer) && answer.entered === true;
        addToast(entered ? `${caseTitle(c.ref)}: judgment entered` : 'Signed', <i className="fa-solid fa-gavel" />, '', {
            variant: 'success',
            description: entered ? 'What it does is carried out now, and the rest is on its desks.' : 'It takes effect once another judge signs the same text.',
        });
    };
    const enter = () => {
        if (!ready) return;
        void run(() => rpcAction('gov:enter_judgment', { ...input, body: trimmed, ...(draft ? { version: draft.version } : {}) }), toastOf);
    };
    const sign = () => {
        if (!draft || busy || blocked) return;
        void run(() => rpcAction('gov:sign_judgment', { caseId: c.id, version: draft.version }), toastOf);
    };
    const sendDissent = () => {
        if (!draft || busy || dissent.trim() === '') return;
        void run(() => rpcAction('gov:dissent_judgment', { caseId: c.id, version: draft.version, text: dissent.trim() }), () => {
            addToast('Dissent recorded', <i className="fa-solid fa-gavel" />, '', { variant: 'success', description: 'It is published with the judgment.' });
        });
    };
    const newVersion = () => {
        if (!draft) return;
        setFinding(draft.finding);
        setOutcome(draft.appealOutcome);
        setBody(draft.body);
        setDissenting(false);
        setRefusal(null);
        setComposing(true);
    };

    const firstRead = view === null;
    const band = (
        <div className="flex w-full min-w-0 flex-col gap-3 md:flex-row md:items-end md:gap-5" data-testid="judgment-band">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
                {refusal && !(reviewing && blocked?.includes(refusal)) && <p role="alert" className="text-[12.5px] leading-snug text-risk" data-testid="judgment-refusal">{refusal}</p>}
                {!firstRead && reviewing && blocked && <p role="alert" className="text-[12.5px] leading-snug text-risk" data-testid="judgment-draft-refused">{blocked}</p>}
                {!firstRead && reviewing && draft && <LinesSaid lines={draft.lines.filter((l) => l.refused === undefined)} testId="judgment-summary" />}
                {!firstRead && !reviewing && current.status === 'ok' && (complete || current.view.lines.length > 0) && <LinesSaid lines={current.view.lines} testId="judgment-summary" />}
                {!firstRead && !reviewing && current.status === 'loading' && <BlockSkeleton rows={2} label="Checking what this judgment does" delay={SKELETON_DELAY_MS} />}
                {!firstRead && !reviewing && current.status === 'refused' && !refusal && <p role="alert" className="text-[12.5px] leading-snug text-risk" data-testid="judgment-preview-refusal">{current.words}</p>}
                {!firstRead && tribunal && (
                    <p className="text-[12px] leading-snug text-mute" data-testid="judgment-signing">
                        {`It takes effect once ${SIGNATURES_TO_ENTER.tribunal} of the three judges have signed the same text.`}
                        {composing && draft && voids > 0 ? ` A new version voids the ${voids} ${voids === 1 ? 'signature' : 'signatures'} on version ${draft.version}.` : ''}
                    </p>
                )}
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-2">
                {firstRead || (reviewing && mine) ? <ActionButton variant="ghost" onClick={() => { void leave(); }}>Close</ActionButton> : null}
                {!firstRead && reviewing && !mine && !dissenting && (
                    <>
                        <ActionButton variant={blocked ? 'primary' : 'ghost'} onClick={newVersion} data-testid="judgment-new-version">Write a new version</ActionButton>
                        <ActionButton variant="ghost" onClick={() => setDissenting(true)} data-testid="judgment-dissent-open">Dissent</ActionButton>
                        {!blocked && <ActionButton variant="primary" loading={busy} onClick={sign} data-testid="judgment-sign">Sign</ActionButton>}
                    </>
                )}
                {!firstRead && reviewing && mine && <ActionButton variant="primary" onClick={newVersion} data-testid="judgment-new-version">Write a new version</ActionButton>}
                {!firstRead && reviewing && dissenting && (
                    <>
                        <ActionButton variant="ghost" onClick={() => setDissenting(false)}>Back</ActionButton>
                        <ActionButton variant="primary" loading={busy} disabled={dissent.trim() === ''} onClick={sendDissent} data-testid="judgment-dissent-send">Dissent</ActionButton>
                    </>
                )}
                {!firstRead && !reviewing && (
                    <>
                        <ActionButton variant="ghost" onClick={() => { void leave(); }} data-testid="judgment-cancel">Cancel</ActionButton>
                        <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready} data-testid="judgment-enter">
                            {tribunal ? (draft ? 'Sign the new version' : 'Sign') : 'Enter judgment'}
                        </ActionButton>
                    </>
                )}
            </div>
        </div>
    );

    return (
        <GovFormPage
            icon={icon}
            crumbs={crumbs}
            bodyClassName={bodyClassName}
            eyebrow={caseTitle(c.ref)}
            title="Enter judgment"
            consequence="Once entered it stands. Only an appeal can replace it, and the first is never deleted."
            leave={leave}
            onSubmit={() => { enter(); }}
            footer={band}
            data-testid="enter-judgment"
        >
            {firstRead && current.status !== 'refused' && <BlockSkeleton rows={5} label="Reading the case" />}
            {firstRead && current.status === 'refused' && (
                <Banner tone="risk" variant="boxed" title={current.words} data-testid="judgment-unavailable" />
            )}

            {!firstRead && reviewing && draft && (
                <div className="flex flex-col gap-4" data-testid="judgment-draft">
                    <div className="flex flex-wrap items-center gap-2">
                        <MonoLabel as="h3" size="xs" tone="accent" weight="bold">{`The draft · version ${draft.version}`}</MonoLabel>
                        <Chip tone="neutral" size="sm">{FINDING_WORDS[draft.finding]}</Chip>
                        {draft.appealOutcome && <Chip tone="neutral" size="sm">{draft.appealOutcome === 'upheld' ? 'Upholds the judgment' : 'Replaces the judgment'}</Chip>}
                    </div>
                    <div className="rounded-xl border border-line-strong bg-linear-to-br from-well to-panel px-5 py-4" data-capture="classified">
                        <p className="whitespace-pre-wrap break-words font-serif text-[16px] leading-[1.65] text-ink" data-testid="judgment-draft-text">{draft.body}</p>
                    </div>
                    <p className="text-[12.5px] text-ink-2" data-testid="judgment-draft-signatures">
                        {draft.signed.length > 0 ? `Signed by ${namesOf(draft.signed, record, meId)}.` : 'Nobody has signed it yet.'}
                        {draft.dissented.length > 0 ? ` Dissent from ${namesOf(draft.dissented, record, meId)}.` : ''}
                    </p>
                    {dissenting && (
                        <Field label="Your dissent" required hint="Published with the judgment, under your name." aside={count(dissent.length, DISSENT_MAX)}>
                            <TextArea rows={5} value={dissent} maxLength={DISSENT_MAX} onChange={(e) => setDissent(e.target.value)} className="font-serif text-[15px] leading-[1.6]" data-capture="classified" data-testid="judgment-dissent-text" />
                        </Field>
                    )}
                </div>
            )}

            {!firstRead && !reviewing && (
                <div className="flex flex-col gap-6">
                    {isAppeal && (
                        <div className="flex flex-col gap-1.5" data-testid="judgment-appeal">
                            <MonoLabel as="h3" size="xs" tone="accent" weight="bold">The appeal</MonoLabel>
                            <Segmented label="The appeal" options={[APPEAL_CHOICES[0], APPEAL_CHOICES[1]]} value={outcome ?? ''} onChange={(v) => setOutcome(v as AppealOutcome)} />
                            {outcome && <p className="text-[12.5px] text-mute">{APPEAL_SENTENCE[outcome]}</p>}
                        </div>
                    )}
                    {findingShown && (
                        <div className="flex flex-col gap-1.5" data-testid="judgment-finding">
                            <MonoLabel as="h3" size="xs" tone="accent" weight="bold">The finding</MonoLabel>
                            <Segmented label="The finding" options={[FINDING_CHOICES[0], FINDING_CHOICES[1], FINDING_CHOICES[2]]} value={finding ?? ''} onChange={(v) => setFinding(v as JudgmentFinding)} />
                            <p className="text-[12.5px] text-mute" data-testid="judgment-finding-sentence">{finding ? FINDING_SENTENCE[finding] : FINDING_SENTENCE.proven_no_sanction}</p>
                        </div>
                    )}
                    {findingShown && finding === 'proven' && !isDispute && (lines.length > 0 || courtLines.length > 0) && (
                        <SanctionList
                            lines={lines}
                            courtLines={courtLines}
                            chosen={chosen}
                            onToggle={(k, next) => setChosen((s) => { const n = new Set(s); if (next) n.add(k); else n.delete(k); return n; })}
                            label="What follows from the finding"
                            appliesTitle="The app does these"
                            recommendsTitle="These are recommendations"
                        />
                    )}
                    {findingShown && finding === 'proven' && !isDispute && seatPick && seats === 'unread' && (
                        <p className="text-[12px] text-mute" data-testid="judgment-seats-unread">{"Their seats couldn't be read, so removal from an office isn't offered here."}</p>
                    )}
                    {finding === 'proven' && isDispute && peopleOpsLines.length > 0 && (
                        <SanctionList
                            lines={peopleOpsLines}
                            chosen={new Set(peopleOpsLines.filter((l) => !unticked.has(l.key)).map((l) => l.key))}
                            onToggle={(k, keep) => setUnticked((s) => { const n = new Set(s); if (keep) n.delete(k); else n.add(k); return n; })}
                            label="People Ops' sanctions"
                            appliesTitle="People Ops applied these"
                            recommendsTitle="People Ops recommended these"
                            recommendsNote={null}
                        />
                    )}
                    <Field
                        label="The judgment"
                        required
                        hint={composing && draft ? 'The new version. Each judge signs this text again.' : 'Published as written, under the names of those who sign it.'}
                        aside={count(body.length, JUDGMENT_BODY_MAX)}
                    >
                        <TextArea
                            rows={7}
                            value={body}
                            maxLength={JUDGMENT_BODY_MAX}
                            onChange={(e) => setBody(e.target.value)}
                            className="font-serif text-[15px] leading-[1.65]"
                            data-capture="classified"
                            data-testid="judgment-text"
                        />
                    </Field>
                </div>
            )}
        </GovFormPage>
    );
}

