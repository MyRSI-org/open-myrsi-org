import { describe, it, expect } from 'vitest';
import { CLAIM_LEVELS, claimOf, hullAccess, maySetClaim, mayEditAsOwner, mayReportOrMove, REQUESTABLE_LEVELS } from '../lib/fleet/claim';
import { conditionOf, mirrorStatus, carryFromStatus, coverStateOn, coverDateOf, isArchivedRow  } from '../lib/fleet/condition';
import { sizeOf, fits, berthWarnings, berthNameOf  } from '../lib/fleet/sizes';
import { eventLabel  } from '../lib/fleet/history';
import { capabilityOf } from '../lib/fleet/capability';
import { assessHull, readinessWindow, STORAGE_NOTICE_HOURS } from '../lib/fleet/readiness';
import { resolveStatus } from '../lib/statusVocabulary';

describe('020 ↔ lib/fleet: the vocabularies are one list each', () => {

    it('every fleet status word a screen will draw is registered under a hue', () => {
        for (const w of ['Flyable', 'Needs work', 'In repair', 'Destroyed', 'Clear', 'Booked', 'Requested', 'Lent', 'In storage', 'Cover lapsed', 'Not recorded', 'Not assessed', 'Owner-gated', 'Declined', 'Lapsed', 'Archived']) {
            expect(resolveStatus(w).registered, w).toBe(true);
        }
    });
});

describe('the ladder', () => {
    const facts = (over: Partial<{ ownerId: number; claimLevel: typeof CLAIM_LEVELS[number]; orgOwned: boolean; archived: boolean }> = {}) =>
        ({ ownerId: 7, claimLevel: 'visible' as const, orgOwned: false, archived: false, ...over });
    const owner = { id: 7, permissions: [] };
    const staff = { id: 9, permissions: ['fleet:manage'] };

    it('an unknown stored rung reads as the most withheld, never a shared one', () => {
        expect(claimOf('shared')).toBe('private');
        expect(claimOf(null)).toBe('private');
    });

    it('what each viewer may see', () => {
        expect(hullAccess(facts({ claimLevel: 'private' }), staff, true)).toBe('none');
        expect(hullAccess(facts({ claimLevel: 'private' }), owner, false)).toBe('owner');
        expect(hullAccess(facts({ claimLevel: 'visible' }), staff, true)).toBe('listed');
        expect(hullAccess(facts({ claimLevel: 'pledged' }), staff, true)).toBe('listed');
        expect(hullAccess(facts({ claimLevel: 'loanable' }), staff, false)).toBe('notes');
        expect(hullAccess(facts({ claimLevel: 'loanable', orgOwned: true }), staff, true)).toBe('owner');
        expect(hullAccess(facts({ claimLevel: 'loanable', orgOwned: true }), { id: 7, permissions: [] }, false)).toBe('notes');
        expect(hullAccess(facts({ archived: true }), staff, true)).toBe('listed');
        expect(hullAccess(facts({ archived: true }), { id: 8, permissions: [] }, false)).toBe('none');
        expect(hullAccess(facts({ archived: true, claimLevel: 'private' }), staff, true)).toBe('none');
    });

    it('the claim is the owner\'s alone; staff report and move on shared hulls only; org-owned hulls are staff\'s', () => {
        expect(maySetClaim(facts(), owner)).toBe(true);
        expect(maySetClaim(facts(), staff)).toBe(false);
        expect(maySetClaim(facts({ orgOwned: true, ownerId: 9 }), staff)).toBe(false);
        expect(mayEditAsOwner(facts(), staff, true)).toBe(false);
        expect(mayEditAsOwner(facts({ orgOwned: true }), staff, true)).toBe(true);
        expect(mayReportOrMove(facts(), staff, true)).toBe(true);
        expect(mayReportOrMove(facts({ claimLevel: 'private' }), staff, true)).toBe(false);
        expect(REQUESTABLE_LEVELS).toEqual(['pledged', 'loanable']);
    });
});

describe('condition, the v15 mirror and cover', () => {
    it('the v15 status a hull\'s facts write (first match wins)', () => {
        expect(mirrorStatus({ archived: true, lentOut: true, condition: 'needs_work', inStorage: true })).toBe('Sold');
        expect(mirrorStatus({ archived: false, lentOut: true, condition: 'needs_work', inStorage: true })).toBe('Lent');
        expect(mirrorStatus({ archived: false, lentOut: false, condition: 'destroyed', inStorage: true })).toBe('Damaged');
        expect(mirrorStatus({ archived: false, lentOut: false, condition: 'flyable', inStorage: true })).toBe('Stored');
        expect(mirrorStatus({ archived: false, lentOut: false, condition: 'flyable', inStorage: false })).toBe('Active');
    });

    it('the carry from v15 and the read fallback agree', () => {
        for (const s of ['Active', 'Stored', 'Damaged', 'Lent']) {
            const c = carryFromStatus(s);
            expect(c?.condition).toBe(conditionOf({ condition: null, status: s }));
            expect(mirrorStatus({ archived: false, lentOut: !!c?.lentOut, condition: c!.condition, inStorage: !!c?.inStorage })).toBe(s);
        }
        expect(carryFromStatus('Sold')).toBeNull();
        expect(isArchivedRow({ archived_at: null, status: 'Sold' })).toBe(true);
    });

    it('cover runs through its date; LTI never lapses; none is "not recorded"; a date is a real calendar day', () => {
        expect(coverStateOn({ coverUntil: '2026-10-04', coverLti: false }, '2026-10-04')).toBe('covered');
        expect(coverStateOn({ coverUntil: '2026-10-03', coverLti: false }, '2026-10-04')).toBe('lapsed');
        expect(coverStateOn({ coverUntil: null, coverLti: true }, '2999-01-01')).toBe('lti');
        expect(coverStateOn({ coverUntil: null, coverLti: false }, '2026-10-04')).toBe('not_recorded');
        expect(coverDateOf('2026-02-30')).toBeNull();
        expect(coverDateOf('2954-10-14')).toBeNull();
        expect(coverDateOf('2026-10-14')).toBe('2026-10-14');
    });
});

