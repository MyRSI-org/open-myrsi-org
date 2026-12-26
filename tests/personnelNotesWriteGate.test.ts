import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, HR, seedRecordOrg } from './fixtures/personnelRecordSeed';

// =============================================================================
// Personnel notes are written only by someone who may read them
// =============================================================================
// admin:update_user sits on admin:user:update, but READING personnel notes needs
// user:manage:personnel_notes. The editor always sent `personnelNotes`, and for an editor without the
// notes permission the value it held was the stripped '' — so every save that editor made wiped the
// member's notes. updateUser now writes personnel_notes only when the ACTOR may manage them; the key
// is ignored (never refused) otherwise, so that editor's other changes still save.
// Real updateUser over the fake; history and Discord pushes stubbed.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
}));
vi.mock('../lib/db/personnelChanges', () => ({ recordChange: async () => undefined, recordChanges: async () => undefined }));
vi.mock('../lib/discord', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/discord')>()), pushDiscordRolesForUser: async () => undefined }));

const { updateUser, USER_SELECT_QUERY } = await import('../lib/db/users');

const NOTES = 'Keep an eye on the fuel logs.';
const editor = (permissions: string[]) => ({ id: HR, roleId: 5, permissions });
const row = () => h.db.state.tables.users.find((u) => u.id === SUBJECT) as Record<string, unknown>;
const userWrites = () => h.db.state.writes.filter((w) => w.table === 'users' && w.verb === 'update');

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    Object.assign(row(), { personnel_notes: NOTES, job_title: 'Pilot' });
});

describe('an editor who cannot read the notes cannot overwrite them', () => {
    it('the stripped \'\' the editor sends back is ignored; the rest of the save lands', async () => {
        await updateUser(SUBJECT, { personnelNotes: '', jobTitle: 'Flight Lead' }, ORG, editor(['admin:user:update']));
        expect(row()).toMatchObject({ personnel_notes: NOTES, job_title: 'Flight Lead' });
        expect(Object.keys(userWrites()[0].patch as object)).not.toContain('personnel_notes');
    });

    it('a notes-only save from that editor writes nothing at all', async () => {
        await updateUser(SUBJECT, { personnelNotes: 'Overwritten' }, ORG, editor(['admin:user:update']));
        expect(row().personnel_notes).toBe(NOTES);
        expect(userWrites()).toEqual([]);
    });

    it('with no actor the notes are never written', async () => {
        await updateUser(SUBJECT, { personnelNotes: 'Overwritten', jobTitle: 'X' }, ORG);
        expect(row().personnel_notes).toBe(NOTES);
    });
});

describe('an editor who may manage the notes writes them', () => {
    it('user:manage:personnel_notes (+ the action\'s admin:user:update) writes the new notes', async () => {
        await updateUser(SUBJECT, { personnelNotes: 'Promoted to lead.' }, ORG, editor(['admin:user:update', 'user:manage:personnel_notes']));
        expect(row().personnel_notes).toBe('Promoted to lead.');
    });

    it('…including clearing them on purpose', async () => {
        await updateUser(SUBJECT, { personnelNotes: '' }, ORG, editor(['admin:user:update', 'user:manage:personnel_notes']));
        expect(row().personnel_notes).toBe('');
    });
});

describe('the staff notes about yourself are someone else\'s to change (lib/ownRecord.ts)', () => {
    const NOTED = ['admin:user:update', 'user:manage:personnel_notes'];
    const self = (permissions: string[]) => ({ id: SUBJECT, roleId: 5, permissions });
    beforeEach(() => { Object.assign(row(), { admin_notes: 'Watch the hangar keys.' }); });

    it.each([
        ['staff notes rewritten', { adminNotes: 'All good.' }], ['staff notes blanked', { adminNotes: '' }],
        ['personnel notes rewritten', { personnelNotes: 'All good.' }], ['personnel notes blanked', { personnelNotes: '' }],
        ['one changed beside the other unchanged', { adminNotes: 'Watch the hangar keys.', personnelNotes: '' }],
    ])('%s: 403 in words, nothing of the save written', async (_l, notes) => {
        await expect(updateUser(SUBJECT, { ...notes, jobTitle: 'Flight Lead' }, ORG, self(NOTED)))
            .rejects.toMatchObject({ httpStatus: 403, clientCode: 'OWN_NOTES', message: 'Someone else must change the staff notes about you.' });
        expect(row()).toMatchObject({ admin_notes: 'Watch the hangar keys.', personnel_notes: NOTES, job_title: 'Pilot' });
        expect(h.db.state.writes).toEqual([]);
    });

    it('a save that sends the notes back as they are still lands', async () => {
        await updateUser(SUBJECT, { adminNotes: 'Watch the hangar keys.', personnelNotes: NOTES, jobTitle: 'Flight Lead' }, ORG, self(NOTED));
        expect(row()).toMatchObject({ admin_notes: 'Watch the hangar keys.', personnel_notes: NOTES, job_title: 'Flight Lead' });
    });

    it('a personnel note its writer may not read is ignored as ever, never refused (a refusal would say it had changed)', async () => {
        await updateUser(SUBJECT, { personnelNotes: '', jobTitle: 'Flight Lead' }, ORG, self(['admin:user:update']));
        expect(row()).toMatchObject({ personnel_notes: NOTES, job_title: 'Flight Lead' });
    });

    it('an admin may, on their own; another officer may, on anyone else\'s', async () => {
        await updateUser(SUBJECT, { adminNotes: '', personnelNotes: 'Mine.' }, ORG, self([...NOTED, 'admin:config:roles']));
        expect(row()).toMatchObject({ admin_notes: '', personnel_notes: 'Mine.' });
        await updateUser(SUBJECT, { adminNotes: 'Back on watch.' }, ORG, editor(NOTED));
        expect(row().admin_notes).toBe('Back on watch.');
    });

    it('notes that could not be read refuse the save (never read as unchanged)', async () => {
        h.db.state.fail.users = { code: '57P01', message: 'terminating connection' };
        await expect(updateUser(SUBJECT, { adminNotes: '' }, ORG, self(NOTED))).rejects.toThrow();
        delete h.db.state.fail.users;
        expect(row().admin_notes).toBe('Watch the hangar keys.');
    });
});
