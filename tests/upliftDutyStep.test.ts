// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    dutyStep, DUTY_MEMBER_TITLE, DUTY_MEMBER_BODY, DUTY_ADMIN_ON_TITLE, DUTY_ADMIN_OFF_TITLE, DUTY_ADMIN_OFF_BODY,
    dutyAdminOnBody, DUTY_MEMBER_AUDIENCE, DUTY_ADMIN_AUDIENCE, DUTY_ADMIN_LINK_LABEL, DUTY_SETTING_PLACE,
} from '../lib/db/uplift/steps/duty';
import { DUTY_MEMBER_PERMISSION, DUTY_MODE_SETTER_PERMISSION, releaseNoticeTagReach } from '../lib/releaseNotices';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift, formatUpliftReport } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { StepOutcome, UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, RELEASE_NOTICE_TITLE_MAX, RELEASE_NOTICE_BODY_MAX } from '../lib/releaseNotices';
import { makeRowStore, brandingRow, orgRow } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';
import { americanSpellings } from './fixtures/britishSpelling';
import { DUTY_MODES } from '../lib/duty';

// =============================================================================
// The duty step (lib/db/uplift/steps/duty.ts).
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000d1';
const org: UpliftOrg = { id: ORG, slug: 'duty-org', name: 'Duty Org', suspended: false };

const planWith = async (settings: Row[]): Promise<{ out: StepOutcome; store: ReturnType<typeof makeRowStore> }> => {
    const store = makeRowStore({ settings });
    const out = await dutyStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
    return { out, store };
};

const byKey = (out: StepOutcome, key: string) => out.notices.find((n) => n.key === key);

