// Each call is ONE synchronous step (the database's statement / the org's advisory lock), so two concurrent callers see each other's
// writes exactly as two transactions would.
//
//   gov_lapse_case      claim-first: only a hearing, not paused, whose lapse_due_at has come moves to `lapsed`; that call
//                       alone writes the lapsed judgment (not proven, no body; an appeal's outcome by the first finding:
//                       not proven upheld, anything else replaced and named on the first) and withdraws planned rows.
//   gov_justice_pause   every hearing and every case whose entered judgment's appeal window is open, stamped once.
//   gov_justice_resume  every paused case's turn, answer and lapse dues, and its judgment's appeal window, moved on by the
//                       paused time; the stamp cleared.
//   gov_justice_pause_if_off (030)  in the same one step: settings.governmentsConfig read (on only for `enabled: true`),
//                       and gov_justice_pause while it reads off; 0 while on.

import { randomUUID } from 'node:crypto';
import type { GovDb, Row } from './govClockDb';

export interface ClockModel {
    /** The database's own clock (ms). */
    now: number;
    /** Make the next call of this function fail (a connection lost). */
    failNext: Set<string>;
    calls: Array<{ fn: string; args: Row }>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const plus = (at: unknown, ms: number) => (typeof at === 'string' ? iso(Date.parse(at) + ms) : at);

export function installClockModels(db: GovDb, start: number): ClockModel {
    const model: ClockModel = { now: start, failNext: new Set(), calls: [] };
    const prev = db.rpc;
    db.rpc = async (fn: string, args: Row) => {
        if (fn !== 'gov_lapse_case' && fn !== 'gov_justice_pause' && fn !== 'gov_justice_resume' && fn !== 'gov_justice_pause_if_off') return prev(fn, args);
        model.calls.push({ fn, args });
        if (model.failNext.delete(fn)) return { data: null, error: { code: '08006', message: 'connection lost' } };
        const t = db.tables;
        const org = args.p_org as string;
        const nowIso = iso(model.now);
        if (fn === 'gov_justice_pause_if_off') {
            const cfg = (t.settings ?? []).find((s) => s.organization_id === org && s.key === 'governmentsConfig')?.value;
            const on = cfg !== null && typeof cfg === 'object' && !Array.isArray(cfg) && (cfg as { enabled?: unknown }).enabled === true;
            if (on) return { data: 0, error: null };
        }
        if (fn === 'gov_lapse_case') {
            const c = (t.government_cases ?? []).find((r) => r.organization_id === org && r.id === args.p_case);
            if (!c || c.state !== 'hearing' || c.paused_at != null || Date.parse(String(c.lapse_due_at)) > model.now) return { data: { lapsed: false }, error: null };
            c.state = 'lapsed';
            let outcome: string | null = null;
            const first = c.appeal_of_judgment_id == null ? null : (t.government_judgments ?? []).find((j) => j.organization_id === org && j.id === c.appeal_of_judgment_id);
            if (first) outcome = first.finding === 'not_proven' ? 'upheld' : 'replaced';
            const judgments = (t.government_judgments ||= []);
            let j = judgments.find((r) => r.organization_id === org && r.case_id === c.id);
            if (j && j.state !== 'draft') return { data: null, error: { code: 'P0001', message: 'gov_lapse_case: the case already has an entered judgment' } };
            const lapsed = { state: 'entered', finding: 'not_proven', lapsed: true, appeal_outcome: outcome, body: null, drafted_by: null, entered_at: nowIso, appeal_due_at: null };
            if (j) Object.assign(j, lapsed, { version: Number(j.version) + 1 });
            else {
                j = { id: randomUUID(), organization_id: org, case_id: c.id, version: 1, replaced_by_judgment_id: null, ...lapsed };
                judgments.push(j);
            }
            for (const r of t.sanction_actions ?? []) if (r.organization_id === org && r.source === 'judgment' && r.judgment_id === j.id && r.state === 'planned') r.state = 'withdrawn';
            if (outcome === 'replaced' && first && first.replaced_by_judgment_id == null) first.replaced_by_judgment_id = j.id;
            return { data: { lapsed: true, judgmentId: j.id, appealOutcome: outcome }, error: null };
        }
        if (fn === 'gov_justice_pause' || fn === 'gov_justice_pause_if_off') {
            let n = 0;
            for (const c of t.government_cases ?? []) {
                if (c.organization_id !== org || c.paused_at != null) continue;
                const window = (t.government_judgments ?? []).some((j) => j.case_id === c.id && j.organization_id === org && j.state === 'entered'
                    && typeof j.appeal_due_at === 'string' && Date.parse(j.appeal_due_at) > model.now);
                if (c.state === 'hearing' || window) {
                    c.paused_at = nowIso;
                    n += 1;
                }
            }
            return { data: n, error: null };
        }
        let n = 0;
        for (const c of t.government_cases ?? []) {
            if (c.organization_id !== org || c.paused_at == null) continue;
            const shift = Math.max(model.now - Date.parse(String(c.paused_at)), 0);
            for (const j of t.government_judgments ?? []) if (j.case_id === c.id && j.organization_id === org) j.appeal_due_at = plus(j.appeal_due_at, shift);
            c.turn_due_at = plus(c.turn_due_at, shift);
            c.answer_due_at = plus(c.answer_due_at, shift);
            c.lapse_due_at = plus(c.lapse_due_at, shift);
            c.paused_at = null;
            n += 1;
        }
        return { data: n, error: null };
    };
    return model;
}
