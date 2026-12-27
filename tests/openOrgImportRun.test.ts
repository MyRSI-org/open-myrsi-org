// The import of an org's file: what happens before and after the database does it, and what a server finds that was stopped in between.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Said = { is: 'done'; value: Record<string, unknown> } | { is: 'gone' } | { is: 'refused'; words: string; code: string } | { is: 'lost' };
const w = vi.hoisted(() => ({
    order: [] as string[], settings: {} as Record<string, unknown>, mark: null as Record<string, unknown> | null, says: {} as Record<string, unknown[]>, args: [] as unknown[], copyFails: false, log: [] as string[], waiting: 0, there: [] as string[], asked: 0, client: null as number | null,
}));
vi.mock('../lib/orgImport/database', () => ({
    importCall: async (fn: string, args: unknown) => {
        if (fn !== 'state') w.order.push(fn);
        if (fn === 'run') w.args.push(args);
        const say = w.says[fn];
        if (!say?.length) throw new Error(`no answer for ${fn}`);
        return say.length > 1 ? say.shift() : say[0];
    },
    importedMark: async () => w.mark,
}));
vi.mock('../lib/orgImport/pictures', () => ({
    PicturesFull: class extends Error {}, PicturesFailed: class extends Error {}, keepPictures: async () => ({ kept: 0, damaged: 0 }),
    waitingCount: async (id: string) => { if (w.waiting < 0) throw new Error('no store'); return id === '22222222-2222-4222-8222-222222222222' ? w.waiting : 0; },
    placePictures: async () => { w.order.push('place'); if (w.copyFails) throw new Error('no'); return { 'rank/x': 'https://here/x' }; },
    takeBackPictures: async () => { w.order.push('take back'); }, forgetPictures: async (but: string | null) => { w.order.push(`forget but ${but}`); },
}));
vi.mock('../lib/supabaseServer', async (real) => {
    const from = (table: string) => {
        w.asked += 1;
        const data = w.there.includes(table) ? [{ id: 1 }] : [];
        const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data, error: null, count: table === 'users' ? 1 : data.length }).then(ok) };
        for (const f of ['select', 'limit', 'not', 'eq', 'is', 'neq']) q[f] = () => q;
        return q;
    };
    return { ...(await real<typeof import('../lib/supabaseServer')>()), supabase: { from } };
});
vi.mock('../lib/db/platform', async (real) => ({
    ...(await real<typeof import('../lib/db/platform')>()),
    readPlatformSettingsUncached: async () => ({ settings: w.settings, origin: 'fresh' }),
    writePlatformSettingsTogether: async (s: Record<string, unknown>) => { Object.assign(w.settings, s); if ('org_import_run' in s) w.order.push(s.org_import_run === null ? 'no marker' : (s.org_import_run as { fresh?: boolean }).fresh ? 'marker fresh' : 'marker'); if ('maintenance_mode' in s) w.order.push(s.maintenance_mode ? 'close' : 'open'); },
    writeForceLogout: async (at: string) => { w.settings.force_logout_timestamp = at; w.order.push('sign out'); },
}));
vi.mock('../lib/adminRole', async () => { const { refusedDenial } = await import('../lib/errors'); return { mustBeAdmin: async (id: number, auditEvent: string) => { if (id !== 1) throw refusedDenial('Only someone with the Admin role can do this.', { auditEvent }); } }; });
vi.mock('../lib/live/recheck', () => ({ closeHeldStreams: async () => undefined, endStreamsSignedBefore: () => undefined }));
vi.mock('../lib/db/common', async (real) => ({ ...(await real<typeof import('../lib/db/common')>()), placedClientRoleId: async () => w.client }));

const run = await import('../lib/orgImport/run');
const { setImportStep, importStep } = await import('../lib/orgImport/going');
const { openSite } = await import('../lib/upkeep');
const { letRestart } = await import('../lib/restart');
letRestart(() => { w.order.push('restart'); });

