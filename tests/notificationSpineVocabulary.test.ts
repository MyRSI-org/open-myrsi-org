import { describe, it, expect } from 'vitest';
import {
    NOTIFICATION_KINDS, NOTIFICATION_CATEGORIES, NOTIFICATION_VOICES, NOTIFICATION_CATEGORY_LABELS,
    isNotificationKind, isNotificationCategory, isNotificationVoice,
    NOTIFICATION_RETENTION_DAYS, NOTIFICATION_GROUP_WINDOW_MS, NOTIFICATION_POINTER_LINE,
    formatResolvedBy, parseResolvedBy, SYSTEM_RESOLUTION_WORDS,
    isNotificationLink, isNotificationSource, isNotificationSourceId,
    isOpenAction, groupHappened, type SpineRowLike,
} from '../lib/notificationSpine';

/**
 * The spine's vocabulary is the contract every writer and reader shares. These pin the RULES of
 * the pure module, which the server (`notify()`), the wrappers and the bell all import; a rule
 * that breaks here breaks in three places at once.
 */

const T0 = Date.UTC(2026, 8, 19, 20, 0); // 2026-09-19 20:00 UTC
const iso = (ms: number) => new Date(ms).toISOString();

const row = (over: Partial<SpineRowLike> & { id: number }): SpineRowLike => ({
    kind: 'fyi', category: 'about_me', source: 'finance', sourceId: 'x', resolvedAt: null, createdAt: iso(T0),
    ...over,
});

describe('vocabulary — two kinds and never a third, six categories, three voices', () => {
    it('has exactly the words', () => {
        expect([...NOTIFICATION_KINDS]).toEqual(['fyi', 'action']);
        expect([...NOTIFICATION_CATEGORIES]).toEqual(['emergency', 'work', 'about_me', 'ops_duty', 'org_business', 'trade']);
        expect([...NOTIFICATION_VOICES]).toEqual(['org', 'platform', 'build']);
        for (const c of NOTIFICATION_CATEGORIES) expect(NOTIFICATION_CATEGORY_LABELS[c]).toMatch(/\S/);
    });

    it('the guards accept only those words, never a look-alike', () => {
        expect(isNotificationKind('action')).toBe(true);
        expect(isNotificationKind('Action')).toBe(false);
        expect(isNotificationKind('urgent')).toBe(false);
        expect(isNotificationKind(undefined)).toBe(false);
        expect(isNotificationCategory('work')).toBe(true);
        expect(isNotificationCategory('finance')).toBe(false);
        expect(isNotificationVoice('org')).toBe(true);
        expect(isNotificationVoice(null)).toBe(false);
    });

    it('retention is 180 days and the grouping window is one hour', () => {
        expect(NOTIFICATION_RETENTION_DAYS).toBe(180);
        expect(NOTIFICATION_GROUP_WINDOW_MS).toBe(60 * 60 * 1000);
        expect(NOTIFICATION_POINTER_LINE).toMatch(/180 days/);
        expect(NOTIFICATION_POINTER_LINE).toMatch(/permanent/);
    });
});

describe('resolved_by — a member, or the system with a reason', () => {
    it('round-trips both shapes', () => {
        expect(formatResolvedBy({ by: 'user', userId: 42 })).toBe('user:42');
        expect(formatResolvedBy({ by: 'system', reason: 'withdrawn' })).toBe('system:withdrawn');
        expect(parseResolvedBy('user:42')).toEqual({ by: 'user', userId: 42 });
        expect(parseResolvedBy('system:withdrawn')).toEqual({ by: 'system', reason: 'withdrawn' });
    });

    it('refuses what it cannot name — never a guess', () => {
        expect(() => formatResolvedBy({ by: 'user', userId: 0 })).toThrow();
        expect(() => formatResolvedBy({ by: 'user', userId: 1.5 })).toThrow();
        expect(() => formatResolvedBy({ by: 'system', reason: 'Was Withdrawn' })).toThrow();
        expect(() => formatResolvedBy({ by: 'system', reason: '' })).toThrow();
        expect(parseResolvedBy('user:0')).toBeNull();
        expect(parseResolvedBy('user:abc')).toBeNull();
        expect(parseResolvedBy('system:')).toBeNull();
        expect(parseResolvedBy('Vessa')).toBeNull();
        expect(parseResolvedBy(null)).toBeNull();
        expect(parseResolvedBy(undefined)).toBeNull();
    });

    it('prints a system reason as a sentence tail', () => {
        expect(SYSTEM_RESOLUTION_WORDS.withdrawn).toBe('was withdrawn');
        expect(SYSTEM_RESOLUTION_WORDS.cancelled).toBe('was cancelled');
    });
});

