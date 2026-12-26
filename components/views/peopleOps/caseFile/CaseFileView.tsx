import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Banner, Chip, MonoLabel, Panel, Segmented, Select, SkeletonRows, StatusChip, type ChipTone } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import SealBand from '../../../shared/ui/surface/SealBand';
import Timeline, { TimelineItem } from '../../../shared/ui/surface/Timeline';
import { cx } from '../../../shared/ui/surface/cx';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { PageBar } from '../../../shared/ui';
import { type ChipMember } from '../../../shared/MemberPick';
import { GLASS_REASON_MAX, GLASS_REASON_MIN, OUTCOME_REASON_MAX, TRANSFER_REASON_MAX, stageMovesOf } from '../../../../lib/peopleOps';
import { PEOPLE_OPS_UPDATE_EVENT, type PeopleOpsUpdateDetail } from '../../../../lib/peopleOpsRealtime';
import type { CaseListRow, PeopleInterviewRow, TransferLeadStage } from '../../../../lib/peopleOpsReads';
import { DECIDE_UNREADABLE } from '../../../../lib/hireFollowUps';
import type { User } from '../../../../types';
import { caseKindWord, caseStageWords, tierWord } from '../peopleOpsWords';
import { ReadFailed } from '../ReadFailed';
import { answerDataOf, wordsOf, type InterviewSheetView, type PipelineStageView, type RecruitmentRowView } from '../peopleOpsClient';
import { PEOPLE_CASE_GONE } from '../../../../lib/peopleOpsReads';
import { atFinalStage, capacityWords, cooldownWords, interviewLine, isInternalCard, nextStageOf } from '../recruitment/recruitmentModel';
import type { HeldPosition } from '../recruitment/RecruitmentDialogs';
import { DeclineFields } from '../recruitment/DecideParts';
import { declinePayloadOf, declineToastWords, firstNameOf, placementPermsOf, acceptToastWords } from '../recruitment/decideModel';
import CaseInterviews from '../interviews/CaseInterviews';
import type { TrackView } from '../onboarding/onboardingModel';
import ApplicationSteps from './ApplicationSteps';
import { interviewHeldAt, stageVerb, verdictWords } from './applicationStages';
import { DecideBox, DecidedOutcome, type AcceptMade, type TrackRead } from './DecideBox';
import InterviewResult from './InterviewResult';
import { useInterviewResult } from './useInterviewResult';
import ScreeningBackground from './ScreeningBackground';
import {
    ENTRY_MESSAGE_MAX, LOG_FILTERS, OUTCOME_WORDS, caseRef, decisionsFor, headerFacts, invitesToInterview, shortDate,
    OVERRIDE_RECUSAL_LABEL, TRANSFER_LEAD_ACTION, answeredCaseId, isOpenCase, isUndecided, isWithCourt, readCaseId, respondByWords, responseOf, tierLine, transferDeclineConsequence,
    transferLeadAnswer, withheldFileOffersAct,
    type CaseEntryView, type CaseFileView as CaseFileData, type CaseRead, type Decision, type DecisionKey, type FullCaseRead, type LogFilter, type SubjectCaseRead,
} from './caseFileModel';
import { fileEntries, leadAnswersOf, nowOf, procedureOf, settledStageMove, stepVerb, type PipelineRead } from './caseProcedure';
import ProcedureView, { NowBox } from './CaseSteps';
import { ENTRY_ICON, shortWhen } from './caseLogWords';
import { AppealDialog, CaseAccessSection, FindingDialog, ReasonDialog, VettingDialog, type AddingRow, type Picked } from './CaseDialogs';
import { OverrideRecusalDialog } from './OverrideRecusal';
import { recusalKindWord, recusalStageWords } from '../withheldRecusal';
import { recusedWhyWords } from '../../../../lib/recusalWords';
import GiveCase, { CASE_GIVEN_WORDS } from './GiveCase';
import VettingChecks from './VettingChecks';
import { useVettingChecks } from './useVettingChecks';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { Field, TextArea } from '../../../shared/ui';
import TransferLeadFile from './TransferLeadFile';
import SponsorAskFile from './SponsorAskFile';
import SponsorAnswer from '../needsYou/SponsorAnswer';
import { SPONSOR_ASK_LINE } from '../needsYou/needsYouModel';
import { TRANSFER_COMMENTS_HINT, TRANSFER_DECLINE_HINT } from '../needsYou/needsYouModel';
import { requestInboxRefresh } from '../../../../lib/inboxRefresh';

/** The record title: 26px bold, 24 below sm; the file's one h1. */
const RECORD_TITLE = 'text-[24px] sm:text-[26px] font-bold leading-tight tracking-[-0.01em] text-ink';

/**
 * The case file (1i, 15i, 16f; a record page at `?view=people-ops&case=<uuid>`). PageBar crumbs People Ops › Casework › C-… (`case=` an id, or a withheld row's
 * handle); ONE header line (kind, subject, reference, opened, day, the court's line while it has the case, the tier and how many may open it, Manage access); the
 * subject's record and, for an `intel:view` reader, the screening panel; the log as one Timeline (Everything · Shown to the subject · Internal only), every entry
 * naming its author and fixed after 15 minutes; the composer (Note · Statement · Link, internal chosen while writing). A case read as its row, withheld, the subject's
 * own view, or a unit lead's view of a transfer (TransferLeadFile, crumbs People Ops › Needs you) draw what that answer carries and nothing more; a withheld case's
 * reference is never drawn (it is the one a fine's ledger line names, so it would tie the case to its subject). Every content surface carries the capture marking so a
 * screenshot leaves it out. A re-read that fails keeps the record on screen and says "Couldn't refresh".
 *
 * An entry posted or edited shows at once, marked as sending, and goes back with the server's words on a refusal (a posted
 * one into the composer); the read after it still runs, but nothing waits on it. Who can open the case is a card in the
 * dossier over a wide dialog (Manage access opens it), someone added drawn at once the same way.
 */

export interface ApplicationSupport {
    readPipeline: (file: CaseFileData) => Promise<{ stages: PipelineStageView[]; row: RecruitmentRowView | null }>;
    loadInterviews?: (caseId: string) => Promise<PeopleInterviewRow[]>;
    onSchedule?: () => void;
    positionsOf: (userId: number) => readonly HeldPosition[];
    memberCount: number | null | undefined;
    memberLimit: number | null | undefined;
    cooldownDays: number | null;
    onAdvertise?: () => void;
    /** The interviews held in place: the sheet, the names, who may lead, the confirm and Reschedule's form. Absent: the line only. */
    interviewKit?: InterviewKit;
    /** The applicant's standing with this org (`user_detail`), for the screening stage's background. */
    loadDetail?: (userId: number) => Promise<User | null>;
    /** The cases about the applicant this viewer may read (`member_casework`), for the background. */
    loadCasework?: (memberId: number) => Promise<CaseListRow[]>;
    /**
     * The one onboarding track an accept opened, by the id the case read carries (`people_onboarding?id=`), for the decided
     * stage's probation day; null when it is no longer open.
     */
    loadTrack?: (trackId: string) => Promise<{ track: TrackView; checklist: number } | null>;
    /** Opens Onboarding (its readers only); absent, hidden. */
    onOpenOnboarding?: () => void;
    /** Opens the org's onboarding settings (hr:admin only); absent, hidden. */
    onChangeOnboarding?: () => void;
    /** The member's unit and rank now ("Medical Wing · Recruit"), for an accepted application; null when neither is set. */
    memberLine?: (userId: number) => string | null;
    /** Opens the applicant's member record where it opens for this viewer and they are not a Client; else undefined (no link). */
    openRecordOf?: (userId: number) => (() => void) | undefined;
}

/** What the interviews need to be held, read and changed in the case file (CaseInterviews' own props, lent by the page). */
export interface InterviewKit {
    loadSheet: (id: string) => Promise<InterviewSheetView>;
    protocolOf: (templateId: number | null) => { name: string; questions: number } | null;
    nameOf: (userId: number) => string;
    loadInterviewers: () => Promise<Array<{ id: number; name: string }>>;
    confirm: (o: { title: string; message: string; confirmText: string; variant: 'danger' }) => Promise<boolean>;
    onReschedule: (row: PeopleInterviewRow) => void;
    timeZone?: string;
}