const EXPORT = '22222222-2222-4222-8222-222222222222';
const FILE = {
    gone: false, export: EXPORT, whole: true, digest: 'd', checked_by: 1, next: 9, closes_at: 'x', database_bytes: 5,
    header: { exportedAt: '2027-01-01T00:00:00Z', sourceOrg: { address: 'long-range.myrsi.org', name: 'Long Range', members: 3 } },
    summary: { days: 1, you: { in_file: true, id: 7, name: 'Mara' }, comes: { users: 3 }, left: {}, holders: [{ id: 8, discord_id: '700', name: 'Teo', handle: null, role: 'Admin', clearance: null, left: false, banned: true, suspended: false }] },
};
const done = (value: Record<string, unknown> = {}): Said => ({ is: 'done', value });
const PRESS = { digest: 'd', address: 'long-range.myrsi.org', ticks: [8] };
const over = () => vi.waitFor(() => { if (importStep() !== null && importStep() !== 'restarting') throw new Error('still going'); }, { timeout: 15_000 });
beforeEach(() => { Object.assign(w, { order: [], settings: {}, mark: null, says: { state: [done(FILE)], clear: [done()], remove: [{ is: 'gone' }], check: [done()] }, args: [], copyFails: false, waiting: 0, there: [], asked: 0, client: null }); setImportStep(null); });

it('without the Admin role every one of them is refused', async () => {
    for (const act of [run.importState, (u: number) => run.takeParts(u, {}), run.checkFile, (u: number) => run.runImport(u, PRESS), run.startOver, run.closeImport]) await expect(act(2)).rejects.toMatchObject({ httpStatus: 403 });
    expect(w.order).toEqual([]);
});

describe('the press', () => {
    it('asks for the address, the check of this person, and ticks out of the list', async () => {
        for (const [more, code] of [[{ address: 'long' }, 'IMPORT_ADDRESS'], [{ digest: 'e' }, 'IMPORT_AGAIN'], [{ ticks: [9] }, 'IMPORT_TICKS'], [{ ticks: ['8'] }, 'IMPORT_TICKS']] as const) await expect(run.runImport(1, { ...PRESS, ...more })).rejects.toMatchObject({ clientCode: code });
        w.says.state = [done({ ...FILE, summary: { ...FILE.summary, you: { in_file: false } } })];
        await expect(run.runImport(1, PRESS)).rejects.toMatchObject({ clientCode: 'IMPORT_NOT_YOU' });
        w.says.state = [done({ ...FILE, checked_by: 3 })];
        await expect(run.runImport(1, PRESS)).rejects.toMatchObject({ clientCode: 'IMPORT_AGAIN' });
        expect([w.order, importStep()]).toEqual([[], null]);
    });
    it('writes down what it begins, closes the site, brings the pictures, and then the records; afterwards everybody is out and the server starts again', async () => {
        w.says.run = [done()];
        const said = await run.runImport(1, { ...PRESS, address: ' HTTPS://long-range.myrsi.org/ ' });
        expect(said.busy).not.toBeNull();
        await expect(run.runImport(1, PRESS)).rejects.toMatchObject({ clientCode: 'IMPORT_BUSY' });
        await expect(openSite(1)).rejects.toMatchObject({ httpStatus: 409 });
        await over();
        await vi.waitFor(() => { expect(w.order).toContain('restart'); });
        expect(w.order).toEqual(['marker', 'close', 'place', 'run', 'sign out', 'marker fresh', 'restart']);
        expect(w.args[0]).toEqual({ p_by: 1, p_export: EXPORT, p_digest: 'd', p_ticks: [{ id: 8, discord_id: '700' }], p_pictures: { 'rank/x': 'https://here/x' } });
    });
    it('refused by the database: the pictures go, the site opens, and it can be pressed again', async () => {
        w.says.run = [{ is: 'refused', words: 'Money differs.', code: 'IMPORT_MONEY' }];
        await run.runImport(1, PRESS);
        await over();
        expect(w.order).toEqual(['marker', 'close', 'place', 'run', 'take back', 'open', 'no marker']);
        expect((await run.importState(1)).failed).toMatchObject({ words: 'Money differs.', code: 'IMPORT_MONEY' });
    });
    it('leaves a site closed that was closed before, and does not reach the records without the pictures', async () => {
        w.settings.maintenance_mode = true;
        w.copyFails = true;
        await run.runImport(1, PRESS);
        await over();
        expect(w.order).toEqual(['marker', 'place', 'take back', 'no marker']);
        expect((await run.importState(1)).failed?.code).toBe('IMPORT_PICTURES');
    });
    it('an answer that is lost: the mark decides', async () => {
        w.says.run = [{ is: 'lost' }];
        await run.runImport(1, PRESS);
        await over();
        expect(w.order.slice(3)).toEqual(['run', 'clear', 'take back', 'open', 'no marker', 'forget but null']);
        expect((await run.importState(1)).failed?.code).toBe('IMPORT_LOST');
        w.order.length = 0;
        w.says.clear = [{ is: 'gone' }];
        w.mark = { exportId: EXPORT, at: new Date().toISOString() };
        await run.runImport(1, PRESS);
        await vi.waitFor(() => { expect(w.order).toContain('restart'); });
        expect(w.order.slice(3)).toEqual(['run', 'clear', 'sign out', 'marker fresh', 'restart']);
    });
});

