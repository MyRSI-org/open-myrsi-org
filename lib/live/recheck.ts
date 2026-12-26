// Re-judging the live relay's streams. A stream is admitted once at its open; this is what keeps the verdict true
// while it stays open.
//   - the cut door (lib/db/commsCutSignal.ts) is its second consumer, so every writer commsCutSites already holds reaches
//     the streams with no new writer list: onCutOff re-judges those members' streams in that org, onOrgCheck every stream
//     of the org, onRoomCheck the board streams of that room's operation in whatever org they sit (an ally's included);
//   - sessions: revokeUserSessions ends the member's streams itself (lib/db/users.ts, through the hub), and the
//     force-logout writer calls endStreamsSignedBefore;
//   - the board pass runs operation:board_admit again for every board stream every 30 s, today's rotation window;
//   - the phase tick ends a held member's streams (`closed`) within 15 s of a clock-driven close; a the operator close
//     calls closeHeldStreams at once. The operator's streams stay.
// Re-judging is admission again, never a second resolver: admitResolvedMember (lib/live/admit.ts) with its loader seam
// filled from one batched read per org (the org row once, for its context and its enforcement verdict alike, through
// contextAndEnforcementForOrg; the members as the session reads them, their roles' grants once per role, their bans, one
// office-grant policy read, their live seats once per chunk while offices grant), the
// staff verdict, and for a board the dispatcher run the door made, less the member's action throttle (rejudgeAsMember: the
// member did not ask, so their bucket is neither spent nor able to stall it). Refused → `end` (`access`); a session
// revoked → `end` (`revoked`); staff lost → staff signals stop; staff gained → they start, with one `resync`. A read that
// fails is "could not tell": the stream is held as it is and the next pass judges it, at most twice in a row: then a board
// stream, which carries row content, is told to come back through the door (`reconnect`), and an org stream loses its staff
// signals (no staff is never a leak). A run judges at most LIVE_RECHECK_CONCURRENCY at once, applies each verdict as it
// lands, and has a deadline: a stream it has not judged by then counts a hold and the run ends, so the 30 s board pass and
// the two-hold bound hold at the org cap. Work never started is dropped there; a judgement still in flight runs on, and so
// does the work it adds (the org read's member admissions, a member's board admission), inside the same bound, so a
// refusal it reaches applies when it lands. Every run takes the hub's sequence before its reads; a keep (and a staff verdict)
// applies only when that is newer than the stream's last (hub.claimVerdict), so a slow pass that read before a cut never
// undoes the cut, and staff (a quiet board's deltas alike: an open whose admission a cut passed) is gained only from the
// newest judgement begun on the stream, while a refusal applies whenever it lands (an end is never a leak; a viewer who
// regained access comes back through the door). Every entry point is never-throws: it runs behind a writer or on a timer.

import * as db from '../db.js';
import { contextAndEnforcementForOrg, type RequestContext } from '../context.js';
import { evaluateSessionRevocation } from '../auth.js';
import { parseRoomRef } from '../commsNets.js';
import { closedRefusal, maintenancePhase } from '../maintenanceWindow.js';
import { log as baseLog } from '../log.js';
import { admitResolvedMember, clientRoleIdOf, requestBoardVerdict, requestCrewVerdict, staffVerdict, type AdmitLoader, type AuthedUser } from './admit.js';
import { liveHub, type LiveHub, type LiveStream } from './hub.js';
import { LIVE_BOARD_RECHECK_MS, LIVE_MINUTE_PASS_MS, LIVE_PHASE_TICK_MS } from '../liveWire.js';

const log = baseLog.child({ module: 'live.recheck' });

/** The action name a re-judging refusal is audited under. */
export const LIVE_RECHECK_ACTION = 'live:recheck';

/**
 * What the board door and the board pass run: operation:board_admit through the one dispatcher, onto a recorder. The
 * door's open is the member's own request (`rejudge: false`, their action throttle applies); re-judging passes `true`.
 */