describe('link — a view key or a 1c address, never a path, an origin or a script', () => {
    it('accepts the two shapes', () => {
        expect(isNotificationLink('finances')).toBe(true);
        expect(isNotificationLink('request-detail')).toBe(true);
        expect(isNotificationLink('?view=request-detail&request=8b1e2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')).toBe(true);
        expect(isNotificationLink('?view=academy')).toBe(true);
    });

    it('refuses everything else', () => {
        expect(isNotificationLink('/finances')).toBe(false);
        expect(isNotificationLink('https://evil.example/x')).toBe(false);
        expect(isNotificationLink('//evil.example')).toBe(false);
        expect(isNotificationLink('javascript:alert(1)')).toBe(false);
        expect(isNotificationLink('?view=<script>')).toBe(false);
        expect(isNotificationLink('?request=../../etc')).toBe(false);
        expect(isNotificationLink('Finances')).toBe(false);
        expect(isNotificationLink('')).toBe(false);
        expect(isNotificationLink(null)).toBe(false);
        expect(isNotificationLink(42)).toBe(false);
        expect(isNotificationLink('a'.repeat(60))).toBe(false);
    });
});

describe('subject — a module noun and a text id', () => {
    it('source is a lower-case module word; source_id is bounded text', () => {
        expect(isNotificationSource('finance')).toBe(true);
        expect(isNotificationSource('academy_request')).toBe(true);
        expect(isNotificationSource('Finance')).toBe(false);
        expect(isNotificationSource('fin ance')).toBe(false);
        expect(isNotificationSource('')).toBe(false);
        expect(isNotificationSourceId('42')).toBe(true);
        expect(isNotificationSourceId('8b1e2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')).toBe(true);
        expect(isNotificationSourceId('2026-09-19T20:00:00.000Z')).toBe(true);
        expect(isNotificationSourceId('')).toBe(false);
        expect(isNotificationSourceId('a b')).toBe(false);
        expect(isNotificationSourceId('x'.repeat(129))).toBe(false);
    });
});

describe('isOpenAction — only an unresolved action ages, counts, and refuses deletion', () => {
    it('is true for exactly kind=action with no resolved_at', () => {
        expect(isOpenAction({ kind: 'action', resolvedAt: null })).toBe(true);
        expect(isOpenAction({ kind: 'action', resolvedAt: iso(T0) })).toBe(false);
        expect(isOpenAction({ kind: 'fyi', resolvedAt: null })).toBe(false);
    });
});

describe('groupHappened — read-time folding', () => {
    it('folds same source + same category within an hour into one group, newest first, counted', () => {
        const rows = [
            row({ id: 1, source: 'intel', category: 'org_business', createdAt: iso(T0 - 50 * 60_000) }),
            row({ id: 2, source: 'intel', category: 'org_business', createdAt: iso(T0) }),
            row({ id: 3, source: 'intel', category: 'org_business', createdAt: iso(T0 - 10 * 60_000) }),
        ];
        const groups = groupHappened(rows);
        expect(groups).toHaveLength(1);
        expect(groups[0].head.id).toBe(2);
        expect(groups[0].count).toBe(3);
        expect(groups[0].rows.map((r) => r.id)).toEqual([2, 3, 1]);
    });

    it('does not fold across the hour, across sources, or across categories', () => {
        const rows = [
            row({ id: 1, source: 'intel', category: 'org_business', createdAt: iso(T0) }),
            row({ id: 2, source: 'intel', category: 'org_business', createdAt: iso(T0 - 61 * 60_000) }),
            row({ id: 3, source: 'wiki', category: 'org_business', createdAt: iso(T0 - 5 * 60_000) }),
            row({ id: 4, source: 'intel', category: 'about_me', createdAt: iso(T0 - 5 * 60_000) }),
        ];
        const groups = groupHappened(rows);
        expect(groups.map((g) => [g.head.id, g.count])).toEqual([[1, 1], [3, 1], [4, 1], [2, 1]]);
    });

    it('never groups an action — open or resolved — nor a row with no source', () => {
        const rows = [
            row({ id: 1, kind: 'action', source: 'finance', category: 'work', createdAt: iso(T0) }),
            row({ id: 2, kind: 'action', source: 'finance', category: 'work', createdAt: iso(T0 - 60_000) }),
            row({ id: 3, kind: 'action', source: 'finance', category: 'work', resolvedAt: iso(T0), createdAt: iso(T0 - 120_000) }),
            row({ id: 4, source: null, sourceId: null, category: 'about_me', createdAt: iso(T0 - 1000) }),
            row({ id: 5, source: null, sourceId: null, category: 'about_me', createdAt: iso(T0 - 2000) }),
        ];
        const groups = groupHappened(rows);
        expect(groups).toHaveLength(5);
        expect(groups.every((g) => g.count === 1)).toBe(true);
    });

    it('an unparseable createdAt sorts last and joins nothing', () => {
        const rows = [
            row({ id: 1, source: 'intel', category: 'org_business', createdAt: 'not a date' }),
            row({ id: 2, source: 'intel', category: 'org_business', createdAt: iso(T0) }),
        ];
        const groups = groupHappened(rows);
        expect(groups.map((g) => g.head.id)).toEqual([2, 1]);
        expect(groups[0].count).toBe(1);
    });

    it('does not mutate its input', () => {
        const rows = [row({ id: 1, createdAt: iso(T0 - 1) }), row({ id: 2, createdAt: iso(T0) })];
        const snapshot = rows.map((r) => r.id);
        groupHappened(rows);
        expect(rows.map((r) => r.id)).toEqual(snapshot);
    });
});
