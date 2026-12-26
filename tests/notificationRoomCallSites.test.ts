// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readdirSync, statSync  } from 'node:fs';
import { join } from 'node:path';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// =============================================================================
// Each declaring site runs for real down through notify() (and, for finance and the warehouse, the lib/push.ts wrapper)
// into the REAL postNoticeToRoom with its real throttle. Only the row store, the audiences, the push transport, the bot
// token and the Discord socket are stand-ins. Each site posts its own title and link in its kind's channel and nothing
// else, declaring the permission its list was drawn from; through a wrapper the throttle keys on the source, so two
// records post once an hour. The sites that never post (a court notice, the electoral officers, a unit-scoped order, a
// bell-only notice, a member's own trade) post nothing; the last block holds every OTHER module to declaring nothing.

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    holders: {} as Record<string, number[]>,
    sent: [] as Array<{ channelId: string; body: unknown; organizationId: string | undefined }>,
    notified: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notificationAudience', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        resolveAudience: vi.fn(async (_org: string, to: { users?: number[]; permission?: string }) =>
            [...new Set(to.users ?? h.holders[to.permission ?? ''] ?? [])]),
    };
});
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({ ids: h.holders[permission] ?? [], saturated: false })),
    userHoldsPermission: vi.fn(async (_org: string, userId: number, permission: string) => (h.holders[permission] ?? []).includes(userId)),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => 'bot-token' }));