export type BoardJudge = (input: {
    ctx: RequestContext;
    user: AuthedUser;
    operationId: string;
    actorIp: string | undefined;
    token: string | undefined;
    rejudge: boolean;
}) => Promise<{ status: number; body: unknown }>;

/** A board stream re-judged this many times in a row without a verdict is told to come back through the door. */
export const BOARD_HOLDS_BEFORE_RECONNECT = 2;

/** An org stream re-judged this many times in a row without a verdict loses its staff signals until one lands. */
export const ORG_HOLDS_BEFORE_QUIET = 2;

/** At most this many of one run's judgements (an org's reads, a member's admission, a board admission) at once. */
export const LIVE_RECHECK_CONCURRENCY = 8;

/**
 * At most this many of one pass's judgements at once, across its runs: three runs' worth, so the reads one blip leaves
 * hanging (for the 300 s of a read with no shorter timeout) never take the next ticks from everyone else, and a stalled
 * database is still asked for no more however many ticks go by.
 */
export const LIVE_RECHECK_PASS_BOUND = LIVE_RECHECK_CONCURRENCY * 3;

/**
 * A run's deadline, under the 30 s board pass: a stream not judged by then counts a hold and the run ends (a judgement
 * still in flight, and the work it adds, applies when it lands), so a slow read or a large org never stretches the passes
 * behind it.
 */
export const LIVE_RECHECK_DEADLINE_MS = 20_000;

let boardJudge: BoardJudge | null = null;

/** The board door registers its judge here (api/liveBoard.ts), so this module never imports the dispatcher. */
export function setBoardJudge(judge: BoardJudge | null): void {
    boardJudge = judge;
}

/**
 * A board admission's answer: admitted, refused, or could not tell. The dispatcher refuses in words with a 4xx (401, 403, the
 * ONE 404 for an operation the viewer may not read, 409); the throttle's 429 and any 5xx (a read that failed, the window) is
 * could not tell, held under the two-hold bound, so one database fault never ends an admitted viewer for `access`. Any other
 * answer that is not an admission is refused: a stream that carries row content is never kept on an answer nobody named.
 */
export function boardVerdictOf(answer: { status: number; body: unknown }): 'admitted' | 'refused' | 'hold' {
    if (answer.status === 429 || answer.status >= 500) return 'hold';
    const data = (answer.body as { data?: { admitted?: unknown } } | null)?.data;
    return answer.status === 200 && data?.admitted === true ? 'admitted' : 'refused';
}

/** One org's reads for a judgement, made once whatever the number of streams. Null: could not tell, hold them all. */
interface OrgReads {
    ctx: RequestContext;
    members: Map<number, AuthedUser>;
    forceLogoutTs: string | null;
    clientRoleId: number | null;
    loader: AdmitLoader;
}

type OrgReadResult = { kind: 'reads'; reads: OrgReads } | { kind: 'gone' } | { kind: 'hold' };

async function readOrg(orgId: string, memberIds: number[]): Promise<OrgReadResult> {
    let ctx: RequestContext;
    let enforcement: () => ReturnType<typeof db.getOrgEnforcement>;
    let members: Map<number, AuthedUser>;
    try {
        // The org row once: its context, and the enforcement verdict judged from the same row (never a cached one).
        ({ ctx, enforcement } = await contextAndEnforcementForOrg(orgId));
        if (ctx.type !== 'TENANT' || ctx.organizationId !== orgId) return { kind: 'gone' };
        members = await db.getMembersForLiveRecheck(orgId, memberIds);
    } catch (e) {
        log.warn('live re-judging held: the org or its members could not be read', { organizationId: orgId, reason: e instanceof Error ? e.name : 'unknown' });
        return { kind: 'hold' };
    }
    const forceLogoutTs = (await db.getSessionRevocationWatermark()).timestamp;
    const clientRoleId = await clientRoleIdOf(orgId);

    // The ban rows for every member at once; a failed read makes the loader throw, so the gate answers 503 and holds.
    const subjects = [...members.values()].map(u => ({ userId: u.id, discordId: u.discordId ?? null }));
    const bans = db.findActiveBansFor(orgId, subjects);
    bans.catch(() => undefined);
    const policy = db.grantingPolicyMemo();
    // While offices grant, the members' live seats are read once per chunk of this pass's members (batchedSeatSource), made in
    // this pass and dropped with it, never kept; while they do not, nothing is read.
    const seats = db.batchedSeatSource(orgId, [...members.keys()], db.LIVE_RECHECK_MEMBER_CHUNK);
    const loader: AdmitLoader = {
        resolveActingUser: (user) => db.resolveActingUser(user, { grantingPolicy: policy, seats }),
        findActiveBan: async (_org, subject) => (await bans).get(subject.userId ?? -1) ?? null,
        getOrgEnforcement: () => enforcement(),
    };
    return { kind: 'reads', reads: { ctx, members, forceLogoutTs, clientRoleId, loader } };
}

