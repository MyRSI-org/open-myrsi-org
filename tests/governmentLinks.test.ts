// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { governmentLink, electionLink, billLink, motionLink, orderLink, officeLink, caseLink, judgmentLink, GOVERNMENT_VIEW_LINK, type GovernmentLinkKind } from '../lib/governmentLinks';
import { parseGovernmentAddress, writeGovernmentAddress, GOVERNMENT_RECORD_KINDS, GOVERNMENT_RECORD_PAGES, type GovernmentPage } from '../lib/addressable';
import { isNotificationLink } from '../lib/notificationSpine';

// =============================================================================
// A Government notice deep-links to its record, through ONE server-safe builder
// =============================================================================
// Every kind and every page a record may sit on round-trips: the parser reads back the kind, the id and the page, and the
// bytes equal the client's own writer.

const ORDER = '0f3c2a9e-1b2c-4d5e-8f90-1234567890ab';
const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const ids: Record<GovernmentLinkKind, number | string> = { election: 12, bill: 7, motion: 3, order: ORDER, office: 41, case: CASE, judgment: CASE };

// A court case and a judgment link to their own pages by uuid.
describe('a case and a judgment link to their own pages', () => {
    it('writes ?view=government&page=cases&case=<uuid> and the judgment likewise; a non-uuid id is the bare view key', () => {
        expect(caseLink(CASE.toUpperCase())).toBe(`?view=government&page=cases&case=${CASE}`);
        expect(judgmentLink(CASE)).toBe(`?view=government&page=judgments&judgment=${CASE}`);
        expect(isNotificationLink(caseLink(CASE))).toBe(true);
        expect(caseLink('12')).toBe(GOVERNMENT_VIEW_LINK);
        expect(governmentLink('case', 12)).toBe(GOVERNMENT_VIEW_LINK);
    });
});

describe('every Government link is the address the client writes, and reads back as itself', () => {
    for (const kind of GOVERNMENT_RECORD_KINDS) {
        for (const page of GOVERNMENT_RECORD_PAGES[kind]) {
            it(`${kind} on ${page}`, () => {
                const link = governmentLink(kind, ids[kind], page);
                expect(isNotificationLink(link)).toBe(true);
                const parsed = parseGovernmentAddress(new URLSearchParams(link.slice(1)));
                expect(parsed.govRecord).toEqual({ kind, id: String(ids[kind]) });
                expect(parsed.govPage).toBe(page);
                expect(parsed.govLegacy).toBeUndefined();
                // Byte for byte what the client's own writer puts in the address bar.
                const params = new URLSearchParams();
                params.set('view', 'government');
                writeGovernmentAddress(params, page as GovernmentPage, { kind, id: String(ids[kind]) });
                expect(link).toBe(`?${params.toString()}`);
            });
        }
    }

    it('the named builders open each record on its own page', () => {
        expect(electionLink(12)).toBe('?view=government&page=elections&election=12');
        expect(billLink(7)).toBe('?view=government&page=bills&bill=7');
        expect(billLink(7, 'statute')).toBe('?view=government&page=statute&bill=7');
        expect(motionLink(3)).toBe('?view=government&page=motions&motion=3');
        expect(orderLink(ORDER.toUpperCase())).toBe(`?view=government&page=orders&order=${ORDER}`);
        expect(officeLink(41)).toBe('?view=government&page=overview&office=41');
    });

    it('a page a record may not sit on is its own page', () => {
        expect(governmentLink('election', 12, 'bills')).toBe(electionLink(12));
        expect(governmentLink('order', ORDER, 'statute')).toBe(orderLink(ORDER));
    });

    it('an id that is not a record id falls back to the bare view key (the Overview), never a malformed address', () => {
        for (const bad of [0, -1, 1.5, Number.NaN, '12a', '', 'x'.repeat(70)]) {
            expect(governmentLink('election', bad as number)).toBe(GOVERNMENT_VIEW_LINK);
        }
        expect(governmentLink('order', '12')).toBe(GOVERNMENT_VIEW_LINK);
        expect(isNotificationLink(GOVERNMENT_VIEW_LINK)).toBe(true);
    });

    it('an old stored `government` link still opens the Overview', () => {
        const parsed = parseGovernmentAddress(new URLSearchParams('view=government'));
        expect(parsed.govRecord).toBeUndefined();
        expect(parsed.govPage ?? 'overview').toBe('overview');
    });
});
