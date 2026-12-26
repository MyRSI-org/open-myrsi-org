// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Help 16.0.6: a report's clicks and console lines go to a triager only under the REACH RULE
// =============================================================================
// The clicks and console lines are words off the reporter's screen (a control's name, an error naming a record), so a holder
// of support:triage reads them only when they hold every permission the reporter held, at least their clearance and every
// marker they held (lib/db/support/frames.ts triagerEnvelopeRule, the picture's own reachCovers). The filing records the
// reach with them, picture or none, from the server (never the payload). The REAL filing and readers over the support fake:
// the opened report (support_report) and the lanes' newest console line. No recorded reach is withheld from every triager; a
// live read that fails says it could not load; the reporter always reads their own.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());

const { resetSupportWorld, seedUser, world, reports, ORG } = await import('./fixtures/supportDb');
const { readSupportReport } = await import('../lib/db/support/detail');
const { readTriageLanes } = await import('../lib/db/support/queue');
const { fileSupportReport } = await import('../lib/db/support/file');
const { ENVELOPE_WITHHELD_WORDS } = await import('../lib/support/envelope');

type Viewer = { id: number; roleId: number; permissions: string[] };
const FULL = ['support:triage', 'intel:view'];
const REPORTER: Viewer = { id: 11, roleId: 2, permissions: FULL };
const EQUAL: Viewer = { id: 31, roleId: 2, permissions: FULL };
const LOWER_CLEARANCE: Viewer = { id: 33, roleId: 2, permissions: FULL };
const MISSING_MARKER: Viewer = { id: 34, roleId: 2, permissions: FULL };
const MISSING_PERMISSION: Viewer = { id: 32, roleId: 2, permissions: ['support:triage'] };
const SECRET = { level: 4, name: 'Secret' };

const CLICK = 'FLASH Hostile fleet staging at Yela belt';
const CONSOLE = 'Bulletin "Operation Nightglass" failed to load';
const envelope = {
    screen: { view: 'logistics-places', record: null }, build: { version: '16.0.6', deploy: 'd4a91f2' },
    clicks: ['Bulletins', CLICK], console: [CONSOLE], struck: [],
};

beforeEach(() => {
    resetSupportWorld();
    seedUser({ id: REPORTER.id, clearance: SECRET, markers: [7] });
    seedUser({ id: EQUAL.id, clearance: SECRET, markers: [7] });
    seedUser({ id: LOWER_CLEARANCE.id, clearance: { level: 1, name: 'Restricted' }, markers: [7] });
    seedUser({ id: MISSING_MARKER.id, clearance: SECRET, markers: [] });
    seedUser({ id: MISSING_PERMISSION.id, clearance: SECRET, markers: [7] });
});

/** A bug filed by the reporter with clicks and console lines and no picture; its id. */
async function filed(): Promise<string> {
    const r = await fileSupportReport(ORG, REPORTER, 'bug', { words: 'It froze', envelope });
    return r.reportId;
}

describe('the filing records the reporter\'s reach with the clicks and console lines', () => {
    it('picture or none: their resolved permissions, their clearance and markers from the database', async () => {
        await filed();
        expect(reports()[0].frame_path ?? null).toBeNull();
        expect(reports()[0].frame_reach).toEqual({ permissions: [...FULL].sort(), clearance: 4, markers: [7] });
    });

    it('a reach that cannot be read records none (the report still files; no triager is sent the lines)', async () => {
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        const id = await filed();
        expect(reports()[0].frame_reach ?? null).toBeNull();
        const got = await readSupportReport(ORG, EQUAL, id);
        expect(got?.envelope).toMatchObject({ clicks: null, console: null });
        expect(got?.envelopeWithheld).toEqual({ lines: ['clicks', 'console'], words: ENVELOPE_WITHHELD_WORDS.reach });
    });
});

describe('the opened report (support_report)', () => {
    it('a triager the reach covers reads the clicks and console lines', async () => {
        const got = await readSupportReport(ORG, EQUAL, await filed());
        expect(got?.envelope).toMatchObject({ clicks: ['Bulletins', CLICK], console: [CONSOLE] });
        expect(got?.envelopeWithheld).toBeUndefined();
    });

    it.each([
        ['below the reporter\'s clearance', LOWER_CLEARANCE],
        ['missing one of the reporter\'s markers', MISSING_MARKER],
        ['missing one of the reporter\'s permissions', MISSING_PERMISSION],
    ])('a triager %s reads neither line, and the words say why', async (_why, viewer) => {
        const got = await readSupportReport(ORG, viewer, await filed());
        expect(got?.envelope).toMatchObject({ clicks: null, console: null, build: { version: '16.0.6' } });
        expect(got?.envelopeWithheld).toEqual({ lines: ['clicks', 'console'], words: ENVELOPE_WITHHELD_WORDS.reach });
        expect(JSON.stringify(got)).not.toContain('Yela');
        expect(JSON.stringify(got)).not.toContain('Nightglass');
    });

    it('a report with no recorded reach (filed before 16.0.6) is withheld from every triager: fail closed', async () => {
        const id = await filed();
        reports()[0].frame_reach = null;
        expect((await readSupportReport(ORG, EQUAL, id))?.envelopeWithheld).toEqual({ lines: ['clicks', 'console'], words: ENVELOPE_WITHHELD_WORDS.reach });
    });

    it('a triager whose clearance cannot be read now: could not load, never "only the reporter"', async () => {
        const id = await filed();
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        const got = await readSupportReport(ORG, EQUAL, id);
        expect(got?.envelope).toMatchObject({ clicks: null, console: null });
        expect(got?.envelopeWithheld).toEqual({ lines: ['clicks', 'console'], words: ENVELOPE_WITHHELD_WORDS.unknown });
    });

    it('the reporter always reads their own, whatever they hold now', async () => {
        const id = await filed();
        reports()[0].frame_reach = null;
        const got = await readSupportReport(ORG, { id: REPORTER.id, roleId: 2, permissions: [] }, id);
        expect(got?.envelope).toMatchObject({ clicks: ['Bulletins', CLICK], console: [CONSOLE] });
        expect(got?.envelopeWithheld).toBeUndefined();
    });
});

describe('the lanes\' newest console line', () => {
    const lineFor = async (viewer: Viewer, id: string) =>
        (await readTriageLanes(ORG, { lane: null, after: null }, viewer)).supportTriage.ours?.rows.concat(
            (await readTriageLanes(ORG, { lane: null, after: null }, viewer)).supportTriage.app?.rows ?? [],
        ).find((r) => r.id === id)?.consoleLine;

    it('is drawn for a triager the reach covers, and for nobody else', async () => {
        const id = await filed();
        expect(await lineFor(EQUAL, id)).toBe(CONSOLE);
        for (const v of [LOWER_CLEARANCE, MISSING_MARKER, MISSING_PERMISSION]) expect(await lineFor(v, id)).toBeNull();
        reports()[0].frame_reach = null;
        expect(await lineFor(EQUAL, id)).toBeNull();
    });
});