type MemberVerdict = { kind: 'keep'; user: AuthedUser; staff: boolean; requestBoard: boolean; requestCrew: boolean } | { kind: 'end' } | { kind: 'hold' };

async function judgeMember(reads: OrgReads, memberId: number): Promise<MemberVerdict> {
    const user = reads.members.get(memberId);
    if (!user) return { kind: 'end' };
    const admitted = await admitResolvedMember({
        ctx: reads.ctx,
        user,
        actorIp: undefined,
        action: LIVE_RECHECK_ACTION,
        banExempt: false,
        enforcement: { suspendExempt: false, lockExempt: true },
        loader: reads.loader,
    });
    if (!admitted.ok) return admitted.status === 503 ? { kind: 'hold' } : { kind: 'end' };
    return {
        kind: 'keep',
        user: admitted.user,
        staff: staffVerdict(admitted.user, reads.clientRoleId),
        requestBoard: requestBoardVerdict(admitted.user, reads.clientRoleId),
        requestCrew: requestCrewVerdict(admitted.user, reads.clientRoleId),
    };
}

/** Whether this stream's session has been revoked since it opened (the member's watermark or the platform's). */
function sessionRevoked(s: LiveStream, user: AuthedUser | undefined, forceLogoutTs: string | null): boolean {
    return evaluateSessionRevocation(new Date(s.sessionIssuedAtMs), {
        tokensValidFrom: user?.tokensValidFrom ?? null,
        forceLogoutTimestamp: forceLogoutTs,
    }).revoked;
}

/**
 * A stream's re-judging could not tell (a stale one is not counted): held, at most twice in a row. The bound's quiet is a
 * verdict as new as the newest hold counted: a keep that read before it (before a move onto the Client role whose own cut
 * could only hold) never turns the staff signals back on. Only a judgement begun after it does.
 */
function holdStream(hub: LiveHub, s: LiveStream, seq: number): void {
    if (s.ended || seq <= s.verdictSeq) return;
    s.holds++;
    s.holdSeq = Math.max(s.holdSeq, seq);
    if (s.operationId) {
        if (s.holds >= BOARD_HOLDS_BEFORE_RECONNECT) hub.reconnect(s);
    } else if (s.holds >= ORG_HOLDS_BEFORE_QUIET) {
        hub.claimVerdict(s, s.holdSeq);
        hub.setVerdict(s, false, false, false);
    }
}

/**
 * Apply a verdict newer than the stream's last. A run of holds ends only with one newer than every hold counted: a keep
 * that read before a judgement that could not tell says nothing about what that one was asked.
 */
function claim(hub: LiveHub, s: LiveStream, seq: number): boolean {
    if (!hub.claimVerdict(s, seq)) return false;
    if (seq > s.holdSeq) s.holds = 0;
    return true;
}

/**
 * A keep's staff, request-board and crew verdicts. Each takes its signals away whenever it applies; each gives them only while no
 * newer judgement of the stream has begun: a keep that read before a cut (before a move onto the Client role) and lands while
 * the cut is still out, or after the cut could only hold, gives nothing, and the next judgement that reads decides.
 */
