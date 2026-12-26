// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// perf 16.0.6: the Marketplace clock's cross-org pre-reads (lib/db/marketplace/clock.ts, clockRules.ts)
// =============================================================================
// An idle org used to cost the clock six reads a tick. Now one read per chunk of org ids asks each due rule, and only the
// orgs it names are walked by the unchanged per-org code. What this file holds:
//   - one definition: each rule chained onto the per-org read and claim (withRule) is the same terms as the pre-read's logic
//     tree (orOfRules), in the code and in the statements a real tick sends; the in-code sorting agrees with the SQL;
//   - the gate changes nothing: every scenario ends in the same rows and the same result with the pre-reads working and
//     with them failing (which walks every org, as before);
//   - the unwinding verdict: a delivered stage of a live contract, or of one cancelled before its delivery, names no org
//     (the contract's own delivered_at and status asked in the !inner embed), and a side must be in the chunk;
//   - fallback: a pre-read that fails, fills its page or does not end walks its chunk; keyset reads page until empty;
//   - the cost: an idle tick is a flat floor of statements, whatever the number of orgs;
//   - listModuleOrgSets answers exactly what listModuleOrgs answers per key, from one read of the orgs.
// The real clock, orgGate, writers and notify() run on the row-store fake (tests/fixtures/marketplaceFakeDb.ts).