describe('availability (stored)', () => {
    it('writes the member notice and the admin notice with the org\'s own minutes frozen in; nothing defaulted', async () => {
        const { out } = await planWith([brandingRow(ORG, { dutyMode: 'availability', dutyTimeoutMinutes: 45 })]);
        expect(out.notices.map((n) => n.key)).toEqual(['shift_clock', 'mode_default']);
        expect(byKey(out, 'shift_clock')).toEqual({
            module: 'duty', key: 'shift_clock', priority: 10, audiencePermission: DUTY_MEMBER_AUDIENCE,
            title: DUTY_MEMBER_TITLE, body: DUTY_MEMBER_BODY,
        });
        const admin = byKey(out, 'mode_default');
        // The admin's notice is owner work (0–9), ahead of every member notice.
        expect(admin).toMatchObject({
            module: 'duty', priority: 9, audiencePermission: DUTY_ADMIN_AUDIENCE, title: DUTY_ADMIN_ON_TITLE,
            link: 'admin', linkLabel: DUTY_ADMIN_LINK_LABEL,
        });
        expect(admin?.body).toBe(dutyAdminOnBody(45));
        expect(admin?.body).toContain("hasn't used the app for 45 minutes");
        expect(out.defaulted).toEqual([]);
        expect(out.carried).toBe(0);
        expect(out.unmatched).toEqual({ count: 0, ids: [] });
    });

    it('the member title is 28i verbatim, and the body tells the truth', () => {
        expect(DUTY_MEMBER_TITLE).toBe('You can see when your duty runs out, and top it up');
        expect(DUTY_MEMBER_BODY).toMatch(/three-hour shift/);
        expect(DUTY_MEMBER_BODY).not.toMatch(/180|hasn't changed|switched you off automatically/);
        // The shorter body (the copy bar), three facts.
        expect(DUTY_MEMBER_BODY).toBe('Going on duty now starts a three-hour shift that you can see and top up. '
            + 'Stepping away from the app no longer takes you off duty. '
            + '**If you were on duty when v16 arrived, you stayed on with three hours on the clock.**');
    });
});

describe('who each notice reaches (the tag registry\'s duty_mode reach)', () => {
    it('the member notice goes to the people who go on duty; the admin notice to the people who SET the mode', () => {
        expect(releaseNoticeTagReach(dutyStep.module)).toEqual({ kind: 'duty_mode' });
        expect(DUTY_MEMBER_AUDIENCE).toBe(DUTY_MEMBER_PERMISSION);
        // The reader keeps a duty notice to the mode-setter while duty is off (it says where the
        // switch is) and drops every other duty notice — so the OFF variant must be addressed to it.
        expect(DUTY_ADMIN_AUDIENCE).toBe(DUTY_MODE_SETTER_PERMISSION);
    });
});

describe('frozen rows speak in the past: the admin notice says what the mode WAS when v16 arrived', () => {
    it.each([
        ['availability', { dutyMode: 'availability' }, DUTY_ADMIN_ON_TITLE],
        ['off', { dutyMode: 'off' }, DUTY_ADMIN_OFF_TITLE],
    ])('%s: a dated title, and the body ends on the live place of the switch', async (_label, value, title) => {
        const { out } = await planWith([brandingRow(ORG, value)]);
        const admin = byKey(out, 'mode_default');
        expect(admin?.title).toBe(title);
        expect(admin?.title).toMatch(/^Duty shifts were (on|off) when v16 arrived$/);
        expect(admin?.body.endsWith(`in ${DUTY_SETTING_PLACE}.`)).toBe(true);
    });
});

describe('off (stored)', () => {
    it('writes the admin notice only — members cannot reach duty, so they are told nothing about it', async () => {
        const { out } = await planWith([brandingRow(ORG, { dutyMode: 'off', dutyTimeoutMinutes: 45 })]);
        expect(out.notices).toHaveLength(1);
        expect(out.notices[0]).toMatchObject({
            key: 'mode_default', audiencePermission: DUTY_ADMIN_AUDIENCE, title: DUTY_ADMIN_OFF_TITLE, body: DUTY_ADMIN_OFF_BODY,
        });
        expect(out.defaulted).toEqual([]);
    });
});

describe('The admin notice says which of the four modes the org was on (all four named with duty off)', () => {
    const FOUR = /Off; Availability, where members say when they are on and what they can do; Elements, which adds crews that dispatch tasks as one; and Watches, which adds a weekly rota that members sign up to in advance\./;

    // Duty on: the org's own as one of four, never the explainer of the four.
    it.each([
        ['availability', { dutyMode: 'availability', dutyTimeoutMinutes: 45 }, 'Yours was Availability, one of four settings.'],
        ['no stored mode (the default)', null, 'Yours was Availability, one of four settings.'],
    ] as const)('%s: the org\'s own, as one of four settings, with no explainer of the four', async (_label, value, yours) => {
        const { out } = await planWith(value ? [brandingRow(ORG, value)] : []);
        const body = byKey(out, 'mode_default')?.body ?? '';
        expect(body).not.toMatch(FOUR);
        expect(body).toContain(yours);
        expect(body.endsWith(`in ${DUTY_SETTING_PLACE}.`)).toBe(true);
        expect(americanSpellings(body)).toEqual([]);
        expect(body).not.toMatch(/—|–/);
    });

    it.each([
        ['off', { dutyMode: 'off' }, 'Yours was Off.'],
    ] as const)('%s: the four in the ladder\'s order, each in plain words, then the org\'s own', async (_label, value, yours) => {
        const { out } = await planWith([brandingRow(ORG, value)]);
        const body = byKey(out, 'mode_default')?.body ?? '';
        expect(body).toMatch(FOUR);
        expect(body).toContain(yours);
        // In the ladder's order (lib/duty.ts DUTY_MODES), each named once as a setting.
        const at = ['Off;', 'Availability,', 'Elements,', 'Watches,'].map((w) => body.indexOf(w));
        expect(at.every((i) => i >= 0)).toBe(true);
        expect([...at].sort((a, b) => a - b)).toEqual(at);
        expect(DUTY_MODES).toEqual(['off', 'availability', 'elements', 'watches']);
        expect(body.endsWith(`in ${DUTY_SETTING_PLACE}.`)).toBe(true);
        expect(americanSpellings(body)).toEqual([]);
        expect(body).not.toMatch(/—|–/);
    });

    it.each([['elements', 'Elements'], ['watches', 'Watches']] as const)(
        'a stored %s is the org\'s own: said as theirs, never reported as a default', async (mode, name) => {
            const { out } = await planWith([brandingRow(ORG, { dutyMode: mode, dutyTimeoutMinutes: 30 })]);
            expect(out.defaulted).toEqual([]);
            expect(out.notices.map((n) => n.key)).toEqual(['shift_clock', 'mode_default']);
            expect(byKey(out, 'mode_default')?.body).toContain(`Yours was ${name}, one of four settings.`);
            expect(byKey(out, 'mode_default')?.body).toBe(dutyAdminOnBody(30, mode));
        },
    );
});

describe('no stored mode — the default is written down and reported, never inferred', () => {
    it('no settings row ⇒ availability, and both defaults are reported with their rules', async () => {
        const { out } = await planWith([]);
        expect(out.notices.map((n) => n.key)).toEqual(['shift_clock', 'mode_default']);
        expect(out.defaulted).toEqual([
            { what: 'duty mode availability', rule: 'D-53' },
            { what: 'quiet after 30 minutes', rule: 'D-22' },
        ]);
        expect(byKey(out, 'mode_default')?.body).toBe(dutyAdminOnBody(30));
    });

    it('a stored mode the app does not recognise reads as availability — and is reported as the default', async () => {
        const { out } = await planWith([brandingRow(ORG, { dutyMode: 'on', dutyTimeoutMinutes: 60 })]);
        expect(out.defaulted).toEqual([{ what: 'duty mode availability', rule: 'D-53' }]);
        expect(byKey(out, 'mode_default')?.body).toBe(dutyAdminOnBody(60));
    });

    it('minutes outside the band are clamped the way the app clamps them, and that is reported', async () => {
        const { out } = await planWith([brandingRow(ORG, { dutyMode: 'availability', dutyTimeoutMinutes: 1 })]);
        expect(out.defaulted).toEqual([{ what: 'quiet after 5 minutes', rule: 'D-22' }]);
        expect(byKey(out, 'mode_default')?.body).toBe(dutyAdminOnBody(5));
    });

    it('a mode stored with no minutes reports only the minutes default', async () => {
        const { out } = await planWith([brandingRow(ORG, { dutyMode: 'availability' })]);
        expect(out.defaulted).toEqual([{ what: 'quiet after 30 minutes', rule: 'D-22' }]);
    });
});

describe('every draft is a valid, plain, frozen row', () => {
    const variants: Array<[string, Row[]]> = [
        ['availability', [brandingRow(ORG, { dutyMode: 'availability', dutyTimeoutMinutes: 720 })]],
        ['off', [brandingRow(ORG, { dutyMode: 'off' })]],
        ['missing', []],
    ];

    it.each(variants)('%s: every draft passes releaseNoticeDraftProblems and fits the caps', async (_label, settings) => {
        const { out } = await planWith(settings);
        for (const n of out.notices) {
            expect(releaseNoticeDraftProblems(n)).toEqual([]);
            expect(n.title.length).toBeLessThanOrEqual(RELEASE_NOTICE_TITLE_MAX);
            expect(n.body.length).toBeLessThanOrEqual(RELEASE_NOTICE_BODY_MAX);
            expect(n.action ?? null).toBeNull();
        }
    });

    it.each(variants)('%s: plain words — no system nouns in any title or body', async (_label, settings) => {
        const { out } = await planWith(settings);
        for (const n of out.notices) {
            expect(`${n.title} ${n.body} ${n.linkLabel ?? ''}`).not.toMatch(/\blease\b|\bspine\b|resolver|\bmodule\b|platform|duty state/i);
        }
    });

    it('owes nobody anything and has no apply (002 did the data half)', () => {
        expect(dutyStep.owedSources).toEqual([]);
        expect(dutyStep.apply).toBeUndefined();
        // 16.0's handover, for ever — a 16.1 run never re-runs it (tests/upliftRunner.test.ts "a step belongs to one release").
        expect(dutyStep).toMatchObject({ id: 'duty.shift_clock', release: '16.0', module: 'duty', rule: 'D-53' });
    });
});

describe('what it reads', () => {
    it('reads ONE settings row — `value` of the org\'s brandingConfig — and nothing else: no shifts, no presence', async () => {
        const { store } = await planWith([brandingRow(ORG, { dutyMode: 'availability' })]);
        expect(store.calls).toHaveLength(1);
        expect(store.calls[0]).toMatchObject({ table: 'settings', verb: 'select', columns: 'value' });
        expect(store.calls[0].preds).toEqual([
            { op: 'eq', col: 'organization_id', val: ORG },
            { op: 'eq', col: 'key', val: 'brandingConfig' },
        ]);
    });

    it("another org's settings are never read into this org's notice", async () => {
        const { out } = await planWith([brandingRow('00000000-0000-4000-8000-0000000000d2', { dutyMode: 'off' })]);
        expect(out.notices.map((n) => n.key)).toEqual(['shift_clock', 'mode_default']);
    });

    it('a settings read error is the step\'s own, generic failure', async () => {
        const store = makeRowStore({ settings: [] });
        store.fail = () => ({ code: '42501', message: 'permission denied for table settings' });
        const p = dutyStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow("could not read the org's duty settings");
    });
});

describe('through the runner', () => {
    it('dry-run and apply over a fixture org: two notices, the default reported, frozen on a re-run', async () => {
        const store = makeRowStore({
            organizations: [orgRow(ORG, 'duty-org')],
            settings: [],
            release_notices: [],
            users: [],
            notifications: [],
        });
        const notify = vi.fn();
        const dry = await runUplift({ mode: 'dry-run', client: store.client, notify, now: () => new Date(0) });
        expect(formatUpliftReport(dry)).toContain('defaulted: duty mode availability (D-53); quiet after 30 minutes (D-22)');
        expect(store.writes()).toEqual([]);
        await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0) });
        // The duty step's rows.
        const duty = () => store.tables.release_notices.filter((r) => r.module === 'duty');
        expect(duty().map((r) => [r.module, r.key, r.priority, r.audience_permission, r.link])).toEqual([
            ['duty', 'shift_clock', 10, 'user:toggle_duty', null],
            ['duty', 'mode_default', 9, 'admin:config:branding', 'admin'],
        ]);
        // The org later switches duty off: the release-day rows stand; the drift is reported, not written.
        store.tables.settings.push(brandingRow(ORG, { dutyMode: 'off' }));
        const again = await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0) });
        const step = again.orgs[0].steps[0];
        expect(step.notices).toMatchObject({ written: 0, alreadyPresent: 1 });
        expect(step.notices.drift).toEqual([{ module: 'duty', key: 'mode_default', fields: ['title', 'body'] }]);
        expect(duty()).toHaveLength(2);
        expect(notify).not.toHaveBeenCalled();
    });
});
