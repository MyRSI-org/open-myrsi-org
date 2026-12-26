import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { PAUSE_LEAD_MAX_MS, WINDOW_SPAN_MAX_MS, WINDOW_STILL_WORKS_MAX, WINDOW_TITLE_MAX, WINDOW_DRAFT_WORDS,
    cleanWindowDraft, closedRefusal, maintenancePhase, maintenanceReference, maintenanceScopeOf, maintenanceStamp, outageReference,
    pausedRefusal, publicWindow, readStoredWindow, utcClock, withinMs,
} from '../lib/maintenanceWindow';
import { MAINTENANCE_WINDOW_MAX_MS, NOTICE_TITLE_MAX, STILL_WORKS_MAX, parsePlatformNoticeDraft } from '../lib/platformNotices';

// =============================================================================
// The maintenance window, pure
// =============================================================================
// Mutation-proved: `>=` to `>` on the close, then on the pause, each reddens the at-the-instant case; adding an end check
// on expected_end reddens "the clock never opens"; publicWindow returning the stored object reddens the exact-keys case.

const at = (iso: string): number => Date.parse(iso);
const PAUSE = '2026-11-10T01:30:00.000Z';
const CLOSE = '2026-11-10T02:00:00.000Z';
const END = '2026-11-10T04:00:00.000Z';

const WINDOW = {
    v: 1, id: 'win-1', rev: 3, notice_id: 'notice-9', scope: 'platform_wide', pause_at: PAUSE, close_at: CLOSE, expected_end: END,
    first_expected_end: END, paused_at: null, closed_at: null, title: 'Moving the database', still_works: 'Nothing else changes.',
    update: null, created_at: '2026-11-09T00:00:00.000Z', created_by: 'operator-uid',
};
const facts = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ maintenance_window: { ...WINDOW, ...over }, ...extra });

describe('the phase', () => {
    it('no window and no switch is none', () => {
        expect(maintenancePhase({}, at(CLOSE))).toBe('none');
        expect(maintenancePhase(null, at(CLOSE))).toBe('none');
        expect(maintenancePhase({ maintenance_window: null }, at(CLOSE))).toBe('none');
    });

    it('the switch is closed whatever else is stored, a window or none (a bare close, a window closed by hand)', () => {
        expect(maintenancePhase({ maintenance_mode: true }, at(CLOSE))).toBe('closed');
        expect(maintenancePhase(facts({}, { maintenance_mode: true }), at(PAUSE) - 60_000)).toBe('closed');
    });

    it('only the literal true is the switch', () => {
        expect(maintenancePhase({ maintenance_mode: 'true' }, at(CLOSE))).toBe('none');
        expect(maintenancePhase({ maintenance_mode: 1 }, at(CLOSE))).toBe('none');
    });

    it('announced from the moment it is scheduled, up to the instant of the pause', () => {
        expect(maintenancePhase(facts(), at(PAUSE) - 86_400_000)).toBe('announced');
        expect(maintenancePhase(facts(), at(PAUSE) - 1)).toBe('announced');
    });

    it('paused AT pause_at, and up to the instant of the close', () => {
        expect(maintenancePhase(facts(), at(PAUSE))).toBe('paused');
        expect(maintenancePhase(facts(), at(CLOSE) - 1)).toBe('paused');
    });

    it('closed AT close_at', () => {
        expect(maintenancePhase(facts(), at(CLOSE))).toBe('closed');
        expect(maintenancePhase(facts(), at(CLOSE) + 1)).toBe('closed');
    });

    it('a window with no pause time goes from announced to closed', () => {
        expect(maintenancePhase(facts({ pause_at: null }), at(CLOSE) - 1)).toBe('announced');
        expect(maintenancePhase(facts({ pause_at: null }), at(CLOSE))).toBe('closed');
    });

    it('the operator can start either early: paused_at and closed_at beat the clock', () => {
        expect(maintenancePhase(facts({ paused_at: '2026-11-09T12:00:00.000Z' }), at(PAUSE) - 3_600_000)).toBe('paused');
        expect(maintenancePhase(facts({ closed_at: '2026-11-09T12:00:00.000Z' }), at(PAUSE) - 3_600_000)).toBe('closed');
    });

    it('the clock never opens: long past the expected end it is still closed', () => {
        expect(maintenancePhase(facts(), at(END))).toBe('closed');
        expect(maintenancePhase(facts(), at(END) + 30 * 86_400_000)).toBe('closed');
    });

    it('an unreadable window counts as no window (a hand edit; lib/db/platform.ts logs it), and never as a phase', () => {
        for (const bad of ['junk', 7, [], { v: 2 }, { ...WINDOW, close_at: 'soon' }, { ...WINDOW, expected_end: null }, { ...WINDOW, scope: 'everyone' }, { ...WINDOW, rev: '3' }]) {
            expect(maintenancePhase({ maintenance_window: bad }, at(CLOSE)), JSON.stringify(bad)).toBe('none');
        }
    });
});

