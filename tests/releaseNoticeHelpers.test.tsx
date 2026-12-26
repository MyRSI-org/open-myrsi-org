import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { MODULES } from '../lib/modules';
import {
    BRIEFING_FOLD_TAG, RELEASE_NOTICE_BODY_MAX, RELEASE_NOTICE_TAGS, releaseBodyPlain, releaseBodyRuns, releaseNoticeDraftProblems, releaseTagFace,
    releaseTagIcon, releaseTagLabel, tagForModuleKey,
} from '../lib/releaseNotices';
import { linkTargetView } from '../lib/addressable';
import {
    BRIEFING_FOLD_LINK, BRIEFING_FOLD_TITLE, briefingLead, briefingMoreLine, briefingRows, briefingViewerAllowed, numberWord, openActionSubjects,
} from '../lib/releaseBriefing';
import type { ReleaseNotice } from '../types';

// =============================================================================
// Day one's pure helpers.
//   - every registered release-notice tag has a face (a word and a glyph), module tags in the
//     module's own words; an unregistered tag has none;
//   - linkTargetView names the view the bell's one opener (useOpenNotificationLink) really opens —
//     proved by driving the REAL hook and watching which navigation it calls, link by link;
//   - briefingRows: five drawn, the rows past the fifth gathered into one, "also in your notices" only with BOTH halves.
//   - the words and the viewer rule (never a Client, by the Client ROLE ID, and never when that
//     id cannot be placed).
// =============================================================================

const SELF = 7;
const h = vi.hoisted(() => ({
    setActiveView: vi.fn(),
    viewRequestDetails: vi.fn(),
    viewMemberProfile: vi.fn(),
    openMe: vi.fn(),
    addToast: vi.fn(),
    openEam: vi.fn(async () => 'card'),
    getServiceRequest: vi.fn(async (id: string) => ({ id })),
}));

vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        setActiveView: h.setActiveView, viewRequestDetails: h.viewRequestDetails,
        viewMemberProfile: h.viewMemberProfile, openMe: h.openMe,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/AuthContext', () => ({
    // Every gate open: this pins WHERE a link goes, not who may follow it (the gate is canOpenView's).
    useAuth: () => ({ currentUser: { id: 7, roleId: 2 }, hasPermission: () => true }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1, features: {} } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => h.openEam }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: h.getServiceRequest } }));

const { useOpenNotificationLink } = await import('../hooks/useOpenNotificationLink');

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockClear();
});

describe('the tag faces', () => {
    it('every registered tag has a word and a glyph', () => {
        const tags = Object.keys(RELEASE_NOTICE_TAGS);
        expect(tags.length).toBeGreaterThan(15);
        for (const tag of tags) {
            const face = releaseTagFace(tag);
            expect(face, tag).toBeDefined();
            expect(face?.label.trim(), tag).not.toBe('');
            expect(face?.icon, tag).toMatch(/^fa-[a-z0-9-]+$/);
            expect(releaseTagLabel(tag)).toBe(face?.label);
            expect(releaseTagIcon(tag)).toBe(face?.icon);
        }
    });

    it('the day-one tags are registered, reach `always`, and wear their words', () => {
        for (const tag of ['eam', 'notices', 'modules', 'dispatch']) expect(RELEASE_NOTICE_TAGS[tag], tag).toEqual({ kind: 'always' });
        expect([releaseTagLabel('notices'), releaseTagIcon('notices')]).toEqual(['Notices', 'fa-bell']);
        expect([releaseTagLabel('dispatch'), releaseTagIcon('dispatch')]).toEqual(['Dispatch', 'fa-tower-broadcast']);
        expect([releaseTagLabel('personnel'), releaseTagLabel('duty')]).toEqual(['Record', 'Duty']);
    });

    it('a module tag wears the module\'s own name and icon (lib/modules.ts)', () => {
        for (const m of MODULES) {
            expect(releaseTagLabel(tagForModuleKey(m.key))).toBe(m.name);
            expect(releaseTagIcon(tagForModuleKey(m.key))).toBe(m.icon);
        }
        expect(releaseTagLabel('hr')).toBe('People Ops');
        expect(releaseTagLabel('external_tools')).toBe('External Tools');
    });

    it('an unregistered tag has no face (the reader drops such rows); the fallbacks never throw', () => {
        expect(releaseTagFace('intelligence')).toBeUndefined();
        expect(releaseTagFace('toString')).toBeUndefined();
        expect(releaseTagLabel('some_tag')).toBe('some tag');
        expect(releaseTagIcon('some_tag')).toBe('fa-rocket');
    });
});

