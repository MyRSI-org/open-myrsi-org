import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
    ActionButton, Banner, ConfidencePips, Dial, MemberChip, MonoLabel, PageBar, Pager, StandingMark, SubjectChip, TabStrip, Timeline, TimelineItem,
    WindowRail, WithheldRow, useCursorPages, usePageSize,
} from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { standingHue } from '../../shared/ui/surface/intelMeasure';
import type { DialTone } from '../../shared/ui/surface/Dial';
import apiService from '../../../services/apiService';
import { useAuth } from '../../../contexts/AuthContext';
import { OWN_RECORD_WORDS } from '../../../lib/ownRecord';
import { aboutReader } from './flowsModel';
import { useData } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useNow } from '../../../hooks/useNow';
import { INTEL_NAV } from '../../../lib/moduleNav';
import { clearsDraws, intelReaderOf } from '../../../lib/intelReader';
import { INTEL_UPDATE_EVENT, type IntelUpdateDetail } from '../../../lib/intelRealtime';
import { INTEL_GONE_WORDS, type IntelAdvisoryRow, type IntelRecordRow, type IntelSubjectFile, type IntelSubjectRef } from '../../../lib/intelReads';
import VerdictWorking from './VerdictWorking';
import OverrideDialog, { type OverrideAccess } from './OverrideDialog';
import AiRead from './AiRead';
import { requestInboxRefresh } from '../../../lib/inboxRefresh';
import EvidenceLinks from './EvidenceLinks';
import RecordQuestions from './RecordQuestions';
import { AFFILIATION_LABEL } from './file/AffiliationField';
import EditReportModal from './file/EditReportModal';
import MoveReportModal from './file/MoveReportModal';
import { canEditRecord } from './file/editRecordModel';
import type { FileAbout } from './file/subjectPick';
import { useIntelTime } from './useIntelTime';
import {
    KIND_WORD, REVIEW_TONE, REVIEW_WORD, SEVERITY_TONE, SEVERITY_WORD, WITHHELD_GRANTOR, WITHHELD_REASON_WORD, WORD_LABEL,
    checkedWord, chronology, decaySegments, dialScale, fileTaped, landRecordsPage, landSubjectFile, leadAdvisory, markingOf,
    aiRunFailed, aiSummaryTabShown, recordAt, recordKindOf, movable, reopenable, retractedLine, statusOf, subjectTabOf, withheldKindWord, type AiRun, type LevelName, type SubjectTab,
} from './intelScreensModel';
import { causeWords, heroDetail, lastMoveLine, moveWay, moveWords, pageLower, stepChart, withMoves, type WordChange } from './subjectFileModel';
import WordOverTime from './WordOverTime';
import IntelMarking from './shell/IntelMarking';
import { readingMarking } from './shell/intelShellModel';
import SubjectAssociates from './SubjectAssociates';
import SubjectAdvisories from './advisories/SubjectAdvisories';
import AdvisoryModal from './advisories/AdvisoryModal';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import { useIntelRead } from './useIntelRead';
import { wordsOf } from './intelClient';
import PageBody from '../../shared/ui/surface/PageBody';

/**
 * A subject's file, a record page: the kit PageBar's crumbs back to the Index and the file's page tabs (The assessment, The record,
 * Associates, and the AI summary where `aiSummaryTabShown`). The Intelligence directions (1 Dec): the header carries the threat
 * assessment as its hero (the word large with its score against the word's threshold, the confidence, the freshness, and the word
 * over time drawn from the moves the reader may see), and the reader's marking closes the file as the shell's opens it. The record
 * is ONE timeline, newest first: every record kind, the word's moves set where they fell, and what the reader may not see kept in
 * its place as a hatched row. The assessment holds NO timeline (the owner, 7 Dec: the two tabs read alike): the advisories in force
 * on the subject, each managed in place as on Bulletins › Advisories (SubjectAdvisories), the arithmetic (VerdictWorking), and the
 * facts, the newest record only as a reference into The record. Associates and the AI summary are each a tab of their own, never
 * stacked into the assessment (the owner, 1 Dec). Everything is the server's answer for THIS reader (`intel_subject`,
 * `intel_subject_records`): the score, the confidence and the path come only with everything they rest on, the AI read only when
 * the reader clears all it used, and a subject the reader may not open is the ONE 404 in words. Hazard tape only at Hostile or on a
 * caveat that holds a record back.
 */
const REVIEW_TEXT: Record<'warn' | 'ok' | 'mute', string> = { warn: 'text-warn', ok: 'text-ok', mute: 'text-mute' };
const DIAL_TONE: Record<string, DialTone> = { risk: 'risk', caution: 'caution', warn: 'warn', info: 'info', ok: 'ok', dim: 'neutral', neutral: 'neutral' };
const DAY_MS = 86_400_000;

export interface SubjectFileProps {
    id: string;
    tab: SubjectTab;
    /** A tab chosen by a click (or a link to it on the page): a history step. */
    onTab: (tab: SubjectTab) => void;
    /** A tab reached by an arrow key, Home or End, or a correction (a tab this reader does not have): replaced in place. */
    onTabReplace?: (tab: SubjectTab) => void;
    /** Back to the Index (the crumbs). */
    onIndex: () => void;
    /** A record's tag narrows the Index to it. */
    onTag: (tag: string) => void;
    /** The reader may watch (intel:view). */
    canWatch: boolean;
    /** intel:manage: the record tools (select records, add tags, set the affiliation, delete), the v15 hub's bulk tools. */
    canManage: boolean;
    /** intel:create: the filer's own Edit and Withdraw on their waiting report, and an officer's Edit (the server asks it of both). */
    canCreate?: boolean;
    /** intel:manage AND warrant:manage: the record tools may pick the file's advisories too, for delete. */
    canDeleteAdvisories?: boolean;
    /** intel:verify: Reopen on an accepted or rejected report, Move on a waiting or accepted one (`intel:move_report`). */
    canReopen?: boolean;
    /** File report (the header's, and the Associates tab's), opened on this file, where the shell would offer it (null: hidden). */
    onFile?: ((about: FileAbout) => void) | null;
    /** Raise bulletin from this file: the form opens on this subject. */
    onBulletin?: ((subject: IntelSubjectRef) => void) | null;
    /** Issue advisory on this subject, where the shell would offer Issue advisory (warrant:create, never a Client). */
    canIssueAdvisory?: boolean;
    /** An officer's Override with a reason (intel:verify); null for anyone else. */
    override?: OverrideAccess | null;
    /** Opens a wiki page from Cited by; without it the titles are drawn with no door. */
    onOpenWikiPage?: ((pageId: string) => void) | null;
}

/**
 * The wiki pages that link this subject, as the server read them for THIS reader (a page they may not read is never sent and
 * never counted). Drawn only when there is one; a cut list says so.
 */