vi.mock('../lib/discord.js', () => ({
    enqueueChannelPost: async <T,>(_channelId: string, fn: () => Promise<T>): Promise<T> => fn(),
    sendDiscordChannelMessage: async (channelId: string, body: unknown, organizationId?: string) => {
        h.sent.push({ channelId, body, organizationId });
        return { messageId: '900000000000000001' };
    },
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/notifications')>();
    return {
        ...actual,
        notify: vi.fn((input: Record<string, unknown>) => { h.notified.push(input); return actual.notify(input as never); }),
    };
});

const { roomPostOf, absoluteNoticeLink, ROOM_THROTTLE_MS } = await import('../lib/db/notificationRooms');
const { tellApprovers } = await import('../lib/db/ledgerSpine');
const { oweWithdrawal } = await import('../lib/db/warehouseOwed');
const alliances = await import('../lib/db/alliances/notices');
const { tellWatchGap } = await import('../lib/db/dutyWatches');
const gov = await import('../lib/db/government/notices');
const market = await import('../lib/db/marketplace/notices');
const { FINANCE_DESK_LINK } = await import('../lib/ledger');
const { electionLink, orderLink, motionLink, billLink } = await import('../lib/governmentLinks');
const { marketplaceContractLink } = await import('../lib/marketplaceLinks');
const { coverLink } = await import('../lib/db/dutyWatches');
const support = await import('../lib/db/support/notices');

const CHANNEL = {
    work: '400000000000000001',
    about_me: '400000000000000002',
    ops_duty: '400000000000000003',
    org_business: '400000000000000004',
    trade: '400000000000000005',
} as const;
type Kind = keyof typeof CHANNEL;

const T0 = new Date('2026-10-30T12:00:00Z').getTime();
let seq = 0;

/** A fresh org (the throttle is per process, so each case has its own): its five channels, a bot, its slug. */
function freshOrg(): { id: string; base: string } {
    seq += 1;
    const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
    const slug = `org${seq}`;
    h.db.rows('settings').push({
        organization_id: id, key: 'discordConfig',
        value: {
            botToken: 'enc:stored', noticeWorkChannelId: CHANNEL.work, noticeAboutMeChannelId: CHANNEL.about_me,
            noticeOpsDutyChannelId: CHANNEL.ops_duty, noticeOrgBusinessChannelId: CHANNEL.org_business, noticeTradeChannelId: CHANNEL.trade,
        },
    });
    h.db.rows('organizations').push({ id, slug, name: slug });
    return { id, base: 'http://192.168.1.20:3000' };
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const sentTo = (org: string) => h.sent.filter((s) => s.organizationId === org);

/** Exactly one post for `org`: in the kind's channel, the title and the absolute link and nothing else. */
function postedOnce(org: { id: string; base: string }, kind: Kind, title: string, link: string) {
    const posts = sentTo(org.id);
    expect(posts).toHaveLength(1);
    expect(posts[0].channelId).toBe(CHANNEL[kind]);
    expect(posts[0].body).toEqual(roomPostOf(title, absoluteNoticeLink(org.base, link)));
}

/** The group the site declared on its notify() call (the permission its list was drawn from). */
const declared = (type: string) => h.notified.filter((n) => n.type === type).map((n) => (n.room as { group?: string } | undefined)?.group ?? null);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    vi.stubEnv('APP_URL', 'http://192.168.1.20:3000');
    h.db.reset();
    h.sent = [];
    h.notified = [];
    h.holders = {
        'finance:approve': [1, 2, 3], 'warehouse:manage': [1, 2, 3], 'alliance:sign': [1, 2, 3], 'intel:manage': [4],
        'request:dispatch': [1, 2, 3], 'gov:participate': [1, 2, 3], 'gov:view': [1, 2, 3], 'gov:electoral_officer': [1, 2],
        'marketplace:sell_as_org': [1, 2, 3],
    };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('Work', () => {
    it('a finance approval: its title and the desk link, drawn from finance:approve; through the wrapper two entries post once an hour', async () => {
        const org = freshOrg();
        await tellApprovers(org.id, { id: 'e-1', entryType: 'payout' }, 9);
        await tellApprovers(org.id, { id: 'e-2', entryType: 'withdrawal' }, 9);
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(6);
        postedOnce(org, 'work', 'Payout request', FINANCE_DESK_LINK);
        expect(declared('finance-payout-e-1')).toEqual(['finance:approve']);
        vi.setSystemTime(T0 + ROOM_THROTTLE_MS + 1);
        await tellApprovers(org.id, { id: 'e-3', entryType: 'deposit' }, 9);
        await settle();
        expect(sentTo(org.id)).toHaveLength(2);
        expect(sentTo(org.id)[1].body).toEqual(roomPostOf('Deposit pending review', absoluteNoticeLink(org.base, FINANCE_DESK_LINK)));
    });

    it('an owed withdrawal: its title and the warehouse link, drawn from warehouse:manage; two requests post once', async () => {
        const org = freshOrg();
        await oweWithdrawal(org.id, '11111111-1111-4111-8111-111111111111', 9);
        await oweWithdrawal(org.id, '22222222-2222-4222-8222-222222222222', null);
        await settle();
        postedOnce(org, 'work', 'Withdrawal request', 'warehouse');
        expect(declared('wh-request-11111111-1111-4111-8111-111111111111')).toEqual(['warehouse:manage']);
    });

    it('a member report owed to the triage holders: its title and the console link, drawn from support:triage; two reports post once', async () => {
        const org = freshOrg();
        h.holders['support:triage'] = [1, 2, 3];
        const base = 900 + seq * 10;
        ['Client', 'Member', 'Dispatcher', 'Admin'].forEach((name, i) => h.db.rows('roles').push({ id: base + i, organization_id: org.id, name, is_system: true }));
        for (const id of [1, 2, 3]) h.db.rows('users').push({ id, organization_id: org.id, role_id: base + 3, deleted_at: null });
        await support.oweReport(org.id, '33333333-3333-4333-8333-333333333333', 9);
        await support.oweReport(org.id, '44444444-4444-4444-8444-444444444444', 9);
        await settle();
        postedOnce(org, 'work', support.SUPPORT_NOTICE_WORDS.owed.title, support.SUPPORT_TRIAGE_LINK);
        expect(declared('support_report_owed')).toEqual(['support:triage', 'support:triage']);
    });

    it('an alliance request, in the target org, drawn from alliance:sign', async () => {
        const org = freshOrg();
        await alliances.oweRequest(org.id, { allianceId: 'al-1', fromOrgId: '0a0a0000-0000-4000-8000-0000000000a1' });
        await settle();
        postedOnce(org, 'work', alliances.ALLIANCE_NOTICE_WORDS.alliance_request.title, alliances.ALLIANCES_LINK);
        expect(declared('alliance_request')).toEqual(['alliance:sign']);
    });
});

describe('Operations and duty', () => {
    it('a watch needing cover: its title and the cover link, drawn from request:dispatch', async () => {
        const org = freshOrg();
        const startsAt = '2026-11-02T18:00:00.000Z';
        await tellWatchGap(org.id, { id: 'w-1', starts_at: startsAt });
        await tellWatchGap(org.id, { id: 'w-2', starts_at: startsAt });
        await settle();
        postedOnce(org, 'ops_duty', 'A watch needs cover', coverLink(startsAt));
        expect(declared('duty_watch_gap')).toEqual(['request:dispatch', 'request:dispatch']);
    });
});

describe('Org business', () => {
    // Government's owed votes are org-wide news in the room, so they post in Org business; on the bell they stay owed work
    // (category work, so the push default is Work's).
    it("Government's voting open, drawn from gov:participate: in Org business, its bell rows still owed work", async () => {
        const org = freshOrg();
        await gov.noticeElectionVotingOpen(org.id, 41);
        await settle();
        postedOnce(org, 'org_business', gov.GOV_NOTICE_WORDS.electionVotingOpen.title, electionLink(41));
        expect(declared(gov.ELECTION_VOTE_TYPE)).toEqual(['gov:participate']);
        const rows = h.db.rows('notifications').filter((r) => r.type === gov.ELECTION_VOTE_TYPE);
        expect(rows).toHaveLength(3);
        expect(rows.every((r) => r.kind === 'action' && r.category === 'work')).toBe(true);
    });

    it("Government's open motion's vote, drawn from gov:participate: in Org business, its bell rows still owed work; the source's hour holds a second", async () => {
        const org = freshOrg();
        await gov.noticeMotionVoteOpen(org.id, 43, []);
        await settle();
        postedOnce(org, 'org_business', gov.GOV_NOTICE_WORDS.motionVoteOpen.title, motionLink(43));
        expect(declared(gov.MOTION_VOTE_TYPE)).toEqual(['gov:participate']);
        const rows = h.db.rows('notifications').filter((r) => r.type === gov.MOTION_VOTE_TYPE);
        expect(rows).toHaveLength(3);
        expect(rows.every((r) => r.kind === 'action' && r.category === 'work')).toBe(true);
        await gov.noticeElectionVotingOpen(org.id, 44);
        await settle();
        expect(sentTo(org.id)).toHaveLength(1);
    });

    it("Government: a result certified and an order for all, drawn from gov:view", async () => {
        const a = freshOrg();
        await gov.noticeCertified(a.id, 51);
        await settle();
        postedOnce(a, 'org_business', gov.GOV_NOTICE_WORDS.certified.title, electionLink(51));
        const b = freshOrg();
        await gov.noticeOrderIssued(b.id, 'o-1', { appliesToAll: true, unitIds: [] });
        await settle();
        postedOnce(b, 'org_business', gov.GOV_NOTICE_WORDS.orderIssued.title, orderLink('o-1'));
        expect(declared('election_certified')).toEqual(['gov:view']);
        expect(declared('order_issued')).toEqual(['gov:view']);
    });

    it("Alliances: answered, standing changed, sharing withdrawn (each org in its own channel), drawn from alliance:sign", async () => {
        const a = freshOrg();
        await alliances.tellRequestAnswered(a.id, { allianceId: 'al-2', outcome: 'declined', sentByUserId: null });
        await settle();
        postedOnce(a, 'org_business', alliances.ALLIANCE_NOTICE_WORDS.alliance_request_answered.declined.title, alliances.ALLIANCES_LINK);
        const b = freshOrg();
        await alliances.sendAllianceNotice(b.id, [1, 2, 3], {
            type: 'alliance_standing_changed', ...alliances.ALLIANCE_NOTICE_WORDS.alliance_standing_changed, sourceId: 'al-3', metadata: { allianceId: 'al-3' }, vetted: true,
        });
        await settle();
        postedOnce(b, 'org_business', alliances.ALLIANCE_NOTICE_WORDS.alliance_standing_changed.title, alliances.ALLIANCES_LINK);
        const ours = freshOrg();
        const theirs = freshOrg();
        await alliances.tellSharingWithdrawn(ours.id, { allianceId: 'al-4', partnerOrgId: theirs.id, actorUserId: 1 });
        await settle();
        postedOnce(ours, 'org_business', alliances.ALLIANCE_NOTICE_WORDS.alliance_sharing_withdrawn.title, alliances.ALLIANCES_LINK);
        postedOnce(theirs, 'org_business', alliances.ALLIANCE_NOTICE_WORDS.alliance_sharing_withdrawn.title, alliances.ALLIANCES_LINK);
        for (const t of ['alliance_request_answered', 'alliance_standing_changed', 'alliance_sharing_withdrawn']) {
            expect(new Set(declared(t))).toEqual(new Set(['alliance:sign']));
        }
    });
});

describe('Trade', () => {
    it('an offer on an org listing and a confirmation owed to an org buyer, drawn from marketplace:sell_as_org', async () => {
        const a = freshOrg();
        await market.oweOffer({ contractId: 'c-1', listingOrgId: a.id, listingId: 'l-1', byOrg: true, proposerId: 9 });
        await settle();
        postedOnce(a, 'trade', market.MARKETPLACE_NOTICE_WORDS.offer.title, marketplaceContractLink('c-1'));
        const b = freshOrg();
        const contract = {
            id: 'c-2', status: 'delivered', listing_id: 'l-2', listing_org_id: 'seller-org', seller_id: 9, seller_org_id: 'seller-org',
            seller_is_org: false, buyer_id: null, buyer_org_id: b.id, buyer_is_org: true, proposed_by_id: 1,
        };
        await market.noticeStageDelivered(contract as never, { userId: 9, organizationId: 'seller-org' }, 'delivered', 1);
        await settle();
        postedOnce(b, 'trade', market.MARKETPLACE_NOTICE_WORDS.confirm.title, marketplaceContractLink('c-2'));
        expect(declared(market.OFFER_TYPE)).toEqual(['marketplace:sell_as_org']);
        expect(declared(market.CONFIRM_TYPE)).toEqual(['marketplace:sell_as_org']);
    });
});

describe('what never posts', () => {
    it('a court notice (Justice), to as many members as you like', async () => {
        const org = freshOrg();
        await gov.noticeCaseOpened(org.id, 'case-1', [1, 2, 3], null);
        await settle();
        expect(h.db.rows('notifications').length).toBeGreaterThanOrEqual(3);
        expect(sentTo(org.id)).toEqual([]);
    });

    it("the electoral officers' count void, a unit-scoped order, a vote owed again", async () => {
        const org = freshOrg();
        await gov.noticeCountVoid(org.id, 61);
        h.db.rows('users').push({ id: 1, organization_id: org.id, unit_id: 7, deleted_at: null }, { id: 2, organization_id: org.id, unit_id: 7, deleted_at: null });
        await gov.noticeOrderIssued(org.id, 'o-2', { appliesToAll: false, unitIds: [7] });
        await gov.noticeMotionVoteOpen(org.id, 62, null, { push: false });
        await settle();
        expect(h.notified.map((n) => n.type)).toEqual(expect.arrayContaining(['election_void', 'order_issued', gov.MOTION_VOTE_TYPE]));
        expect(h.notified.every((n) => n.room === undefined)).toBe(true);
        expect(sentTo(org.id)).toEqual([]);
    });

    it("a restricted motion's seats and a bill's chamber, two members each: rows written, nothing declared, nothing posted", async () => {
        const org = freshOrg();
        h.db.rows('government_positions').push({ id: 8, organization_id: org.id, can_vote_legislation: true, archived_at: null });
        h.db.rows('government_position_holders').push(
            { id: 1, organization_id: org.id, position_id: 7, user_id: 1, ended_at: null, term_ends_at: null },
            { id: 2, organization_id: org.id, position_id: 7, user_id: 2, ended_at: null, term_ends_at: null },
            { id: 3, organization_id: org.id, position_id: 8, user_id: 2, ended_at: null, term_ends_at: null },
            { id: 4, organization_id: org.id, position_id: 8, user_id: 3, ended_at: null, term_ends_at: null },
        );
        expect(await gov.noticeMotionVoteOpen(org.id, 70, [7])).toBe(2);
        expect(await gov.noticeBillVoteOpen(org.id, 80)).toBe(2);
        await settle();
        const rows = h.db.rows('notifications') as Array<{ type: string; user_id: number; link: string }>;
        expect(rows.filter((r) => r.type === gov.MOTION_VOTE_TYPE).map((r) => r.user_id).sort()).toEqual([1, 2]);
        expect(rows.filter((r) => r.type === gov.BILL_VOTE_TYPE).map((r) => r.user_id).sort()).toEqual([2, 3]);
        expect(rows.find((r) => r.type === gov.MOTION_VOTE_TYPE)?.link).toBe(motionLink(70));
        expect(rows.find((r) => r.type === gov.BILL_VOTE_TYPE)?.link).toBe(billLink(80));
        expect(declared(gov.MOTION_VOTE_TYPE)).toEqual([null]);
        expect(declared(gov.BILL_VOTE_TYPE)).toEqual([null]);
        expect(sentTo(org.id)).toEqual([]);
    });

    it("a bell-only Alliances notice to the signers", async () => {
        const org = freshOrg();
        await alliances.tellRequestNudged(org.id, { allianceId: 'al-5' });
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(3);
        expect(sentTo(org.id)).toEqual([]);
    });

    it("a member's own trade (an offer on a member's listing, through the same sender)", async () => {
        const org = freshOrg();
        await market.sendMarketplaceNotice(org.id, [1, 2], {
            type: market.OFFER_TYPE, words: market.MARKETPLACE_NOTICE_WORDS.offer, sourceId: 'c-3', metadata: { contractId: 'c-3' },
        });
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(2);
        expect(sentTo(org.id)).toEqual([]);
    });
});
function walkTs(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walkTs(full, out);
        else if (name.endsWith('.ts') && !name.endsWith('.d.ts') && name !== 'database.types.ts') out.push(full);
    }
    return out;
}