const h = vi.hoisted(() => ({
    db: null as unknown as MarketplaceFakeDb,
    lines: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));
vi.mock('../lib/db/sweeps/log', () => ({
    recordSweepActions: async (lines: Array<Record<string, unknown>>) => { h.lines.push(...lines); return { written: lines.length, dropped: 0, lost: 0 }; },
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');
const clock = await import('../lib/db/marketplace/clock');
const R = await import('../lib/db/marketplace/clockRules');
const { isUnwinding } = await import('../lib/db/marketplace/unwind');
const { NOTICE_CONTRACT_COLS } = await import('../lib/db/marketplace/notices');
const { listModuleOrgs, listModuleOrgSets } = await import('../lib/db/sweeps/orgGate');
const { _resetSharedReads } = await import('../lib/sharedRead');
const { invalidatePricingTiers } = await import('../lib/cache');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { runMarketplaceClock, EVERY, PRE_READ_CAP, UNWIND_PRE_READ_ORGS } = clock;
const { ORG_A, ORG_B, L_ORG, A_HOLDER_2, A_MEMBER, B_MEMBER } = W;
const { L_MEMBER_A, STOCK_A } = K;
const NOW = Date.parse('2026-11-20T12:15:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW_ISO = iso(NOW);
const DAY_ISO = iso(NOW + DAY);
const SINCE_ISO = iso(NOW - DAY);

// ── A statement recorder over the fake client ────────────────────────────────

type Call = [string, unknown[]];
interface Statement { table: string; calls: Call[] }
const statements: Statement[] = [];
const client = (): { from: (t: string) => unknown } => h.db.client as { from: (t: string) => unknown };
const realFrom = client().from;
client().from = (table: string) => {
    const st: Statement = { table, calls: [] };
    statements.push(st);
    const b = realFrom(table) as Record<string, unknown>;
    const proxy: Record<string, unknown> = new Proxy(b, {
        get(target, prop) {
            const v = target[prop as string];
            if (typeof v !== 'function') return v;
            if (prop === 'then') return (v as (...a: unknown[]) => unknown).bind(target);
            return (...args: unknown[]) => {
                st.calls.push([String(prop), args]);
                const r = (v as (...a: unknown[]) => unknown).apply(target, args);
                return r === target ? proxy : r;
            };
        },
    });
    return proxy;
};
const callsOf = (st: Statement, name: string): unknown[][] => st.calls.filter(([n]) => n === name).map(([, a]) => a);
const selectOf = (st: Statement): string => String(callsOf(st, 'select')[0]?.[0] ?? '');
const isWrite = (st: Statement) => st.calls.some(([n]) => n === 'update' || n === 'insert' || n === 'delete' || n === 'upsert');
const eqOf = (st: Statement, col: string): unknown => callsOf(st, 'eq').find((a) => a[0] === col)?.[1];

/** A statement's chained terms, as `col.op.value` (the or() and keyset excluded, and the columns named in `skip`). */
function chainedTerms(st: Statement, skip: readonly string[] = []): string[] {
    const out: string[] = [];
    for (const [n, a] of st.calls) {
        const col = String(a[0]);
        if (skip.includes(col)) continue;
        if (n === 'eq' || n === 'gt' || n === 'lte') out.push(`${col}.${n}.${String(a[1])}`);
        else if (n === 'is' && a[1] === null) out.push(`${col}.is.null`);
        else if (n === 'not' && a[1] === 'is' && a[2] === null) out.push(`${col}.not.is.null`);
        else if (['lt', 'gte', 'neq', 'filter', 'like', 'ilike', 'contains'].includes(n)) throw new Error(`unexpected filter ${n} on ${col}`);
    }
    return out.sort();
}

function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quoted = false;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quoted) { cur += c; if (c === '\\') { cur += s[++i]; continue; } if (c === '"') quoted = false; continue; }
        if (c === '"') { quoted = true; cur += c; continue; }
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += c;
    }
    if (cur) out.push(cur);
    return out;
}
const unquote = (v: string) => (/^".*"$/.test(v) ? v.slice(1, -1).replace(/\\(["\\])/g, '$1') : v);

/** An or() tree of and() branches, read back into each branch's terms (independent of the code that wrote it). */
function branchesOf(expr: string, prefix = ''): string[][] {
    return splitTop(expr).map((branch) => {
        const m = /^and\((.*)\)$/.exec(branch);
        const parts = m ? splitTop(m[1]) : [branch];
        return parts.map((p) => {
            const [col, ...rest] = p.split('.');
            const tail = rest.join('.');
            if (tail === 'is.null' || tail === 'not.is.null') return `${prefix}${col}.${tail}`;
            const [op, ...v] = tail.split('.');
            return `${prefix}${col}.${op}.${unquote(v.join('.'))}`;
        }).sort();
    });
}

/** What withRule chains, recorded. */
function termsOfRule(rule: Parameters<typeof R.withRule>[1], prefix = ''): string[] {
    const st: Statement = { table: '-', calls: [] };
    const rec: Record<string, unknown> = {};
    for (const m of ['eq', 'gt', 'lte', 'is', 'not']) rec[m] = (...a: unknown[]) => { st.calls.push([m, a]); return rec; };
    R.withRule(rec, rule, prefix);
    return chainedTerms(st);
}

// ── The world ──────────────────────────────────────────────────────────────────

const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const resetCaches = () => { for (const o of h.db.tables.organizations ?? []) { invalidateFeatureCache(String(o.id)); invalidateOrgEnforcementCache(String(o.id)); } };
const setMarketplace = (org: string, patch: Record<string, unknown>) => {
    const row = h.db.tables.organizations.find((o) => o.id === org)!;
    const features = row.features as Record<string, Record<string, unknown>>;
    row.features = { ...features, marketplace: { ...features.marketplace, ...patch } };
    resetCaches();
};
const orgId = (n: number) => `0f000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** `n` more orgs, Marketplace on, nothing listed, nothing due. */
function addIdleOrgs(n: number): string[] {
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) {
        const id = orgId(i);
        ids.push(id);
        h.db.tables.organizations.push({ id, name: `Idle ${i}`, slug: `idle-${i}`, features: { marketplace: { enabled: true } }, suspended_at: null, member_count: 3, pricing_tier: 'free', over_cap_grace_until: null });
    }
    return ids;
}

/** A sells three from its stock to B's member in two stages: both delivered then cancelled, both delivered and live, or one delivered then cancelled. */
async function deliveredContract(cancel: 'cancel' | 'live' | 'cancel_part'): Promise<string> {
    listing(L_ORG).warehouse_stock_id = STOCK_A;
    h.db.tables.warehouse_movements.push({ id: 'move-initial', organization_id: ORG_A, stock_id: STOCK_A, delta: 10, reason: 'initial' });
    const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] }, B_MEMBER, ORG_B)).id;
    await mkt.acceptMarketplaceContract(cid, A_HOLDER_2, ORG_A);
    const [s1, s2] = K.stagesOf(h.db, cid);
    await mkt.deliverContractStage(cid, s1.id, A_HOLDER_2, ORG_A);
    if (cancel !== 'cancel_part') await mkt.deliverContractStage(cid, s2.id, A_HOLDER_2, ORG_A);
    if (cancel !== 'live') await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, 'The second load never arrived');
    return cid;
}

const PRE_READ_LISTING_COLS = 'id, organization_id, status, expiry_warned_at, expires_at';
/** Every pre-read fails (a timeout), so the tick walks every org org by org: the clock as it was. */
function failPreReads(): void {
    const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
    h.db.readErrors.marketplace_listings = (cols) => (cols === PRE_READ_LISTING_COLS ? TIMEOUT : null);
    h.db.readErrors.organization_bans = (cols) => (cols === 'organization_id' ? TIMEOUT : null);
    h.db.readErrors.marketplace_contracts = (cols, eq) => (cols === NOTICE_CONTRACT_COLS && !('listing_org_id' in eq) ? TIMEOUT : null);
    h.db.readErrors.marketplace_contract_milestones = (cols) => (cols.includes('!inner') ? TIMEOUT : null);
}
const isPreRead = (st: Statement): boolean => !isWrite(st) && (
    (st.table === 'marketplace_listings' && selectOf(st) === PRE_READ_LISTING_COLS)
    || (st.table === 'organization_bans' && selectOf(st) === 'organization_id')
    || (st.table === 'marketplace_contracts' && selectOf(st) === NOTICE_CONTRACT_COLS && callsOf(st, 'in').some((a) => a[0] === 'listing_org_id'))
    || (st.table === 'marketplace_contract_milestones' && selectOf(st).includes('!inner')));

const SKIP_TABLES = new Set(['v_warehouse_stock_with_qty']);
function snapshot(): Record<string, Row[]> {
    return Object.fromEntries(Object.entries(h.db.tables).filter(([k]) => !SKIP_TABLES.has(k)).map(([k, v]) => [k, structuredClone(v)]));
}
function restore(snap: Record<string, Row[]>): void {
    for (const k of Object.keys(h.db.tables)) if (!SKIP_TABLES.has(k) && !(k in snap)) delete h.db.tables[k];
    for (const [k, v] of Object.entries(snap)) h.db.tables[k] = structuredClone(v);
    h.db.readErrors = {};
    resetCaches();
}
/** The rows, with the ids the fake makes up as it goes (a per-run counter) read as one word. */
const normalised = (): string => JSON.stringify(snapshot(), (_k, v) => (typeof v === 'string' && /^(gen-[a-z_]+-\d+|move-\d+|ee000000-0000-4000-8000-\d{12})$/.test(v) ? '<made>' : v));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.db.reset();
    N.seedNoticeWorld(h.db);
    resetCaches();
    h.lines = [];
    statements.length = 0;
});
afterEach(() => { vi.useRealTimers(); });

// ── 1. One definition ──────────────────────────────────────────────────────────

describe('one definition: the per-org read, its claim and the pre-read ask the same terms', () => {
    const rules = {
        warn: R.warnDueRule(NOW_ISO, DAY_ISO),
        expire: R.expireDueRule(NOW_ISO),
        lifted: R.banLiftedRule(SINCE_ISO, NOW_ISO),
        ranOut: R.banRanOutRule(SINCE_ISO, NOW_ISO),
        offer: R.OFFER_OPEN_RULE,
        contract: R.CONTRACT_UNWINDING_RULE,
        stage: R.STAGE_WAITING_RULE,
    };

    it('each rule chained (withRule) reads back from its logic tree (orOfRules) term for term, with or without an embed prefix', () => {
        for (const [name, rule] of Object.entries(rules)) {
            expect(branchesOf(R.orOfRules([rule])), name).toEqual([termsOfRule(rule)]);
            expect(branchesOf(R.orOfRules([rule]), 'contract.'), name).toEqual([termsOfRule(rule, 'contract.')]);
        }
        expect(branchesOf(R.orOfRules([rules.warn, rules.expire]))).toEqual([termsOfRule(rules.warn), termsOfRule(rules.expire)]);
    });

    it('a value never escapes its term: a quote, a comma and parentheses stay inside the quotes', () => {
        const odd: Parameters<typeof R.withRule>[1] = [{ col: 'status', op: 'eq', val: 'a"),or(id.eq.1' }];
        expect(R.orOfRules([odd])).toBe('and(status.eq."a\\"),or(id.eq.1")');
        expect(branchesOf(R.orOfRules([odd]))).toEqual([termsOfRule(odd)]);
    });

    it('ruleHolds judges a row as the SQL does, on both stored time forms, and an unparseable time is unknown (work)', async () => {
        const pgForm = (v: unknown) => (v == null ? null : iso(Date.parse(String(v))).replace('.000Z', '+00:00'));
        const rows: Row[] = [];
        for (const at of [NOW - MIN, NOW, NOW + 1, NOW + DAY - 1, NOW + DAY, NOW + DAY + 1, null]) {
            for (const status of ['active', 'paused']) for (const warned of [null, NOW_ISO]) rows.push({ id: `l${rows.length}`, organization_id: ORG_A, status, expiry_warned_at: warned, expires_at: at === null ? null : iso(at) });
        }
        h.db.tables.marketplace_listings = rows;
        const from = (t: string) => (h.db.client as { from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => object } } }).from(t);
        for (const rule of [rules.warn, rules.expire]) {
            // The fake evaluates the chained filters: the SQL's verdict, row by row.
            const { data } = await (R.withRule(from('marketplace_listings').select('id').eq('organization_id', ORG_A), rule) as unknown as PromiseLike<{ data: Row[] }>);
            const viaSql = new Set(data.map((r) => r.id));
            expect(viaSql.size).toBeGreaterThan(0);
            for (const r of rows) {
                expect(R.ruleHolds(r, rule), JSON.stringify(r)).toBe(viaSql.has(r.id));
                expect(R.ruleHolds({ ...r, expires_at: pgForm(r.expires_at) }, rule), JSON.stringify(r)).toBe(viaSql.has(r.id));
            }
        }
        expect(R.ruleHolds({ status: 'active', expires_at: 'not a time' }, rules.expire)).toBeNull();
        expect(R.ruleHolds({ status: 'active' }, rules.expire)).toBeNull();
    });

    it("the contract's rule is unwind.ts isUnwinding", () => {
        for (const status of ['proposed', 'accepted', 'delivered', 'completed', 'cancelled']) {
            for (const delivered_at of [null, NOW_ISO]) {
                expect(R.ruleHolds({ status, delivered_at }, rules.contract), `${status} ${delivered_at}`).toBe(isUnwinding({ status, delivered_at }));
            }
        }
    });

    it('in a real tick: the listings and bans pre-reads ask exactly what the per-org reads and claims ask', async () => {
        listing(L_ORG).expires_at = iso(NOW + 12 * HOUR);
        listing(L_MEMBER_A).expires_at = iso(NOW - MIN);
        h.db.tables.organization_bans.push(
            { id: 7, organization_id: ORG_A, user_id: A_MEMBER, lifted_at: iso(NOW - HOUR), expires_at: null },
            { id: 8, organization_id: ORG_B, user_id: B_MEMBER, lifted_at: null, expires_at: iso(NOW - HOUR) },
        );
        const r = await runMarketplaceClock(NOW);
        expect([r.warned, r.expired, r.failed]).toEqual([1, 1, false]);

        const pre = statements.filter((s) => s.table === 'marketplace_listings' && isPreRead(s));
        expect(pre).toHaveLength(1);
        const [warnTree, expireTree] = branchesOf(String(callsOf(pre[0], 'or')[0][0]));
        const perOrg = statements.filter((s) => s.table === 'marketplace_listings' && !isPreRead(s) && eqOf(s, 'organization_id') === ORG_A && (isWrite(s) || selectOf(s) === 'id'));
        const warnRead = perOrg.find((s) => !isWrite(s) && chainedTerms(s, ['organization_id']).some((t) => t.startsWith('expiry_warned_at')))!;
        const warnClaim = perOrg.find((s) => callsOf(s, 'update')[0]?.[0] && 'expiry_warned_at' in (callsOf(s, 'update')[0][0] as Row))!;
        const expireRead = perOrg.find((s) => !isWrite(s) && !chainedTerms(s, ['organization_id']).some((t) => t.startsWith('expiry_warned_at')))!;
        const expireClaim = perOrg.find((s) => callsOf(s, 'update')[0]?.[0] && (callsOf(s, 'update')[0][0] as Row).status === 'expired')!;
        expect(chainedTerms(warnRead, ['organization_id'])).toEqual(warnTree);
        expect(chainedTerms(warnClaim, ['organization_id'])).toEqual(warnTree);
        expect(chainedTerms(expireRead, ['organization_id'])).toEqual(expireTree);
        expect(chainedTerms(expireClaim, ['organization_id'])).toEqual(expireTree);
        expect(callsOf(pre[0], 'in')).toEqual([['organization_id', [ORG_A, ORG_B]]]);

        const banPre = statements.filter((s) => s.table === 'organization_bans' && isPreRead(s));
        expect(banPre).toHaveLength(1);
        const [liftedTree, ranOutTree] = branchesOf(String(callsOf(banPre[0], 'or')[0][0]));
        const banReads = statements.filter((s) => s.table === 'organization_bans' && selectOf(s) === 'user_id' && eqOf(s, 'organization_id') === ORG_A);
        expect(banReads.map((s) => chainedTerms(s, ['organization_id'])).sort()).toEqual([liftedTree, ranOutTree].sort());
    });

    it('in a real tick: the open offers and the unwinding pre-reads ask what the per-org walks ask (the contract rule in the embed)', async () => {
        const cid = await deliveredContract('cancel');
        const offer = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B)).id;
        setMarketplace(ORG_B, { cross_org_visible: false });
        statements.length = 0;
        const r = await runMarketplaceClock(NOW);
        expect(r.unwound).toBe(2);
        expect(contract(offer).status).toBe('cancelled');
        expect(contract(cid).status).toBe('cancelled');

        const offerPre = statements.filter((s) => s.table === 'marketplace_contracts' && isPreRead(s));
        const offerWalk = statements.filter((s) => s.table === 'marketplace_contracts' && !isWrite(s) && selectOf(s) === NOTICE_CONTRACT_COLS && eqOf(s, 'listing_org_id') === ORG_A);
        expect(offerPre.length).toBeGreaterThan(0);
        expect(offerWalk.length).toBeGreaterThan(0);
        for (const s of [...offerPre, ...offerWalk]) expect(chainedTerms(s, ['listing_org_id', 'id'])).toEqual(termsOfRule(R.OFFER_OPEN_RULE));

        const stagePre = statements.filter((s) => s.table === 'marketplace_contract_milestones' && isPreRead(s));
        expect(stagePre.length).toBeGreaterThan(0);
        const contractWalk = statements.filter((s) => s.table === 'marketplace_contracts' && !isWrite(s) && callsOf(s, 'or').some((a) => String(a[0]).includes(`seller_org_id.eq.${ORG_A}`)));
        const stageWalk = statements.filter((s) => s.table === 'marketplace_contract_milestones' && !isWrite(s) && selectOf(s) === 'id, contract_id');
        expect(contractWalk.length).toBeGreaterThan(0);
        expect(stageWalk.length).toBeGreaterThan(0);
        for (const s of stagePre) {
            const own = chainedTerms(s, ['id']).filter((t) => !t.startsWith('contract.'));
            const embedded = chainedTerms(s).filter((t) => t.startsWith('contract.'));
            expect(own).toEqual(termsOfRule(R.STAGE_WAITING_RULE));
            expect(embedded).toEqual(termsOfRule(R.CONTRACT_UNWINDING_RULE, 'contract.'));
            expect(selectOf(s)).toBe('id, contract:marketplace_contracts!inner(seller_org_id, buyer_org_id)');
            const [orExpr, opts] = callsOf(s, 'or')[0] as [string, { referencedTable?: string }];
            expect(opts).toEqual({ referencedTable: 'contract' });
            expect(orExpr).toMatch(/^seller_org_id\.in\.\(("[0-9a-f-]{36}",?)+\),buyer_org_id\.in\.\(("[0-9a-f-]{36}",?)+\)$/);
        }
        for (const s of contractWalk) expect(chainedTerms(s, ['id'])).toEqual(termsOfRule(R.CONTRACT_UNWINDING_RULE));
        for (const s of stageWalk) expect(chainedTerms(s)).toEqual(termsOfRule(R.STAGE_WAITING_RULE));
    });
});

// ── 2. The gate changes nothing ────────────────────────────────────────────────

describe('the gate changes nothing: the same rows and the same result with the pre-reads working and failing', () => {
    const scenarios: Array<[string, () => Promise<void> | void]> = [
        ['an idle tick', () => undefined],
        ['a listing due its warning, another past its end', () => {
            listing(L_ORG).expires_at = iso(NOW + 12 * HOUR);
            listing(L_MEMBER_A).expires_at = iso(NOW - MIN);
        }],
        ['on the edges: exactly now, exactly a day out, just past a day, warned already', () => {
            listing(L_ORG).expires_at = iso(NOW);
            listing(L_MEMBER_A).expires_at = iso(NOW + DAY);
            listing(K.L_ORG_SVC).expires_at = iso(NOW + DAY + 1);
            listing(K.L_ORG_WANT).expires_at = iso(NOW + HOUR);
            listing(K.L_ORG_WANT).expiry_warned_at = iso(NOW - HOUR);
        }],
        ['a ban lifted in the window, one run out, one ended too long ago', async () => {
            h.db.tables.organization_bans.push({ id: 9, organization_id: ORG_A, user_id: A_MEMBER, lifted_at: null, expires_at: iso(NOW + 7 * DAY) });
            await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, W.A_NAMED_ADMIN, ORG_A);
            h.db.tables.organization_bans.find((b) => b.id === 9)!.lifted_at = iso(NOW - HOUR);
            h.db.tables.organization_bans.push(
                { id: 10, organization_id: ORG_B, user_id: B_MEMBER, lifted_at: null, expires_at: iso(NOW - MIN) },
                { id: 11, organization_id: ORG_B, user_id: W.B_HOLDER, lifted_at: iso(NOW - 2 * DAY), expires_at: null },
            );
        }],
        ['an offer that no longer reaches, and one inside one org', async () => {
            await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 1 }, B_MEMBER, ORG_B);
            await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1, asOrg: true }, W.A_HOLDER_1, ORG_A);
            setMarketplace(ORG_B, { cross_org_visible: false });
        }],
        ['a contract cancelled from delivered, its stages waiting on the other org', async () => { await deliveredContract('cancel'); }],
        ['a live contract with its stages delivered (the verdict: no unwinding)', async () => { await deliveredContract('live'); }],
        ['a contract cancelled before its delivery, one stage delivered', async () => { await deliveredContract('cancel_part'); }],
        ['a frozen side: the unwinding contract\'s seller org is not passed by the gate', async () => {
            await deliveredContract('cancel');
            h.db.tables.organizations.find((o) => o.id === ORG_A)!.suspended_at = iso(NOW - DAY);
        }],
    ];

    it.each(scenarios)('%s', async (_name, arrange) => {
        await arrange();
        resetCaches();
        const before = snapshot();
        statements.length = 0;
        const withPreReads = await runMarketplaceClock(NOW);
        const rowsWith = normalised();
        const linesWith = [...h.lines];
        const usedPreReads = statements.filter(isPreRead).length;

        restore(before);
        h.lines = [];
        failPreReads();
        statements.length = 0;
        const walked = await runMarketplaceClock(NOW);
        h.db.readErrors = {};
        expect(usedPreReads).toBeGreaterThan(0);
        expect(withPreReads).toEqual(walked);
        expect(rowsWith).toBe(normalised());
        expect(linesWith).toEqual(h.lines);
    });
});

// ── 3. The unwinding verdict ───────────────────────────────────────────────────

describe("the unwinding pre-read: the contract's own rule in the embed, a side in the chunk", () => {
    it('a live contract whose stages are delivered names nobody: no walk, no desk told, nothing failed', async () => {
        const cid = await deliveredContract('live');
        expect(K.stagesOf(h.db, cid).every((s) => s.delivered_at != null && s.unwound_at == null)).toBe(true);
        expect(await clock.stagesWaitingIn([ORG_A, ORG_B])).toEqual(new Set());
        statements.length = 0;
        const r = await runMarketplaceClock(NOW);
        expect(r.failed).toBe(false);
        expect(r.told).toBe(0);
        expect(statements.filter((s) => s.table === 'marketplace_contracts' && callsOf(s, 'or').length > 0)).toEqual([]);
        expect(N.noticeRows(h.db, { type: 'marketplace_payment_to_reject' })).toEqual([]);
    });

    it("a contract cancelled before its delivery (the contract's delivered_at null) names nobody", async () => {
        const cid = await deliveredContract('cancel_part');
        expect(contract(cid).status).toBe('cancelled');
        expect(contract(cid).delivered_at ?? null).toBeNull();
        expect(K.stagesOf(h.db, cid).some((s) => s.delivered_at != null && s.unwound_at == null)).toBe(true);
        expect(await clock.stagesWaitingIn([ORG_A, ORG_B])).toEqual(new Set());
    });

    it('cancelled from delivered: both sides in the chunk are named; a side outside the chunk is not', async () => {
        await deliveredContract('cancel');
        expect(await clock.stagesWaitingIn([ORG_A, ORG_B])).toEqual(new Set([ORG_A, ORG_B]));
        expect(await clock.stagesWaitingIn([ORG_B])).toEqual(new Set([ORG_B]));
        expect(await clock.stagesWaitingIn([orgId(1)])).toEqual(new Set());
    });

    it('pages until a page comes back empty, never stopping at a short one, and keeps each statement to 100 ids', async () => {
        h.db.honourOrder = true;
        const orgs = addIdleOrgs(120);
        // 450 waiting stages on contracts cancelled from delivered, spread over the orgs.
        for (let i = 0; i < 150; i++) {
            const cid = `cd000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
            h.db.tables.marketplace_contracts.push({ id: cid, status: 'cancelled', delivered_at: NOW_ISO, seller_org_id: orgs[i % 120], buyer_org_id: orgs[(i * 7) % 120] });
            for (let k = 0; k < 3; k++) h.db.tables.marketplace_contract_milestones.push({ id: 10_000 + i * 3 + k, contract_id: cid, delivered_at: NOW_ISO, unwound_at: null });
        }
        statements.length = 0;
        const named = await clock.stagesWaitingIn(orgs);
        const expected = new Set<string>();
        for (let i = 0; i < 150; i++) { expected.add(orgs[i % 120]); expected.add(orgs[(i * 7) % 120]); }
        expect(named).toEqual(expected);
        const reads = statements.filter(isPreRead);
        // Three parts of at most 50 orgs; each pages to its empty page.
        expect(reads.length).toBeGreaterThan(3);
        for (const s of reads) {
            const ids = String(callsOf(s, 'or')[0][0]).match(/[0-9a-f]{8}-[0-9a-f-]{27}/g) ?? [];
            expect(ids.length).toBeLessThanOrEqual(2 * UNWIND_PRE_READ_ORGS);
        }
    });
});

// ── 4. Fallback, paging and saturation ─────────────────────────────────────────

describe('a pre-read that cannot tell walks its chunk, as before', () => {
    it('the listings pre-read failing: every org is walked and the due listings still move', async () => {
        listing(L_ORG).expires_at = iso(NOW + 12 * HOUR);
        listing(L_MEMBER_A).expires_at = iso(NOW - MIN);
        failPreReads();
        const r = await runMarketplaceClock(NOW);
        expect([r.warned, r.expired]).toEqual([1, 1]);
        expect(r.failed).toBe(false);
    });

    it('a full page is saturated: the chunk is walked (never "nothing due" from a cut read)', async () => {
        h.db.tables.marketplace_listings.push(...Array.from({ length: PRE_READ_CAP }, (_, i) => W.orgListingRow({ id: `fill-${i}`, expires_at: iso(NOW - MIN) })));
        expect(await clock.listingsDueIn([ORG_A, ORG_B], NOW_ISO, DAY_ISO)).toEqual({ warn: EVERY, expire: EVERY });
        h.db.tables.organization_bans.push(...Array.from({ length: PRE_READ_CAP }, (_, i) => ({ id: 100 + i, organization_id: ORG_B, user_id: 1000 + i, lifted_at: iso(NOW - HOUR), expires_at: null })));
        expect(await clock.bansEndedIn([ORG_A, ORG_B], NOW)).toBe(EVERY);
        h.db.tables.marketplace_listings = h.db.tables.marketplace_listings.filter((l) => !String(l.id).startsWith('fill-'));
        h.db.tables.organization_bans = h.db.tables.organization_bans.filter((b) => Number(b.id) < 100);
        expect(await clock.listingsDueIn([ORG_A, ORG_B], NOW_ISO, DAY_ISO)).toEqual({ warn: new Set(), expire: new Set() });
        expect(await clock.bansEndedIn([ORG_A, ORG_B], NOW)).toEqual(new Set());
    });

    it('each pre-read failing answers EVERY', async () => {
        failPreReads();
        expect(await clock.listingsDueIn([ORG_A], NOW_ISO, DAY_ISO)).toEqual({ warn: EVERY, expire: EVERY });
        expect(await clock.bansEndedIn([ORG_A], NOW)).toBe(EVERY);
        expect(await clock.offersToJudgeIn([ORG_A])).toBe(EVERY);
        expect(await clock.stagesWaitingIn([ORG_A])).toBe(EVERY);
    });

    it('the listings pre-read sorts its rows by the rules: a warning-due org is not an expiry-due one', async () => {
        listing(L_ORG).expires_at = iso(NOW + 12 * HOUR);
        listing(L_MEMBER_A).expires_at = iso(NOW + 3 * DAY);
        expect(await clock.listingsDueIn([ORG_A, ORG_B], NOW_ISO, DAY_ISO)).toEqual({ warn: new Set([ORG_A]), expire: new Set() });
        listing(L_MEMBER_A).expires_at = iso(NOW - MIN);
        listing(L_ORG).expires_at = null;
        expect(await clock.listingsDueIn([ORG_A, ORG_B], NOW_ISO, DAY_ISO)).toEqual({ warn: new Set(), expire: new Set([ORG_A]) });
    });

    it("a stored time a microsecond past the bound (Date.parse drops it) is unknown, so the org is walked for both rules", async () => {
        // Postgres keeps microseconds: 12:15:00.000500 is after now in SQL (due its warning, not yet expired), but Date.parse
        // reads it as exactly now. Sorted by the truncated instant it would be expiry-due only, and its warning skipped.
        const warn = R.warnDueRule(NOW_ISO, DAY_ISO);
        const expire = R.expireDueRule(NOW_ISO);
        const row = { id: 'micro', organization_id: ORG_A, status: 'active', expiry_warned_at: null, expires_at: NOW_ISO.replace('.000Z', '.000500+00:00') };
        expect(Date.parse(String(row.expires_at))).toBe(NOW);
        expect(R.ruleHolds(row, warn)).toBeNull();
        expect(R.ruleHolds(row, expire)).toBeNull();
        // A stored time with microseconds that are all zero is the bound itself: judged exactly.
        expect(R.ruleHolds({ ...row, expires_at: NOW_ISO.replace('.000Z', '.000000+00:00') }, expire)).toBe(true);
        expect(R.ruleHolds({ ...row, expires_at: NOW_ISO.replace('.000Z', '.000000+00:00') }, warn)).toBe(false);

        // The real pre-read, answered that row (the fake compares times as text, so it is handed the row).
        const realFrom2 = client().from;
        const canned = (): unknown => {
            const b: Record<string, unknown> = {};
            for (const m of ['select', 'in', 'or', 'order', 'limit']) b[m] = () => b;
            b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [row], error: null }).then(ok);
            return b;
        };
        client().from = (t: string) => (t === 'marketplace_listings' ? canned() : realFrom2(t));
        try {
            expect(await clock.listingsDueIn([ORG_A, ORG_B], NOW_ISO, DAY_ISO)).toEqual({ warn: new Set([ORG_A]), expire: new Set([ORG_A]) });
        } finally {
            client().from = realFrom2;
        }
    });

    it('the open offers pre-read pages until empty, and names only orgs with an offer the walk could withdraw', async () => {
        h.db.honourOrder = true;
        const orgs = addIdleOrgs(30);
        const offer = (i: number, listingOrg: string, buyerOrg: string | null): Row => ({
            id: `ce000000-0000-4000-8000-${String(i).padStart(12, '0')}`, status: 'proposed', listing_id: `li-${i}`, listing_org_id: listingOrg,
            seller_id: null, seller_org_id: listingOrg, seller_is_org: true, buyer_id: 5000 + i, buyer_org_id: buyerOrg, buyer_is_org: false, proposed_by_id: 5000 + i,
        });
        // 420 offers inside their own org (never lose reach) across every org, then one cross-org offer and one whose proposing org is gone.
        for (let i = 0; i < 420; i++) h.db.tables.marketplace_contracts.push(offer(i, orgs[i % 30], orgs[i % 30]));
        h.db.tables.marketplace_contracts.push(offer(500, orgs[3], orgs[4]), offer(501, orgs[9], null));
        statements.length = 0;
        expect(await clock.offersToJudgeIn(orgs)).toEqual(new Set([orgs[3], orgs[9]]));
        // 422 rows: 200, 200, 22, then the empty page.
        expect(statements.filter(isPreRead)).toHaveLength(4);
    });
});

