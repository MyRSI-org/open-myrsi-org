// How the link paces itself and how each partner is doing. Nothing here imports the rest of the link.
import { ORG, log, nowIso, partnersChanged, readSetting, supabase } from './store.js';
import type { LinkHealth } from './types.js';

// ── The pace ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LinkPace {
    enabled: boolean;
    opsPollMinutes: number;
    intelPollMinutes: number;
    directoryHours: number;
    pushDebounceMs: number;
    outboundBudgetPerMin: number;
    /** Every pull asks for this much it already had. A repeat costs nothing, a gap is for good. */
    cursorOverlapMinutes: number;
}
export const PACE: Readonly<LinkPace> = Object.freeze({
    enabled: true, opsPollMinutes: 2, intelPollMinutes: 5, directoryHours: 6, pushDebounceMs: 3000, outboundBudgetPerMin: 12, cursorOverlapMinutes: 5,
});

const within = (v: unknown, low: number, high: number, fallback: number): number =>
    Math.min(high, Math.max(low, typeof v === 'number' && Number.isFinite(v) ? v : fallback));

/** The saved pace held inside its bounds: a partner takes 20 requests a minute from one address, whatever is saved here. */
export function paceOf(raw: Partial<Record<keyof LinkPace, unknown>> | null | undefined): LinkPace {
    return {
        enabled: raw?.enabled !== false,
        opsPollMinutes: within(raw?.opsPollMinutes, 1, 60, PACE.opsPollMinutes),
        intelPollMinutes: within(raw?.intelPollMinutes, 2, 240, PACE.intelPollMinutes),
        directoryHours: within(raw?.directoryHours, 1, 168, PACE.directoryHours),
        pushDebounceMs: within(raw?.pushDebounceMs, 1000, 30_000, PACE.pushDebounceMs),
        outboundBudgetPerMin: within(raw?.outboundBudgetPerMin, 4, 15, PACE.outboundBudgetPerMin),
        cursorOverlapMinutes: within(raw?.cursorOverlapMinutes, 1, 60, PACE.cursorOverlapMinutes),
    };
}

let pace: LinkPace = { ...PACE };
/** Read by each run; everything in between uses the last one read. */
export async function readPace(): Promise<LinkPace> {
    pace = paceOf(await readSetting<Record<string, unknown>>('allianceSyncConfig'));
    return pace;
}
export const currentPace = (): LinkPace => pace;

// ── One budget for all calls to a partner ──────────────────────────────────────────────────────────────────────────────

const budgets = new Map<string, { left: number; at: number }>();
/** Takes one call from the partner's budget. A change of state or an alert (`must`) always goes, and still counts. */
export function mayCall(partnerId: string, must = false): boolean {
    const rate = pace.outboundBudgetPerMin;
    const now = Date.now();
    const b = budgets.get(partnerId) ?? { left: rate, at: now };
    b.left = Math.min(rate, b.left + ((now - b.at) / 60_000) * rate);
    b.at = now;
    budgets.set(partnerId, b);
    if (b.left >= 1) { b.left -= 1; return true; }
    if (must) b.left = 0;
    return must;
}

// ── Health ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const DOWN_AFTER = 3;
const WAITS = [60, 120, 300, 600, 1800] as const;
export const healthOf = (failures: number): LinkHealth => (failures >= DOWN_AFTER ? 'down' : failures >= 1 ? 'degraded' : 'healthy');
/** Seconds until a partner that does not answer is asked again. */
export const waitAfter = (failures: number): number => (failures < DOWN_AFTER ? 0 : WAITS[Math.min(failures - DOWN_AFTER, WAITS.length - 1)]);

const partner = (id: string) => supabase.from('alliance_peers').select('sync_health, sync_failures, sync_alert').eq('organization_id', ORG).eq('id', id).maybeSingle();
const write = async (id: string, patch: Record<string, unknown>): Promise<void> => {
    const { error } = await supabase.from('alliance_peers').update({ ...patch, updated_at: nowIso() }).eq('organization_id', ORG).eq('id', id);
    if (error) log.warn('how a partner is doing could not be written', { partnerId: id, code: error.code ?? null });
};