export interface CaseFileProps {
    caseId: string;
    now: number;
    selfId: number | null;
    /** The viewer holds this permission (through the ladder); a control they may not use is hidden. */
    can: (permission: string) => boolean;
    load: (caseId: string, before: string | null) => Promise<CaseRead>;
    act: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    /** People Ops' landing: the first crumb opens it. Absent (a member who opens a case without People Ops): it opens nothing. */
    onPeopleOps?: () => void;
    onCasework: () => void;
    /** Needs you: the lead and sponsor views' middle crumb (where they answer from). Absent: that crumb is not drawn. */
    onNeedsYou?: () => void;
    /** The org's members (Clients left out), for the composer's Statement by and the access list's add; searched by name or handle. */
    members: readonly ChipMember[];
    /** The org's clearance levels with their numeric level (the Decide box offers only those under the viewer's ceiling). */
    clearances: readonly (Picked & { level: number })[];
    ranks: readonly Picked[];
    units: readonly Picked[];
    finances: boolean;
    government: boolean;
    readSeats?: (memberId: number) => Promise<Picked[]>;
    readAccounts?: () => Promise<Picked[]>;
    /** Who may own a case (Give on an unowned Restricted case's row, hr:manager); absent: no Give. */
    readOfficers?: () => Promise<Picked[]>;
    /**
     * An application's own acts and reads, lent by its page (the Recruitment row's, on the application's file): the org's stages
     * and the card's stage, its interviews, the Accept and Decline dialogs' facts, and Schedule where the v15 form can open.
     */
    application?: ApplicationSupport;
    onOpenLink?: (link: { source: string; id: string }) => void;
    /** The subject's card beside the allegation (service, prior cases, open the record); null when there is nobody to draw. */
    subject?: (file: CaseFileData) => React.ReactNode;
    /** The screening panel (SubjectChip and standing), for an intel:view reader. */
    screening?: (file: CaseFileData) => React.ReactNode;
    caseRailActions?: (file: CaseFileData, canWrite: boolean) => React.ReactNode;
    /** The finding dialog (the full file) and the subject's own view. */
    findingActions?: (file: CaseFileData | SubjectCaseRead) => React.ReactNode;
    onToast?: (words: string, tone: 'success' | 'error') => void;
    /**
     * False when the file is mounted inside a record view that carries its own bar (the console's Bans page, ConsoleRecord):
     * People Ops' crumbs are not drawn there, and the way back is that bar's. Default true.
     */
    bar?: boolean;
}

/**
 * `ended`: a re-read answered the ONE 404 over a lead's view of a transfer (it was decided, or no longer waits on a unit they
 * lead): the view is kept, so the page says that in its own words with its Needs you crumb, and a lead's own Decline stays said.
 */
type Load = { status: 'loading' | 'ready' | 'error' | 'gone'; read: CaseRead | null; refreshFailed: boolean; olderFailed: boolean; ended?: boolean };
/** The read's ONE 404 (missing, another org's, or one you may not see), said in its words with nothing to retry. */
export const CASE_GONE_WORDS = PEOPLE_CASE_GONE;
/** An unowned Restricted case read as its row: who takes it on (taking needs full access; a manager gives it). */
export const ROW_UNOWNED_WORDS = 'Nobody owns it yet. Someone on its list can take it on, or People Ops can give it to someone.';
type Open =
    // The finding holds the stage the decider saw as Record a finding was pressed: a colleague's move re-read under the
    // dialog never becomes the finding's compare-and-set base.
    | { k: 'finding'; base: string } | { k: 'vetting'; decision: 'granted' | 'refused' } | { k: 'appeal'; decision: 'upheld' | 'declined' }
    // A stage move holds where it was from and to as the button was pressed: a re-read under the dialog never changes it.
    // A transfer lead's own answer holds the stage it was pressed on (hr:answer_transfer_stage's compare-and-set).
    | { k: 'reason'; key: DecisionKey | 'glass' | 'override' | 'extend' | 'ask'; move?: StageMove; stage?: TransferLeadStage } | null;
type StageMove = { from: string; to: string };

const CAPTURE = { 'data-capture': 'classified' } as const;


/** The case's kind, as 1i's header tag: a kit Chip (a kind is not a status word, so not a StatusChip), risk for conduct and an appeal. */
const caseKindTone = (kind: string): ChipTone => (kind === 'conduct' || kind === 'ban_appeal' ? 'risk' : 'neutral');


export default function CaseFileView(props: CaseFileProps) {
    const { caseId, now, load, onPeopleOps, onCasework, bar = true } = props;
    const [state, setState] = useState<Load>({ status: 'loading', read: null, refreshFailed: false, olderFailed: false });
    const [nonce, setNonce] = useState(0);

    // A first read says "Couldn't read" with Try again; a re-read that fails keeps the record and says "Couldn't refresh".
    useEffect(() => {
        let live = true;
        load(caseId, null).then(
            (read) => { if (live) setState({ status: 'ready', read, refreshFailed: false, olderFailed: false }); },
            (err: unknown) => {
                if (!live) return;
                const gone = (err as { status?: unknown } | null)?.status === 404;
                // A lead's or a sponsor's view read again into the ONE 404 is no longer theirs: kept, said as ended.
                setState((s) => (gone && (s.read?.view === 'lead' || s.read?.view === 'sponsor') ? { ...s, status: 'ready', refreshFailed: false, ended: true }
                    : gone ? { status: 'gone', read: null, refreshFailed: false, olderFailed: false }
                        : s.read ? { ...s, status: 'ready', refreshFailed: true } : { status: 'error', read: null, refreshFailed: false, olderFailed: false }));
            },
        );
        return () => { live = false; };
    }, [caseId, load, nonce]);
    const reread = useCallback(() => setNonce((n) => n + 1), []);

    // A change to a case (the id-only relay; a Restricted or Sealed case's carries no id) re-reads this one.
    useEffect(() => {
        const on = (ev: Event) => {
            const d = (ev as CustomEvent<PeopleOpsUpdateDetail>).detail ?? {};
            if ((d.kind === undefined || d.kind === 'case') && (d.id === undefined || d.id === caseId)) reread();
        };
        window.addEventListener(PEOPLE_OPS_UPDATE_EVENT, on);
        return () => window.removeEventListener(PEOPLE_OPS_UPDATE_EVENT, on);
    }, [caseId, reread]);

    const older = useCallback(async (before: string) => {
        try {
            const more = await load(caseId, before);
            setState((s) => {
                if (!s.read || (s.read.view !== 'full' && s.read.view !== 'subject') || more.view !== s.read.view) return s;
                const r = s.read as FullCaseRead;
                const m = more as FullCaseRead;
                return { ...s, olderFailed: false, read: { ...r, entries: [...r.entries, ...m.entries], entriesNext: m.entriesNext } };
            });
        } catch {
            setState((s) => ({ ...s, olderFailed: true }));
        }
    }, [caseId, load]);

    const read = state.read;
    // The reference only once the read says this viewer may know which case it is, from the id the read itself carries:
    // never on a withheld one (it carries a handle, never the id), nor before the read lands, nor from the address.
    const ownId = read ? readCaseId(read) : null;
    const ref = ownId ? caseRef(ownId) : 'A case';
    // A lead's or a sponsor's view is reached from Needs you, and the register is a caseworker's: its crumb is Needs you (none when unset).
    const middle = read?.view === 'lead' || read?.view === 'sponsor'
        ? (props.onNeedsYou ? [{ label: 'Needs you', onClick: props.onNeedsYou }] : [])
        : [{ label: 'Casework', onClick: onCasework }];
    const crumbs = [{ label: 'People Ops', ...(onPeopleOps ? { onClick: onPeopleOps } : {}), hideNarrow: true }, ...middle, { label: ref }];
    const titled = read?.view === 'full' || read?.view === 'row' || read?.view === 'subject';

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="case-file" data-capture-view="classified" data-case-view={read?.view ?? state.status}>
            {/* A file that draws its own title (full, row, subject) keeps it as the one h1, so the bar names none. */}
            {bar && <PageBar icon="fa-people-group" crumbs={crumbs} heading={!titled} />}
            <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar px-4 py-4 md:px-8 md:py-5">
                {state.refreshFailed && (
                    <div className="mb-3" data-testid="case-refresh-failed">
                        <ReadFailed what="the case" words="Couldn't refresh. This is what was read last." onRetry={reread} />
                    </div>
                )}
                {state.status === 'loading' && !read && <SkeletonRows label="Reading the case" rows={4} bar="h-16 rounded-xl" delay={SKELETON_DELAY_MS} className="py-4" />}
                {state.status === 'error' && !read && <ReadFailed what="the case" onRetry={reread} />}
                {state.status === 'gone' && <p className="py-8 text-[14px] font-semibold text-ink" data-testid="case-gone">{CASE_GONE_WORDS}</p>}
                {read?.view === 'full' && <FullFile {...props} read={read} reread={reread} older={older} olderFailed={state.olderFailed} slice={state} />}
                {read?.view === 'row' && <RowFile {...props} read={read} reread={reread} />}
                {read?.view === 'withheld' && <WithheldFile {...props} read={read} reread={reread} now={now} />}
                {read?.view === 'subject' && <SubjectFile {...props} read={read} reread={reread} older={older} />}
                {read?.view === 'lead' && <TransferLeadFile read={read} now={now} act={props.act} reread={reread} onToast={props.onToast} ended={state.ended === true} />}
                {read?.view === 'sponsor' && <SponsorAskFile read={read} act={props.act} onToast={props.onToast} ended={state.ended === true} />}
            </div>
        </div>
    );
}

// ── The file in full ───────────────────────────────────────────────────────────────

interface FullProps extends CaseFileProps {
    read: FullCaseRead; reread: () => void; older: (before: string) => void; olderFailed: boolean;
    /** The case's read as loaded: a painted entry goes with the first new one after its write settled (a failed re-read included). */
    slice: unknown;
}

/** A posted entry's key in the paint (an edit's is the entry's own id). */
const NEW_ENTRY = 'new:';
const ADDING = 'adding:';
type Paint = { entry: CaseEntryView } | { adding: AddingRow };