function applyStaff(hub: LiveHub, s: LiveStream, seq: number, staff: boolean, requestBoard: boolean, requestCrew: boolean): void {
    const stale = seq < s.begunSeq;
    const keepOrGive = (now: boolean, verdict: boolean): boolean => (verdict ? (stale ? now : true) : false);
    hub.setVerdict(s, keepOrGive(s.staff, staff), keepOrGive(s.requestBoard === true, requestBoard), keepOrGive(s.requestCrew === true, requestCrew));
}

/**
 * A board keep's deltas, for a stream the door opened quiet (a cut had passed its admission): given by the same rule as
 * staff, only while no newer judgement of the stream has begun.
 */
function applyBoard(hub: LiveHub, s: LiveStream, seq: number): void {
    if (seq < s.begunSeq) return;
    hub.giveBoard(s);
}

/**
 * How many judgements may be out at once, whoever's run they are. A cut's run has its own; every run of one pass shares
 * that pass's (LIVE_RECHECK_PASS_BOUND, over each run's own LIVE_RECHECK_CONCURRENCY), so judgements still out past their
 * run's deadline count against the runs after it: a stalled database is asked for at most the bound by a pass however many
 * ticks go by, a tick that finds them all out starts none (its streams count the deadline's hold), and a cut's reads never
 * wait behind a pile of passes.
 */
class JudgementSlots {
    private out = 0;
    private readonly runs = new Set<() => void>();

    constructor(private readonly limit: number) {}

    take(): boolean {
        if (this.out >= this.limit) return false;
        this.out++;
        return true;
    }

    /** One landed: the runs waiting are pumped, the oldest first (its late work before a newer run's new work). */
    give(): void {
        this.out--;
        for (const pump of [...this.runs]) pump();
    }

    join(pump: () => void): void { this.runs.add(pump); }
    leave(pump: () => void): void { this.runs.delete(pump); }
}

/**
 * One run's work: at most `concurrency` of its tasks in flight, and no more than its slots allow, tasks added as earlier
 * ones land. At the deadline the tasks never started are dropped and `done` answers false (true when every task ran); a
 * task added after it can only come from one already in flight, and it still runs, inside the same bounds, so the verdict
 * it reaches is applied, never thrown away.
 */
class BoundedRun {
    private readonly queue: Array<() => Promise<void>> = [];
    private inFlight = 0;
    private stopped = false;
    private readonly timer: ReturnType<typeof setTimeout>;
    private settle: (finished: boolean) => void = () => undefined;
    private readonly onSlot = () => this.pump();
    readonly done: Promise<boolean>;

    constructor(private readonly slots: JudgementSlots, private readonly concurrency: number, deadlineMs: number) {
        this.done = new Promise<boolean>((resolve) => { this.settle = resolve; });
        this.timer = setTimeout(() => this.stop(false), deadlineMs);
        this.timer.unref?.();
        this.slots.join(this.onSlot);
    }

    add(task: () => Promise<void>): void {
        this.queue.push(task);
        this.pump();
    }

    pump(): void {
        while (this.queue.length > 0 && this.inFlight < this.concurrency && this.slots.take()) {
            const task = this.queue.shift() as () => Promise<void>;
            this.inFlight++;
            void task().catch(() => undefined).finally(() => {
                this.inFlight--;
                this.slots.give();
            });
        }
        if (this.inFlight > 0 || this.queue.length > 0) return;
        this.stop(true);
        this.slots.leave(this.onSlot);
    }

    private stop(finished: boolean): void {
        if (this.stopped) return;
        this.stopped = true;
        clearTimeout(this.timer);
        // Never started: their streams count the deadline's hold (Judgement.run).
        this.queue.length = 0;
        this.settle(finished);
        if (this.inFlight === 0) this.slots.leave(this.onSlot);
    }
}

