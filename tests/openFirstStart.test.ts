// What the server does once for a database that has just come to v16, how it carries on after a stop, and the first admin's code.
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirstStep, FirstStartProgress } from '../lib/setup/firstStart';

interface Row { [k: string]: unknown }
const w = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, lock: null as string | null, fail: null as string | null, writes: [] as string[], rpc: null as ((name: string, a: Row) => { data: unknown; error: unknown } | undefined) | null }));
/** Just enough of the client: equality filters, upsert by key, and a count. */
vi.mock('../lib/supabaseServer', () => {
    const from = (t: string) => {
        const tests: Array<(r: Row) => boolean> = [];
        let act: { kind: 'read' | 'upsert' | 'update' | 'delete'; row?: Row; skip?: boolean } = { kind: 'read' };
        const hits = () => (w.tables[t] ??= []).filter((r) => tests.every((f) => f(r)));
        const go = () => {
            if (w.fail === `${act.kind} ${t}`) return { data: null, error: { code: 'XX000', message: 'no' }, count: null };
            if (act.kind !== 'read') w.writes.push(`${act.kind} ${t}`);
            if (act.kind === 'upsert') { const had = (w.tables[t] ??= []).find((r) => r.key === act.row?.key); if (!had) w.tables[t].push({ ...act.row }); else if (!act.skip) Object.assign(had, act.row); }
            if (act.kind === 'update') hits().forEach((r) => Object.assign(r, act.row));
            if (act.kind === 'delete') { const gone = hits(); w.tables[t] = w.tables[t].filter((r) => !gone.includes(r)); }
            const data = structuredClone(hits());
            return { data, error: null, count: data.length };
        };
        const q: Record<string, unknown> = {};
        for (const same of ['select', 'order', 'limit', 'range', 'in']) q[same] = () => q;
        q.eq = (k: string, v: unknown) => { tests.push((r) => r[k] === v); return q; };
        q.is = (k: string) => { tests.push((r) => (r[k] ?? null) === null); return q; };
        q.upsert = (row: Row, o?: { ignoreDuplicates?: boolean }) => { act = { kind: 'upsert', row, skip: o?.ignoreDuplicates }; return q; };
        q.update = (row: Row) => { act = { kind: 'update', row }; return q; };
        q.delete = () => { act = { kind: 'delete' }; return q; };
        q.maybeSingle = async () => { const r = go(); return { data: r.data?.[0] ?? null, error: r.error }; };
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve(go()).then(ok);
        return q;
    };
    return { supabase: { from, rpc: async (name: string, a: Row) => { const own = w.rpc?.(name, a); if (own) return own; if (w.lock) return { data: false, error: null }; return { data: true, error: null }; } }, handleSupabaseError: () => undefined };
});
const adminRole = vi.hoisted(() => ({ now: { state: 'placed', id: 4 } as Row }));
vi.mock('../lib/orgSetup.js', () => ({ adminRoleAsRead: async () => adminRole.now, seedNeverSeeded: async () => 'seeded' }));

const { listOpenMotionVoters, VOTERS_MISSED_NOTE } = await import('../lib/setup/motionVoters');
const { runFirstStart, stepsFor, LEFT_OUT, FIRST_START_KEY } = await import('../lib/setup/firstStart');
const { newRights, RIGHTS_SINCE } = await import('../lib/setup/adminRights');
const { UPLIFT_STEPS } = await import('../lib/db/uplift/registry');
const { runFirstBoot, assertNoAdminYet, ADMIN_IS_HERE_WORDS } = await import('../lib/firstBoot');
const { recordAgreement, agreementNow, assertLicenceAgreed, LICENCE_FIRST_WORDS } = await import('../lib/setup/licence');
const { licenceText, setupText } = await import('../lib/setup/files');
const { SERVER_ONLY_SETTING_KEYS } = await import('../lib/settingsKeys');
const { THE_ORG_ID } = await import('../lib/installation');

const record = () => w.tables.settings?.find((r) => r.key === FIRST_START_KEY)?.value as { from: string | null; done: Record<string, string> } | undefined;
beforeEach(() => { Object.assign(w, { tables: {}, lock: null, fail: null, writes: [], rpc: null }); adminRole.now = { state: 'placed', id: 4 }; vi.spyOn(console, 'log').mockImplementation(() => undefined); });