function FullFile(p: FullProps) {
    const { read, now, can, act, reread, selfId } = p;
    // A stage move the server answered is drawn at once, the file at its new stage (and a non-application's move line on the
    // log), until the case's own read after it lands (a new slice). Keyed to the read the act was pressed on: a read landing
    // before the answer (the relay's, under the dialog) drops it.
    const [settled, setSettled] = useState<{ slice: unknown; patch: Partial<CaseFileData>; entry: CaseEntryView | null } | null>(null);
    const over = settled !== null && settled.slice === p.slice ? settled : null;
    const f: CaseFileData = useMemo(() => (over ? { ...read.file, ...over.patch } : read.file), [over, read.file]);
    const [open, setOpen] = useState<Open>(null);
    const [filter, setFilter] = useState<LogFilter>('all');
    const [accessOpen, setAccessOpen] = useState(false);
    const [giving, setGiving] = useState(false);
    const [declining, setDeclining] = useState(false);
    // An accept made here: what it answered, said once the file reads decided (its case id keeps it to this case).
    const [made, setMade] = useState<{ caseId: string; made: AcceptMade } | null>(null);
    // Where focus goes once the act's re-read lands: the stage now, or the outcome.
    const focusNextRef = useRef<'now' | 'outcome' | null>(null);
    const outcomeHeadRef = useRef<HTMLHeadingElement>(null);
    // The last read of the outcome's track, keyed by the track it read (a read of another track is never shown).
    const [trackRead, setTrackRead] = useState<{ trackId: string; read: TrackRead } | null>(null);
    const [trackNonce, setTrackNonce] = useState(0);
    const done = (words: string) => { setOpen(null); p.onToast?.(words, 'success'); reread(); };
    // What is posted, edited or added shows at once over the read; the read after the write drops it.
    const paint = usePendingAct<Paint>({ slice: p.slice, send: act, fallback: "That wasn't done. Try again." });
    const posted: CaseEntryView[] = [];
    const edits = new Map<string, CaseEntryView>();
    const adding: AddingRow[] = [];
    for (const [key, v] of paint.pending) {
        if ('adding' in v) adding.push(v.adding);
        else if (key.startsWith(NEW_ENTRY)) posted.unshift(v.entry);
        else edits.set(v.entry.id, v.entry);
    }
    const seqRef = useRef(0);
    const post = async (payload: Record<string, unknown>, entry: Omit<CaseEntryView, 'id' | 'authorId' | 'createdAt' | 'editedAt' | 'named' | 'action'>): Promise<string | null> => {
        seqRef.current += 1;
        const key = `${NEW_ENTRY}${seqRef.current}`;
        const r = await paint.act({
            key, action: 'hr:add_entry', payload: { caseId: f.id, ...payload }, reconcile: reread,
            paint: { entry: { ...entry, id: key, authorId: selfId, named: null, action: 'entry', createdAt: new Date(now).toISOString(), editedAt: null } },
        });
        return r.ok ? null : r.words;
    };
    const edit = async (e: CaseEntryView, message: string): Promise<string | null> => {
        const r = await paint.act({
            key: e.id, action: 'hr:edit_entry', payload: { caseId: f.id, entryId: e.id, message }, reconcile: reread,
            paint: { entry: { ...e, message, editedAt: new Date(now).toISOString() } },
        });
        return r.ok ? null : r.words;
    };
    const add = async (row: AddingRow): Promise<string | null> => {
        const r = await paint.act({
            key: `${ADDING}${row.userId}`, action: 'hr:add_to_access', payload: { caseId: f.id, memberId: row.userId, canWrite: row.canWrite, reason: row.addedReason },
            reconcile: reread, paint: { adding: row },
        });
        if (r.ok) return null;
        // Closed while it was out: the dialog opens, so its words are seen where the add was made.
        setAccessOpen(true);
        return r.words;
    };
    const manageAccess = () => setAccessOpen(true);

    // An application's own reads (the org's stages and its card, its interviews): its page lends them; a read that fails says so.
    const app = f.kind === 'application' ? p.application : undefined;
    const readsApp = !!app && can('hr:recruiter');
    const [pipeline, setPipeline] = useState<{ status: 'loading' | 'ready' | 'failed'; stages: PipelineStageView[]; row: RecruitmentRowView | null }>({ status: 'loading', stages: [], row: null });
    const [pipeNonce, setPipeNonce] = useState(0);
    const [interviews, setInterviews] = useState<PeopleInterviewRow[] | null>(null);
    const [interviewsFailed, setInterviewsFailed] = useState(false);
    // The interviews are read once per change: the stage's interview list is handed the rows read here (its refresh signal
    // follows this read), so the case's interviews are never read twice for one screen.
    const [ivNonce, setIvNonce] = useState(0);
    const [ivSignal, setIvSignal] = useState(0);
    const interviewsRef = useRef<PeopleInterviewRow[] | null>(null);
    // The read in flight, so a list drawn before it lands (the pipeline came first) waits on it rather than reading again.
    const interviewsLoadRef = useRef<Promise<PeopleInterviewRow[]> | null>(null);
    // The reads run on their own inputs (the case read changing, an act or a colleague's move, reads the card again), never on
    // the roster or the org's meta changing under the page's lent object.
    const fRef = useRef(f);
    useEffect(() => { fRef.current = f; }, [f]);
    const readPipeline = app?.readPipeline;
    const loadInterviews = app?.loadInterviews;
    useEffect(() => {
        if (!readsApp || !readPipeline) return undefined;
        let live = true;
        readPipeline(fRef.current).then(
            (r) => { if (live) setPipeline({ status: 'ready', stages: r.stages, row: r.row }); },
            () => { if (live) setPipeline((s) => ({ ...s, status: 'failed' })); },
        );
        return () => { live = false; };
    }, [readsApp, readPipeline, f.id, p.slice, pipeNonce]);
    useEffect(() => {
        if (!readsApp || !loadInterviews) return undefined;
        let live = true;
        const pending = loadInterviews(f.id);
        interviewsLoadRef.current = pending;
        const landed = () => { if (interviewsLoadRef.current === pending) interviewsLoadRef.current = null; };
        pending.then(
            (rows) => { landed(); if (live) { interviewsRef.current = rows; setInterviews(rows); setInterviewsFailed(false); setIvSignal((n) => n + 1); } },
            () => { landed(); if (live) { setInterviews(null); setInterviewsFailed(true); } },
        );
        return () => { live = false; };
    }, [readsApp, loadInterviews, f.id, p.slice, ivNonce]);
    // An interview's change (the id-only relay names no case) reads this case's interviews again.
    useEffect(() => {
        if (f.kind !== 'application') return undefined;
        const on = (ev: Event) => { if ((ev as CustomEvent<PeopleOpsUpdateDetail>).detail?.kind === 'interview') setIvNonce((n) => n + 1); };
        window.addEventListener(PEOPLE_OPS_UPDATE_EVENT, on);
        return () => window.removeEventListener(PEOPLE_OPS_UPDATE_EVENT, on);
    }, [f.kind]);
    const sharedInterviews = useCallback(async (id: string) => interviewsRef.current ?? interviewsLoadRef.current ?? (loadInterviews ? loadInterviews(id) : []), [loadInterviews]);

    const people = read.accessList.length;
    const decided = !isUndecided(f.outcome);
    const held = f.outcome === 'on_hold';
    const court = isWithCourt(f);
    const complete = read.entriesNext === null;
    const leads = leadAnswersOf(read.entries);
    const pipelineRead: PipelineRead | null = readsApp && pipeline.status !== 'failed' && pipeline.stages.length > 0
        ? { stages: pipeline.stages, stageId: pipeline.row?.stageId ?? null } : null;
    const proc = procedureOf(f, { leads, pipeline: pipelineRead });
    // An application's card where its pipeline was read: the stage after (by its type) and whether it is the last.
    const cardRow = pipeline.status === 'ready' && pipeline.row && pipeline.row.stageId !== null ? pipeline.row : null;
    const nextStage = cardRow ? nextStageOf(pipeline.stages, cardRow) : null;
    const appCard = cardRow ? {
        next: nextStage ? { id: nextStage.id, name: nextStage.name, stageType: nextStage.stageType } : null,
        final: atFinalStage(pipeline.stages, cardRow),
        nextFinal: !!nextStage && pipeline.stages[pipeline.stages.length - 1]?.id === nextStage.id,
    } : null;
    const decisions = decisionsFor({
        kind: f.kind, outcome: f.outcome, ladderStage: f.ladderStage, canWrite: read.canWrite, can,
        application: appCard,
        canSchedule: !!app?.onSchedule,
        transfer: { post: f.ladderStage === 'gaining_unit' && !leads.declined && (leads.gaining || !complete), answer: !leads.gaining && !leads.declined },
        // The live lead of the open stage answers it as its lead, never as People Ops over a lead.
        leadStage: read.leadStage ?? null,
    });
    // Every entry as read, a posted one painted first and an edit applied; the steps file them, the filter keeps some.
    const all = [...posted, ...(over?.entry ? [over.entry] : []), ...read.entries.map((e) => edits.get(e.id) ?? e)];
    const filed = fileEntries(all, proc, f.kind);
    const sending = new Set(posted.map((e) => e.id));
    for (const id of edits.keys()) sending.add(id);
    const response = responseOf(read.entries);
    const caseworker = can('hr:recruiter');
    const acting = read.canWrite && caseworker && !decided;
    // A vetting case's checks, for a caseworker the file in full is shown to (the read's gate); held here so a stage move
    // that redraws the steps keeps what was typed.
    const vettingChecks = useVettingChecks({
        caseId: f.id, decided, canWrite: read.canWrite, act, enabled: f.kind === 'vetting' && caseworker,
        onSaved: () => p.onToast?.('Saved.', 'success'),
    });
    // The level asked, off that same read (the record's own `requestedClearanceId`), named from the org's levels.
    const askedId = f.kind === 'vetting' && vettingChecks.answer.state === 'read' ? vettingChecks.answer.read.asked : null;
    const askedLevel = askedId !== null ? p.clearances.find((c) => c.id === askedId)?.name ?? null : null;
    // An appeal has no subject block.
    const subjectCard = f.kind !== 'ban_appeal' ? (p.subject?.(f) ?? null) : null;
    // The server gives a case only while it is open or with command (assertMoving): a held application is refused.
    const canGive = can('hr:manager') && !!p.readOfficers && isOpenCase(f.outcome) && !court;
    const outcomeWords = OUTCOME_WORDS[f.outcome ?? ''] ?? 'Decided';
    const nowOfFile = nowOf({ file: f, proc, response, leads, held, selfId, now, courtRef: read.courtRef, outcomeWords });
    // The transfer waits on this reader's own unit: it is their move, not "the losing unit's lead".
    const nowBase = read.leadStage && !decided ? { ...nowOfFile, prefix: 'Your move: endorse or decline', userId: null, name: null, suffix: '' } : nowOfFile;
    // An application's stage says what the move is ("Your move: screen them").
    const stageAt = f.kind === 'application' && cardRow ? pipeline.stages.findIndex((s) => s.id === cardRow.stageId) : -1;
    const atStage = stageAt >= 0 ? pipeline.stages[stageAt] : null;
    const verb = f.kind === 'application' ? (!held && !decided && f.outcome === null ? stageVerb(atStage, stageAt === pipeline.stages.length - 1) : null)
        : !decided && f.outcome === null ? stepVerb(f.kind, f.ladderStage) : null;
    const now_ = !verb ? nowBase
        : nowBase.prefix === 'Your move' ? { ...nowBase, prefix: `Your move: ${verb}` }
            : nowBase.suffix === "'s move" ? { ...nowBase, suffix: `'s move: ${verb}` } : nowBase;
    const interviewsLine = f.kind !== 'application' ? null
        : interviewsFailed ? "Interviews couldn't be read."
            : interviews !== null ? `Interviews · ${interviewLine(f.id, interviews, now) ?? 'none scheduled'}` : null;
    // A decided file is drawn at its outcome and offers no act that sends a stage, so a card not placed is nothing to say there.
    const cardMissing = readsApp && !decided && pipeline.status === 'ready' && (!pipeline.row || pipeline.row.stageId === null);

    const runDecision = (d: Decision) => {
        switch (d.key) {
            case 'finding': setOpen({ k: 'finding', base: f.ladderStage ?? '' }); return;
            case 'vetting_grant': setOpen({ k: 'vetting', decision: 'granted' }); return;
            case 'vetting_refuse': setOpen({ k: 'vetting', decision: 'refused' }); return;
            case 'appeal_uphold': setOpen({ k: 'appeal', decision: 'upheld' }); return;
            case 'appeal_decline': setOpen({ k: 'appeal', decision: 'declined' }); return;
            case 'application_schedule': app?.onSchedule?.(); return;
            case 'application_decline': setDeclining(true); return;
            case 'application_accept': document.getElementById('case-decide-title')?.scrollIntoView?.({ block: 'start' }); return;
            case 'application_next': {
                const to = pipeline.row ? nextStageOf(pipeline.stages, pipeline.row) : null;
                if (!to) return;
                const invite = invitesToInterview(d);
                const slice = p.slice;
                act('hr:move_stage', { caseId: f.id, toStageId: to.id, baseStageId: pipeline.row?.stageId ?? null }).then(
                    (res) => {
                        // The card is at the stage the server answered now; the case's own read and the card's follow.
                        const answered = (answerDataOf(res) as { stageId?: unknown } | null | undefined)?.stageId;
                        const stageId = typeof answered === 'string' && answered !== '' ? answered : to.id;
                        setPipeline((s) => (s.row && s.row.stageId !== stageId ? { ...s, row: { ...s.row, stageId } } : s));
                        // Its since is today; its due date is the read's to say (none drawn until it lands).
                        setSettled({ slice, patch: { stageEnteredAt: new Date().toISOString(), stageDueAt: null }, entry: null });
                        focusNextRef.current = 'now';
                        done(`Moved to ${to.name}.`);
                        // An invitation opens the booking form where it can open.
                        if (invite) app?.onSchedule?.();
                    },
                    (e: unknown) => p.onToast?.(wordsOf(e, "That didn't move. Try again."), 'error'),
                );
                return;
            }
            case 'application_resume':
                act('hr:resume', { caseId: f.id }).then(() => done('Resumed.'), (e: unknown) => p.onToast?.(wordsOf(e, "That wasn't done. Try again."), 'error'));
                return;
            case 'transfer_lead_endorse':
            case 'transfer_lead_decline': {
                const stage = read.leadStage;
                if (!stage) return;
                // The joining stage endorses in one press, as on Needs you and the lead view; Comments and a reason are asked.
                if (d.key === 'transfer_lead_endorse' && stage === 'gaining') {
                    act(TRANSFER_LEAD_ACTION, transferLeadAnswer(f.id, stage, 'approved', '')).then(
                        () => { requestInboxRefresh(); done('Endorsed.'); },
                        (e: unknown) => p.onToast?.(wordsOf(e, "That answer wasn't sent. Try again."), 'error'),
                    );
                    return;
                }
                setOpen({ k: 'reason', key: d.key, stage });
                return;
            }
            case 'stage_next':
            case 'stage_back': {
                const moves = stageMovesOf(f.kind, f.ladderStage);
                const to = d.key === 'stage_next' ? moves.next : moves.previous;
                if (to && f.ladderStage) setOpen({ k: 'reason', key: d.key, move: { from: f.ladderStage, to } });
                return;
            }
            default: setOpen({ k: 'reason', key: d.key });
        }
    };

    // A stage move names where it goes; the stage it was seen at when pressed rides with it (the writer's compare-and-set), so
    // a move made by someone else meanwhile is refused in the writer's words, never taken a stage further.
    const stageMove = ({ from, to }: StageMove, back: boolean) => {
        const word = caseStageWords({ kind: f.kind, ladderStage: to, outcome: null });
        return {
            title: `${back ? 'Back' : 'Move'} to ${word}`, consequence: back ? 'Takes the case back a stage, on the log with your name.' : 'Moves the case on a stage, on the log with your name.',
            label: 'Note (internal)', required: false, max: OUTCOME_REASON_MAX, submit: back ? 'Move back' : 'Move on',
            run: async (r: string) => {
                // The read it was pressed on: one that already moved on under the dialog draws nothing ahead of it.
                const slice = p.slice;
                const seenAt = read.file.ladderStage;
                const res = answerDataOf(await act('hr:move_case_stage', { caseId: f.id, from, to, ...(r ? { note: r } : {}) })) as { stage?: unknown; dueAt?: unknown } | null | undefined;
                // Drawn at the stage the server answered at once; a read landing first drops it (keyed to this slice).
                if (seenAt !== from) return;
                const s = settledStageMove({
                    to: typeof res?.stage === 'string' ? res.stage : to, back, dueAt: typeof res?.dueAt === 'string' ? res.dueAt : null,
                    selfId, at: new Date().toISOString(), kind: f.kind,
                });
                setSettled({ slice, patch: s.patch, entry: s.entry });
            },
            words: `Moved to ${word}.`,
        };
    };

    // The reason dialogs: each act's words and its writer.
    const reasonSpec = (key: DecisionKey | 'glass' | 'override' | 'extend' | 'ask', stage?: TransferLeadStage) => {
        // The lead's own answer: the stage it was pressed on, then this tab's inbox (the owed row closes with no signal).
        const leadAnswer = (answer: 'approved' | 'declined') => async (r: string) => {
            await act(TRANSFER_LEAD_ACTION, transferLeadAnswer(f.id, stage as TransferLeadStage, answer, r));
            requestInboxRefresh();
        };
        switch (key) {
            case 'transfer_lead_endorse': return stage !== 'losing' ? null : { title: 'Endorse transfer', consequence: TRANSFER_COMMENTS_HINT, label: 'Comments', required: true, max: TRANSFER_REASON_MAX, submit: 'Endorse transfer', run: leadAnswer('approved'), words: 'Endorsed.' };
            case 'transfer_lead_decline': return !stage ? null : { title: 'Decline', consequence: TRANSFER_DECLINE_HINT, label: 'Reason', required: true, max: TRANSFER_REASON_MAX, submit: 'Decline', run: leadAnswer('declined'), words: 'Declined.' };
            case 'refer_command': return { title: 'Refer to command', consequence: 'The file goes to those who hold the command permission, free of this case.', label: 'Why', required: false, max: OUTCOME_REASON_MAX, submit: 'Refer', run: (r: string) => act('hr:refer_to_command', { caseId: f.id, ...(r ? { reason: r } : {}) }), words: 'Referred to command.' };
            case 'close': return { title: f.kind === 'transfer' ? 'Close the transfer' : 'Close, no further action', consequence: f.kind === 'transfer' ? 'The request is cancelled.' : f.kind === 'vetting' ? 'Their clearance stays as it is, and they may ask again.' : 'Nothing is written to their record.', label: 'Reason', required: true, max: OUTCOME_REASON_MAX, submit: 'Close the case', run: (r: string) => act('hr:close_case', { caseId: f.id, reason: r }), words: 'Closed.' };
            case 'appeal_refer': return { title: 'Review and refer', consequence: 'Your review goes on the file as an internal note, and the appeal goes to those who decide bans.', label: 'Your review', required: true, max: OUTCOME_REASON_MAX, submit: 'Refer', run: (r: string) => act('hr:refer_ban_appeal', { caseId: f.id, note: r }), words: 'Referred.' };
            case 'transfer_approve': return { title: 'Endorse transfer', consequence: "Approves it for the unit it's waiting on. Say why if their lead hasn't answered.", label: 'Reason', required: false, max: OUTCOME_REASON_MAX, submit: 'Endorse', run: (r: string) => act('hr:answer_transfer_for_lead', { caseId: f.id, answer: 'approved', ...(r ? { reason: r } : {}) }), words: 'Transfer endorsed.' };
            case 'transfer_decline': return { title: 'Decline the move', consequence: transferDeclineConsequence(f), label: 'Reason', required: true, max: OUTCOME_REASON_MAX, submit: 'Decline', run: (r: string) => act('hr:answer_transfer_for_lead', { caseId: f.id, answer: 'declined', reason: r }), words: 'Declined.' };
            case 'transfer_post': return { title: 'Post the move', consequence: 'Moves them to the new unit now and closes the case. The member and both leads are told.', label: 'Note (not sent)', required: false, max: OUTCOME_REASON_MAX, submit: 'Post', run: () => act('hr:post_transfer', { caseId: f.id }), words: 'Posted.' };
            case 'extend': return { title: 'Extend the due date', consequence: 'Gives them more days to respond, from the later of today and the date it was due.', label: 'Days (1 to 90)', required: true, max: 2, submit: 'Extend', run: (r: string) => act('hr:extend_due', { caseId: f.id, days: Number(r) }), words: 'Extended.' };
            case 'ask': return { title: 'Ask for their response', consequence: 'They are told a case waits on their response, and see the allegation and what is shown to them.', label: 'Days to respond (1 to 90)', required: true, max: 2, submit: 'Ask', run: (r: string) => act('hr:ask_response', { caseId: f.id, dueDays: Number(r) }), words: 'Asked.' };
            default: return null;
        }
    };
    const spec = open?.k !== 'reason' ? null : open.move ? stageMove(open.move, open.key === 'stage_back') : reasonSpec(open.key, open.stage);
    const appSubject = {
        caseId: f.id, stageId: pipeline.row?.stageId ?? null, internal: pipeline.row ? isInternalCard(pipeline.row) : false, hasAccount: f.applicantUserId !== null,
    }; // acts offered only with the stage known
    const appName = firstNameOf(f.subjectName || 'them');
    const kit = app?.interviewKit;
    const madeHere = made && made.caseId === f.id ? made.made : null;
    const interviewRead = useInterviewResult(f.kind === 'application' ? interviews : null, all, kit?.loadSheet);
    const decidedBy = f.decidedBy ?? read.entries.find((e) => e.kind === 'decision' && (e.action === 'accepted' || e.action === 'declined'))?.authorId ?? null;

    // An accepted joining member's track (the probation day): the one the case read names (no scan of the open tracks), read
    // once the file reads accepted; again after an accept here. A track id the server could not read is the outcome's
    // "Couldn't read" (Try again reads the file again).
    const loadTrack = app?.loadTrack;
    const readsTrack = readsApp && f.kind === 'application' && f.outcome === 'accepted' && f.applicantUserId !== null && !!loadTrack;
    const madeTrack = madeHere?.answer.trackId ?? null;
    const caseTrack = read.trackId;
    const trackId = caseTrack === DECIDE_UNREADABLE ? null : caseTrack ?? madeTrack;
    useEffect(() => {
        if (!readsTrack || !loadTrack || trackId === null) return undefined;
        let live = true;
        loadTrack(trackId).then(
            (r) => { if (live) setTrackRead({ trackId, read: r ? { status: 'found', track: r.track, checklist: r.checklist } : { status: 'none' } }); },
            () => { if (live) setTrackRead({ trackId, read: { status: 'failed' } }); },
        );
        return () => { live = false; };
    }, [readsTrack, loadTrack, trackId, trackNonce]);
    const track: TrackRead | null = !readsTrack ? null
        : caseTrack === DECIDE_UNREADABLE ? { status: 'failed' }
        : trackId === null ? { status: 'none' }
        : trackRead?.trackId === trackId ? trackRead.read : { status: 'loading' };

    // Focus after an act lands: the stage it moved to, or the outcome once it is decided.
    useEffect(() => {
        if (focusNextRef.current === 'outcome' && decided && outcomeHeadRef.current) {
            focusNextRef.current = null;
            outcomeHeadRef.current.focus();
        } else if (focusNextRef.current === 'now' && stageAt >= 0) {
            const el = document.querySelector<HTMLElement>(`#case-step-${stageAt} [data-testid="case-step-toggle-${stageAt}"]`);
            if (el) { focusNextRef.current = null; el.focus(); }
        }
    });

    const decline = async (reason: string, shown: string): Promise<string | null> => {
        try {
            const res = answerDataOf(await act('hr:decline_application', declinePayloadOf(appSubject, reason, shown)));
            setDeclining(false);
            focusNextRef.current = 'outcome';
            done(declineToastWords(res));
            return null;
        } catch (e) {
            return wordsOf(e, "That wasn't declined. Try again.");
        }
    };
    const lastConversation = (() => {
        const until = decided ? pipeline.stages.length - 1 : stageAt;
        for (let i = until - 1; i >= 0; i -= 1) if (pipeline.stages[i]?.stageType === 'conversation') return i;
        return -1;
    })();
    // The done conversation the result is drawn under: the stage that held it (the card's since, else the log's moves); where
    // the case cannot say which, only a pipeline's one conversation, never a guess among several.
    const resultAt = (() => {
        const r = interviewRead.result;
        if (!r) return -1;
        const heldAt = interviewHeldAt({
            entries: all, stages: pipeline.stages, at: stageAt, complete, completedAt: r.completedAt,
            stageEnteredAt: f.stageEnteredAt ?? cardRow?.card?.stageEnteredAt ?? null,
        });
        if (heldAt !== null) return heldAt;
        return pipeline.stages.filter((s) => s.stageType === 'conversation').length === 1 ? lastConversation : -1;
    })();
    const interviewBlock = (title: string, testId?: string) => (
        <InterviewResult
            title={title} result={interviewRead.result} row={interviewRead.row} loadSheet={kit?.loadSheet} testId={testId}
            sheet={kit && selfId !== null ? { viewerId: selfId, act, nameOf: kit.nameOf } : undefined}
        />
    );
    const offersAccept = decisions.some((d) => d.key === 'application_accept');
    // The case's interviews are worked wherever it has any (v15 held them at every stage, decided too): Conduct, Reschedule,
    // Reassign, Reopen and Delete live only in this list. At a conversation stage it is drawn even with none (Schedule is there).
    const listsInterviews = !!kit && selfId !== null && !!loadInterviews;
    const hasInterviews = interviews !== null && interviews.length > 0;
    const listAtStage = listsInterviews && !decided && (atStage?.stageType === 'conversation' || hasInterviews);
    const interviewList = (onDecided: boolean) => (kit && selfId !== null && loadInterviews ? (
        <CaseInterviews
            caseId={f.id} load={sharedInterviews} loadSheet={kit.loadSheet} act={act} viewerId={selfId} can={can} now={now} timeZone={kit.timeZone}
            protocolOf={kit.protocolOf} nameOf={kit.nameOf} loadInterviewers={kit.loadInterviewers} confirm={kit.confirm}
            onSchedule={onDecided ? undefined : app?.onSchedule} onReschedule={kit.onReschedule}
            onChanged={reread}
            onRefused={(e, fallback) => p.onToast?.(wordsOf(e, fallback), 'error')}
            refreshSignal={ivSignal} decided={onDecided}
        />
    ) : null);
    // The background a screening stage is worked on, the same one drawn again when its done stage is opened: the Intelligence
    // panel only for an `intel:view` reader (its read is that permission's), never asked for otherwise.
    const screeningBackground = () => {
        const userId = f.applicantUserId ?? f.subjectUserId;
        return (
            <ScreeningBackground
                file={f} userId={userId} loadDetail={app?.loadDetail} loadCasework={app?.loadCasework}
                intel={can('intel:view') ? (p.screening?.(f) ?? null) : null}
                onOpenRecord={userId !== null ? app?.openRecordOf?.(userId) : undefined}
            />
        );
    };
    const stageContent = (stage: { stageType: string }, _i: number, last: boolean): React.ReactNode => {
        const list = listAtStage ? interviewList(false) : null;
        if (last) {
            return (
                <>
                    {list}
                    {interviewBlock('The interview', 'case-decided-interview')}
                    {offersAccept && app && (
                        <DecideBox
                            name={appName} subject={appSubject}
                            positions={appSubject.internal && f.applicantUserId !== null ? app.positionsOf(f.applicantUserId) : []}
                            capacity={capacityWords({ internal: appSubject.internal, hasAccount: appSubject.hasAccount, count: app.memberCount, limit: app.memberLimit })}
                            cooldown={cooldownWords(app.cooldownDays, now)} perms={placementPermsOf(can)}
                            lists={{ units: p.units, ranks: p.ranks, clearances: p.clearances }} decide={read.decide} onRetryDecide={reread} act={act} now={now}
                            onChangeOnboarding={app.onChangeOnboarding}
                            onAccepted={(m) => { setMade({ caseId: f.id, made: m }); focusNextRef.current = 'outcome'; done(acceptToastWords(m.answer)); }}
                            onDeclined={(words) => { focusNextRef.current = 'outcome'; done(words); }}
                        />
                    )}
                </>
            );
        }
        if (stage.stageType === 'screening') {
            return (
                <>
                    {screeningBackground()}
                    {list}
                </>
            );
        }
        if (stage.stageType === 'conversation') {
            return (
                <>
                    {list}
                    {interviewBlock('The result')}
                </>
            );
        }
        return list;
    };
    // What a done stage held, read only, when its fold is opened: the background it was screened on, and at the conversation that
    // held it, the interview's result. The interviews' list, and its acts, stay where they are worked.
    const pastContent = (stage: { stageType: string }, i: number): React.ReactNode => {
        if (stage.stageType === 'screening') return screeningBackground();
        if (stage.stageType === 'conversation' && i === resultAt && interviewRead.result) return interviewBlock('The result');
        return null;
    };
    // The Decide box holds Accept and Decline at the last stage; the interviews' list holds Schedule wherever it is drawn.
    const hiddenActs = new Set<string>([
        ...(atStage && stageAt === pipeline.stages.length - 1 && offersAccept ? ['application_accept', 'application_decline'] : []),
        ...(listAtStage ? ['application_schedule'] : []),
    ]);
    const declineForm = declining && f.kind === 'application' ? (
        <InlineDecline name={appName} cooldown={cooldownWords(app?.cooldownDays ?? null, now)} onCancel={() => setDeclining(false)} onDecline={decline} />
    ) : null;
    // While the screening stage shows their background, the dossier does not repeat the subject's card or the screening panel.
    const backgroundOnScreen = f.kind === 'application' && !decided && atStage?.stageType === 'screening' && stageAt !== pipeline.stages.length - 1;

    const allegationTitle = f.kind === 'conduct' ? 'The allegation' : f.kind === 'ban_appeal' ? 'The appeal' : f.kind === 'application' ? 'What they wrote' : 'What is asked';
    const dueActs = f.kind === 'conduct' && !decided && !court && acting && f.subjectUserId !== null ? {
        chase: async () => { try { await act('hr:chase', { caseId: f.id }); done('Chased.'); } catch (e) { p.onToast?.(wordsOf(e, "That chase wasn't sent."), 'error'); } },
        proceed: async () => { try { await act('hr:proceed_without', { caseId: f.id }); done('Proceeding without it.'); } catch (e) { p.onToast?.(wordsOf(e, "That wasn't done."), 'error'); } },
        extend: () => setOpen({ k: 'reason', key: 'extend' }),
        ask: () => setOpen({ k: 'reason', key: 'ask' }),
    } : null;
    const keep = (e: CaseEntryView) => (filter === 'all' ? true : filter === 'internal' ? e.internal : !e.internal);

    return (
        <article className="flex min-w-0 flex-col gap-4" data-case-kind={f.kind}>
            {/* The folder: its tab names the kind, then who it is about, the facts, the tier, and the Now box. */}
            <header className="relative overflow-hidden rounded-xl border border-line bg-panel px-4 py-4" data-testid="case-header">
                {f.tier === 'sealed' && <span className="pointer-events-none absolute inset-x-0 top-0"><SealBand variant="edge" /></span>}
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="flex min-w-0 flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                            <Chip tone={caseKindTone(f.kind)} data-case-kind-tag="">{caseKindWord(f.kind)}</Chip>
                            <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-mute" data-testid="case-header-facts">{headerFacts(f, now, read.courtRef).join(' · ')}</span>
                        </div>
                        <h1 className={RECORD_TITLE} {...CAPTURE}>{f.subjectName || 'A member'}</h1>
                        <div className="flex flex-wrap items-center gap-2">
                            {(decided || held) && <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-ok" data-testid="case-outcome">{outcomeWords}</span>}
                            <span className={cx('rounded-md border px-2 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.12em]', f.tier === 'routine' ? 'border-line text-mute' : 'border-risk/50 text-risk')} data-testid="case-tier">
                                {f.tier !== 'routine' && <i className="fa-solid fa-lock mr-1.5 text-[10px]" aria-hidden="true" />}
                                {tierLine(f.tier, people)}
                            </span>
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={manageAccess} aria-haspopup="dialog" data-testid="case-manage-access">Manage access</ActionButton>
                        </div>
                    </div>
                    <NowBox now={now_} />
                </div>
            </header>

            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
                {f.kind === 'application' ? (
                    <ApplicationSteps
                        file={f} stages={readsApp && pipeline.status === 'ready' ? pipeline.stages : []} at={stageAt} decided={decided} held={held}
                        internal={appSubject.internal} entries={all} complete={complete} now={now} selfId={selfId}
                        decisions={decisions} onDecision={runDecision} acting={acting} sending={sending} edit={edit} onOpenLink={p.onOpenLink}
                        members={p.members} post={post}
                        pipelinePending={readsApp && pipeline.status === 'loading'} pipelineFailed={readsApp && pipeline.status === 'failed'} cardMissing={cardMissing}
                        onRetryPipeline={() => { setPipeline((s) => ({ ...s, status: 'loading' })); setPipeNonce((n) => n + 1); }}
                        interviewsLine={listAtStage ? null : interviewsLine}
                        olderControl={(
                            <>
                                {read.entriesNext && <div><ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => p.older(read.entriesNext as string)} data-testid="case-log-older">Older entries</ActionButton></div>}
                                {p.olderFailed && <ReadFailed what="the older entries" />}
                            </>
                        )}
                        stageContent={stageContent}
                        pastContent={pastContent}
                        summaryOf={(s, i) => (s.stageType === 'conversation' && i === resultAt && interviewRead.result
                            ? `Interview held${interviewRead.result.completedAt ? ` ${shortDate(interviewRead.result.completedAt)}` : ''} · ${verdictWords(interviewRead.result)}` : null)}
                        hiddenActs={hiddenActs}
                        declineForm={declineForm}
                        outcome={(
                            <DecidedOutcome
                                file={f} outcomeWords={outcomeWords} decidedBy={decidedBy} courtRef={read.courtRef}
                                memberLine={f.outcome === 'accepted' && f.applicantUserId !== null ? (app?.memberLine?.(f.applicantUserId) ?? null) : null}
                                track={track} onRetryTrack={caseTrack === DECIDE_UNREADABLE ? reread : () => setTrackNonce((n) => n + 1)}
                                onOpenOnboarding={app?.onOpenOnboarding} made={madeHere} onAdvertise={app?.onAdvertise}
                                interview={<>{listsInterviews && decided && hasInterviews && interviewList(true)}{interviewBlock('The interview', 'case-decided-interview')}</>} headingRef={outcomeHeadRef} now={now}
                            />
                        )}
                        endsExtra={p.caseRailActions?.(f, read.canWrite)}
                    />
                ) : (
                <ProcedureView
                    file={f} proc={proc} entries={all} filed={filed} complete={complete} keep={keep} now={now} selfId={selfId}
                    decisions={decisions} onDecision={runDecision} acting={acting} held={held} response={response} due={dueActs}
                    sending={sending} edit={edit} onOpenLink={p.onOpenLink} members={p.members} post={post}
                    internalOnly={false}
                    // A vetting case reads top to bottom as its procedure, its checks inside the step it is at.
                    layout={f.kind === 'vetting' ? 'checklist' : 'ladder'}
                    stepContent={f.kind === 'vetting' && caseworker ? <VettingChecks checks={vettingChecks} /> : null}
                    kindWords={{ pipelineTitle: f.kind === 'vetting' ? 'The steps' : 'The procedure' }}
                    filterControl={(
                        <>
                            {/* Three words that do not fit a phone's width side by side: there they are the one select. */}
                            <div className="hidden sm:block"><Segmented label="Show" size="sm" options={[LOG_FILTERS[0], LOG_FILTERS[1], LOG_FILTERS[2]]} value={filter} onChange={(v) => setFilter(v as LogFilter)} /></div>
                            <div className="sm:hidden">
                                <Select value={filter} onChange={(e) => setFilter(e.target.value as LogFilter)} aria-label="Show">
                                    {LOG_FILTERS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
                                </Select>
                            </div>
                        </>
                    )}
                    olderControl={(
                        <>
                            {read.entriesNext && <div><ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => p.older(read.entriesNext as string)} data-testid="case-log-older">Older entries</ActionButton></div>}
                            {p.olderFailed && <ReadFailed what="the older entries" />}
                        </>
                    )}
                    above={court ? (
                        <Banner tone="warn" variant="boxed" data-testid="case-with-court" role={undefined}
                            title={<>{read.courtRef ? `With the court · case ${read.courtRef}. ` : 'With the court. '}The court decides it: no finding is recorded here while it has the case.</>} />
                    ) : null}
                    outcome={(
                        <div className="flex flex-col gap-2" data-testid="case-decided">
                            <p className="text-[15px] font-semibold text-ok">{outcomeWords}</p>
                            {f.outcomeReason && <p className="text-[12.5px] text-mute">{`Decided: ${f.outcomeReason}`}</p>}
                            {f.outcomeShown && <p className="text-[13px] text-ink">{f.outcomeShown}</p>}
                            {read.courtRef && <p className="text-[12.5px] text-mute">{`Court case ${read.courtRef}`}</p>}
                        </div>
                    )}
                    endsExtra={p.caseRailActions?.(f, read.canWrite)}
                />
                )}

                {/* The dossier: what the case is about, and who is on it. */}
                <aside aria-label="The file" className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-0 lg:self-start" data-testid="case-dossier">
                    {/* The reader is the sponsor this application asks, and the ask is open: their own answer, as on their row. */}
                    {read.sponsorAsk && (
                        <Panel as="section" padding="sm" aria-labelledby="case-sponsor-ask-title" data-testid="case-sponsor-ask">
                            <MonoLabel as="h2" id="case-sponsor-ask-title" size="md" tone="accent" weight="semibold" tracking="narrow" className="mb-2">Your sponsorship</MonoLabel>
                            <p className="mb-3 text-[13.5px] text-ink">{SPONSOR_ASK_LINE}</p>
                            <SponsorAnswer caseId={f.id} act={act} onToast={p.onToast} onAnswered={reread} />
                        </Panel>
                    )}
                    <div className="flex min-w-0 flex-col gap-4" data-testid="case-allegation-row">
                        {!backgroundOnScreen && subjectCard}
                        <section aria-labelledby="case-allegation" className="rounded-xl border border-line bg-panel p-4" {...CAPTURE}>
                            <h2 id="case-allegation" className="mb-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">{allegationTitle}</h2>
                            {askedLevel && (
                                <dl className="mb-2 text-[12.5px]">
                                    <div className="flex items-baseline justify-between gap-3" data-testid="case-asked-level">
                                        <dt className="text-mute">Asked for</dt>
                                        <dd className="font-semibold text-ink">{askedLevel}</dd>
                                    </div>
                                </dl>
                            )}
                            <p className="whitespace-pre-wrap text-[13.5px] leading-[1.55] text-ink" data-testid="case-allegation">{f.allegation || 'Nothing was written when it opened.'}</p>
                        </section>
                    </div>
                    {(f.ownerId !== null || canGive) && (
                        <section aria-labelledby="case-owner" className="flex flex-col gap-2 rounded-xl border border-line bg-panel p-4" data-testid="case-owner">
                            <h2 id="case-owner" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">Owner</h2>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[13px] text-ink">{f.ownerId !== null ? <MemberChip userId={f.ownerId} density="inline" shift={null} /> : 'Nobody owns it yet'}</span>
                                {canGive && !giving && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setGiving(true)} data-testid="case-give-open">Give</ActionButton>}
                            </div>
                            {canGive && giving && p.readOfficers && (
                                <GiveCase selfId={selfId} readOfficers={p.readOfficers} give={(to) => act('hr:reassign_case', { caseId: f.id, toUserId: to })}
                                    onDone={() => { setGiving(false); p.onToast?.(CASE_GIVEN_WORDS, 'success'); reread(); }} onCancel={() => setGiving(false)} />
                            )}
                        </section>
                    )}
                    {/* Who can open this case: the tier and the counts, the rest in its dialog (Manage access, or the card's Manage). */}
                    <CaseAccessSection
                        file={f} canWrite={read.canWrite} can={can} accessList={read.accessList} recused={read.recused} recusedComplete={read.recusedComplete}
                        members={p.members} act={act} open={accessOpen} onOpen={() => setAccessOpen(true)} onClose={() => setAccessOpen(false)}
                        adding={adding} add={add} onChanged={reread}
                    />
                    {f.kind !== 'ban_appeal' && !backgroundOnScreen && can('intel:view') && p.screening?.(f)}
                </aside>
            </div>

            {open?.k === 'finding' && (
                <FindingDialog
                    open file={f} baseStage={open.base} can={can} finances={p.finances} government={p.government} ranks={p.ranks} units={p.units}
                    readSeats={p.readSeats && f.subjectUserId !== null ? () => (p.readSeats as (id: number) => Promise<Picked[]>)(f.subjectUserId as number) : undefined}
                    readAccounts={p.readAccounts} act={act} findingActions={p.findingActions?.(f)}
                    onDone={() => done('Finding recorded.')} onClose={() => setOpen(null)}
                />
            )}
            {open?.k === 'vetting' && (
                <VettingDialog open decision={open.decision} file={f} writesClearance={can('admin:user:manage_clearance')} clearances={p.clearances} act={act}
                    onDone={() => done(open.decision === 'granted' ? (can('admin:user:manage_clearance') ? 'Granted. Their clearance is written.' : 'Granted. The clearance is owed to those who write it.') : 'Refused.')}
                    onClose={() => setOpen(null)} />
            )}
            {open?.k === 'appeal' && (
                <AppealDialog open decision={open.decision} appealId={read.appealId} act={act}
                    onDone={() => done(open.decision === 'upheld' ? 'Upheld. The ban is lifted.' : 'Declined.')} onClose={() => setOpen(null)} />
            )}
            {spec && open?.k === 'reason' && (
                <ReasonDialog open title={spec.title} consequence={spec.consequence} label={spec.label} submitLabel={spec.submit} required={spec.required}
                    max={spec.max} run={spec.run} onDone={() => done(spec.words)} onClose={() => setOpen(null)} testId={`case-reason-${open.key}`}
                    tone={open.key === 'transfer_decline' || open.key === 'transfer_lead_decline' || open.key === 'close' ? 'warn' : undefined} />
            )}
        </article>
    );
}

