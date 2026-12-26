import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// =============================================================================
// finance_reconcile_balances org-scope pin
// =============================================================================
//
// The pre-Phase-2 reconcile RPC was 0-arg and aggregated treasury_accounts
// across ALL organizations; `finance:reconcile` (a tenant-permission action)
// returned every tenant's drift rows. Phase 2 replaced it with
// finance_reconcile_balances(p_org uuid) and DROPped the 0-arg overload.
// This suite pins the TS caller's half of that contract.
//   1. reconcileBalances always passes the caller's org as p_org, and
//   2. it fails CLOSED (throws, no RPC issued) when the org id is absent —
//      so a future caller that forgets to thread organizationId cannot fall
//      back to any unscoped behaviour.

const h = vi.hoisted(() => ({
    rpcCalls: [] as Array<{ fn: string; args: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        rpc: (fn: string, args?: unknown) => {
            h.rpcCalls.push({ fn, args });
            return Promise.resolve({ data: [], error: null });
        },
    },
    handleSupabaseError: () => undefined,
}));

import { reconcileBalances } from '../lib/db/finances';

beforeEach(() => {
    h.rpcCalls = [];
});

describe('reconcileBalances is org-scoped', () => {
    it('passes the caller org as p_org to the scoped RPC', async () => {
        await reconcileBalances('org-caller');
        expect(h.rpcCalls).toEqual([
            { fn: 'finance_reconcile_balances', args: { p_org: 'org-caller' } },
        ]);
    });

    it('fails closed (no RPC) when organizationId is missing', async () => {
        await expect(reconcileBalances(undefined as unknown as string))
            .rejects.toThrow(/organizationId is required/);
        expect(h.rpcCalls).toHaveLength(0);
    });
});

// Migration 010 RE-CREATES both aggregates over the booked set {confirmed, reversed} (a reversal
// left false drift under the confirmed-only sum). `supabase.rpc` binds arguments BY NAME, so a
// re-create that renamed the org argument would turn every call into PGRST202 — which the
// reconcile swallows as "no drift" and the overview as "fall back to the JS scan". The names the
// TS sends must be the names the generated types declare.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('the re-created aggregates keep the argument names the TS sends', () => {
    const types = readFileSync(path.join(ROOT, 'lib/database.types.ts'), 'utf8').replace(/\r\n/g, '\n');
    const src = readFileSync(path.join(ROOT, 'lib/db/finances.ts'), 'utf8');
    const argsOf = (fn: string) => new RegExp(`\\n {6}${fn}: \\{\\n {8}Args: \\{ ([^}]*) \\}`).exec(types)?.[1];

    it('finance_reconcile_balances(p_org)', () => {
        expect(argsOf('finance_reconcile_balances')).toBe('p_org: string');
        expect(src).toContain("supabase.rpc('finance_reconcile_balances', { p_org: organizationId })");
    });

    it('finance_overview_stats(p_org_id)', () => {
        expect(argsOf('finance_overview_stats')).toBe('p_org_id: string');
        expect(src).toContain("supabase.rpc('finance_overview_stats', { p_org_id: organizationId })");
    });
});