/** Partners that answer, but use up the time a round has for them. Said on their page, and asked after everybody else. */
const slow = new Set<string>();
export const isSlow = (partnerId: string): boolean => slow.has(partnerId);
export function markSlow(partnerId: string, is: boolean): void { if (is) slow.add(partnerId); else slow.delete(partnerId); }

export async function answered(partnerId: string): Promise<void> {
    const { data: was } = await partner(partnerId);
    const now = nowIso();
    const health: LinkHealth = slow.has(partnerId) ? 'degraded' : 'healthy';
    await write(partnerId, { sync_health: health, sync_failures: 0, sync_last_ok_at: now, sync_next_attempt_at: null, last_contact_at: now });
    if (was && was.sync_health !== health) partnersChanged();
}

export async function didNotAnswer(partnerId: string): Promise<void> {
    const { data: was } = await partner(partnerId);
    if (!was) return;
    const failures = (Number(was.sync_failures) || 0) + 1;
    const health = healthOf(failures);
    // A fifth either way, so that several partners coming back are not asked in the same second
    const wait = waitAfter(failures) * (0.8 + Math.random() * 0.4);
    await write(partnerId, { sync_health: health, sync_failures: failures, sync_next_attempt_at: wait > 0 ? new Date(Date.now() + wait * 1000).toISOString() : null });
    if (was.sync_health !== health) {
        log.warn('a partner does not answer', { partnerId, health, failures });
        partnersChanged();
    }
}

/** A partner we could not reach has just called us: ask it again at the next run. Its call says nothing about our way out. */
export function calledUs(p: { id: string; sync_health?: string | null }): void {
    if (p.sync_health === 'down') void write(p.id, { sync_next_attempt_at: nowIso() });
}

/** What somebody who manages partners should know, or null once a run finds nothing wrong. */
export async function setAlert(partnerId: string, words: string | null): Promise<void> {
    const { data: was } = await partner(partnerId);
    if (!was || (was.sync_alert ?? null) === words) return;
    await write(partnerId, { sync_alert: words });
    partnersChanged();
}

// ── What was asked a moment ago ───────────────────────────────────────────────────────────────────────────────────────────

const answers = new Map<string, { until: number; value: unknown }>();
/** Keeps an answer for a while, so that every open page does not ask the partner again. */
export function remember(key: string, value: unknown, forMs: number): void {
    if (answers.size > 2000) answers.clear();
    answers.set(key, { until: Date.now() + forMs, value });
}
export function recall(key: string): { value: unknown } | null {
    const a = answers.get(key);
    return a && a.until > Date.now() ? a : null;
}
export function forgetAnswers(partnerId: string): void { for (const k of answers.keys()) if (k.startsWith(`${partnerId}:`)) answers.delete(k); }

// ── How much of one partner is stored in a day ───────────────────────────────────────────────────────────────────────────

/** Records of one partner's Intelligence taken in between two midnights (UTC). A real org writes a few dozen. */
export const RECORDS_A_DAY = 5000;
const stored = new Map<string, { day: string; n: number }>();
export function roomToday(partnerId: string): number {
    const s = stored.get(partnerId);
    return s && s.day === nowIso().slice(0, 10) ? Math.max(0, RECORDS_A_DAY - s.n) : RECORDS_A_DAY;
}
export function storedToday(partnerId: string, n: number): void { stored.set(partnerId, { day: nowIso().slice(0, 10), n: RECORDS_A_DAY - roomToday(partnerId) + n }); }

// ── Several changes, one push ──────────────────────────────────────────────────────────────────────────────────────────

const waiting = new Map<string, ReturnType<typeof setTimeout>>();
export function settle(key: string, delayMs: number, work: () => Promise<void>): void {
    cancelSettle(key);
    const timer = setTimeout(() => {
        waiting.delete(key);
        void work().catch((err: unknown) => log.warn('a push to partners failed', { kind: err instanceof Error ? err.name : typeof err }));
    }, delayMs);
    timer.unref?.();
    waiting.set(key, timer);
}
export function cancelSettle(key: string): void {
    const t = waiting.get(key);
    if (t) { clearTimeout(t); waiting.delete(key); }
}

/** For tests: as a server that has just started. */
export function forgetPace(): void {
    budgets.clear();
    slow.clear();
    answers.clear();
    stored.clear();
    for (const t of waiting.values()) clearTimeout(t);
    waiting.clear();
    pace = { ...PACE };
}