/**
 * Decline at a stage before the last: the same parts as the Decide box's Decline, in place under "Other ways it ends",
 * never a dialog. The reason is required; the line they read is optional.
 */
function InlineDecline({ name, cooldown, onCancel, onDecline }: { name: string; cooldown: string; onCancel: () => void; onDecline: (reason: string, shown: string) => Promise<string | null> }) {
    const [reason, setReason] = useState('');
    const [shown, setShown] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const firstRef = useRef<HTMLDivElement>(null);
    useEffect(() => { firstRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus(); }, []);
    const submit = async () => {
        if (busy || reason.trim() === '') return;
        setBusy(true);
        setRefusal(null);
        const words = await onDecline(reason, shown);
        setBusy(false);
        if (words) setRefusal(words);
    };
    return (
        <form className="flex flex-col gap-3 rounded-xl border border-risk/40 bg-panel-2 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }} data-testid="case-decline-form" aria-label={`Decline ${name}`}>
            <div ref={firstRef}><DeclineFields ids="case-decline" reason={reason} onReason={setReason} shown={shown} onShown={setShown} cooldown={cooldown} /></div>
            {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="case-decline-refusal">{refusal}</p>}
            <div className="flex flex-wrap justify-end gap-2">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onCancel} data-testid="case-decline-cancel">Cancel</ActionButton>
                <ActionButton variant="danger" size="sm" type="submit" loading={busy} disabled={reason.trim() === ''} className="max-md:min-h-11" data-testid="case-decline-submit">{`Decline ${name}`}</ActionButton>
            </div>
        </form>
    );
}