describe('the scope and the pass list', () => {
    it('a window speaks for itself; a bare close reads its setting; anything else is tenants only', () => {
        expect(maintenanceScopeOf(facts({ scope: 'tenants_only' }, { maintenance_scope: 'platform_wide' }))).toBe('tenants_only');
        expect(maintenanceScopeOf({ maintenance_mode: true, maintenance_scope: 'platform_wide' })).toBe('platform_wide');
        expect(maintenanceScopeOf({ maintenance_mode: true })).toBe('tenants_only');
        expect(maintenanceScopeOf({ maintenance_scope: 'nonsense' })).toBe('tenants_only');
    });
});

describe('what leaves: publicWindow', () => {
    it('is exactly the projection, never an id, the rev, the scope, who made it, or anything added later', () => {
        const out = publicWindow(facts({ somethingAddedLater: 'leak-me-not' }), at(PAUSE));
        expect(out).toEqual({
            phase: 'paused', pauseAt: PAUSE, closeAt: CLOSE, expectedEnd: END, firstExpectedEnd: END,
            title: 'Moving the database', stillWorks: 'Nothing else changes.', update: null, reference: 'MNT-20261110',
        });
        const text = JSON.stringify(out);
        for (const leak of ['operator-uid', 'notice-9', 'win-1', 'leak-me-not']) expect(text, leak).not.toContain(leak);
    });

    it('the times are the ones in force: an early pause or close is what the page shows', () => {
        const out = publicWindow(facts({ paused_at: '2026-11-10T01:00:00.000Z', closed_at: '2026-11-10T01:15:00.000Z' }), at(PAUSE));
        expect(out?.pauseAt).toBe('2026-11-10T01:00:00.000Z');
        expect(out?.closeAt).toBe('2026-11-10T01:15:00.000Z');
        expect(out?.phase).toBe('closed');
    });

    it('a moved estimate keeps the first one beside it (the page says Running long), and an old row falls back', () => {
        expect(publicWindow(facts({ expected_end: '2026-11-10T05:00:00.000Z', first_expected_end: END }), at(CLOSE))?.firstExpectedEnd).toBe(END);
        const { first_expected_end: _dropped, ...rest } = WINDOW;
        expect(publicWindow({ maintenance_window: rest }, at(CLOSE))?.firstExpectedEnd).toBe(END);
    });

    it('the latest update, in the public shape', () => {
        const out = publicWindow(facts({ update: { words: 'Copy finished.', at: '2026-11-10T02:30:00.000Z', next_at: '2026-11-10T03:00:00.000Z', by: 'operator-uid' } as never }), at(CLOSE));
        expect(out?.update).toEqual({ words: 'Copy finished.', at: '2026-11-10T02:30:00.000Z', nextAt: '2026-11-10T03:00:00.000Z' });
    });

    it('no window, nothing to say (a bare close has only the operator\'s message)', () => {
        expect(publicWindow({ maintenance_mode: true }, at(CLOSE))).toBeNull();
    });

    it('readStoredWindow rebuilds key by key', () => {
        expect(Object.keys(readStoredWindow({ ...WINDOW, extra: 1 }) ?? {})).not.toContain('extra');
    });
});