// ── 5. The cost of an idle tick ────────────────────────────────────────────────

describe('an idle tick is a flat floor of statements, whatever the number of orgs', () => {
    /** Statements one tick sends, by kind. */
    async function idleTick(failing: boolean): Promise<{ total: number; preReads: number; perOrg: number; gate: number }> {
        h.db.honourOrder = true;
        resetCaches();
        if (failing) failPreReads();
        statements.length = 0;
        const r = await runMarketplaceClock(NOW);
        h.db.readErrors = {};
        expect(r.failed).toBe(false);
        expect(r.warned + r.expired + r.withdrawn + r.unwound + r.owedAgain).toBe(0);
        const gate = statements.filter((s) => s.table === 'organizations' || s.table === 'pricing_tiers').length;
        const preReads = statements.filter(isPreRead).length;
        return { total: statements.length, preReads, perOrg: statements.length - gate - preReads, gate };
    }

    it.each([[2, 0], [12, 10], [122, 120]])('%i orgs: one org listing, one cap read, a pre-read per rule per chunk, nothing per org', async (orgs, idle) => {
        addIdleOrgs(idle);
        const after = await idleTick(false);
        const chunks = Math.ceil(orgs / 100);
        const halves = Math.ceil(orgs / UNWIND_PRE_READ_ORGS);
        // The org listing is one page of up to 500 carrying its exact count, and the caps once.
        expect(after.gate).toBe(2);
        expect(after.preReads).toBe(3 * chunks + halves);
        expect(after.perOrg).toBe(0);

        // The per-org walk the pre-reads replaced (every pre-read failing walks every org as the clock did): six reads an org.
        const walked = await idleTick(true);
        expect(walked.perOrg).toBe(6 * orgs);
    });
});