// ── Read as its row, withheld, or the subject's own view ───────────────────────────

/**
 * Puts a case's id in People Ops' address in place of the withheld handle it holds, replaced in place (never a new entry),
 * on People Ops' page and tab as they are. Mounted only once an act has answered the id, so a file mounted on its own (a
 * test, or before any such act) never asks for the app's navigation.
 */
function CaseAddressReplace({ caseId }: { caseId: string }) {
    const { replacePeopleOps, peopleOpsPage, peopleOpsTab } = useNavigation();
    useEffect(() => {
        replacePeopleOps(peopleOpsPage, { tab: peopleOpsTab, caseId });
    }, [replacePeopleOps, peopleOpsPage, peopleOpsTab, caseId]);
    return null;
}

function GlassControls({ caseId, can, act, reread, withheld }: { caseId: string; can: (p: string) => boolean; act: CaseFileProps['act']; reread: () => void; withheld: boolean }) {
    const [open, setOpen] = useState<'glass' | 'override' | null>(null);
    const answeredRef = useRef<string | null>(null);
    const [addressed, setAddressed] = useState<string | null>(null);
    // Break glass or an override that answers the case's id: the case is readable by it now, so the address holds the id in
    // place of a withheld handle (which opens for a day only), replaced in place; then the file reads again.
    const done = () => {
        setOpen(null);
        const id = answeredRef.current;
        answeredRef.current = null;
        if (id !== null && id !== caseId) setAddressed(id);
        reread();
    };
    const glass = can('hr:case:break_glass');
    const override = withheld && can('hr:case:override_recusal');
    // On a withheld file these two are withheldFileOffersAct (caseFileModel.ts): the register opens such a file only then.
    if (withheld ? !withheldFileOffersAct(can) : !glass) return null;
    return (
        <div className="flex flex-wrap gap-2" data-testid="case-glass-controls">
            {addressed !== null && <CaseAddressReplace caseId={addressed} />}
            {glass && <ActionButton variant="alarm" size="sm" className="max-md:min-h-11" onClick={() => setOpen('glass')} data-testid="case-break-glass">Break glass</ActionButton>}
            {override && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setOpen('override')} data-testid="case-override">{OVERRIDE_RECUSAL_LABEL}</ActionButton>}
            {open === 'glass' && (
                <ReasonDialog open title="Break glass" tone="danger" testId="case-glass"
                    consequence="Opens the case to read, not to act on. It writes an audit entry, tells everyone on the access list, and shows on the case for good."
                    label="Reason" required min={GLASS_REASON_MIN} max={GLASS_REASON_MAX} submitLabel="Open and notify"
                    run={async (r) => { answeredRef.current = answeredCaseId(await act('hr:break_glass', { caseId, reason: r })); }} onDone={done} onClose={() => setOpen(null)} />
            )}
            {open === 'override' && (
                <OverrideRecusalDialog caseId={caseId} act={act} onDone={(id) => { answeredRef.current = id; done(); }} onClose={() => setOpen(null)} />
            )}
        </div>
    );
}

