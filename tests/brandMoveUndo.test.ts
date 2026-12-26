// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Undo puts the value from before the move back on Branding through the identity save's bounds (a name up to 80 for Undo
// only; an old plain About becomes a Tiptap doc of paragraphs; old focus areas cleaned, never refused for good), then marks
// the row undone. Refused 409 in words when there is nothing to put back, the notice was closed, or the value changed on
// Branding since. Done closes the notice; Undo ends with it. Ours alone.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetFaceWorld, rows, seedOrg, seedProfile, seedSetting, writesTo, orgId, US, face } = await import('./fixtures/faceWorld');
const { undoBrandingMove, dismissBrandingMove, UNDO_NOTHING_WORDS, UNDO_CLOSED_WORDS, UNDO_CHANGED_WORDS, UNDO_FIELD_WORDS } = await import('../lib/db/brandIdentity');
const { moveRecordOf, aboutPlainOf } = await import('../lib/brandIdentity');
const { cache } = await import('../lib/cache');

const THEM = orgId(2);
const LONG_NAME = 'An org name that ran long on Our face, at seventy-two characters in all.';
const row = (field: string, old: unknown, kept: unknown, extra: Record<string, unknown> = {}) =>
    ({ field, kind: 'replaced', old, kept, audiences: ['others'], undoable: true, undoneAt: null, ...extra });
const MOVE = () => ({
    version: 1, rev: 1, state: 'moved', startedAt: '2026-12-08T10:00:00.000Z', movedAt: '2026-12-08T10:00:00.000Z', dismissedAt: null,
    hadRow: true, cleanedTags: [], target: null,
    rows: [
        row('name', LONG_NAME, 'Crimson Ops'),
        row('about', 'First line\nSecond line', 'We fly together.'),
        row('tags', ['Escort, Medical', 'Mining'], ['Salvage']),
        row('banner', 'https://img.example.org/old-banner.png', 'https://img.example.org/hero.png'),
        row('discord', 'https://example.org/not-an-invite', 'https://discord.gg/crimson', { undoable: false }),
    ],
});
const ABOUT_DOC = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'We fly together.' }] }] });

const blob = (key: string, o = US) => rows('settings').find((r) => r.organization_id === o && r.key === key)?.value as Record<string, unknown> | undefined;
const record = () => moveRecordOf(blob('brandingMove'));

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    seedOrg(US, 'crimson');
    seedOrg(THEM, 'theirs');
    seedSetting(US, 'brandingConfig', { name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png', dutyMode: 'elements', rev: 2 });
    seedSetting(US, 'publicPageConfig', {
        enabled: true, blurb: ABOUT_DOC, aboutPlain: 'We fly together.', tags: ['Salvage'], heroImageUrl: 'https://img.example.org/hero.png',
        discordUrl: 'https://discord.gg/crimson', rev: 3,
    });
    seedSetting(US, 'brandingMove', MOVE());
    seedProfile(US, { display_name: 'Crimson Ops', is_listed: true });
    seedSetting(THEM, 'brandingMove', { ...MOVE(), rows: [row('name', 'Their old', 'Theirs')] });
});