describe('the body\'s stronger ink', () => {
    it('a paired phrase is its own run, in place; the plain words drop the markers', () => {
        const body = 'Going on duty now starts a shift. **If you were on duty, you stayed on.** Top it up any time.';
        // `at` is where each run starts in the stored body (markers counted): unique, so a stable render key.
        expect(releaseBodyRuns(body)).toEqual([
            { text: 'Going on duty now starts a shift. ', strong: false, at: 0 },
            { text: 'If you were on duty, you stayed on.', strong: true, at: 36 },
            { text: ' Top it up any time.', strong: false, at: 73 },
        ]);
        for (const run of releaseBodyRuns(body)) {
            expect(body.slice(run.at, run.at + run.text.length)).toBe(run.text);
        }
        expect(releaseBodyPlain(body)).toBe('Going on duty now starts a shift. If you were on duty, you stayed on. Top it up any time.');
        expect(releaseBodyRuns('**All of it.**')).toEqual([{ text: 'All of it.', strong: true, at: 2 }]);
    });

    it.each([
        ['no markers', 'Nothing to do.'],
        ['one unpaired marker', 'Rated ** by nobody.'],
        ['three markers', '**One** and ** two.'],
        ['an empty pair only', '****'],
    ])('%s: drawn exactly as written (never hidden, never guessed at)', (_label, body) => {
        expect(releaseBodyRuns(body)).toEqual([{ text: body, strong: false, at: 0 }]);
        expect(releaseBodyPlain(body)).toBe(body);
    });
});

describe('linkTargetView agrees with the bell\'s opener', () => {
    /** Drive the real opener and say which view it opened (null: no view — a refusal, or the EAM resolver). */
    async function opened(link: string): Promise<string | null> {
        const { result } = renderHook(() => useOpenNotificationLink());
        await act(async () => {
            result.current(link);
            await Promise.resolve();
            await Promise.resolve();
        });
        const views: string[] = [
            ...h.setActiveView.mock.calls.map((c) => String(c[0])),
            ...h.openMe.mock.calls.map(() => 'me'),
            ...h.viewMemberProfile.mock.calls.map(() => 'member-record'),
            ...h.viewRequestDetails.mock.calls.map(() => 'request-detail'),
        ];
        for (const fn of [h.setActiveView, h.openMe, h.viewMemberProfile, h.viewRequestDetails]) fn.mockClear();
        expect(views.length, `${link}: at most one navigation`).toBeLessThanOrEqual(1);
        return views[0] ?? null;
    }

    it.each([
        ['a view key', 'dispatch', 'dispatch'],
        ['the admin console', 'admin', 'admin'],
        ['the comms console', 'radio-control', 'radio-control'],
        ['your own record by its bare key', 'member-record', 'me'],
        ['`me`', 'me', 'me'],
        ['`me` on its profile tab (the records notice)', '?view=me&tab=profile', 'me'],
        ['an address with only a view', '?view=dispatch', 'dispatch'],
        ['a bare member-record address', '?view=member-record', 'me'],
        ['your own member address', `?view=member-record&member=${SELF}`, 'me'],
        ['another member\'s address', '?view=member-record&member=42', 'member-record'],
        ['a request address', '?view=request-detail&request=SR-ABC123', 'request-detail'],
        ['a member id the shape check drops: the bare view is left, your own record', '?view=member-record&member=007x', 'me'],
    ])('%s: %s → %s', async (_label, link, view) => {
        expect(linkTargetView(link, SELF)).toBe(view);
        expect(await opened(link)).toBe(view);
    });

    it('an emergency message has no one view: null here, and the opener hands it to the EAM resolver', async () => {
        const link = '?eam=0f6f2b3e-1d2c-4b5a-9e8f-7a6b5c4d3e2f';
        expect(linkTargetView(link, SELF)).toBeNull();
        expect(await opened(link)).toBeNull();
        expect(h.openEam).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['not a link at all', 'not a link!!'],
        ['an address with nothing in it', '?view='],
        ['a record the shape check refuses, and no view', '?member=007x'],
    ])('%s: null, and the opener opens nothing', async (_label, link) => {
        expect(linkTargetView(link, SELF)).toBeNull();
        expect(await opened(link)).toBeNull();
    });

    it('nothing at all: null', () => {
        expect(linkTargetView(null, SELF)).toBeNull();
        expect(linkTargetView(undefined, SELF)).toBeNull();
        // Without a self id, a member address is someone else's record.
        expect(linkTargetView(`?view=member-record&member=${SELF}`, null)).toBe('member-record');
    });
});