describe('the references and the stamp', () => {
    it('MNT from the close, INC from the failure, both in UTC', () => {
        expect(maintenanceReference('2026-11-10T23:30:00-04:00')).toBe('MNT-20261111');
        expect(maintenanceReference(CLOSE)).toBe('MNT-20261110');
        expect(outageReference('2026-01-05T03:07:00.000Z')).toBe('INC-20260105-0307');
        expect(outageReference(at('2026-01-05T03:07:59.000Z'))).toBe('INC-20260105-0307');
    });

    it('the stamp is rev and phase, so either moving moves it; none has no stamp', () => {
        expect(maintenanceStamp({}, at(CLOSE))).toBeNull();
        expect(maintenanceStamp(facts(), at(PAUSE) - 1)).toBe('3:announced');
        expect(maintenanceStamp(facts(), at(PAUSE))).toBe('3:paused');
        expect(maintenanceStamp(facts(), at(CLOSE))).toBe('3:closed');
        expect(maintenanceStamp(facts({ rev: 4 }), at(CLOSE))).toBe('4:closed');
        expect(maintenanceStamp({ maintenance_mode: true }, at(CLOSE))).toBe('0:closed');
    });
});

describe('the refusals, in words', () => {
    it('paused: the plan\'s sentence with the close\'s time, and the window to swap the strip from', () => {
        const out = pausedRefusal(facts(), at(PAUSE));
        expect(out).toMatchObject({ success: false, code: 'PLATFORM_PAUSED', message: 'Saving is paused for maintenance until 02:00 UTC. Nothing was saved.' });
        expect(out.window?.reference).toBe('MNT-20261110');
    });

    it('closed in a window: when it is expected back', () => {
        const out = closedRefusal(facts(), at(CLOSE));
        expect(out).toMatchObject({ success: false, code: 'PLATFORM_CLOSED', message: 'MyRSI is closed for maintenance until about 04:00 UTC. Nothing was saved.' });
        expect(out.window?.phase).toBe('closed');
    });

    it('closed past the expected end: no time it cannot keep', () => {
        expect(closedRefusal(facts(), at(END)).message).toBe('MyRSI is closed for maintenance. Past the expected end. Still working. Nothing was saved.');
    });

    it('a bare close: the operator\'s words or the plain sentence, no clock and no window', () => {
        const words = closedRefusal({ maintenance_mode: true, maintenance_message: '  Moving the database.  ' }, at(CLOSE));
        expect(words.message).toBe('Moving the database.');
        expect(words.window).toBeNull();
        expect(closedRefusal({ maintenance_mode: true, maintenance_message: '   ' }, at(CLOSE)).message).toBe('MyRSI is closed for maintenance. Please try again later.');
    });

    it('a time more than a day away carries its date', () => {
        expect(utcClock(END, at(END) - 86_400_000)).toBe('04:00 UTC');
        expect(utcClock(END, at(END) - 86_400_001)).toBe('Nov 10, 04:00 UTC');
    });
});