// ── 6. One read of the orgs ────────────────────────────────────────────────────

describe('listModuleOrgSets: exactly listModuleOrgs per key, from one read of the orgs', () => {
    it('Marketplace on, off, suspended, locked over the cap, no tier: the same answers, one org listing and one cap read', async () => {
        h.db.honourOrder = true;
        const ids = addIdleOrgs(8);
        const org = (id: string) => h.db.tables.organizations.find((o) => o.id === id)!;
        org(ids[0]).features = { marketplace: { enabled: false } };
        org(ids[1]).suspended_at = iso(NOW - DAY);
        org(ids[2]).subscription_status = 'deleted';
        Object.assign(org(ids[3]), { pricing_tier: 'small', member_count: 9, over_cap_grace_until: null });
        Object.assign(org(ids[4]), { pricing_tier: 'small', member_count: 9, over_cap_grace_until: iso(NOW + DAY) });
        org(ids[5]).pricing_tier = 'retired';
        org(ids[6]).member_count = null;
        org(ids[7]).features = {};
        const one = [await listModuleOrgs('marketplace', NOW), await listModuleOrgs(null, NOW)];
        // Read afresh (the org gate's shared read and the held ladder would serve the calls above: tests/orgGateSnapshot.test.ts).
        _resetSharedReads();
        invalidatePricingTiers();
        statements.length = 0;
        const both = await listModuleOrgSets(['marketplace', null], NOW);
        expect(both).toEqual(one);
        expect(statements.map((s) => s.table)).toEqual(['organizations', 'pricing_tiers']);
        expect(both[0]).not.toContain(ids[0]);
        expect(both[1]).toContain(ids[0]);
        for (const out of [ids[1], ids[2], ids[3], ids[5], ids[6]]) expect(both[1]).not.toContain(out);
    });
});