describe('Undo', () => {
    it('the name: up to 80 for Undo; put back on Branding and the copy; the row marked; another org untouched', async () => {
        const theirs = JSON.stringify(blob('brandingMove', THEM));
        await expect(undoBrandingMove(US, 'name')).resolves.toEqual({ ok: true, field: 'name' });
        expect(blob('brandingConfig')).toMatchObject({ name: LONG_NAME, dutyMode: 'elements' });
        expect(rows('org_directory_profiles').find((p) => p.organization_id === US)).toMatchObject({ display_name: LONG_NAME, is_listed: true });
        expect(record()!.rows.find((r) => r.field === 'name')!.undoneAt).toEqual(expect.any(String));
        expect(JSON.stringify(blob('brandingMove', THEM))).toBe(theirs);
        // Twice is nothing to put back.
        await expect(undoBrandingMove(US, 'name')).rejects.toMatchObject({ message: UNDO_NOTHING_WORDS, httpStatus: 409 });
    });

    it('the About: old plain words become a Tiptap doc, one paragraph a line', async () => {
        await undoBrandingMove(US, 'about');
        const page = blob('publicPageConfig')!;
        const doc = JSON.parse(String(page.blurb));
        expect(doc).toMatchObject({ type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph' }] });
        expect(aboutPlainOf(String(page.blurb))).toBe(page.aboutPlain);
        expect(String(page.aboutPlain)).toMatch(/First line\s+Second line/);
    });

    it('the tags: old focus areas cleaned, never refused for good', async () => {
        await undoBrandingMove(US, 'tags');
        const tags = blob('publicPageConfig')!.tags as string[];
        expect(tags).toContain('Mining');
        for (const t of tags) expect(t).not.toMatch(/[,{}"\\]/);
    });

    it('refused 409 in words: a row not undoable, no row for the field, a field the move does not know', async () => {
        await expect(undoBrandingMove(US, 'discord')).rejects.toMatchObject({ message: UNDO_NOTHING_WORDS, httpStatus: 409 });
        await expect(undoBrandingMove(US, 'logo')).rejects.toMatchObject({ message: UNDO_NOTHING_WORDS });
        await expect(undoBrandingMove(US, 'motto')).rejects.toMatchObject({ message: UNDO_FIELD_WORDS });
        expect(writesTo('settings')).toEqual([]);
    });

    it('changed on Branding since the move: refused, nothing written', async () => {
        (blob('publicPageConfig') as Record<string, unknown>).heroImageUrl = 'https://img.example.org/newer.png';
        await expect(undoBrandingMove(US, 'banner')).rejects.toMatchObject({ message: UNDO_CHANGED_WORDS, httpStatus: 409 });
        expect(writesTo('settings')).toEqual([]);
    });

    it('the copy other orgs read fails after Branding took the old value: the row is marked all the same, the words say what is owed', async () => {
        face.failing.add('org_directory_profiles');
        await expect(undoBrandingMove(US, 'name')).rejects.toMatchObject({ clientCode: 'BRANDING_COPY_BEHIND' });
        expect(blob('brandingConfig')).toMatchObject({ name: LONG_NAME });
        expect(record()!.rows.find((r) => r.field === 'name')!.undoneAt).toEqual(expect.any(String));
        face.failing.clear();
        await expect(undoBrandingMove(US, 'name')).rejects.toMatchObject({ message: UNDO_NOTHING_WORDS });
    });

    it('the mark fails after the value landed: the next Undo only marks the row, never refuses it as changed by hand', async () => {
        const failMark = (call: { table: string; verb?: string; preds: Array<{ col: string; val: unknown }> }) =>
            call.table === 'settings' && call.verb !== 'select' && call.preds.some((p) => p.col === 'key' && p.val === 'brandingMove')
                ? { code: 'XX000', message: 'the write failed' } : null;
        const was = face.store.fail;
        face.store.fail = failMark as typeof face.store.fail;
        await expect(undoBrandingMove(US, 'about')).rejects.toMatchObject({ message: 'Put back. The notice could not be updated: reload the page.' });
        face.store.fail = was;
        expect(record()!.rows.find((r) => r.field === 'about')!.undoneAt).toBeNull();
        const pageWrites = writesTo('settings').filter((c) => c.preds.some((p) => p.val === 'publicPageConfig')).length;

        await expect(undoBrandingMove(US, 'about')).resolves.toEqual({ ok: true, field: 'about' });
        expect(record()!.rows.find((r) => r.field === 'about')!.undoneAt).toEqual(expect.any(String));
        expect(writesTo('settings').filter((c) => c.preds.some((p) => p.val === 'publicPageConfig'))).toHaveLength(pageWrites);
    });

    it('no record: nothing to put back', async () => {
        rows('settings').splice(rows('settings').findIndex((r) => r.organization_id === US && r.key === 'brandingMove'), 1);
        await expect(undoBrandingMove(US, 'name')).rejects.toMatchObject({ message: UNDO_NOTHING_WORDS });
    });
});

describe('Done', () => {
    it('closes the notice; every Undo after it is refused in words; the record stays stored; a second Done writes nothing', async () => {
        await dismissBrandingMove(US);
        expect(record()).toMatchObject({ state: 'moved', dismissedAt: expect.any(String) });
        expect(record()!.rows).toHaveLength(5);
        await expect(undoBrandingMove(US, 'name')).rejects.toMatchObject({ message: UNDO_CLOSED_WORDS, httpStatus: 409 });
        const writes = writesTo('settings').length;
        await dismissBrandingMove(US);
        expect(writesTo('settings')).toHaveLength(writes);
        expect(blob('brandingMove', THEM)).toMatchObject({ dismissedAt: null });
    });

    it('with no record, refused in words', async () => {
        rows('settings').splice(rows('settings').findIndex((r) => r.organization_id === US && r.key === 'brandingMove'), 1);
        await expect(dismissBrandingMove(US)).rejects.toMatchObject({ message: UNDO_NOTHING_WORDS });
    });
});