describe('cleanWindowDraft: each refusal in words', () => {
    const NOW = at('2026-11-09T12:00:00.000Z');
    const DRAFT = { pause_at: '2026-11-09T18:00:00.000Z', close_at: '2026-11-10T02:00:00.000Z', expected_end: '2026-11-10T04:00:00.000Z', title: 'Moving the database', still_works: 'Nothing else changes.' };
    const errorsOf = (raw: unknown, now = NOW) => { const r = cleanWindowDraft(raw, now); return r.ok ? [] : r.errors.map((e) => [e.field, e.message]); };

    it('a good draft comes back cleaned, built from the allowlist', () => {
        const r = cleanWindowDraft({ ...DRAFT, title: '  Moving   the\tdatabase ', created_by: 'x', rev: 99, id: 'mine' }, NOW);
        expect(r).toEqual({ ok: true, draft: { scope: 'platform_wide', pause_at: '2026-11-09T18:00:00.000Z', close_at: '2026-11-10T02:00:00.000Z', expected_end: '2026-11-10T04:00:00.000Z', title: 'Moving the database', still_works: 'Nothing else changes.' } });
    });

    it('scope: blank is platform-wide (the safe default for a database move); tenants only when asked; nonsense refused', () => {
        const scopeOf = (scope: unknown) => { const r = cleanWindowDraft({ ...DRAFT, scope }, NOW); return r.ok ? r.draft.scope : null; };
        expect(scopeOf(undefined)).toBe('platform_wide');
        expect(scopeOf('')).toBe('platform_wide');
        expect(scopeOf('tenants_only')).toBe('tenants_only');
        expect(errorsOf({ ...DRAFT, scope: 'everyone' })).toEqual([['scope', WINDOW_DRAFT_WORDS.scope]]);
    });

    it('the close has to be in the future, and at now is not', () => {
        expect(errorsOf({ ...DRAFT, pause_at: null, close_at: undefined })).toEqual([['close_at', WINDOW_DRAFT_WORDS.closeMissing]]);
        expect(errorsOf({ ...DRAFT, pause_at: null, close_at: 'soon' })).toEqual([['close_at', WINDOW_DRAFT_WORDS.badDate]]);
        expect(errorsOf({ ...DRAFT, pause_at: null, close_at: new Date(NOW).toISOString() })).toEqual([['close_at', WINDOW_DRAFT_WORDS.closePast]]);
        expect(cleanWindowDraft({ ...DRAFT, pause_at: null, close_at: new Date(NOW + 1).toISOString() }, NOW).ok).toBe(true);
    });

    it('the expected end is after the close and within the week, exactly a week allowed', () => {
        const close = at(DRAFT.close_at);
        expect(errorsOf({ ...DRAFT, expected_end: null })).toEqual([['expected_end', WINDOW_DRAFT_WORDS.endMissing]]);
        expect(errorsOf({ ...DRAFT, expected_end: 'later' })).toEqual([['expected_end', WINDOW_DRAFT_WORDS.badDate]]);
        expect(errorsOf({ ...DRAFT, expected_end: DRAFT.close_at })).toEqual([['expected_end', WINDOW_DRAFT_WORDS.endOrder]]);
        expect(errorsOf({ ...DRAFT, expected_end: new Date(close + WINDOW_SPAN_MAX_MS + 1).toISOString() })).toEqual([['expected_end', WINDOW_DRAFT_WORDS.endLong]]);
        expect(cleanWindowDraft({ ...DRAFT, expected_end: new Date(close + WINDOW_SPAN_MAX_MS).toISOString() }, NOW).ok).toBe(true);
    });

    it('the pause is optional, between now and the close, at most a day ahead of it', () => {
        const close = at(DRAFT.close_at);
        const r = cleanWindowDraft({ ...DRAFT, pause_at: '' }, NOW);
        expect(r.ok && r.draft.pause_at).toBeNull();
        expect(errorsOf({ ...DRAFT, pause_at: 'soon' })).toEqual([['pause_at', WINDOW_DRAFT_WORDS.badDate]]);
        expect(errorsOf({ ...DRAFT, pause_at: new Date(NOW - 1).toISOString() })).toEqual([['pause_at', WINDOW_DRAFT_WORDS.pausePast]]);
        expect(errorsOf({ ...DRAFT, pause_at: DRAFT.close_at })).toEqual([['pause_at', WINDOW_DRAFT_WORDS.pauseOrder]]);
        expect(errorsOf({ ...DRAFT, close_at: new Date(close + PAUSE_LEAD_MAX_MS).toISOString(), expected_end: new Date(close + 2 * PAUSE_LEAD_MAX_MS).toISOString(), pause_at: new Date(close - 1).toISOString() })).toEqual([['pause_at', WINDOW_DRAFT_WORDS.pauseLead]]);
        expect(cleanWindowDraft({ ...DRAFT, pause_at: new Date(close - PAUSE_LEAD_MAX_MS + 1).toISOString() }, close - PAUSE_LEAD_MAX_MS).ok).toBe(true);
        expect(cleanWindowDraft({ ...DRAFT, pause_at: new Date(close - PAUSE_LEAD_MAX_MS).toISOString() }, close - PAUSE_LEAD_MAX_MS).ok).toBe(true);
    });

    it('every word is required: all the refusals at once, nothing stored', () => {
        expect(errorsOf({})).toEqual([
            ['close_at', WINDOW_DRAFT_WORDS.closeMissing],
            ['expected_end', WINDOW_DRAFT_WORDS.endMissing],
            ['title', WINDOW_DRAFT_WORDS.titleMissing],
            ['still_works', WINDOW_DRAFT_WORDS.stillWorksMissing],
        ]);
        expect(errorsOf(null)).toHaveLength(4);
    });
});