/** How a run is bounded (the tests narrow them). `slots`: a pass's, shared by its runs, over each run's own `concurrency`. */
export interface RejudgeLimits {
    concurrency: number;
    deadlineMs: number;
    slots?: JudgementSlots;
}

const DEFAULT_LIMITS: RejudgeLimits = { concurrency: LIVE_RECHECK_CONCURRENCY, deadlineMs: LIVE_RECHECK_DEADLINE_MS };

/** One re-judging run: its sequence, its work, and the streams it has not yet reached. */
class Judgement {
    readonly seq: number;
    private readonly work: BoundedRun;
    private readonly unreached: Set<LiveStream>;

    constructor(readonly hub: LiveHub, readonly boards: boolean, streams: readonly LiveStream[], limits: RejudgeLimits) {
        // The sequence comes before every read of this run: a keep from these reads applies only where nothing newer has.
        this.seq = hub.beginJudgement();
        for (const s of streams) s.begunSeq = this.seq;
        this.work = new BoundedRun(limits.slots ?? new JudgementSlots(limits.concurrency), limits.concurrency, limits.deadlineMs);
        this.unreached = new Set(streams);
    }

    add(task: () => Promise<void>): void { this.work.add(task); }

    /** Reached: true the first time only, so a judgement landing after the deadline counts no second hold. */
    private reach(s: LiveStream): boolean { return this.unreached.delete(s); }

    hold(s: LiveStream): void { if (this.reach(s)) holdStream(this.hub, s, this.seq); }
    /** A refusal (or a revoked session) applies whenever it lands. */
    end(s: LiveStream, reason: 'access' | 'revoked'): void { this.reach(s); this.hub.end(s, reason); }
    keep(s: LiveStream, apply?: () => void): void { this.reach(s); if (claim(this.hub, s, this.seq)) apply?.(); }
    skip(s: LiveStream): void { this.reach(s); }

    /** Run it; at the deadline every stream not yet reached counts a hold. */
    async run(): Promise<void> {
        this.work.pump();
        if (await this.work.done) return;
        for (const s of [...this.unreached]) this.hold(s);
    }
}

async function judgeBoard(j: Judgement, s: LiveStream, reads: OrgReads, user: AuthedUser): Promise<void> {
    if (!s.operationId) return;
    if (!boardJudge) {
        j.end(s, 'access');
        return;
    }
    let verdict: 'admitted' | 'refused' | 'hold';
    try {
        verdict = boardVerdictOf(await boardJudge({ ctx: reads.ctx, user, operationId: s.operationId, actorIp: undefined, token: undefined, rejudge: true }));
    } catch (e) {
        log.warn('live board re-judging held: the admission could not run', { organizationId: s.orgId, reason: e instanceof Error ? e.name : 'unknown' });
        verdict = 'hold';
    }
    if (s.ended) j.skip(s);
    else if (verdict === 'hold') j.hold(s);
    else if (verdict === 'refused') j.end(s, 'access');
    else j.keep(s, () => applyBoard(j.hub, s, j.seq));
}

/**
 * Re-judge these streams: grouped by org, one batched read per org, admission again per member, the session per
 * stream; a board stream also runs its board admission again when `boards` is set. At most `concurrency` at once, each
 * verdict applied as it lands; resolves when every stream is judged or at the deadline (the streams not reached count a
 * hold). The most holds go first, then the least recently judged: the bound's quiet raises `verdictSeq` to a pass that
 * judged nobody, so by that alone a pass that cannot reach everyone would leave the same members behind each time. Never
 * throws.
 */