/**
 * A Restricted case read as its row. Taking a case needs full access: the row offers no Claim, and the banner says who can
 * take it on. Unowned, a manager (hr:manager) gives it to a caseworker (hr:reassign_case), so it is never stranded: nobody
 * short of full access can take it, and nobody can be added to its list without full access.
 */
function RowFile(p: CaseFileProps & { read: Extract<CaseRead, { view: 'row' }>; reread: () => void }) {
    const r = p.read;
    const [giving, setGiving] = useState(false);
    const canGive = r.ownerId === null && p.can('hr:manager') && !!p.readOfficers;
    return (
        <article className="flex flex-col gap-4" data-testid="case-row-view">
            <header className="rounded-xl border border-line bg-panel px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <Chip tone={caseKindTone(r.kind)} data-case-kind-tag="">{caseKindWord(r.kind)}</Chip>
                    <h1 className={RECORD_TITLE} {...CAPTURE}>{r.subjectName || 'A member'}</h1>
                    <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-mute" data-testid="case-row-facts">{[...headerFacts(r, p.now, null), caseStageWords(r)].join(' · ')}</span>
                    <StatusChip word={tierWord(r.tier)} size="sm" />
                    <span className="flex items-center gap-1.5 text-[12.5px] text-mute" data-testid="case-row-owner">
                        {r.ownerId !== null ? <>Owner <MemberChip userId={r.ownerId} density="inline" shift={null} /></> : 'Unclaimed'}
                    </span>
                </div>
            </header>
            <Banner tone="info" title="This case is restricted to the people on it.">
                {r.ownerId === null ? ROW_UNOWNED_WORDS : 'Its owner or People Ops can add you to the list.'}
            </Banner>
            {canGive && p.readOfficers && (giving ? (
                <GiveCase selfId={p.selfId} readOfficers={p.readOfficers} give={(to) => p.act('hr:reassign_case', { caseId: r.id, toUserId: to })}
                    onDone={() => { setGiving(false); p.onToast?.(CASE_GIVEN_WORDS, 'success'); p.reread(); }} onCancel={() => setGiving(false)} />
            ) : (
                <div><ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => setGiving(true)} data-testid="case-give-open">Give</ActionButton></div>
            ))}
            <GlassControls caseId={r.id} can={p.can} act={p.act} reread={p.reread} withheld={false} />
        </article>
    );
}