const notice = (over: Partial<ReleaseNotice> = {}): ReleaseNotice => ({
    id: 'n', module: 'duty', title: 'T', body: 'B', link: null, linkLabel: null, owed: false, subject: null,
    writtenAt: '2026-10-01T00:00:00Z', ...over,
});

describe('briefingRows', () => {
    it('five drawn, in the server\'s order; past five, four and ONE row that names the rest (nothing falls off the card)', () => {
        const all = Array.from({ length: 8 }, (_, i) => notice({ id: `n-${i}`, title: `Change ${i}` }));
        const out = briefingRows(all, new Set());
        expect(out.shown.map((r) => r.notice.id)).toEqual(['n-0', 'n-1', 'n-2', 'n-3', 'fold:n-4']);
        expect(out.shown[4].notice).toMatchObject({
            title: BRIEFING_FOLD_TITLE, body: 'Change 4. Change 5. Change 6. Change 7.', module: 'duty', link: BRIEFING_FOLD_LINK, owed: false, subject: null,
        });
        expect(out.shown[4].alsoInNotices).toBe(false);
        expect(out.more).toBe(0);
        expect(out.all).toHaveLength(8);
        // Exactly five: no fold. The changelog's list (no cap) draws every row whole.
        expect(briefingRows(all.slice(0, 5), new Set()).shown.map((r) => r.notice.id)).toEqual(['n-0', 'n-1', 'n-2', 'n-3', 'n-4']);
        expect(briefingRows(all, new Set(), Number.POSITIVE_INFINITY).shown.map((r) => r.notice.id)).toEqual(all.map((n) => n.id));
    });

    it('the fold wears the tag its rows share, else the release\'s own, which no writer may store', () => {
        const mixed = [
            ...Array.from({ length: 4 }, (_, i) => notice({ id: `a-${i}` })),
            notice({ id: 'r', module: 'roles', title: 'Roles' }),
            notice({ id: 'f', module: 'fleet', title: 'Fleet' }),
        ];
        const fold = briefingRows(mixed, new Set()).shown[4].notice;
        expect(fold.module).toBe(BRIEFING_FOLD_TAG);
        expect([releaseTagLabel(BRIEFING_FOLD_TAG), releaseTagIcon(BRIEFING_FOLD_TAG)]).toEqual(['Release', 'fa-rocket']);
        expect(RELEASE_NOTICE_TAGS[BRIEFING_FOLD_TAG]).toBeUndefined();
        expect(releaseNoticeDraftProblems({ module: fold.module, key: 'k', audiencePermission: null, title: fold.title, body: fold.body })).toEqual([
            `tag "${BRIEFING_FOLD_TAG}" is not registered in RELEASE_NOTICE_TAGS`,
        ]);
        // Its words and link would pass the row contract under a stored tag.
        expect(releaseNoticeDraftProblems({
            module: 'duty', key: 'k', audiencePermission: null, title: fold.title, body: fold.body, link: fold.link, linkLabel: fold.linkLabel,
        })).toEqual([]);
    });

    it('a fold body past the row limit names the rest as a count', () => {
        const long = Array.from({ length: 14 }, (_, i) => notice({ id: `l-${i}`, title: `Change ${String(i).padStart(2, '0')} ${'with a good many words'.repeat(3)}` }));
        const { body } = briefingRows(long, new Set()).shown[4].notice;
        expect(body.length).toBeLessThanOrEqual(RELEASE_NOTICE_BODY_MAX);
        expect(body.startsWith('Change 04 ')).toBe(true);
        const named = (body.match(/Change \d\d/g) ?? []).length;
        expect(named).toBeGreaterThan(0);
        expect(named).toBeLessThan(10);
        expect(body.endsWith(`. ${briefingMoreLine(10 - named)}`)).toBe(true);
    });

    it('owed work never folds: owed rows keep their own place, and owed rows past the card are counted', () => {
        const owed = (i: number) => notice({ id: `o-${i}`, owed: true, subject: { source: 'fleet', sourceId: `x:${i}` } });
        // Owed first (the server's order), then news: the fold takes the news only.
        const out = briefingRows([owed(0), owed(1), notice({ id: 'a' }), notice({ id: 'b' }), notice({ id: 'c' }), notice({ id: 'd' })], new Set());
        expect(out.shown.map((r) => r.notice.id)).toEqual(['o-0', 'o-1', 'a', 'b', 'fold:c']);
        expect(out.more).toBe(0);
        // Five owed and two news: four owed, the news folded, the fifth owed counted ("And one more.").
        const many = briefingRows([0, 1, 2, 3, 4].map(owed).concat([notice({ id: 'y' }), notice({ id: 'z' })]), new Set());
        expect(many.shown.map((r) => r.notice.id)).toEqual(['o-0', 'o-1', 'o-2', 'o-3', 'fold:y']);
        expect(many.more).toBe(1);
        // One news row past four owed: nothing to gather into one, so five drawn and the rest counted.
        const one = briefingRows([0, 1, 2, 3, 4].map(owed).concat([notice({ id: 'y' })]), new Set());
        expect(one.shown.map((r) => r.notice.id)).toEqual(['o-0', 'o-1', 'o-2', 'o-3', 'o-4']);
        expect(one.more).toBe(1);
    });

    it('"also in your notices" needs BOTH halves: the row was written owed, and the viewer\'s own open action has its subject', () => {
        const owed = notice({ id: 'o', owed: true, subject: { source: 'fleet', sourceId: 'placements:1' } });
        const news = notice({ id: 'f', owed: false, subject: null });
        const subjects = openActionSubjects([
            { kind: 'action', resolvedAt: null, source: 'fleet', sourceId: 'placements:1' },
            { kind: 'action', resolvedAt: '2026-10-02T00:00:00Z', source: 'roles', sourceId: 'x' },
            { kind: 'fyi', resolvedAt: null, source: 'duty', sourceId: 'y' },
        ]);
        expect([...subjects]).toEqual(['fleet:placements:1']);
        expect(briefingRows([owed, news], subjects).all.map((r) => r.alsoInNotices)).toEqual([true, false]);
        // The viewer's action was resolved (or never theirs): the line is not drawn.
        expect(briefingRows([owed], new Set()).all[0].alsoInNotices).toBe(false);
        // A subject in the notices but a row not written owed: no line either.
        expect(briefingRows([notice({ subject: { source: 'fleet', sourceId: 'placements:1' } })], subjects).all[0].alsoInNotices).toBe(false);
    });

    it('draws only rows it can draw (the belt): nothing invented, nothing malformed', () => {
        const out = briefingRows([notice({ id: 'a' }), null, 'x', { id: 1 }, notice({ id: 'b' })], new Set());
        expect(out.all.map((r) => r.notice.id)).toEqual(['a', 'b']);
    });
});