export async function rejudge(streams: readonly LiveStream[], opts: { boards: boolean }, hub: LiveHub = liveHub, limits: RejudgeLimits = DEFAULT_LIMITS): Promise<void> {
    try {
        const open = streams.filter(s => !s.ended).sort((a, b) => b.holds - a.holds || a.verdictSeq - b.verdictSeq || a.id - b.id);
        const byOrg = new Map<string, LiveStream[]>();
        for (const s of open) {
            const list = byOrg.get(s.orgId) ?? [];
            list.push(s);
            byOrg.set(s.orgId, list);
        }
        const j = new Judgement(hub, opts.boards, open, limits);
        for (const [orgId, list] of byOrg) j.add(() => judgeOrg(j, orgId, list));
        await j.run();
    } catch (e) {
        log.warn('live re-judging failed', { reason: e instanceof Error ? e.name : 'unknown' });
    }
}

async function judgeOrg(j: Judgement, orgId: string, streams: LiveStream[]): Promise<void> {
    const byMember = new Map<number, LiveStream[]>();
    for (const s of streams) {
        const list = byMember.get(s.memberId) ?? [];
        list.push(s);
        byMember.set(s.memberId, list);
    }
    let read: OrgReadResult;
    try {
        read = await readOrg(orgId, [...byMember.keys()]);
    } catch (e) {
        log.warn('live re-judging failed for an org', { organizationId: orgId, reason: e instanceof Error ? e.name : 'unknown' });
        read = { kind: 'hold' };
    }
    if (read.kind === 'hold') {
        for (const s of streams) j.hold(s);
        return;
    }
    if (read.kind === 'gone') {
        for (const s of streams) j.end(s, 'access');
        return;
    }
    const { reads } = read;
    for (const [memberId, mine] of byMember) j.add(() => judgeMemberStreams(j, reads, memberId, mine));
}

/** One member's admission again, applied to their streams as soon as it lands; their boards queued behind it. */
async function judgeMemberStreams(j: Judgement, reads: OrgReads, memberId: number, streams: LiveStream[]): Promise<void> {
    let v: MemberVerdict;
    try {
        v = await judgeMember(reads, memberId);
    } catch (e) {
        log.warn('live re-judging held: a member could not be judged', { organizationId: reads.ctx.organizationId, reason: e instanceof Error ? e.name : 'unknown' });
        v = { kind: 'hold' };
    }
    const user = reads.members.get(memberId);
    for (const s of streams) {
        if (s.ended) { j.skip(s); continue; }
        // A revoked session stays revoked: no newer read can undo it, so it needs no sequence.
        if (user && sessionRevoked(s, user, reads.forceLogoutTs)) { j.end(s, 'revoked'); continue; }
        if (v.kind === 'hold') { j.hold(s); continue; }
        if (v.kind === 'end') { j.end(s, 'access'); continue; }
        const kept = v;
        if (!s.operationId) j.keep(s, () => applyStaff(j.hub, s, j.seq, kept.staff, kept.requestBoard, kept.requestCrew));
        else if (j.boards) j.add(() => judgeBoard(j, s, reads, kept.user));
        else j.skip(s);
    }
}

// ---- The cut door's consumer (lib/db/commsCutSignal.ts loads this at the call, never awaited) ----

/** These members may have lost access: their streams in this org, boards included. Never throws. */
export async function onCutOff(orgId: string, memberIds: readonly number[], hub: LiveHub = liveHub): Promise<void> {
    try {
        hub.noteCut(orgId);
        const ids = new Set(memberIds);
        await rejudge(hub.streamsOfOrg(orgId).filter(s => ids.has(s.memberId)), { boards: true }, hub);
    } catch (e) {
        log.warn('live cut re-judging failed', { organizationId: orgId, reason: e instanceof Error ? e.name : 'unknown' });
    }
}

/** Anyone in this org may have lost access: every stream of the org, boards included. Never throws. */
export async function onOrgCheck(orgId: string, hub: LiveHub = liveHub): Promise<void> {
    try {
        hub.noteCut(orgId);
        await rejudge(hub.streamsOfOrg(orgId), { boards: true }, hub);
    } catch (e) {
        log.warn('live org re-judging failed', { organizationId: orgId, reason: e instanceof Error ? e.name : 'unknown' });
    }
}

/**
 * Whoever is on this room may have lost it: for an operation's room, the board streams of that operation in every org
 * (a joint ally's sit in their own). Another kind of room carries no stream. Never throws.
 */