function CitedBy({ cited, when, onOpen }: { cited: NonNullable<IntelSubjectFile['citedBy']>; when: (iso: string) => string; onOpen: ((pageId: string) => void) | null }) {
    return (
        <section aria-labelledby="cited-head" className="rounded-[12px] border border-line bg-panel px-3.5 py-3" data-testid="subject-cited-by">
            <h3 id="cited-head" className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-accent">Cited by</h3>
            <ul className="mt-2 flex flex-col gap-1.5">
                {cited.pages.map((p) => (
                    <li key={p.id} className="text-[12px] text-ink-2">
                        {onOpen
                            ? <button type="button" className="text-left text-ink underline-offset-2 hover:underline focus-visible:underline" onClick={() => onOpen(p.id)}>{p.title}</button>
                            : <span className="text-ink">{p.title}</span>}
                        <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint">{`Wiki · updated ${when(p.updatedAt)}`}</span>
                    </li>
                ))}
            </ul>
            {cited.meta.saturated && <p className="mt-2 text-[11px] text-mute">{`The ${cited.meta.cap} most recently updated.`}</p>}
        </section>
    );
}

interface RecordPick { checked: boolean; onChange: (on: boolean) => void }
/**
 * A record's own acts: Edit where `intel:update_report` would take it, Withdraw on the reader's own waiting report or encounter
 * (`intel:withdraw_report`), Reopen and Move for intel:verify, Delete for intel:manage (`intel:delete_report`, behind the
 * confirm); `questions` on the reader's own waiting record (the answer path).
 */
interface RecordActs { onEdit?: () => void; onWithdraw?: () => void; onReopen?: () => void; onMove?: () => void; onDelete?: () => void; questions?: boolean }

function RecordEntry({ r, levels, rel, when, pick, acts }: { r: IntelRecordRow; levels: readonly LevelName[]; rel: (iso: string) => string; when: (iso: string) => string; pick?: RecordPick; acts?: RecordActs }) {
    const k = recordKindOf(r.kind, r.origin);
    const at = r.occurredAt ?? r.createdAt;
    const tone = REVIEW_TONE[r.state];
    const place = r.place ? r.place.name ?? r.place.text : null;
    // Every record is drawn at full strength, whatever its age. Only a record that no longer counts, rejected or withdrawn,
    // is quieter, and it says so in words beside its state.
    const retracted = retractedLine(r.state);
    const facts = [
        place,
        r.tags.length > 0 ? r.tags.map((t) => `#${t}`).join(' ') : null,
        r.carriedThreat ? `Carried from v15 at ${r.carriedThreat}` : null,
        r.weightless ? 'Weighs nothing on its own' : null,
        r.state === 'unverified' ? 'Moves nothing until an officer accepts it' : null,
        r.acceptedByFiler ? 'Accepted by its filer' : null,
    ].filter((f): f is string => !!f);
    return (
        <TimelineItem
            icon={`fa-solid ${k.icon}`}
            tone={r.origin === 'ext' || r.state === 'unverified' ? 'warn' : 'neutral'}
            time={<span className="flex flex-col"><span>{when(at)}</span><span className="text-faint">{rel(at)}</span></span>}
            data-record={r.id}
        >
            <div className="flex min-w-0 flex-col gap-1 py-2">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] uppercase tracking-[0.1em]">
                    {pick && (
                        <input
                            type="checkbox"
                            checked={pick.checked}
                            onChange={(e) => pick.onChange(e.target.checked)}
                            aria-label={`Select this ${k.word.toLowerCase()}`}
                            data-record-pick={r.id}
                            className="size-4 accent-[var(--sf-accent)]"
                        />
                    )}
                    <span className="font-semibold text-ink-2">{k.word}</span>
                    <span className="rounded-[4px] border border-line px-1.5 py-px text-[9px] text-mute">{markingOf(r.level, r.markers, levels)}</span>
                    {r.filer
                        ? <MemberChip person={{ id: r.filer.id, name: r.filer.name, avatarUrl: r.filer.avatarUrl }} density="inline" />
                        : <span className="text-mute">{r.sourceLabel ?? 'A partner source'}</span>}
                    <span className={REVIEW_TEXT[tone]}>{REVIEW_WORD[r.state]}</span>
                </p>
                <p className={`text-[13px] leading-snug ${retracted ? 'text-mute' : 'text-ink'}`}>{r.summary}</p>
                {retracted && <p className="text-[11.5px] text-mute" data-record-retracted={r.state}>{retracted}</p>}
                {r.state === 'rejected' && r.rejectedReason && <p className="text-[12.5px] text-ink-2" data-record-reason={r.id}>{`Why it was rejected: ${r.rejectedReason}`}</p>}
                {r.affiliatedOrg && (
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-mute" data-record-affiliation={r.id}>
                        <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint">Affiliation</span>
                        <SubjectChip subject={{ id: null, handle: r.affiliatedOrg, kind: 'org' }} density="inline" peek={false} />
                    </p>
                )}
                <EvidenceLinks urls={r.evidenceUrls} />
                {facts.length > 0 && <p className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint">{facts.join(' · ')}</p>}
                {acts?.questions && <RecordQuestions recordId={r.id} when={when} />}
                {acts && (acts.onEdit || acts.onWithdraw || acts.onReopen || acts.onMove || acts.onDelete) && (
                    <p className="flex flex-wrap items-center gap-3">
                        {acts.onEdit && <ActionButton size="sm" variant="link" onClick={acts.onEdit} data-record-edit={r.id}>Edit</ActionButton>}
                        {acts.onWithdraw && <ActionButton size="sm" variant="link" onClick={acts.onWithdraw} data-record-withdraw={r.id}>Withdraw</ActionButton>}
                        {acts.onReopen && <ActionButton size="sm" variant="link" onClick={acts.onReopen} data-record-reopen={r.id}>Reopen</ActionButton>}
                        {acts.onMove && <ActionButton size="sm" variant="link" onClick={acts.onMove} data-record-move={r.id}>Move</ActionButton>}
                        {acts.onDelete && <ActionButton size="sm" variant="link" onClick={acts.onDelete} data-record-delete={r.id}>Delete</ActionButton>}
                    </p>
                )}
            </div>
        </TimelineItem>
    );
}

/** The word's move, set in the timeline where it fell: from and to in their own hues, and why, in words. */
function MoveEntry({ c, rel, when }: { c: WordChange; rel: (iso: string) => string; when: (iso: string) => string }) {
    const way = moveWay(c);
    return (
        <TimelineItem
            icon={`fa-solid ${way === 'up' ? 'fa-arrow-trend-up' : way === 'down' ? 'fa-arrow-trend-down' : 'fa-scale-balanced'}`}
            tone="neutral"
            time={<span className="flex flex-col"><span>{when(c.at)}</span><span className="text-faint">{rel(c.at)}</span></span>}
            data-move={way}
        >
            <div className="flex min-w-0 flex-col gap-1 py-2">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-2">
                    <MonoLabel size="sm" tone="mute" weight="semibold" className="tracking-[0.1em]">Threat assessment</MonoLabel>
                    <span>{c.from ? 'moved from' : 'assessed at'}</span>
                    {c.from && <StandingMark standing={c.from} size="sm" />}
                    {c.from && <span>to</span>}
                    <StandingMark standing={c.to} size="sm" />
                    <span className="sr-only">{moveWords(c)}</span>
                </p>
                <MonoLabel as="p" size="xs" tone="faint" className="tracking-[0.08em]">{causeWords(c.cause)}</MonoLabel>
            </div>
        </TimelineItem>
    );
}