describe('the words', () => {
    it('The headline counts the viewer\'s own rows in words up to the card\'s five, then no count, no name', () => {
        expect(briefingLead(1)).toBe("One thing changed that you'll notice.");
        expect(briefingLead(4)).toBe("Four things changed that you'll notice.");
        expect(briefingLead(5)).toBe("Five things changed that you'll notice.");
        // Past the card's five, no count: a large figure beside five rows is not credible.
        expect(briefingLead(6)).toBe("Here's what changed for you.");
        expect(briefingLead(10)).toBe("Here's what changed for you.");
        expect(briefingLead(12)).toBe("Here's what changed for you.");
    });

    it('The overflow', () => {
        expect(briefingMoreLine(2)).toBe('And two more.');
        expect(briefingMoreLine(1)).toBe('And one more.');
        expect(briefingMoreLine(11)).toBe('And 11 more.');
        expect(numberWord(0)).toBe('zero');
        expect(numberWord(2.5)).toBe('2.5');
    });
});

describe('briefingViewerAllowed', () => {
    it('never a Client, judged by the system Client ROLE ID', () => {
        expect(briefingViewerAllowed({ roleId: 1 }, 1)).toBe(false);
        expect(briefingViewerAllowed({ roleId: 2 }, 1)).toBe(true);
    });

    it('fails closed when the Client role cannot be placed, or the viewer has no role', () => {
        expect(briefingViewerAllowed({ roleId: 2 }, null)).toBe(false);
        expect(briefingViewerAllowed({ roleId: 2 }, undefined)).toBe(false);
        expect(briefingViewerAllowed({ roleId: null }, 1)).toBe(false);
        expect(briefingViewerAllowed({}, 1)).toBe(false);
        expect(briefingViewerAllowed(null, 1)).toBe(false);
    });

    it('a role NAME never decides: a member whose derived tier reads "Client" is still a member', () => {
        const viewer = { roleId: 9, role: 'Client' } as { roleId: number; role: string };
        expect(briefingViewerAllowed(viewer, 1)).toBe(true);
    });
});