/**
 * A withheld file. For the ONE viewer the override would lift it says what the case is, where it stands and why they are
 * recused, above Override; who it is about stays hidden. Every other viewer reads what they always read: a case exists,
 * its tier and its day.
 */
function WithheldFile(p: CaseFileProps & { read: Extract<CaseRead, { view: 'withheld' }>; reread: () => void }) {
    const r = p.read;
    const day = Math.max(0, Math.floor((p.now - Date.parse(r.createdAt)) / 86_400_000));
    const rec = r.recusal;
    return (
        <article className="flex flex-col gap-4" data-testid="case-withheld-view">
            {rec ? (
                <>
                    <header className="flex flex-col gap-2 rounded-xl border border-line bg-panel px-4 py-3" data-testid="case-withheld-recusal" {...CAPTURE}>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                            <i className="fa-solid fa-lock text-[12px] text-risk" aria-hidden="true" />
                            <Chip tone={caseKindTone(rec.kind)} data-case-kind-tag="">{recusalKindWord(rec)}</Chip>
                            <MonoLabel size="sm" tone="mute" data-testid="case-withheld-facts">{[recusalStageWords(rec), tierWord(r.tier), `day ${day}`].join(' · ')}</MonoLabel>
                        </div>
                        <ul className="flex flex-col gap-1" data-testid="case-withheld-why">
                            {rec.why.map((w) => <li key={w} className="text-[13.5px] text-ink">{recusedWhyWords(w)}</li>)}
                        </ul>
                    </header>
                    <p className="text-[12.5px] text-mute">Who it is about stays hidden while you're recused. Override to open it; your reason goes on its log.</p>
                </>
            ) : (
                <>
                    <p className="flex items-center gap-2 rounded-xl border border-line bg-panel px-4 py-3 text-[13.5px] text-ink">
                        <i className="fa-solid fa-lock text-[12px] text-risk" aria-hidden="true" />
                        {`A case exists · ${tierWord(r.tier).toLowerCase()} · day ${day}`}
                    </p>
                    <p className="text-[12.5px] text-mute">You can't read it. What it is, and who it is about, stay with the people on it.</p>
                </>
            )}
            {/* Break glass and the override name the case by the handle the read carried (the server opens it). */}
            <GlassControls caseId={r.handle} can={p.can} act={p.act} reread={p.reread} withheld />
        </article>
    );
}