// lib/maintenanceWindow.ts takes no imports (the browser program holds it), so it cannot call the composer's parser. These
// run the same drafts through both, and the notice Schedule writes goes through parsePlatformNoticeDraft as well, so a word
// the window accepts must be one the notice accepts.
describe('the window\'s words are the composer\'s rules', () => {
    const NOW = at('2026-11-09T12:00:00.000Z');
    const notice = (title: unknown, still: unknown) => parsePlatformNoticeDraft({ kind: 'maintenance', component: 'platform', audience: 'all', title, still_works: still, starts_at: '2026-11-10T02:00:00.000Z', ends_at: '2026-11-10T04:00:00.000Z' }, NOW);
    const windowed = (title: unknown, still: unknown) => cleanWindowDraft({ close_at: '2026-11-10T02:00:00.000Z', expected_end: '2026-11-10T04:00:00.000Z', title, still_works: still }, NOW);

    it('the limits are the composer\'s', () => {
        expect(WINDOW_TITLE_MAX).toBe(NOTICE_TITLE_MAX);
        expect(WINDOW_STILL_WORKS_MAX).toBe(STILL_WORKS_MAX);
        expect(WINDOW_SPAN_MAX_MS).toBe(MAINTENANCE_WINDOW_MAX_MS);
    });

    const WITNESSES: Array<[string, unknown, unknown]> = [
        ['plain words', 'Moving the database', 'Nothing else changes.'],
        ['padded, collapsed', '  Moving\tthe   database ', '\nNothing else\n'],
        ['blank title', '   ', 'ok'],
        ['blank still-works', 'ok', ''],
        ['not a string', 7, 'ok'],
        ['a control character', 'Moving\u0007 the database', 'ok'],
        ['a lone surrogate', 'ok', 'Nothing\uD83D else'],
        ['the title at the limit, in code points', '\u{1F680}'.repeat(NOTICE_TITLE_MAX), 'ok'],
        ['the title one over', 'x'.repeat(NOTICE_TITLE_MAX + 1), 'ok'],
        ['still-works at the limit', 'ok', 'y'.repeat(STILL_WORKS_MAX)],
        ['still-works one over', 'ok', 'y'.repeat(STILL_WORKS_MAX + 1)],
    ];
    it.each(WITNESSES)('%s: the same verdict, the same words', (_label, title, still) => {
        const n = notice(title, still);
        const w = windowed(title, still);
        expect(w.ok).toBe(n.ok);
        if (!n.ok && !w.ok) {
            const pick = (errs: Array<{ field: string; message: string }>) => errs.filter((e) => e.field === 'title' || e.field === 'still_works').map((e) => [e.field, e.message]);
            expect(pick(w.errors)).toEqual(pick(n.errors));
        }
        if (n.ok && w.ok) {
            expect(w.draft.title).toBe(n.row.title);
            expect(w.draft.still_works).toBe(n.row.still_works);
        }
    });
});

describe('the module the browser may import', () => {
    it('takes no imports at all (tests/clientProgramBoundary.test.ts holds the rest of the browser program)', () => {
        const source = readFileSync('lib/maintenanceWindow.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        expect(source).not.toMatch(/^\s*(import|export)\b[^\n]*\bfrom\s+['"]/m);
        expect(source).not.toMatch(/\brequire\(|\bimport\(/);
    });

    it('withinMs answers as the work does, and refuses after the bound', async () => {
        await expect(withinMs(Promise.resolve(7), 1000)).resolves.toBe(7);
        await expect(withinMs(Promise.reject(new Error('down')), 1000)).rejects.toThrow('down');
        await expect(withinMs(new Promise(() => undefined), 5)).rejects.toThrow(/no answer within 5 ms/);
    });
});