function Chronology({ rows, file, upper, last, levels, rel, when, testId, picked, onPick, actsFor }: {
    rows: readonly IntelRecordRow[]; file: IntelSubjectFile; upper: string | null; last: boolean; levels: readonly LevelName[];
    rel: (iso: string) => string; when: (iso: string) => string; testId: string;
    picked?: ReadonlySet<string>; onPick?: (id: string, on: boolean) => void; actsFor?: (r: IntelRecordRow) => RecordActs;
}) {
    const entries = withMoves(chronology(rows, file.withheld, { upper, last }), file.changes, { upper, lower: pageLower(rows), last, cut: file.changesCut === true });
    return (
        <Timeline label="The reporting timeline, newest first" className="sf-stagger">
            {entries.map((e) => (e.kind === 'move'
                ? <MoveEntry key={e.key} c={e.change} rel={rel} when={when} />
                : e.kind === 'moves-cut'
                ? <li key={e.key} data-moves-cut="" className="list-none px-2 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.08em] text-faint">Earlier moves of the threat assessment are not shown</li>
                : e.kind === 'record'
                ? <RecordEntry key={e.row.id} r={e.row} levels={levels} rel={rel} when={when} pick={picked && onPick ? { checked: picked.has(e.row.id), onChange: (on) => onPick(e.row.id, on) } : undefined} acts={actsFor?.(e.row)} />
                : (
                    <li key={e.key} data-withheld-entry={e.row.reason} className="list-none px-2 py-1.5" data-testid={`${testId}-withheld`}>
                        <WithheldRow
                            density="compact"
                            info={{
                                reason: WITHHELD_REASON_WORD[e.row.reason],
                                date: e.row.at,
                                kind: withheldKindWord(e.row.kind),
                                level: levels.find((l) => l.level === e.row.level)?.name ?? `Level ${e.row.level}`,
                                grantor: WITHHELD_GRANTOR,
                            }}
                        />
                    </li>
                )))}
        </Timeline>
    );
}

/**
 * The tag tool's toast counts the records the server changed, never the picks: a record deleted meanwhile is not counted. An
 * answer with no list names no number.
 */
function tagsAddedWords(answer: unknown): string {
    const changed = answer !== null && typeof answer === 'object' ? (answer as { ids?: unknown }).ids : undefined;
    if (!Array.isArray(changed)) return 'Tags added';
    return `Tags added to ${changed.length} ${changed.length === 1 ? 'record' : 'records'}`;
}

/**
 * intel:manage's record tools on The record: pick records on the page, then add tags, set the affiliation or delete them.
 * Each is the server's existing action (`intel:bulk_add_tags`, `intel:bulk_update_affiliation`,
 * `intel:bulk_delete_reports`, every one on intel:manage and in-org), and the page reads again after. A holder of
 * warrant:manage too may pick the file's advisories; those go to the same delete as `advisoryIds`, which the server judges
 * on warrant:manage row by row. Tags and the affiliation are a record's, so they are offered only while records are picked.
 */
/**
 * The affiliation's success words count what the server wrote (`{ ids }`, the org's records it changed), never the picks: a
 * pick that went meanwhile is named as no longer available. An answer without its ids claims no count.
 */
function affiliationSetWords(answer: unknown, pickedCount: number): string {
    const wrote = (answer as { ids?: unknown } | null)?.ids;
    if (!Array.isArray(wrote)) return 'Affiliation set';
    const n = wrote.length;
    const gone = pickedCount - n;
    const head = `Affiliation set on ${n} ${n === 1 ? 'record' : 'records'}`;
    return gone > 0 ? `${head} (${gone} ${gone === 1 ? 'was' : 'were'} no longer available)` : head;
}

