// The court's pause and resume (029's gov_justice_pause / gov_justice_resume) and the opening race's stamp (030's
// gov_justice_pause_if_off). Its own module so the openers (./refer.ts, ./appeal.ts) reach it without the switch's notice
// paths (./switch.ts).

import { supabase } from '../../common.js';
import { log } from '../internal.js';

function rpcFailed(fn: string, error: { code?: string } | null): Error {
    return new Error(`${fn}: ${error?.code ?? 'failed'}`);
}

/** gov_justice_pause (029): every hearing and open appeal window stamped. Answers how many. Throws on a failure. */
export async function pauseJustice(organizationId: string, now: Date = new Date()): Promise<number> {
    if (!organizationId) throw new Error('pauseJustice: organizationId is required');
    const { data, error } = await supabase.rpc('gov_justice_pause', { p_org: organizationId, p_now: now.toISOString() });
    if (error) throw rpcFailed('gov_justice_pause', error);
    return typeof data === 'number' ? data : 0;
}

/** gov_justice_resume (029): every paused due moved on by the paused time. Answers how many cases. Throws on a failure. */
export async function resumeJustice(organizationId: string, now: Date = new Date()): Promise<number> {
    if (!organizationId) throw new Error('resumeJustice: organizationId is required');
    const { data, error } = await supabase.rpc('gov_justice_resume', { p_org: organizationId, p_now: now.toISOString() });
    if (error) throw rpcFailed('gov_justice_resume', error);
    return typeof data === 'number' ? data : 0;
}

/**
 * After a case opens: while Government reads off, the pause runs again so the new hearing is stamped. ONE call (030's
 * gov_justice_pause_if_off): the switch is read inside it, under the org's case lock the resume also takes, never here
 * first. A read here and a pause after it let an On save's resume land between them, and the late pause then stamped the
 * whole court with Government on. The server's clock. Never throws (a failure is logged; the case is not stamped).
 */
export async function stampIfSwitchedOff(organizationId: string): Promise<void> {
    try {
        const { error } = await supabase.rpc('gov_justice_pause_if_off', { p_org: organizationId });
        if (error) throw rpcFailed('gov_justice_pause_if_off', error);
    } catch (err) {
        log.error('justice: a case opened as Government went off could not be stamped', { organizationId, err: (err as Error)?.message });
    }
}
