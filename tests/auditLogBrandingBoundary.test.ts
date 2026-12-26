import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org's audit log: a branding save against the REAL write boundary (lib/db/system.ts updateBrandingConfig). The pages send the
// whole stored blob with their change on top (moduleSettings.tsx, the Legal page), and the boundary re-sanitises termsOfService on
// every save, so terms stored before it are re-written by the first save of anything. A duty flip in an org whose terms are such is
// a Modules line alone, never "changed the terms of service" too. The save merges by the revision compare-and-set (an update over
// the row read), and the name is Identity's (a differing one refused, no line).
// =============================================================================

const h = vi.hoisted(() => ({ stored: null as Record<string, unknown> | null, inserts: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', () => {
    const query = (table: string) => {
        const q: Record<string, unknown> = {};
        // A write that landed reads back its row (the revision compare-and-set's RETURNING).
        let landed = false;
        for (const m of ['eq', 'is', 'like', 'or', 'order', 'limit', 'select', 'not', 'in']) q[m] = () => q;
        q.maybeSingle = () => Promise.resolve({
            data: table === 'settings' && h.stored ? { value: h.stored, rev: h.stored.rev === undefined ? null : String(h.stored.rev) } : null, error: null,
        });
        q.insert = (row: Record<string, unknown>) => { h.inserts.push(row); return Promise.resolve({ error: null }); };
        const write = (row: { value: Record<string, unknown> }) => {
            if (table === 'settings') { h.stored = JSON.parse(JSON.stringify(row.value)); landed = true; }
            return q;
        };
        q.upsert = write;
        q.update = write;
        q.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve({ data: landed ? [{ key: 'brandingConfig' }] : [], error: null }).then(ok, bad);
        return q;
    };
    return { supabase: { from: (t: string) => query(t) }, handleSupabaseError: () => undefined };
});

const { sanitizeRichHtml } = await import('../lib/htmlSanitize');
const { consoleAuditBefore, recordConsoleChange } = await import('../lib/db/auditLog');
const { updateBrandingConfig, BRANDING_NAME_LOGO_ELSEWHERE_WORDS } = await import('../lib/db/system');

const ORG = '11111111-1111-4111-8111-111111111111';
/** Terms as they may stand from before the boundary: a class on a tag, a link's address with its & as typed. */
const TERMS = '<p class="lead">See <a href="https://example.com/terms?a=1&b=2">the rules</a>.</p>';

/** What the dispatcher does around the handler: the read before, the handler, the line after. */
async function dispatchSave(payload: Record<string, unknown>): Promise<string[]> {
    h.inserts = [];
    const before = await consoleAuditBefore(ORG, 'admin:update_branding_config');
    // The handler stores the payload less the org and the actor field the dispatcher forced (api/actions/admin.ts).
    const rest: Record<string, unknown> = { ...payload };
    delete rest.organizationId;
    delete rest.userId;
    await updateBrandingConfig(rest, ORG);
    await recordConsoleChange(ORG, 7, 'admin:update_branding_config', payload, undefined, before);
    return h.inserts.map((r) => String(r.action));
}

beforeEach(() => {
    h.stored = { name: 'Org', iconUrl: '', dutyMode: 'availability', termsOfService: TERMS };
    h.inserts = [];
});

describe('a branding save through the real write boundary', () => {
    it('the boundary re-writes terms from before it once (why the payload is read too), and its own never again', () => {
        const kept = sanitizeRichHtml(TERMS);
        expect(kept).not.toBe(TERMS);
        expect(sanitizeRichHtml(kept)).toBe(kept);
    });

    it('a duty flip is the Modules line alone, though the stored terms moved', async () => {
        const termsBefore = h.stored!.termsOfService;
        expect(await dispatchSave({ organizationId: ORG, userId: 7, ...h.stored, dutyMode: 'off' })).toEqual(['modules.duty.changed']);
        expect(h.stored!.termsOfService).not.toBe(termsBefore);
    });

    it('a differing name is refused in words, nothing stored and no line filed', async () => {
        const before = JSON.stringify(h.stored);
        await expect(dispatchSave({ organizationId: ORG, userId: 7, ...h.stored, name: 'Org Two' })).rejects.toThrow(BRANDING_NAME_LOGO_ELSEWHERE_WORDS);
        expect(JSON.stringify(h.stored)).toBe(before);
        expect(h.inserts).toEqual([]);
        // A save that does not carry the name adds none.
        h.stored = { iconUrl: '' };
        await dispatchSave({ organizationId: ORG, userId: 7, dutyMode: 'off' });
        expect(h.stored).not.toHaveProperty('name');
    });

    it('new terms are the legal line alone', async () => {
        expect(await dispatchSave({ organizationId: ORG, userId: 7, ...h.stored, termsOfService: '<p>New rules.</p>' })).toEqual(['public_face.legal.changed']);
    });

    it('a save the page made with nothing changed files nothing', async () => {
        expect(await dispatchSave({ organizationId: ORG, userId: 7, ...h.stored })).toEqual([]);
    });
});