export async function onRoomCheck(_orgId: string, room: string, hub: LiveHub = liveHub): Promise<void> {
    try {
        const ref = parseRoomRef(room);
        if (!ref || ref.kind !== 'operation') return;
        hub.noteCut(null);
        await rejudge(hub.boardStreamsOf(ref.id), { boards: true }, hub);
    } catch (e) {
        log.warn('live room re-judging failed', { reason: e instanceof Error ? e.name : 'unknown' });
    }
}

// ---- Sessions and the window ----

/** The force-logout writer: every stream whose session was issued before the watermark ends (`revoked`). */
export function endStreamsSignedBefore(timestampIso: string, hub: LiveHub = liveHub): number {
    let ended = 0;
    try {
        // A door still admitting ends the stream it opens (hub.open).
        hub.noteSignedOutBefore(Date.parse(timestampIso));
        for (const s of hub.streams()) {
            if (sessionRevoked(s, undefined, timestampIso)) {
                hub.end(s, 'revoked');
                ended++;
            }
        }
    } catch (e) {
        log.warn('live force sign-out could not close every stream', { reason: e instanceof Error ? e.name : 'unknown' });
    }
    return ended;
}

/** End with `closed` every stream of a caller who does not pass the window, while the platform is closed. Never throws. */
export async function closeHeldStreams(hub: LiveHub = liveHub, nowMs: number = Date.now()): Promise<number> {
    try {
        const settings = await db.getPlatformSettings();
        if (maintenancePhase(settings, nowMs) !== 'closed') return 0;
        const held = hub.streams(s => !s.passesWindow);
        const answer = closedRefusal(settings, nowMs) as unknown as Record<string, unknown>;
        for (const s of held) hub.close(s, answer);
        return held.length;
    } catch (e) {
        log.warn('live close could not end the held streams', { reason: e instanceof Error ? e.name : 'unknown' });
        return 0;
    }
}

// ---- The timers ----

/** Each pass's judgements out at once, across its runs (JudgementSlots). */
const passSlots = { minute: new JudgementSlots(LIVE_RECHECK_PASS_BOUND), board: new JudgementSlots(LIVE_RECHECK_PASS_BOUND) };

/** Tests only: forget the judgements a test left hanging. */
export function resetLiveRecheckForTests(): void {
    passSlots.minute = new JudgementSlots(LIVE_RECHECK_PASS_BOUND);
    passSlots.board = new JudgementSlots(LIVE_RECHECK_PASS_BOUND);
}

/** The minute pass: every org stream, one batched read per org. */
export async function minutePass(hub: LiveHub = liveHub): Promise<void> {
    await rejudge(hub.streams(s => !s.operationId), { boards: false }, hub, { ...DEFAULT_LIMITS, slots: passSlots.minute });
}

/** The board pass: every board stream's admission run again. */
export async function boardPass(hub: LiveHub = liveHub): Promise<void> {
    await rejudge(hub.streams(s => !!s.operationId), { boards: true }, hub, { ...DEFAULT_LIMITS, slots: passSlots.board });
}

/** A pass still running when its tick comes round is not started twice. */
function single(run: () => Promise<unknown>): () => void {
    let running = false;
    return () => {
        if (running) return;
        running = true;
        void run().catch(() => undefined).finally(() => { running = false; });
    };
}

/**
 * Register the three timers on the hub (the door does, at import): they start with the first stream, unref'd, and stop
 * with the last, so registering starts none.
 */
export function installLiveRecheck(hub: LiveHub = liveHub): void {
    hub.registerTicker('minute', LIVE_MINUTE_PASS_MS, single(() => minutePass(hub)));
    hub.registerTicker('board', LIVE_BOARD_RECHECK_MS, single(() => boardPass(hub)));
    hub.registerTicker('phase', LIVE_PHASE_TICK_MS, single(() => closeHeldStreams(hub)));
}
