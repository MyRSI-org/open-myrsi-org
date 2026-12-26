import { describe, it, expect } from 'vitest';
import { weekRowOpens } from '../components/views/week/weekModel';
import { recordLinkOpens, type PeopleFacts } from '../components/views/search/recordOpens';
import { coverLink } from '../lib/db/dutyWatches';
import { ERA_WEEK_LINK } from '../lib/db/week/kinds/era';
import { SHIFT_WEEK_LINK } from '../lib/db/week/kinds/shift';
import { electionLink, officeLink } from '../lib/governmentLinks';
import { isNotificationLink } from '../lib/notificationSpine';
import type { ViewGateContext } from '../lib/navManifest';
import type { WeekKind } from '../lib/week/kinds';

// =============================================================================
// The week: a row is one link only where it opens for this viewer, by Search's own rule (recordLinkOpens, imported): a view
// shut to them is text, never a link to a refusal (the era row for a Member), and a person's record only their own or one on
// the directory. The links are the kinds' own (their adapters and the modules' link builders), so a kind that changes its
// link is judged here as it is sent.
// =============================================================================

const OP = '0b0b0b0b-0000-4000-8000-000000000001';
const EV = '0e0e0e0e-0000-4000-8000-000000000004';
const WATCH_START = '2026-11-28T10:00:00.000Z';

/** Each read kind's link as its adapter builds it, and the onboarding row's. */
const LINKS: ReadonlyArray<[WeekKind, string]> = [
    ['operation', `?view=operation-detail&operation=${OP}`],
    ['event', `?view=event-detail&event=${EV}`],
    ['watch', coverLink(WATCH_START)],
    ['shift', SHIFT_WEEK_LINK],
    ['government', electionLink(3)],
    ['government', officeLink(4)],
    ['era', ERA_WEEK_LINK],
    ['onboarding', '?view=member-record&member=7'],
];

const viewer = (perms: string[], features: ViewGateContext['features'] = {}): ViewGateContext => ({
    hasPermission: (p) => perms.includes(p), isClient: false, features, governmentsEnabled: true,
});
const ON = { operations: { enabled: true }, quartermaster: { enabled: true }, logistics: { enabled: true } } as ViewGateContext['features'];
const VIEWERS: Record<string, ViewGateContext> = {
    member: viewer(['operations:view', 'user:toggle_duty', 'gov:view'], ON),
    noRoster: viewer(['operations:view'], ON),
    eraKeeper: viewer(['operations:view', 'user:view:roster', 'gov:view', 'admin:data:era'], ON),
    opsOff: viewer(['operations:view', 'user:toggle_duty', 'gov:view'], { operations: { enabled: false } } as ViewGateContext['features']),
};
const people = (selfId: number, directory: number[]): PeopleFacts => ({ selfId, onDirectory: (id) => directory.includes(id) });

describe('a week row is a link exactly where it opens', () => {
    it('every kind\'s link is one the spine opens', () => {
        for (const [kind, link] of LINKS) expect(isNotificationLink(link), kind).toBe(true);
    });
    it('per viewer, a row opens exactly when recordLinkOpens holds for it', () => {
        for (const [name, gate] of Object.entries(VIEWERS)) {
            for (const facts of [people(5, []), people(7, []), people(5, [7])]) {
                for (const [kind, link] of LINKS) {
                    expect(weekRowOpens({ link }, gate, facts), `${name} ${kind} ${link}`).toBe(recordLinkOpens(link, gate, facts));
                }
            }
        }
    });
    it('the era row is text for a member without admin:data:era and a link for one with it', () => {
        expect(weekRowOpens({ link: ERA_WEEK_LINK }, VIEWERS.member, people(5, []))).toBe(false);
        expect(weekRowOpens({ link: ERA_WEEK_LINK }, VIEWERS.eraKeeper, people(5, []))).toBe(true);
    });
    it('an operation or an event is text while Operations is off; the cover and the shift are text without the roster or duty', () => {
        expect(weekRowOpens({ link: LINKS[0][1] }, VIEWERS.member, people(5, []))).toBe(true);
        expect(weekRowOpens({ link: LINKS[0][1] }, VIEWERS.opsOff, people(5, []))).toBe(false);
        expect(weekRowOpens({ link: LINKS[1][1] }, VIEWERS.opsOff, people(5, []))).toBe(false);
        expect(weekRowOpens({ link: coverLink(WATCH_START) }, VIEWERS.member, people(5, []))).toBe(true);
        expect(weekRowOpens({ link: coverLink(WATCH_START) }, VIEWERS.noRoster, people(5, []))).toBe(false);
        expect(weekRowOpens({ link: SHIFT_WEEK_LINK }, VIEWERS.noRoster, people(5, []))).toBe(false);
    });
    it('the sponsored member\'s record opens only on the directory; the viewer\'s own always', () => {
        const link = '?view=member-record&member=7';
        expect(weekRowOpens({ link }, VIEWERS.eraKeeper, people(5, []))).toBe(false);
        expect(weekRowOpens({ link }, VIEWERS.eraKeeper, people(5, [7]))).toBe(true);
        expect(weekRowOpens({ link }, VIEWERS.member, people(7, []))).toBe(true);
    });
    it('a link outside the spine\'s shapes is never a link', () => {
        expect(weekRowOpens({ link: 'https://example.com/x' }, VIEWERS.eraKeeper, people(5, []))).toBe(false);
    });
});
