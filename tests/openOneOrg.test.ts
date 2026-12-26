import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';

// One organisation answers on every address of this server, and nothing a request says can choose another.
const h = vi.hoisted(() => ({ asked: [] as Array<[string, unknown]>, org: null as Record<string, unknown> | null, cap: null as number | null }));
vi.mock('../lib/supabaseServer', () => {
    const chain = (table: string) => {
        const answer = () => (table === 'pricing_tiers' ? { tier_name: 'free', max_members: h.cap } : h.org);
        const q = {
            select: () => q, limit: () => q, is: () => q, in: () => q, order: () => q,
            eq: (col: string, v: unknown) => { h.asked.push([`${table}.${col}`, v]); return q; },
            single: async () => { const d = answer(); return { data: d, error: d ? null : { code: 'PGRST116' } }; },
            maybeSingle: async () => ({ data: answer(), error: null }),
        };
        return q;
    };
    return { supabase: { from: chain }, handleSupabaseError: () => undefined };
});

import { _resetOrgContextCache, resolveContext } from '../lib/context';
import { orgEnforcementFromRow } from '../lib/db/organizations';
import { cache } from '../lib/cache';
import { THE_ORG_ID } from '../lib/installation';

const from = (host: string, extra: Record<string, string> = {}): Request => ({ headers: { host, ...extra } }) as unknown as Request;
const ORG = { id: THE_ORG_ID, slug: 'my-org', owner_id: 'o', subscription_status: 'active', suspended_at: null, features: null, over_cap_grace_until: null, member_count: 5000, pricing_tier: 'free' };

beforeEach(() => { h.asked = []; h.org = { ...ORG }; h.cap = null; _resetOrgContextCache(); cache.clear?.(); });

describe('one organisation, whatever the address', () => {
    it('two unrelated names, a bare address and a port all give the same organisation, found by its fixed id', async () => {
        for (const host of ['ops.example.org', 'something.else.example', '192.0.2.10:3000', 'localhost:3000', 'manage.example.org', 'www.example.org']) {
            _resetOrgContextCache();
            expect(await resolveContext(from(host)), host).toEqual({ type: 'TENANT', organizationId: THE_ORG_ID, ownerId: 'o', slug: 'my-org' });
        }
        expect(h.asked.length).toBeGreaterThan(0);
        expect(h.asked.every(([col, v]) => col === 'organizations.id' && v === THE_ORG_ID)).toBe(true);
    });

    it('a forwarded host changes nothing', async () => {
        const ctx = await resolveContext(from('ops.example.org', { 'x-forwarded-host': 'other.example' }));
        expect(ctx.organizationId).toBe(THE_ORG_ID);
    });

    it('an empty database is no organisation, never a guess', async () => {
        h.org = null;
        expect((await resolveContext(from('ops.example.org'))).type).toBe('UNKNOWN');
    });

    it('a tier with no member cap never locks, however many members there are', async () => {
        const row = { suspended_at: null, over_cap_grace_until: null, member_count: 5000, pricing_tier: 'free' };
        expect(await orgEnforcementFromRow(THE_ORG_ID, row)).toMatchObject({ locked: false });
    });
});