describe('the first-start work', () => {
    const ran: string[] = [];
    let broken: string | null = null;
    const step = (id: string, must = true): FirstStep => ({ id, words: must ? `Part ${id}` : 'Notes for your members about what is new', must, run: async () => { ran.push(id); if (id === broken) throw new Error('no'); } });
    const steps = [step('a'), step('b'), step('note', false), step('c')];
    beforeEach(() => { ran.length = 0; broken = null; });

    it('runs in order, writes each down, and never runs again', async () => {
        expect(await runFirstStart('15.8.0-open', () => undefined, steps)).toEqual({ open: true, later: false });
        expect(ran).toEqual(['a', 'b', 'note', 'c']); expect(Object.keys(record()!.done)).toEqual(['a', 'b', 'note', 'c']); expect(record()!.from).toBe('15.8.0-open');
        await runFirstStart('15.8.0-open', () => undefined, steps); expect(ran).toHaveLength(4);
    });
    it('a part that must be done and fails holds the site, by its words; the next go begins with it', async () => {
        broken = 'b'; const told: FirstStartProgress[] = [];
        expect(await runFirstStart('15.8.0-open', (p) => told.push(p), steps)).toEqual({ open: false, busy: false, failed: 'Part b' });
        expect(told.at(-1)!.steps.map((s) => s.state)).toEqual(['done', 'failed', 'waiting', 'waiting']);
        broken = null; ran.length = 0;
        expect((await runFirstStart('15.8.0-open', () => undefined, steps)).open).toBe(true); expect(ran).toEqual(['b', 'note', 'c']);
    });
    it('a note that fails does not hold the site, and is still owed', async () => {
        broken = 'note';
        expect(await runFirstStart('15.8.0-open', () => undefined, steps)).toEqual({ open: true, later: true }); expect(Object.keys(record()!.done)).toEqual(['a', 'b', 'c']);
    });
    it('waits while another server is at it', async () => { w.lock = 'other'; expect(await runFirstStart('15.8.0-open', () => undefined, steps)).toEqual({ open: false, busy: true, failed: null }); expect(ran).toEqual([]); });
    it('a new install has nothing to carry over: all of it is written down as done, none of it run', async () => {
        expect(await runFirstStart(null, () => undefined)).toEqual({ open: true, later: false });
        expect(record()!.from).toBeNull(); for (const s of UPLIFT_STEPS) expect(record()!.done).toHaveProperty([s.id]);
    });
});

describe('which steps', () => {
    it('15.8 runs every hosted step from 15.9 on but the one left out; the ones that write the records hold the site, with words of their own', () => {
        const steps = stepsFor('15.8.0-open');
        const wanted = UPLIFT_STEPS.filter((s) => !LEFT_OUT.has(s.id));
        expect(steps.map((s) => s.id).sort()).toEqual(['open.admin_rights', 'open.motion_voters', ...wanted.map((s) => s.id)].sort());
        expect(steps[0]).toMatchObject({ id: 'open.motion_voters', must: true });
        for (const s of wanted.filter((x) => x.apply)) { const mine = steps.find((x) => x.id === s.id)!; expect(mine.must, s.id).toBe(s.id !== 'quartermaster.place_pins'); expect(mine.words, s.id).not.toMatch(/^Notes for/); }
        for (const id of LEFT_OUT) expect(UPLIFT_STEPS.some((s) => s.id === id), id).toBe(true);
    });
    it('one from v16 runs only what a later version adds', () => {
        const at = (id: string, release: string) => ({ ...UPLIFT_STEPS[0], id, release });
        expect(stepsFor('16.0.10-open', [at('old', '15.9'), at('now', '16.0'), at('next', '16.1')]).map((s) => s.id)).toEqual(['open.motion_voters', 'open.admin_rights', 'next']);
        expect(stepsFor('16.0.10-open').map((s) => s.id)).toEqual(['open.motion_voters', 'open.admin_rights']);
    });
    it('the Admin role gets what its version did not know, and nothing an admin could have taken away', () => {
        const none = new Set<string>();
        expect(newRights('15.8.0-open', none)).toEqual(expect.arrayContaining(['admin:audit:view'])); expect(newRights('15.8.0-open', none)).not.toContain('blueprint:craft');
        expect(newRights('15.0.0-open', none)).toEqual(expect.arrayContaining(['marketplace:view', 'academy:view', 'blueprint:craft']));
        expect(newRights('15.2.0-open', none)).toContain('academy:view'); expect(newRights('15.2.0-open', new Set(['academy:instruct']))).not.toContain('academy:view');
        expect(newRights('16.0.10-open', none)).toEqual([]);
        expect(new Set(Object.values(RIGHTS_SINCE).flat()).size).toBe(Object.values(RIGHTS_SINCE).flat().length);
    });
});

