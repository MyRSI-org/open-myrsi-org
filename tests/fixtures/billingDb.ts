// The billing ask's world, over tests/fixtures/supportDb.ts. Registers the plain tables the portal reads
// (organizations, pricing_tiers, platform_users, platform_audit_log) and a Stripe fake whose answers each test sets.
// Use with vi.mock('./lib/stripeClient', () => ({ getStripe: () => stripeFake })) and the supportDb mocks.
import { world, resetSupportWorld, ORG, OTHER_ORG, type Row } from './supportDb';

export const OWNER = '00000000-0000-4000-8000-0000000000a1';
export const OTHER_OWNER = '00000000-0000-4000-8000-0000000000b2';
export const STRANGER = '00000000-0000-4000-8000-0000000000c3';
export const ADMIN = '00000000-0000-4000-8000-0000000000ad';
export const THIRD_ORG = 'c0000000-0000-4000-8000-00000000000c';

export const tbl = (name: string): Row[] => (world.tables as unknown as Record<string, Row[]>)[name];

export interface StripeScript {
    /** subscription id -> the subscription, or an Error to throw, or 'hang' to never answer. */
    subs: Record<string, unknown>;
    customers: Record<string, unknown>;
    invoices: Record<string, unknown>;
    calls: string[];
}
export const stripe: StripeScript = { subs: {}, customers: {}, invoices: {}, calls: [] };

const answer = (what: string, table: Record<string, unknown>, id: string): Promise<unknown> => {
    stripe.calls.push(`${what}:${id}`);
    const v = table[id];
    if (v === 'hang') return new Promise(() => { /* never answers: the bound must */ });
    if (v instanceof Error) return Promise.reject(v);
    if (v === undefined) return Promise.reject(Object.assign(new Error('No such object'), { statusCode: 404, code: 'resource_missing' }));
    return Promise.resolve(structuredClone(v));
};

export const stripeFake = {
    subscriptions: { retrieve: (id: string) => answer('sub', stripe.subs, id) },
    customers: { retrieve: (id: string) => answer('customer', stripe.customers, id) },
    invoices: {
        retrieve: (id: string) => answer('invoice', stripe.invoices, id),
        /** Stripe's list: filtered by customer and, when given, subscription; newest first; cut at `limit` with has_more. */
        list: (p: { customer?: string; subscription?: string; limit?: number }) => {
            stripe.calls.push(`invoices.list:${JSON.stringify(p)}`);
            const subOf = (v: Record<string, unknown>) => ((v.parent as { subscription_details?: { subscription?: string } } | undefined)?.subscription_details?.subscription ?? v.subscription) as string | undefined;
            const all = Object.values(stripe.invoices)
                .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object' && !(v instanceof Error))
                .filter((v) => v.customer === p.customer && (p.subscription === undefined || subOf(v) === p.subscription))
                .sort((a, b) => Number(b.created ?? 0) - Number(a.created ?? 0));
            const limit = p.limit ?? 10;
            return Promise.resolve({ object: 'list', data: structuredClone(all.slice(0, limit)), has_more: all.length > limit });
        },
    },
};

export const futureEnd = (ms: number) => Math.floor(ms / 1000) + 20 * 86_400;

/** A healthy Standard subscription on a card that has not expired, its next invoice in 20 days. */
export function healthySub(nowMs: number, card: Record<string, unknown> = { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2099 }) {
    return {
        id: 'sub_1', status: 'active', cancel_at_period_end: false, customer: 'cus_1',
        default_payment_method: { id: 'pm_1', card: { ...card, fingerprint: 'fp_SECRET' }, billing_details: { name: 'Mercer Card' } },
        items: { data: [{ current_period_end: futureEnd(nowMs), price: { unit_amount: 1900, currency: 'usd' } }] },
    };
}

export const invoice = (id: string, customer: string, sub: string) => ({
    id, customer, parent: { subscription_details: { subscription: sub } }, amount_paid: 1900, number: `INV-${id}`,
});

export function resetBillingWorld(): void {
    resetSupportWorld();
    const t = world.tables as unknown as Record<string, Row[]>;
    t.organizations = [
        { id: ORG, name: "Jim's Rescue", slug: 'lyra', owner_id: OWNER, pricing_tier: 'standard', member_count: 412, stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1' },
        { id: OTHER_ORG, name: 'Atlas Haulage', slug: 'atlas', owner_id: OTHER_OWNER, pricing_tier: 'standard', member_count: 90, stripe_customer_id: 'cus_2', stripe_subscription_id: 'sub_2' },
        { id: THIRD_ORG, name: 'Dustbowl Co-op', slug: 'dustbowl', owner_id: OWNER, pricing_tier: 'free', member_count: 12, stripe_customer_id: null, stripe_subscription_id: null },
    ];
    t.pricing_tiers = [{ tier_name: 'standard', max_members: 500 }, { tier_name: 'free', max_members: 25 }];
    t.platform_users = [
        { id: OWNER, email: 'mercer@example.invalid' }, { id: OTHER_OWNER, email: 'riggs-owner@example.invalid' },
        { id: STRANGER, email: 'riggs@example.invalid' }, { id: ADMIN, email: 'admin@example.invalid' },
    ];
    t.platform_audit_log = [];
    stripe.subs = {};
    stripe.customers = {};
    stripe.invoices = {};
    stripe.calls = [];
}