function RecordTools({ picked, advisories, onDone, onClear }: { picked: ReadonlySet<string>; advisories: ReadonlySet<string>; onDone: () => void; onClear: () => void }) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const [mode, setMode] = useState<'tags' | 'affiliation' | null>(null);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const ids = [...picked];
    const advisoryIds = [...advisories];
    const chosen = ids.length + advisoryIds.length;
    /**
     * `gone` is what the act's ONE 404 means, said in its own words: Set affiliation and the tags answer it only when every
     * pick went (`assertWroteRow`; the tags through 066's answer), the delete as soon as one did, and then deletes nothing
     * (`readableRecords`). An act without `gone` keeps the generic words.
     */
    const act = async (action: string, payload: Record<string, unknown>, done: string | ((answer: unknown) => string), gone?: { title: string; description?: string }) => {
        setBusy(true);
        try {
            const answer: unknown = await rpcAction(action, payload);
            addToast(typeof done === 'string' ? done : done(answer), <i className="fa-solid fa-check" />, '', { variant: 'success' });
            setMode(null);
            setText('');
            onDone();
        } catch (e) {
            if (gone && (e as { code?: unknown } | null)?.code === 'RECORD_GONE') {
                // The ONE 404: a picked record went meanwhile (another tab, another officer). Drop the picks, read again.
                addToast(gone.title, <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error', ...(gone.description ? { description: gone.description } : {}) });
                setMode(null);
                setText('');
                onDone();
            } else {
                // An advisory about the reader (a stale tab offered it): trying again cannot help, so the server's words are said.
                const own = (e as { code?: unknown } | null)?.code === 'ADVISORY_OWN';
                addToast("That didn't save", <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error', description: own ? wordsOf(e, OWN_RECORD_WORDS.advisory) : 'Nothing was changed. Try again.' });
            }
        } finally {
            setBusy(false);
        }
    };
    const submit = () => {
        if (mode === 'tags') {
            const tags = [...new Set(text.split(',').map((t) => t.trim()).filter((t) => t !== ''))];
            if (tags.length > 0) void act('intel:bulk_add_tags', { reportIds: ids, tags }, tagsAddedWords, { title: 'Those records are no longer available.' });
        } else if (mode === 'affiliation' && text.trim() !== '') {
            void act('intel:bulk_update_affiliation', { reportIds: ids, affiliatedOrg: text.trim() }, (answer) => affiliationSetWords(answer, ids.length), { title: 'Those records are no longer available.' });
        }
    };
    const what = [
        ids.length > 0 ? `${ids.length} ${ids.length === 1 ? 'record' : 'records'}` : null,
        advisoryIds.length > 0 ? `${advisoryIds.length} ${advisoryIds.length === 1 ? 'advisory' : 'advisories'}` : null,
    ].filter(Boolean).join(' and ');
    const remove = async () => {
        const ok = await confirm({
            title: `Delete ${what}?`,
            message: 'They are removed from this file for good, and the threat assessment is worked out again. This is logged.',
            variant: 'danger',
            confirmText: 'Delete',
        });
        if (ok) {
            void act('intel:bulk_delete_reports', { ...(ids.length > 0 ? { reportIds: ids } : {}), ...(advisoryIds.length > 0 ? { advisoryIds } : {}) }, `${what} deleted`,
                { title: 'One or more of those records is no longer available.', description: 'Nothing was deleted.' });
        }
    };
    if (chosen === 0) return null;
    return (
        <div role="group" aria-label="Selected records" data-testid="record-tools" className="flex flex-wrap items-center gap-2 rounded-[10px] border border-accent-line bg-accent-soft px-3 py-2">
            <span className="text-[12.5px] font-semibold text-ink">{`${chosen} selected`}</span>
            {mode === null ? (
                <>
                    {ids.length > 0 && <ActionButton size="sm" variant="ghost" onClick={() => setMode('tags')}>Add tags</ActionButton>}
                    {ids.length > 0 && <ActionButton size="sm" variant="ghost" onClick={() => setMode('affiliation')}>Set affiliation</ActionButton>}
                    <ActionButton size="sm" variant="danger" loading={busy} onClick={() => void remove()}>Delete</ActionButton>
                    <ActionButton size="sm" variant="link" onClick={onClear} className="ml-auto">Clear selection</ActionButton>
                </>
            ) : (
                <form className="flex min-w-0 flex-1 flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
                    <input
                        autoFocus
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        maxLength={200}
                        aria-label={mode === 'tags' ? 'Tags to add, separated by commas' : AFFILIATION_LABEL}
                        placeholder={mode === 'tags' ? 'interdiction, stanton-l1' : 'Org name or Spectrum ID'}
                        className="min-w-[12rem] flex-1 rounded-[6px] border border-line bg-panel px-2.5 py-1.5 text-[12.5px] text-ink"
                    />
                    <ActionButton size="sm" variant="primary" type="submit" loading={busy}>{mode === 'tags' ? 'Add tags' : 'Set affiliation'}</ActionButton>
                    <ActionButton size="sm" variant="ghost" onClick={() => { setMode(null); setText(''); }}>Cancel</ActionButton>
                </form>
            )}
        </div>
    );
}

/** The file's advisories, picked for the record tools' delete (intel:manage and warrant:manage alone). */
function AdvisoryPicks({ rows, picked, onPick, when }: { rows: readonly IntelAdvisoryRow[]; picked: ReadonlySet<string>; onPick: (id: string, on: boolean) => void; when: (iso: string) => string }) {
    return (
        <section aria-labelledby="record-advisories-head" className="rounded-[12px] border border-line bg-panel px-3.5 py-2.5" data-testid="record-advisories">
            <h4 id="record-advisories-head" className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-accent">Advisories on this file</h4>
            <ul className="mt-1.5 flex flex-col">
                {rows.map((a) => (
                    <li key={a.id} className="flex items-start gap-2.5 border-b border-line-2 py-2 last:border-b-0">
                        <input
                            type="checkbox"
                            checked={picked.has(a.id)}
                            onChange={(e) => onPick(a.id, e.target.checked)}
                            aria-label={`Select the ${SEVERITY_WORD[a.severity].toLowerCase()} advisory of ${when(a.createdAt)}`}
                            data-advisory-pick={a.id}
                            className="mt-0.5 size-4 accent-[var(--sf-accent)]"
                        />
                        <span className="min-w-0 flex-1">
                            <span className="block text-[12.5px] leading-snug text-ink">{a.instruction ?? a.reason}</span>
                            <span className="mt-0.5 block font-mono text-[9.5px] uppercase tracking-[0.08em] text-mute">{`${SEVERITY_WORD[a.severity]} · ${a.open ? 'standing' : 'closed'} · ${when(a.createdAt)}`}</span>
                        </span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

const togglePick = (s: ReadonlySet<string>, rid: string, on: boolean): ReadonlySet<string> => {
    const next = new Set(s);
    if (on) next.add(rid); else next.delete(rid);
    return next;
};

export default function SubjectFile({ id, tab, onTab, onTabReplace, onIndex, onTag, canWatch, canManage, canCreate = false, canDeleteAdvisories = false, canReopen = false, onFile = null, onBulletin = null, canIssueAdvisory = false, override = null, onOpenWikiPage = null }: SubjectFileProps) {
    const { rpcAction } = useData();
    const { currentUser, hasPermission } = useAuth();
    const { addToast, confirm } = useNotification();
    const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
    const onPick = useCallback((rid: string, on: boolean) => setPicked((s) => togglePick(s, rid, on)), []);
    const [pickedAdvisories, setPickedAdvisories] = useState<ReadonlySet<string>>(() => new Set());
    const onPickAdvisory = useCallback((aid: string, on: boolean) => setPickedAdvisories((s) => togglePick(s, aid, on)), []);
    const [overriding, setOverriding] = useState(false);
    const [editing, setEditing] = useState<IntelRecordRow | null>(null);
    const [moving, setMoving] = useState<IntelRecordRow | null>(null);
    const [issuing, setIssuing] = useState(false);
    const [aiRun, setAiRun] = useState<AiRun>({ state: 'idle' });
    const { securityClearances } = useMembers();
    const levels = useMemo(() => securityClearances.map((c) => ({ level: c.level, name: c.name })), [securityClearances]);
    const { rel, when, clock } = useIntelTime();
    const now = useNow(60_000).getTime();
    const headRef = useRef<HTMLHeadingElement | null>(null);

    // The file (a 404 is the ONE gone answer: it drops what was shown); a reread keeps the file on screen until it lands.
    const read = useIntelRead<IntelSubjectFile>(`intel_subject&id=${encodeURIComponent(id)}`, landSubjectFile);
    const gone = read.status === 'error' && statusOf(read.error) === 404;
    const state = { status: read.status, file: gone ? null : read.data, gone };
    const { reread: readFile } = read;

    const [size, setSize] = usePageSize('intel-subject-record');
    // A later page of the record is bounded above by the cursor it was read with (`c:<cursor>`), kept against the page it
    // opened (`p:<its first record>`): the lowest of the bounds of the pages before it, each page's being the date of its last
    // record (`pageLower`). The server pages by filing, so a record filed late can leave a page's last row newer than the page
    // before's; the lowest keeps the spans apart, and a withheld row or a move dated between two pages is drawn on exactly
    // one.
    const [uppers, setUppers] = useState<Readonly<Record<string, string>>>({});
    const load = useCallback(async (cursor: string | null) => {
        const page = landRecordsPage(await apiService.getStateSubset(`intel_subject_records&id=${encodeURIComponent(id)}&limit=${size}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`));
        if (!page) throw new Error('bad records page');
        const lastRow = page.rows[page.rows.length - 1];
        setUppers((u) => {
            const next = { ...u };
            if (cursor !== null && u[`c:${cursor}`] !== undefined) next[`p:${page.rows[0]?.id ?? ''}`] = u[`c:${cursor}`];
            if (page.next !== null && lastRow) {
                const own = recordAt(lastRow);
                const above = cursor !== null ? u[`c:${cursor}`] : undefined;
                next[`c:${page.next}`] = above !== undefined && above < own ? above : own;
            }
            return next;
        });
        return page;
    }, [id, size]);
    const pages = useCursorPages<IntelRecordRow, string>(load, `${id}|${size}`);
    const { refresh, reload } = pages;

    // A change on this subject (or one that names none) reads the file again, and page 1 of the record in place.
    useEffect(() => {
        const on = (ev: Event) => {
            const d = (ev as CustomEvent<IntelUpdateDetail>).detail ?? {};
            if (d.subjectId && d.subjectId !== id) return;
            readFile();
            refresh();
        };
        window.addEventListener(INTEL_UPDATE_EVENT, on);
        return () => window.removeEventListener(INTEL_UPDATE_EVENT, on);
    }, [id, readFile, refresh]);

    const toTab = subjectTabOf;
    const goTab = (t: string) => onTab(toTab(t));
    const keyTab = (t: string) => (onTabReplace ?? onTab)(toTab(t));

    // The AI summary tab is this reader's only where `aiSummaryTabShown`: an address naming it for anyone else lands on the
    // assessment, replaced, once the file says so (hidden, never greyed).
    const aiShown = state.file ? aiSummaryTabShown(canManage, state.file.aiRead) : false;
    const aiAddressRefused = !!state.file && tab === 'ai' && !aiShown;
    useEffect(() => {
        if (aiAddressRefused) (onTabReplace ?? onTab)('assessment');
    }, [aiAddressRefused, onTab, onTabReplace]);
    const shownTab: SubjectTab = tab === 'ai' && !aiShown ? 'assessment' : tab;
    // The assessment names the newest record (its reference into The record) from page 1. Whatever brings it back while The
    // record holds a later page, page 1 is read again before paint, so it never names an older record as the newest, nor
    // draws a confident "none".
    const laterPage = pages.page > 1;
    useLayoutEffect(() => {
        if (shownTab === 'assessment' && laterPage) reload();
    }, [shownTab, laterPage, reload]);

    const [watchBusy, setWatchBusy] = useState(false);
    // The pin as written, until the file is read again (the server's word then stands).
    const [pinned, setPinned] = useState<{ file: IntelSubjectFile; watching: boolean } | null>(null);
    const watchingNow = state.file ? (pinned && pinned.file === state.file ? pinned.watching : state.file.watching) : false;
    const toggleWatch = async () => {
        if (!state.file) return;
        const watching = watchingNow;
        const at = state.file;
        setWatchBusy(true);
        try {
            await rpcAction(watching ? 'intel:unwatch' : 'intel:watch', { subjectId: id });
            setPinned({ file: at, watching: !watching });
        } catch {
            addToast(watching ? "Couldn't stop watching" : "Couldn't watch this subject", <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error' });
        } finally {
            setWatchBusy(false);
        }
    };

    // One record, deleted (intel:manage): the confirm first; the server's words when it refuses.
    const deleteRecord = async (r: IntelRecordRow) => {
        const ok = await confirm({
            title: 'Delete this record?',
            message: r.state === 'accepted'
                ? 'It is removed from this file for good, and the threat assessment is worked out again. This is logged.'
                : 'It is removed from this file for good. This is logged.',
            variant: 'danger',
            confirmText: 'Delete',
        });
        if (!ok) return;
        try {
            await rpcAction('intel:delete_report', { reportId: r.id });
            addToast('Record deleted', <i className="fa-solid fa-check" />, '', { variant: 'success' });
            reload();
            readFile();
        } catch (err) {
            addToast(wordsOf(err, "That record wasn't deleted"), <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error' });
        }
    };

    // The filer's own waiting report, taken back (`intel:withdraw_report`): it stays on the file, marked withdrawn.
    const withdrawRecord = async (r: IntelRecordRow) => {
        const noun = r.kind === 'encounter' ? 'encounter' : 'report';
        const ok = await confirm({
            title: `Withdraw this ${noun}?`,
            message: 'It leaves the review queue and stays on this file marked withdrawn. You can file it again.',
            confirmText: 'Withdraw',
        });
        if (!ok) return;
        try {
            await rpcAction('intel:withdraw_report', { reportId: r.id });
            addToast(noun === 'encounter' ? 'Encounter withdrawn' : 'Report withdrawn', <i className="fa-solid fa-check" />, '', { variant: 'success' });
            // An officer's questions on it close with it, so the filer's inbox reads again.
            requestInboxRefresh();
            reload();
            readFile();
        } catch (err) {
            addToast(wordsOf(err, `That ${noun} wasn't withdrawn`), <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error' });
        }
    };

    // A decided report back to review: the confirm says what follows; the server's words when it refuses (decided again
    // meanwhile, gone).
    const reopenRecord = async (r: IntelRecordRow) => {
        const ok = await confirm({
            title: 'Reopen this report?',
            message: r.state === 'accepted'
                ? 'It goes back to the review queue, stops counting toward the threat assessment until it is decided again, and its filer is told.'
                : 'It goes back to the review queue and its filer is told.',
            confirmText: 'Reopen',
        });
        if (!ok) return;
        try {
            await rpcAction('intel:reopen_report', { reportId: r.id });
            addToast('Report reopened', <i className="fa-solid fa-check" />, '', { variant: 'success' });
            reload();
            readFile();
        } catch (err) {
            addToast(wordsOf(err, "That report wasn't reopened"), <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error' });
        }
    };

    // The AI summary: the server writes it from what the generator clears, then the file is read again. Its run is said on
    // its tab: running, refused in the server's words (Try again), or not set up.
    const generateRead = async () => {
        if (aiRun.state === 'running') return;
        setAiRun({ state: 'running' });
        try {
            await rpcAction('intel:generate_summary', { subjectId: id });
            setAiRun({ state: 'idle' });
            addToast('AI summary generated', <i className="fa-solid fa-check" />, '', { variant: 'success' });
            readFile();
        } catch (err) {
            setAiRun(aiRunFailed(err, wordsOf(err, "The summary wasn't generated. Try again.")));
        }
    };

    const copyHandle = async (handle: string) => {
        try {
            await navigator.clipboard.writeText(handle);
            addToast('Handle copied', <i className="fa-solid fa-check" />, '', { variant: 'success' });
        } catch {
            addToast("Couldn't copy the handle", <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error', description: 'Select it on the page and copy it.' });
        }
    };

    const file = state.file;
    const crumbs = [
        { label: INTEL_NAV.label, onClick: onIndex, hideNarrow: true },
        { label: 'Index', onClick: onIndex },
        { label: file ? file.subject.handle : 'Subject file' },
    ];
    if (!file) {
        return (
            <div className="h-full overflow-y-auto bg-ground" data-testid="intel-subject-file" data-state={state.gone ? 'gone' : state.status}>
                <PageBar pageGutter icon={INTEL_NAV.icon} crumbs={crumbs} />
                <PageBody className="py-6">
                    {state.status === 'loading' && <IntelSkeleton rows={5} label="Reading the file" />}
                    {state.status === 'error' && (
                        <div className="flex flex-col items-start gap-3 rounded-[12px] border border-line bg-panel px-5 py-4">
                            <IntelUnavailable what="this file" words={state.gone ? INTEL_GONE_WORDS.subject : null} onRetry={state.gone ? undefined : read.retry} testId="subject-unavailable" />
                            {state.gone && <ActionButton size="sm" variant="ghost" onClick={onIndex}>Back to the Index</ActionButton>}
                        </div>
                    )}
                </PageBody>
            </div>
        );
    }

    const a = file.assessment;
    const subjectRef: IntelSubjectRef = { id: file.subject.id, kind: file.subject.kind, handle: file.subject.handle };
    const word = checkedWord(a);
    const hue = standingHue(word);
    const lead = leadAdvisory(file.advisories);
    const newest = pages.page === 1 && pages.rows.length > 0 ? Date.parse(pages.rows[0].occurredAt ?? pages.rows[0].createdAt) : NaN;
    const live = word === 'hostile' && Number.isFinite(newest) && now - newest <= DAY_MS;
    const score = a.state === 'checked' ? a.score : null;
    const scale = word && score !== null ? dialScale(score, word) : null;
    const decay = a.state === 'checked' ? decaySegments(a.path) : null;
    const tags = [...new Set(pages.page === 1 ? pages.rows.flatMap((r) => r.tags) : [])].slice(0, 8);
    const moved = a.state === 'checked' ? lastMoveLine(file.changes, a.word, when) : null;
    const chart = stepChart(file.changes, a, now);
    const openAdvisories = file.advisories.filter((x) => x.open).length;
    const pickableAdvisories = file.advisories.filter((x) => !aboutReader(x, currentUser?.rsiHandle, hasPermission));
    // The newest record the reader can read, named on the assessment as a reference into The record (never a timeline):
    // page 1's first row, or in words why there is none to name (still reading, not read, none yet). Never a confident
    // "none" for a read that failed.
    const newestRow = pages.page === 1 ? pages.rows[0] : undefined;
    const newestWords = newestRow
        ? `${recordKindOf(newestRow.kind, newestRow.origin).word}, ${rel(newestRow.occurredAt ?? newestRow.createdAt)}`
        : pages.status === 'error' ? 'Could not be read' : pages.status === 'ready' && pages.page === 1 ? 'None yet' : 'Reading';
    const pageUpper = pages.page === 1
        ? null
        : uppers[`p:${pages.rows[0]?.id ?? ''}`] ?? (pages.rows[0] ? recordAt(pages.rows[0]) : null);
    const recordsTotal = file.records;
    // The mover must clear it, never read it only as its filer (the server's own rule).
    const mayMove = (r: IntelRecordRow): boolean => canReopen && movable(r) && clearsDraws(intelReaderOf(currentUser), { level: r.level, markers: r.markers.map((m) => m.id) });
    const actsFor = (r: IntelRecordRow): RecordActs => ({
        ...(canCreate && canEditRecord(r, canManage) ? { onEdit: () => setEditing(r) } : {}),
        ...(canCreate && r.own && r.state === 'unverified' && (r.kind === 'report' || r.kind === 'encounter') ? { onWithdraw: () => { void withdrawRecord(r); } } : {}),
        ...(canReopen && reopenable(r) ? { onReopen: () => { void reopenRecord(r); } } : {}),
        ...(mayMove(r) ? { onMove: () => setMoving(r) } : {}),
        ...(canManage ? { onDelete: () => { void deleteRecord(r); } } : {}),
        ...(r.own && r.state === 'unverified' ? { questions: true } : {}),
    });

    return (
        <div className="h-full overflow-y-auto bg-ground" data-testid="intel-subject-file" data-state="ready" data-word={word ?? 'not-checked'}>
            {fileTaped(word, file.withheld) && <div aria-hidden="true" data-file-tape="" className="sf-tape sf-tape-risk h-1.5" />}
            <PageBar pageGutter
                icon={INTEL_NAV.icon}
                crumbs={crumbs}
                actions={(
                    // The acts every reader of the file may use, then the two the shell offers where it would (the primary last).
                    <span className="flex flex-wrap items-center gap-2" data-testid="subject-acts">
                        <ActionButton size="sm" variant="ghost" aria-label="Copy handle" title="Copy handle" onClick={() => void copyHandle(file.subject.handle)} icon={<i className="fa-solid fa-copy text-[11px]" aria-hidden="true" />} data-testid="subject-copy-handle" />
                        {canWatch && (
                            <ActionButton size="sm" variant="ghost" loading={watchBusy} aria-pressed={watchingNow} onClick={() => void toggleWatch()} icon={<i className="fa-solid fa-thumbtack text-[11px]" aria-hidden="true" />} data-testid="subject-watch">
                                {watchingNow ? 'Watching' : 'Watch'}
                            </ActionButton>
                        )}
                        {onBulletin && (
                            <ActionButton size="sm" variant="ghost" onClick={() => onBulletin({ id: file.subject.id, kind: file.subject.kind, handle: file.subject.handle })} icon={<i className="fa-solid fa-tower-broadcast text-[11px]" aria-hidden="true" />} data-testid="subject-act-bulletin">
                                Raise bulletin
                            </ActionButton>
                        )}
                        {canIssueAdvisory && (
                            // The shell's rule: File report is the primary, Issue advisory for a reader who cannot file.
                            <ActionButton size="sm" variant={onFile ? 'ghost' : 'primary'} onClick={() => setIssuing(true)} icon={<i className="fa-solid fa-triangle-exclamation text-[11px]" aria-hidden="true" />} data-testid="subject-act-advisory">
                                Issue advisory
                            </ActionButton>
                        )}
                        {onFile && (
                            <ActionButton size="sm" variant="primary" onClick={() => onFile({ subject: subjectRef })} icon={<i className="fa-solid fa-file-shield text-[11px]" aria-hidden="true" />} data-testid="subject-act-file">
                                File report
                            </ActionButton>
                        )}
                    </span>
                )}
            />
            <PageBody className="flex flex-col gap-5 pb-8 pt-5">
                <section aria-label="The subject" data-testid="subject-head" className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] lg:items-start">
                    <div className="flex min-w-0 items-start gap-4 lg:pt-2">
                        <span aria-hidden="true" className="inline-flex size-14 shrink-0 items-center justify-center rounded-[12px] border border-line bg-well text-[20px] text-mute">
                            <i className={`fa-solid ${file.subject.kind === 'org' ? 'fa-building' : 'fa-user'}`} />
                        </span>
                        <div className="flex min-w-0 flex-col gap-2">
                            <MonoLabel size="xs" tone="faint">{KIND_WORD[file.subject.kind]}</MonoLabel>
                            <span className="break-all font-mono text-[26px] font-semibold leading-tight text-ink">{file.subject.handle}</span>
                            <p className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-mute">
                                {`${recordsTotal.toLocaleString('en-GB')} ${recordsTotal === 1 ? 'record' : 'records'} you can read · on file since ${when(file.subject.createdAt)}`}
                            </p>
                            {tags.length > 0 && (
                                <p className="flex flex-wrap gap-1.5">
                                    {tags.map((t) => (
                                        <button key={t} type="button" onClick={() => onTag(t)} className="rounded-[5px] border border-line bg-panel px-2 py-1 font-mono text-[10.5px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink">{`#${t}`}</button>
                                    ))}
                                </p>
                            )}
                        </div>
                    </div>
                    <section aria-labelledby="threat-head" className="min-w-0 rounded-[12px] border border-line bg-panel" data-testid="subject-verdict">
                        <header className="flex items-baseline justify-between gap-3 border-b border-line-2 px-4 py-2.5">
                            <MonoLabel as="h2" id="threat-head" size="sm" tone="accent" weight="semibold">Threat assessment</MonoLabel>
                            {a.state === 'checked' && a.computedAt && <MonoLabel size="sm" tone="faint" className="tracking-[0.08em]">{`Recomputed ${clock(a.computedAt)}`}</MonoLabel>}
                        </header>
                        <div className="grid grid-cols-1 gap-4 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(9rem,13rem)]">
                            <div className="flex min-w-0 items-center justify-between gap-4" data-testid="subject-hero">
                                <div className="flex min-w-0 flex-col gap-2">
                                    <StandingMark standing={word} size="lg" live={live} detail={heroDetail(a)} data-testid="subject-standing" />
                                    {moved && (
                                        <MonoLabel as="p" size="sm" tone={moved.way === 'up' ? 'mute' : 'dim'} className="flex items-center gap-1.5 tracking-[0.08em]" data-testid="subject-moved">
                                            <i aria-hidden="true" className={`fa-solid ${moved.way === 'up' ? 'fa-arrow-up' : moved.way === 'down' ? 'fa-arrow-down' : 'fa-minus'} text-[9px]`} />
                                            {moved.text}
                                        </MonoLabel>
                                    )}
                                </div>
                                {scale && (
                                    <Dial key={a.state === 'checked' ? a.computedAt ?? 'x' : 'x'} value={score ?? 0} max={scale.max} needle={scale.needle} tone={DIAL_TONE[hue]} size={64} label={`Score ${score}${scale.needle !== undefined ? `, the threshold is ${scale.needle}` : ''}`} className="shrink-0">
                                        <span className="font-mono text-[15px] font-bold text-ink">{score}</span>
                                    </Dial>
                                )}
                            </div>
                            <div className="flex min-w-0 flex-col gap-3 sm:border-l sm:border-line-2 sm:pl-4">
                                <div className="flex flex-col gap-1.5">
                                    <MonoLabel size="xs" tone="faint">Confidence</MonoLabel>
                                    {a.state === 'checked' && a.confidence === null
                                        ? <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">Above your clearance</span>
                                        : <ConfidencePips step={a.state === 'checked' ? a.confidence : null} detail={a.state === 'checked' && a.reporters !== null ? `${a.reporters} independent ${a.reporters === 1 ? 'reporter' : 'reporters'}` : undefined} />}
                                </div>
                                <div className="flex min-w-0 flex-col gap-1.5">
                                    <MonoLabel size="xs" tone="faint">Freshness</MonoLabel>
                                    {decay ? (
                                        <WindowRail
                                            variant="decay"
                                            startsAt={decay.startsAt}
                                            segments={decay.segments}
                                            now={now}
                                            label={a.state === 'checked' && a.nextStepAt ? `Steps down ${rel(a.nextStepAt)}, resting at ${WORD_LABEL[decay.last]}` : `Rests at ${WORD_LABEL[decay.last]}`}
                                            remaining={a.state === 'checked' && a.nextStepAt ? rel(a.nextStepAt) : undefined}
                                        />
                                    ) : (
                                        <span className="text-[12px] text-mute">{a.state !== 'checked' ? 'Not checked' : a.path === null ? 'Above your clearance' : a.held ? 'Held by an open advisory' : 'No step due'}</span>
                                    )}
                                </div>
                            </div>
                        </div>
                        {chart && (
                            <div className="border-t border-line-2 px-4 py-3">
                                <WordOverTime chart={chart} when={when} />
                            </div>
                        )}
                    </section>
                </section>

                <TabStrip
                    aria-label="File pages"
                    idPrefix="subject-file"
                    value={shownTab}
                    onChange={goTab}
                    onKeySelect={keyTab}
                    items={[
                        { key: 'assessment', label: 'The assessment' },
                        { key: 'record', label: 'The record', badge: recordsTotal > 0 ? recordsTotal.toLocaleString('en-GB') : undefined },
                        { key: 'associates', label: 'Associates', testId: 'subject-tab-associates' },
                        ...(aiShown ? [{ key: 'ai', label: 'AI summary', testId: 'subject-tab-ai' }] : []),
                    ]}
                />

                <div id="subject-file-panel" role="tabpanel" aria-labelledby={`subject-file-tab-${shownTab}`} className="flex flex-col gap-5">
                    {/* The strongest open advisory heads every other tab; the assessment lists them all, with their acts. */}
                    {lead && shownTab !== 'assessment' && (
                        <Banner
                            tone={SEVERITY_TONE[lead.severity] === 'info' ? 'info' : SEVERITY_TONE[lead.severity] === 'warn' ? 'warn' : 'risk'}
                            variant="boxed"
                            icon={<i className="fa-solid fa-triangle-exclamation" />}
                            title={`Standing advisory · ${SEVERITY_WORD[lead.severity]}${lead.instruction ? `: ${lead.instruction}` : ''}`}
                            data-testid="subject-advisory"
                        >
                            <span className="block">{lead.reason}</span>
                            <span className="mt-1 block font-mono text-[10px] uppercase tracking-[0.08em]">
                                {[lead.foreign ? `From ${lead.sourceLabel ?? 'a partner'}` : lead.issuedBy ? `Issued by ${lead.issuedBy.name}` : null, `on ${when(lead.createdAt)}`, lead.reviewDueAt ? `review due ${when(lead.reviewDueAt)}` : null].filter(Boolean).join(' · ')}
                            </span>
                        </Banner>
                    )}

                    {shownTab === 'assessment' && (
                        // The read on the subject, with no timeline (that is The record's): the advisories in force and how the word
                        // was reached, beside the facts. The newest record is named only as a reference into The record.
                        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]" data-testid="subject-assessment">
                            <div className="flex min-w-0 flex-col gap-5">
                                <SubjectAdvisories rows={file.advisories} cut={file.advisoriesMeta?.saturated === true} now={now} onChanged={readFile} />
                                <VerdictWorking assessment={a} overrideBy={file.overrideBy} when={when} clock={clock} {...(override ? { onOverride: () => setOverriding(true) } : {})} />
                            </div>
                            <aside className="flex flex-col gap-4" aria-label="On this file">
                                <section aria-labelledby="hold-head" className="rounded-[12px] border border-line bg-panel px-3.5 py-3" data-testid="subject-hold">
                                    <h3 id="hold-head" className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-accent">What you can read</h3>
                                    <dl className="mt-2 flex flex-col text-[12.5px]">
                                        <div className="flex items-baseline justify-between gap-3 border-b border-line-2 py-1.5" data-testid="subject-newest">
                                            <dt className="text-ink-2">Newest record</dt><dd className="font-mono text-[11px] text-ink">{newestWords}</dd>
                                        </div>
                                        {[
                                            ['Records', recordsTotal.toLocaleString('en-GB')],
                                            ['Open advisories', `${openAdvisories}${file.advisoriesMeta?.saturated ? '+' : ''}`],
                                            ['Bulletins', `${file.bulletins.length}${file.bulletinsMeta?.saturated ? '+' : ''}`],
                                            ['Open tasks', `${file.tasks.length}${file.tasksMeta?.saturated ? '+' : ''}`],
                                        ].map(([k, v]) => (
                                            <div key={k} className="flex items-baseline justify-between gap-3 border-b border-line-2 py-1.5">
                                                <dt className="text-ink-2">{k}</dt><dd className="font-mono text-[11px] text-ink">{v}</dd>
                                            </div>
                                        ))}
                                        <div className="flex items-baseline justify-between gap-3 py-1.5">
                                            <dt className={file.above > 0 ? 'text-risk' : 'text-ink-2'}>Withheld from you</dt>
                                            <dd className={cx('font-mono text-[11px]', file.above > 0 ? 'text-risk' : 'text-ink')}>{file.above.toLocaleString('en-GB')}</dd>
                                        </div>
                                    </dl>
                                    <ActionButton size="sm" variant="link" onClick={() => goTab('record')} className="mt-1.5" data-testid="subject-open-record">Open the record</ActionButton>
                                </section>
                                {file.citedBy && file.citedBy.pages.length > 0 && <CitedBy cited={file.citedBy} when={when} onOpen={onOpenWikiPage} />}
                            </aside>
                        </div>
                    )}

                    {shownTab === 'associates' && (
                        <SubjectAssociates
                            id={id}
                            kind={file.subject.kind}
                            onAdd={onFile ? () => onFile(file.subject.kind === 'org' ? { affiliatedOrg: file.subject.handle } : { subject: subjectRef, onAffiliation: true }) : null}
                        />
                    )}

                    {shownTab === 'ai' && (
                        <div className="max-w-[60rem]" data-testid="subject-ai">
                            <AiRead read={file.aiRead} when={when} onGenerate={canManage ? () => { void generateRead(); } : null} run={aiRun} />
                        </div>
                    )}

                    {shownTab === 'record' && (
                        <section aria-labelledby="record-head" className="flex flex-col gap-3" data-testid="subject-record">
                            <h3 id="record-head" ref={headRef} tabIndex={-1} className="sr-only">{`The record, page ${pages.page}`}</h3>
                            {canManage && (
                                <RecordTools
                                    picked={picked}
                                    advisories={pickedAdvisories}
                                    onClear={() => { setPicked(new Set()); setPickedAdvisories(new Set()); }}
                                    onDone={() => { setPicked(new Set()); setPickedAdvisories(new Set()); reload(); readFile(); }}
                                />
                            )}
                            {canManage && canDeleteAdvisories && pickableAdvisories.length > 0 && (
                                <AdvisoryPicks rows={pickableAdvisories} picked={pickedAdvisories} onPick={onPickAdvisory} when={when} />
                            )}
                            <div className="rounded-[12px] border border-line bg-panel p-2">
                                {pages.status === 'loading' && pages.rows.length === 0 && <IntelSkeleton rows={5} label="Reading the record" />}
                                {pages.status === 'error' && <IntelUnavailable what={pages.rows.length > 0 ? 'the next page' : 'the record'} onRetry={pages.retry} className="px-2 py-1.5" />}
                                {pages.status === 'ready' && pages.rows.length === 0 && file.withheld.length === 0 && file.changes.length === 0 && <p className="px-2 py-1.5 text-[12.5px] text-mute">Nothing on this file is yours to read yet.</p>}
                                {(pages.rows.length > 0 || (pages.status === 'ready' && (file.withheld.length > 0 || file.changes.length > 0))) && (
                                    <div key={pages.page} className="animate-rise">
                                        <Chronology rows={pages.rows} file={file} upper={pageUpper} last={!pages.hasOlder} levels={levels} rel={rel} when={when} testId="record" actsFor={actsFor} {...(canManage ? { picked, onPick } : {})} />
                                    </div>
                                )}
                            </div>
                            {(pages.rows.length > 0 || pages.page > 1) && (
                                <Pager
                                    page={pages.page}
                                    pages={null}
                                    total={recordsTotal}
                                    hasNext={pages.hasOlder}
                                    busy={pages.status === 'loading'}
                                    noun="records"
                                    nounOne="record"
                                    words="time"
                                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                                    size={size}
                                    onSize={setSize}
                                    focusRef={headRef}
                                    label="Record pages"
                                />
                            )}
                            {file.above > 0 && (
                                <p className="text-[11.5px] text-faint" data-testid="subject-record-above">
                                    {`${file.above.toLocaleString('en-GB')} ${file.above === 1 ? 'record is' : 'records are'} above your clearance. Each keeps its place, its date and its count${file.withheldMeta?.saturated ? '; the newest 50 are shown in place' : ''}.`}
                                </p>
                            )}
                        </section>
                    )}
                </div>
            </PageBody>
            {/* The reader's marking closes the file as the shell's opens it. */}
            <div className="border-t border-line" data-testid="subject-marking-foot">
                <IntelMarking marking={readingMarking(currentUser)} />
            </div>
            {overriding && override && (
                <OverrideDialog subjectId={id} handle={file.subject.handle} assessment={a} access={override} onClose={() => setOverriding(false)} onDone={readFile} />
            )}
            {editing && (
                <EditReportModal
                    record={editing}
                    subject={subjectRef}
                    manage={canManage}
                    onMove={mayMove(editing) ? () => { setMoving(editing); setEditing(null); } : null}
                    onClose={() => setEditing(null)}
                    onSaved={() => { reload(); readFile(); }}
                />
            )}
            {moving && (
                <MoveReportModal record={moving} from={subjectRef} readsIndex={canWatch} onClose={() => setMoving(null)} onMoved={() => { reload(); readFile(); }} />
            )}
            {issuing && canIssueAdvisory && (
                <AdvisoryModal open subject={{ id: file.subject.id, kind: file.subject.kind, handle: file.subject.handle }} onClose={() => setIssuing(false)} onSaved={readFile} />
            )}
        </div>
    );
}