describe('a secret motion that was open during the upgrade', () => {
    // 15.8's computeVoterHash, written out again here: the first of its three keys that is set.
    const mark158 = (motion: number, user: number, env: Record<string, string>) => createHmac('sha256', env.BALLOT_PEPPER || env.SECRETS_ENCRYPTION_KEY || env.JWT_SECRET).update(`${motion}:${user}`).digest('hex');
    const setting = (key: string) => w.tables.settings?.find((r) => r.key === key)?.value;
    let calls: Row[] = [];
    let stopAt: number | null = null;
    /** lists, takes the marks away and the motion off the setting in one step. */
    const listMotionVoters = (name: string, a: Row) => {
        if (name !== 'list_motion_voters') return undefined;
        calls.push(a);
        if (a.p_motion === stopAt) { stopAt = null; return { data: null, error: { code: '57P01' } }; }
        const open = w.tables.settings.find((r) => r.key === 'open_secret_motions');
        if (!open || !(open.value as number[]).includes(a.p_motion as number)) return { data: 0, error: null };
        const votes = w.tables.government_motion_votes.filter((v) => v.motion_id === a.p_motion && v.voter_hash);
        (w.tables.voters ??= []).push(...(a.p_voters as number[]).map((id) => ({ motion: a.p_motion, id })));
        for (const v of votes) v.voter_hash = null;
        open.value = (open.value as number[]).filter((m) => m !== a.p_motion);
        if ((open.value as number[]).length === 0) w.tables.settings.splice(w.tables.settings.indexOf(open), 1);
        return { data: votes.length - (a.p_voters as number[]).length, error: null };
    };
    const vote = (motion: number, hash: string) => ({ organization_id: THE_ORG_ID, motion_id: motion, voter_hash: hash });
    const old = { JWT_SECRET: 'the-old-jwt-secret-of-some-length-01', SECRETS_ENCRYPTION_KEY: 'the-old-encryption-key-of-some-length' };
    beforeEach(() => {
        calls = []; stopAt = null; w.rpc = listMotionVoters;
        for (const k of ['BALLOT_PEPPER', 'SECRETS_ENCRYPTION_KEY', 'JWT_SECRET', 'SECRETS_ENCRYPTION_KEY_PREVIOUS', 'SECRETS_ENCRYPTION_KEY_OLD']) vi.stubEnv(k, '');
        w.tables = {
            settings: [{ organization_id: THE_ORG_ID, key: 'open_secret_motions', value: [3, 7] }],
            users: [1, 2, 3, 4].map((id) => ({ id, organization_id: THE_ORG_ID, deleted_at: id === 4 ? 'x' : null })),
            government_motion_votes: [vote(3, mark158(3, 1, old)), vote(3, mark158(3, 4, old)), vote(7, mark158(7, 2, old))],
        };
        vi.stubEnv('JWT_SECRET', old.JWT_SECRET); vi.stubEnv('SECRETS_ENCRYPTION_KEY', old.SECRETS_ENCRYPTION_KEY);
        return () => vi.unstubAllEnvs();
    });
    it("everybody who voted in 15.8 is on v16's list, one who has left since too, and no note is written", async () => {
        await listOpenMotionVoters();
        expect(calls).toEqual([{ p_motion: 3, p_voters: [1, 4] }, { p_motion: 7, p_voters: [2] }]);
        expect(setting('open_secret_motions')).toBeUndefined(); expect(setting('upgrade_notes')).toBeUndefined();
    });
    it('whichever key 15.8 made the marks with, a pepper of its own or one that was changed since', async () => {
        w.tables.government_motion_votes = [vote(3, mark158(3, 1, { ...old, BALLOT_PEPPER: 'pepper' })), vote(3, mark158(3, 2, { JWT_SECRET: old.JWT_SECRET })), vote(3, mark158(3, 3, { SECRETS_ENCRYPTION_KEY: 'the-key-before-that' }))];
        vi.stubEnv('BALLOT_PEPPER', 'pepper'); vi.stubEnv('SECRETS_ENCRYPTION_KEY_PREVIOUS', 'the-key-before-that');
        await listOpenMotionVoters();
        expect(calls[0]).toEqual({ p_motion: 3, p_voters: [1, 2, 3] }); expect(setting('upgrade_notes')).toBeUndefined();
    });
    it('a mark no key fits: the rest are listed, and the admins are told once', async () => {
        w.tables.settings.push({ organization_id: THE_ORG_ID, key: 'upgrade_notes', value: ['Another note.'] });
        w.tables.government_motion_votes.push(vote(3, 'a'.repeat(64)), vote(7, 'b'.repeat(64)));
        await listOpenMotionVoters();
        expect(calls.map((c) => c.p_voters)).toEqual([[1, 4], [2]]);
        expect(setting('upgrade_notes')).toEqual(['Another note.', VOTERS_MISSED_NOTE]);
    });
    it('a stop half way holds the site, and the next start does the motion that was left and no other again', async () => {
        const step = stepsFor('15.8.0-open').slice(0, 1);
        stopAt = 7;
        expect(await runFirstStart('15.8.0-open', () => undefined, step)).toEqual({ open: false, busy: false, failed: step[0].words });
        expect(setting('open_secret_motions')).toEqual([7]);
        expect(await runFirstStart('15.8.0-open', () => undefined, step)).toEqual({ open: true, later: false });
        expect(calls.map((c) => c.p_motion)).toEqual([3, 7, 7]);
        expect(w.tables.voters).toEqual([{ motion: 3, id: 1 }, { motion: 3, id: 4 }, { motion: 7, id: 2 }]);
        await runFirstStart('15.8.0-open', () => undefined, step); expect(calls).toHaveLength(3);
    });
    it('members or marks that could not be read are not "nobody": the site stays shut and nothing is listed', async () => {
        const step = stepsFor('15.8.0-open').slice(0, 1);
        for (const t of ['users', 'government_motion_votes', 'settings']) { w.fail = `read ${t}`; await expect(listOpenMotionVoters(), t).rejects.toThrow(/could not be read/); }
        w.fail = 'read users'; expect((await runFirstStart('15.8.0-open', () => undefined, step)).open).toBe(false);
        expect(calls).toEqual([]);
    });
});