function SubjectFile(p: CaseFileProps & { read: Extract<CaseRead, { view: 'subject' }>; reread: () => void; older: (before: string) => void }) {
    const r = p.read;
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    // The court has it: nothing is asked here while it does. Otherwise the form only while their response is asked.
    const court = isWithCourt(r);
    const asked = isOpenCase(r.outcome) && !court && r.response === 'asked';
    const due = asked ? respondByWords(r.stageDueAt, p.now) : null;
    const send = async () => {
        if (busy || text.trim() === '') return;
        setBusy(true);
        setRefusal(null);
        try {
            await p.act('hr:respond_to_case', { caseId: r.id, message: text.trim() });
            setText('');
            p.onToast?.('Your response is on the case.', 'success');
            p.reread();
        } catch (err) {
            setRefusal(wordsOf(err, "Your response wasn't sent. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <article className="flex flex-col gap-4" data-testid="case-subject-view">
            <header className="rounded-xl border border-line bg-panel px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <Chip tone={caseKindTone(r.kind)} data-case-kind-tag="">{caseKindWord(r.kind)}</Chip>
                    <h1 className={RECORD_TITLE}>A case about you</h1>
                    <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-mute">{`${caseRef(r.id)} · ${isOpenCase(r.outcome) ? caseStageWords(r) : OUTCOME_WORDS[r.outcome ?? ''] ?? 'Decided'}`}</span>
                </div>
            </header>
            <section aria-labelledby="case-subject-allegation" className="rounded-xl border border-line bg-panel p-4" {...CAPTURE}>
                <h2 id="case-subject-allegation" className="mb-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">What it says</h2>
                <p className="whitespace-pre-wrap text-[13.5px] leading-[1.55] text-ink">{r.allegation || 'Nothing was written when it opened.'}</p>
                {r.outcomeShown && <p className="mt-3 border-t border-line pt-3 text-[13px] text-ink">{r.outcomeShown}</p>}
            </section>
            {!isOpenCase(r.outcome) && p.findingActions?.(r)}
            <section aria-label="What you are shown" className="rounded-xl border border-line bg-panel p-4" {...CAPTURE}>
                {r.entries.length === 0
                    ? <p className="text-[12.5px] text-mute">Nothing else is shown to you yet.</p>
                    : (
                        <Timeline label="What you are shown">
                            {r.entries.map((e) => (
                                <TimelineItem key={e.id} icon={(ENTRY_ICON[e.kind ?? ''] ?? ENTRY_ICON.system).icon} time={shortWhen(e.createdAt)}>
                                    <p className="whitespace-pre-wrap py-2 text-[12.5px] leading-[1.5] text-ink-2">{e.message}</p>
                                </TimelineItem>
                            ))}
                        </Timeline>
                    )}
                {r.entriesNext && <ActionButton variant="link" size="sm" onClick={() => p.older(r.entriesNext as string)}>Older entries</ActionButton>}
            </section>
            {court && <Banner tone="warn" variant="boxed" data-testid="case-subject-court" role={undefined}
                title={<>The court has this case. Nothing is asked of you here while it does.</>} />}
            {!court && isOpenCase(r.outcome) && r.response === 'proceeded' && (
                <p className="rounded-xl border border-line bg-panel p-3 text-[13px] text-ink" data-testid="case-subject-proceeded">The case went ahead without your response.</p>
            )}
            {!court && r.response === 'answered' && <p className="text-[12.5px] text-mute" data-testid="case-subject-answered">Your response is on the case.</p>}
            {asked && (
                <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }} data-testid="case-respond">
                    {due && <p className={cx('text-[13px] font-semibold', due.overdue ? 'text-risk' : 'text-ink')} data-testid="case-respond-by">{due.text}</p>}
                    <Field label="Your response" hint="You answer once. It is shown on the case to the people deciding it." aside={`${text.length.toLocaleString('en-GB')} / ${ENTRY_MESSAGE_MAX.toLocaleString('en-GB')}`}>
                        <TextArea rows={5} value={text} maxLength={ENTRY_MESSAGE_MAX} onChange={(e) => setText(e.target.value)} />
                    </Field>
                    {refusal && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
                    <div><ActionButton variant="primary" size="sm" type="submit" loading={busy} disabled={text.trim() === ''} className="max-md:min-h-11">Send your response</ActionButton></div>
                </form>
            )}
        </article>
    );
}