describe('the next start', () => {
    const marker = { exportId: EXPORT, at: '2027-01-01T00:00:00Z', wasClosed: false };
    it('does nothing where no import was under way', async () => { await run.finishImport(); expect([w.order, importStep()]).toEqual([[], null]); });
    it('takes back what did not come in', async () => {
        Object.assign(w.settings, { org_import_run: marker, maintenance_mode: true });
        await run.finishImport();
        expect(w.order).toEqual(['clear', 'take back', 'open', 'no marker', 'forget but null']);
    });
    it('finishes what did: signed out, once more from the start, then open', async () => {
        Object.assign(w.settings, { org_import_run: marker, maintenance_mode: true });
        w.says.clear = [{ is: 'gone' }];
        w.mark = { exportId: EXPORT, at: '2027-01-01T00:01:00Z' };
        await run.finishImport();
        expect(w.order).toEqual(['clear', 'sign out', 'marker fresh', 'restart']);
        w.order.length = 0;
        await run.finishImport();
        expect(w.order).toEqual(['forget but null', 'open', 'no marker']);
        expect(importStep()).toBeNull();
    });
});
it('the text pasted again before the next start does not make an org that is in one that is not', async () => {
    Object.assign(w.settings, { org_import_run: { exportId: EXPORT, at: 'x', wasClosed: false }, maintenance_mode: true });
    w.mark = { exportId: EXPORT };
    await run.finishImport();
    expect(w.order).toEqual(['clear', 'sign out', 'marker fresh', 'restart']);
});
it('the hourly look leaves the pictures of the file that waits, and takes the rest', async () => {
    await run.lookAtImport();
    w.says.state = [{ is: 'gone' }];
    await run.lookAtImport();
    w.says.state = [{ is: 'lost' }];
    await run.lookAtImport();
    expect(w.order).toEqual([`forget but ${EXPORT}`, 'forget but null']);
});

describe('what the review says', () => {
    const checked = async (more: Record<string, unknown>) => { w.says.state = [done({ ...FILE, summary: { ...FILE.summary, ...more } })]; const c = (await run.importState(1)).file?.checked; if (!c) throw new Error('no check'); return c; };
    it('names who is banned, and counts who keeps a clearance or an office without being on the list', async () => {
        const c = await checked({ others: { clearance: 6, office: 1 } });
        expect(c.holders[0]).toMatchObject({ banned: true, suspended: false, left: false });
        expect(c.notes).toEqual(['6 other people keep a clearance.', '1 other person keeps a government office.']);
        expect((await checked({})).notes).toEqual([]);
    });
    it('counts the pictures that are waiting here, and what was damaged is left behind', async () => {
        w.waiting = 2;
        const c = await checked({ pictures: 5, left_there: { rows: { operation_participants: 3, warehouse_requests: 0 }, picturesMissing: 1, picturesRefused: 0 } });
        expect(c.pictures).toBe(2);
        expect(c.left).toEqual(expect.arrayContaining([{ n: 4, what: 'pictures', why: 'missing or damaged', out: true }, { n: 3, what: 'operation sign-ups', why: 'belongs to another org', out: true }]));
        expect(c.left).toHaveLength(2);
        w.waiting = -1;
        expect((await checked({ pictures: 5 })).pictures).toBe(5);
    });
});
describe('a server in use', () => {
    it('is told by the database once the text has run, with the file still there to be started over', async () => {
        w.says.state = [done({ ...FILE, used: 'This server is already in use: announcements. An org can only be imported into a new server.' })];
        const s = await run.importState(1);
        expect([s.there, s.used, s.file?.whole]).toEqual([true, 'This server is already in use: announcements. An org can only be imported into a new server.', true]);
    });
    it('is asked for every kind of record before the text is shown', async () => {
        w.says.state = [{ is: 'gone' }];
        w.client = 4;
        w.there = ['announcements', 'external_tools'];
        expect((await run.importState(1)).used).toBeNull();
        const few = w.asked;
        expect((await run.importState(1, { text: true })).used).toBe('This server is already in use: announcements, external links. An org can only be imported into a new server.');
        expect(w.asked - few).toBeGreaterThan(100);
        w.there = ['roles', 'settings', 'users'];
        expect((await run.importState(1, { text: true })).used).toBeNull();
    });
});
