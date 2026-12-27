// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

// The 16.0 notices: written as that release wrote them.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    leaderboardRemovedStep, recordsAndProfilesStep, leaderboardWasOn,
    PERSONNEL_MODULE, LEADERBOARD_NOTICE_KEY, RECORDS_NOTICE_KEY, LEADERBOARD_AUDIENCE,
    LEADERBOARD_TITLE, LEADERBOARD_BODY, LEADERBOARD_LINK, LEADERBOARD_LINK_LABEL,
    RECORDS_TITLE, RECORDS_BODY, RECORDS_LINK, RECORDS_LINK_LABEL,
    NOTES_NOTICE_KEY, NOTES_AUDIENCE, NOTES_TITLE, NOTES_BODY,
} from '../lib/db/uplift/steps/personnel';
import { guardDb } from '../lib/db/uplift/context';
import { UPLIFT_STEPS, upliftRegistryProblems } from '../lib/db/uplift/registry';
import { runUplift } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import { makeRowStore, orgRow } from './fixtures/upliftRowStore';
import type { Call, DbError, Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The two first-run notices (lib/db/uplift/steps/personnel.ts)
// =============================================================================
//   personnel.leaderboard_removed   only where the leaderboard was on (`features.leaderboard?.enabled
//                                   !== false`, absent = on), to user:toggle_duty (who could see
//                                   it); personnel.records_and_profiles every org, audience NULL
//                                   (every member). Its row is the start of the record's history
//                                   (memberRecord reads its created_at). Fold 3: it also drafts
//                                   personnel_notes_on_record, to user:manage:personnel_notes (the
//                                   note-writers), every org. Both FYI, owing nothing; the
//                                   leaderboard step reads ONE column of the org row through the
//                                   guarded handle and nothing else; a read error fails the step
//                                   (nothing written) rather than guess.
//
// The fake is the uplift row store with the schema enforced (unknown table PGRST205, unknown column

const ORG = '00000000-0000-4000-8000-0000000000d1';
const org: UpliftOrg = { id: ORG, slug: 'pers-org', name: 'Personnel Org', suspended: false };

const SCHEMA: Record<string, readonly string[]> = {
    organizations: ['id', 'slug', 'name', 'suspended_at', 'features'],
    settings: ['organization_id', 'key', 'value'],
    users: ['id', 'organization_id', 'role_id', 'deleted_at', 'voice_channel_name', 'last_active_at', 'release_seen_version'],
    release_notices: [
        'id', 'organization_id', 'version', 'module', 'key', 'priority', 'audience_permission', 'title', 'body',
        'link', 'link_label', 'action_source', 'action_id', 'created_at',
    ],
    notifications: ['id', 'organization_id', 'user_id', 'type', 'kind', 'category', 'source', 'source_id', 'voice', 'resolved_at'],
};

function schemaFail(c: Call): DbError | null {
    const cols = SCHEMA[c.table];
    if (!cols) return { code: 'PGRST205', message: `Could not find the table 'public.${c.table}'` };
    const named = [
        ...(c.columns ? c.columns.split(',').map((s) => s.trim()).filter(Boolean) : []),
        ...c.preds.map((p) => p.col),
        ...c.orders,
        ...(c.verb === 'select' ? [] : (c.rows ?? []).flatMap((r) => Object.keys(r))),
    ];
    const unknown = named.find((n) => !cols.includes(n));
    return unknown ? { code: '42703', message: `column ${c.table}.${unknown} does not exist` } : null;
}

const storeWith = (features: unknown, extra: Row = {}): RowStore => {
    const s = makeRowStore({ organizations: [{ ...orgRow(ORG, 'pers-org'), features, ...extra }], release_notices: [], notifications: [] });
    s.fail = schemaFail;
    return s;
};
const planLeaderboard = (s: RowStore) => leaderboardRemovedStep.plan({ org, db: guardDb(s.client, 'read', 'step personnel.leaderboard_removed') });

describe('personnel.leaderboard_removed', () => {
    it.each([
        ['no features stored', null],
        ['features without a leaderboard key', { operations: { enabled: true } }],
        ['leaderboard on', { leaderboard: { enabled: true } }],
        ['leaderboard with no enabled flag', { leaderboard: {} }],
    ])('%s ⇒ the notice, to user:toggle_duty, linked to the reader\'s own record', async (_l, features) => {
        const out = await planLeaderboard(storeWith(features));
        expect(out.notices).toEqual([{
            module: PERSONNEL_MODULE, key: LEADERBOARD_NOTICE_KEY, priority: expect.any(Number), audiencePermission: LEADERBOARD_AUDIENCE,
            title: LEADERBOARD_TITLE, body: LEADERBOARD_BODY, link: LEADERBOARD_LINK, linkLabel: LEADERBOARD_LINK_LABEL,
        }]);
        expect(LEADERBOARD_AUDIENCE).toBe('user:toggle_duty');
        expect(out.carried).toBe(0);
        expect(out.unmatched).toEqual({ count: 0, ids: [] });
    });

    it('the switch was off ⇒ no notice at all', async () => {
        const out = await planLeaderboard(storeWith({ leaderboard: { enabled: false } }));
        expect(out.notices).toEqual([]);
    });

    it('an absent switch is REPORTED as a default, never silently assumed', async () => {
        expect((await planLeaderboard(storeWith(null))).defaulted).toEqual([expect.objectContaining({ rule: 'D-163' })]);
        expect((await planLeaderboard(storeWith({ leaderboard: { enabled: true } }))).defaulted).toEqual([]);
    });

    it('reads ONE column of the org row — no member row, no presence, no write', async () => {
        const s = storeWith(null);
        await planLeaderboard(s);
        expect(s.calls.map((c) => [c.table, c.verb, c.columns])).toEqual([['organizations', 'select', 'features']]);
        expect(s.calls[0].preds).toEqual([{ op: 'eq', col: 'id', val: ORG }]);
    });

    it('a read error fails the step (UpliftStepError) — never a guess', async () => {
        const s = storeWith(null);
        s.fail = (c) => (c.table === 'organizations' ? { code: '57P01', message: 'terminating connection' } : null);
        await expect(planLeaderboard(s)).rejects.toBeInstanceOf(UpliftStepError);
    });

    it('leaderboardWasOn is the old nav gate exactly (absent = on; only enabled:false is off)', () => {
        expect(leaderboardWasOn(null)).toBe(true);
        expect(leaderboardWasOn({ leaderboard: null })).toBe(true);
        expect(leaderboardWasOn({ leaderboard: { enabled: 'false' } })).toBe(true);
        expect(leaderboardWasOn({ leaderboard: { enabled: false } })).toBe(false);
    });
});

describe('personnel.records_and_profiles', () => {
    it('every org, every member (audience NULL), the key memberRecord reads for historySince', async () => {
        const s = storeWith(null);
        const out = await recordsAndProfilesStep.plan({ org, db: guardDb(s.client, 'read', 't') });
        expect(out.notices[0]).toEqual({
            module: 'personnel', key: 'records_and_profiles', priority: expect.any(Number), audiencePermission: null,
            title: RECORDS_TITLE, body: RECORDS_BODY, link: RECORDS_LINK, linkLabel: RECORDS_LINK_LABEL,
        });
        expect(RECORDS_NOTICE_KEY).toBe('records_and_profiles');
        expect(s.calls).toEqual([]);
    });

    it('A second draft tells the note-writers their notes are on members\' records; no link, still no read', async () => {
        const s = storeWith(null);
        const out = await recordsAndProfilesStep.plan({ org, db: guardDb(s.client, 'read', 't') });
        expect(out.notices).toHaveLength(2);
        expect(out.notices[1]).toEqual({
            module: 'personnel', key: 'personnel_notes_on_record', priority: 35, audiencePermission: 'user:manage:personnel_notes',
            title: 'Personnel notes moved onto records',
            body: 'Each member now reads the personnel notes about them on their own record, earlier notes included. Admin notes stayed with staff.',
        });
        expect([NOTES_NOTICE_KEY, NOTES_AUDIENCE, NOTES_TITLE, NOTES_BODY]).toEqual([
            out.notices[1].key, out.notices[1].audiencePermission, out.notices[1].title, out.notices[1].body,
        ]);
        // Never the key memberRecord reads as historySince; FYI, owes nothing; reads no member row.
        expect(out.notices[1].key).not.toBe(RECORDS_NOTICE_KEY);
        expect(out.notices[1].action ?? null).toBeNull();
        expect(recordsAndProfilesStep.owedSources).toEqual([]);
        expect(s.calls).toEqual([]);
        expect(out.carried).toBe(0);
    });

    it('a frozen row says no "today" (a relative day goes false the next morning)', () => {
        expect(RECORDS_BODY.toLowerCase()).not.toMatch(/\btoday\b/);
        expect(LEADERBOARD_BODY.toLowerCase()).not.toMatch(/\btoday\b/);
        expect(NOTES_BODY.toLowerCase()).not.toMatch(/\btoday\b/);
    });
});

describe('the registry and the row contract', () => {
    it('both steps are registered, 16.0, FYI only, under a registered `always` tag, and the registry is clean', () => {
        for (const step of [recordsAndProfilesStep, leaderboardRemovedStep]) {
            expect(UPLIFT_STEPS).toContain(step);
            expect(step.release).toBe('16.0');
            expect(step.owedSources).toEqual([]);
            expect(step.module).toBe(PERSONNEL_MODULE);
        }
        expect(releaseNoticeTagReach(PERSONNEL_MODULE)).toEqual({ kind: 'always' });
        expect(upliftRegistryProblems(UPLIFT_STEPS)).toEqual([]);
    });

    it('appended after (the order is append-only), records before the leaderboard', () => {
        const comms = UPLIFT_STEPS.findIndex((s) => s.id === 'comms.net_census');
        expect(comms).toBeGreaterThanOrEqual(0);
        expect(UPLIFT_STEPS.indexOf(recordsAndProfilesStep)).toBe(comms + 1);
        expect(UPLIFT_STEPS.indexOf(leaderboardRemovedStep)).toBe(comms + 2);
    });

    it('every draft passes the release-notice contract', async () => {
        const drafts = [
            ...(await planLeaderboard(storeWith(null))).notices,
            ...(await recordsAndProfilesStep.plan({ org, db: guardDb(storeWith(null).client, 'read', 't') })).notices,
        ];
        expect(drafts).toHaveLength(3);
        for (const d of drafts) expect(releaseNoticeDraftProblems(d)).toEqual([]);
    });

    it('apply: the runner writes the three rows once, owes nothing (no notify), and a re-run writes nothing new', async () => {
        const s = storeWith(null);
        const notify = vi.fn();
        const steps = [recordsAndProfilesStep, leaderboardRemovedStep];
        const first = await runUplift({ mode: 'apply', client: s.client, notify, now: () => new Date(0), steps, orgFilter: 'pers-org' });
        expect(first.orgs[0].steps.map((x) => x.status)).toEqual(['ok', 'ok']);
        expect(s.tables.release_notices.map((r) => [r.module, r.key, r.audience_permission])).toEqual([
            ['personnel', 'records_and_profiles', null],
            ['personnel', 'personnel_notes_on_record', 'user:manage:personnel_notes'],
            ['personnel', 'leaderboard_removed', 'user:toggle_duty'],
        ]);
        expect(notify).not.toHaveBeenCalled();
        await runUplift({ mode: 'apply', client: s.client, notify, now: () => new Date(0), steps, orgFilter: 'pers-org' });
        expect(s.tables.release_notices).toHaveLength(3);
    });

    it('apply where the leaderboard was off: the records row and the notes row', async () => {
        const s = storeWith({ leaderboard: { enabled: false } });
        await runUplift({ mode: 'apply', client: s.client, notify: vi.fn(), now: () => new Date(0), steps: [recordsAndProfilesStep, leaderboardRemovedStep], orgFilter: 'pers-org' });
        expect(s.tables.release_notices.map((r) => r.key)).toEqual(['records_and_profiles', 'personnel_notes_on_record']);
    });
});