describe('sizes and berths', () => {
    it('the ladder, the fit and the warnings (never a refusal)', () => {
        expect(sizeOf('Large')).toBe('large');
        expect(sizeOf('sub_capital')).toBe('capital');
        expect(sizeOf('enormous')).toBeNull();
        expect(fits('medium', 'small')).toBe('ok');
        expect(fits('medium', 'large')).toBe('over');
        expect(fits('medium', null)).toBe('unknown');
        expect(berthWarnings({ name: 'Pad', maxSize: 'small', capacity: 1 }, 2, 'large').map((w) => w.kind)).toEqual(['over_size', 'over_capacity']);
        expect(berthNameOf('  Hangar A ')).toBe('Hangar A');
        expect(berthNameOf('x'.repeat(61))).toBeNull();
        expect(berthNameOf('a\u0007b')).toBeNull();
    });

    it('history labels are snapshots cut to 80', () => {
        expect(eventLabel('  ')).toBeNull();
        expect(Array.from(eventLabel('x'.repeat(100)) ?? '').length).toBe(80);
    });

    it('capability groups', () => {
        expect(capabilityOf({ role: 'Medical', career: 'Support' })).toBe('medical');
        expect(capabilityOf({ role: 'Expedition', career: 'Exploration' })).toBe('search_recovery');
        expect(capabilityOf({ role: 'Frigate', career: 'Combat' })).toBe('escort');
        expect(capabilityOf({ role: 'Mining', career: 'Industrial' })).toBe('industrial');
        expect(capabilityOf({ role: null, career: null })).toBe('other');
    });
});

describe('readiness: tests 1–3, test 4 not assessed', () => {
    const now = Date.parse('2026-10-04T12:00:00Z');
    const w = { startMs: now + 3_600_000, endMs: now + 4 * 3_600_000 };
    const base = { claimLevel: 'visible' as const, orgOwned: false, condition: 'flyable' as const, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, held: [] };

    it('a private hull is not assessed; a shared, sound, free one is clear — and owner-gated unless org-owned', () => {
        expect(assessHull({ ...base, claimLevel: 'private' }, w, now)).toBeNull();
        expect(assessHull(base, w, now)).toMatchObject({ clear: true, crew: { state: 'not_assessed', reason: 'no_operation' }, coverNote: 'not_recorded', ownerGated: true });
        expect(assessHull({ ...base, orgOwned: true, claimLevel: 'loanable' }, w, now)?.ownerGated).toBe(false);
    });

    it('each failed test names itself; a booking only clashes when it overlaps; storage fails Free only for a near window', () => {
        expect(assessHull({ ...base, condition: 'needs_work' }, w, now)?.failures).toEqual(['needs_work']);
        expect(assessHull({ ...base, coverUntil: '2026-10-03' }, w, now)?.failures).toEqual(['cover_lapsed']);
        expect(assessHull({ ...base, held: [{ startsAt: new Date(w.startMs + 1000).toISOString(), endsAt: new Date(w.endMs + 1000).toISOString() }] }, w, now)?.failures).toEqual(['booked']);
        expect(assessHull({ ...base, held: [{ startsAt: new Date(w.endMs).toISOString(), endsAt: new Date(w.endMs + 1000).toISOString() }] }, w, now)?.clear).toBe(true);
        expect(assessHull({ ...base, inStorage: true }, w, now)?.failures).toEqual(['in_storage']);
        const far = { startMs: now + (STORAGE_NOTICE_HOURS + 1) * 3_600_000, endMs: now + (STORAGE_NOTICE_HOURS + 2) * 3_600_000 };
        expect(assessHull({ ...base, inStorage: true }, far, now)?.clear).toBe(true);
    });

    it('the window off the wire', () => {
        expect(readinessWindow(undefined, undefined, now)).toEqual({ startMs: now, endMs: now + 3 * 3_600_000 });
        expect(readinessWindow(undefined, '24', now)?.endMs).toBe(now + 24 * 3_600_000);
        expect(readinessWindow(undefined, '25', now)).toBeNull();
        expect(readinessWindow('not a time', undefined, now)).toBeNull();
        expect(readinessWindow(new Date(now + 90 * 86_400_000).toISOString(), undefined, now)).toBeNull();
    });
});