describe('the first admin', () => {
    it('gets the code the wizard was opened with; a good one is printed again, never replaced; an old one is', async () => {
        await runFirstBoot('SETUP-0A1B2C3D4E5F6071');
        const kept = () => (w.tables.settings.find((r) => r.key === 'admin_setup_code')!.value as Row);
        expect(kept().code).toBe('SETUP-0A1B2C3D4E5F6071');
        await runFirstBoot(null); expect(kept().code).toBe('SETUP-0A1B2C3D4E5F6071');
        kept().created_at = new Date(Date.now() - 73 * 3_600_000).toISOString();
        await runFirstBoot(null); expect(kept().code).toMatch(/^SETUP-[0-9A-F]{16}$/); expect(kept().code).not.toBe('SETUP-0A1B2C3D4E5F6071');
    });
    it('with an admin there is no code, a claim is refused and a code left over goes', async () => {
        w.tables = { users: [{ organization_id: THE_ORG_ID, role_id: 4 }], settings: [{ organization_id: THE_ORG_ID, key: 'admin_setup_code', value: {} }] };
        expect(await runFirstBoot(null)).toBe('admin');
        await expect(assertNoAdminYet(THE_ORG_ID)).rejects.toThrow(ADMIN_IS_HERE_WORDS); expect(w.tables.settings).toEqual([]);
    });
    it('an admin who left does not count, and a read that failed is not "none"', async () => {
        w.tables.users = [{ organization_id: THE_ORG_ID, role_id: 4, deleted_at: 'x' }]; await expect(assertNoAdminYet(THE_ORG_ID)).resolves.toBeUndefined();
        w.fail = 'read users'; await expect(assertNoAdminYet(THE_ORG_ID)).rejects.toThrow(/could not be checked/);
    });
    it('is made only where the licence was agreed to; the first agreement stands', async () => {
        await expect(assertLicenceAgreed(THE_ORG_ID)).rejects.toThrow(LICENCE_FIRST_WORDS);
        await recordAgreement(agreementNow({ by: 'console', userId: null, name: null }, new Date(0)));
        await recordAgreement(agreementNow({ by: 'discord', userId: 9, name: 'x' }));
        await assertLicenceAgreed(THE_ORG_ID);
        expect(w.tables.settings[0].value).toEqual({ at: new Date(0).toISOString(), textSha256: licenceText().sha256, by: 'console', userId: null, name: null });
    });
});

describe('the files of the release', () => {
    it('setup.sql lets through these two database files and no other', () => {
        const setup = setupText('setup.sql');
        for (const f of ['schema.sql', 'v16-upgrade.sql']) expect(setup, f).toContain(createHash('sha256').update(setupText(f)).digest('hex'));
        expect(setup.length).toBeLessThan(10_000);
    });
    it('the licence shown is LICENCE.md, whole', () => { expect(licenceText().text).toBe(readFileSync('LICENCE.md', 'utf8').replaceAll('\r\n', '\n')); expect(licenceText().text.length).toBeGreaterThan(3_000); });
    it('none of the records reaches a browser', () => { for (const k of ['schema_version', 'upgraded_from', 'upgrade_notes', 'first_start', 'licence_accepted', 'admin_setup_code', 'open_secret_motions', 'upgrade_notes_seen']) expect([...SERVER_ONLY_SETTING_KEYS], k).toContain(k); });
});
