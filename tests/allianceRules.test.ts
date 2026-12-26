import { describe, it, expect, expectTypeOf } from 'vitest';
import {
    ALLIANCE_CONFLICTS, ALLIANCE_READINGS, ALLIANCE_WORDS, COLD_PER_DAY, CONFLICT_OFFER, NUDGE_DAYS, QUIET_DAYS, READING_OF_LEGACY,
    REQUEST_DAYS, TERM_KINDS, WIRED_TERMS, coldRefusal, conflictOf, isQuiet, nudgeAllowed, offerableTerms, orgCodeOf,
    requestExpired, requestExpiresAt, reviewAtOf, rsiOrgIdOf, sharedRsiIdsOf,
    type AllianceReading, type AllianceStanding, type TermFeature,
} from '../lib/alliances';
import type {
    AllianceMemberLineRow, AlliancePartnerClientRow, AllianceReadingRow, AllianceShareLedgerRow, AllianceSharedCertificationRow,
    AllianceSharingRow, AllianceTermPageRow, AllianceTermRow, AllianceTermStockroomRow, DiplomaticConversationClaimRow,
    DiplomaticReadRow, FeedPullRow, OperationGuestCertificationRow, OrgAllianceRow,
} from '../lib/alliances/types';
import type { Tables } from '../lib/db/rows';
import { effectiveOfficeGrants, isNeverOfficeGrantable } from '../lib/officeGrants';

// =============================================================================
// The pure rules in lib/alliances.ts
// =============================================================================

const DAY = 86_400_000;
const T0 = new Date('2026-10-20T12:00:00.000Z');
const at = (days: number, ms = 0): Date => new Date(T0.getTime() + days * DAY + ms);

describe('readings and their review days', () => {
    it('180, none, 30 and 7 days from the moment the reading is set', () => {
        expect(reviewAtOf('working_well', T0)).toEqual(at(180));
        expect(reviewAtOf('no_opinion', T0)).toBeNull();
        expect(reviewAtOf('needs_attention', T0)).toEqual(at(30));
        expect(reviewAtOf('avoid', T0)).toEqual(at(7));
    });

    it('v15\'s five words land on the four readings, Excellent and Good both on Working well', () => {
        expect(READING_OF_LEGACY).toEqual({ Excellent: 'working_well', Good: 'working_well', Neutral: 'no_opinion', Poor: 'needs_attention', Hostile: 'avoid' });
    });
});

describe('the three conflicts', () => {
    const facts = (standing: AllianceStanding, reading: AllianceReading | null, openAdvisories = 0) => ({ standing, reading, openAdvisories });

    it('Allied and Avoid; Allied with an open advisory; Rival and Working well, each with its offer', () => {
        expect(conflictOf(facts('Alliance', 'avoid'))).toBe('allied_avoid');
        expect(conflictOf(facts('Alliance', 'working_well', 1))).toBe('allied_advisory');
        expect(conflictOf(facts('Alliance', null, 3))).toBe('allied_advisory');
        expect(conflictOf(facts('Rivalry', 'working_well'))).toBe('rival_working');
        expect(ALLIANCE_CONFLICTS.map((c) => CONFLICT_OFFER[c])).toEqual(['narrow_scope', 'open_dossier', 'clear_declaration']);
    });

    it('Allied and Avoid comes first when an avoided ally also has an open advisory', () => {
        expect(conflictOf(facts('Alliance', 'avoid', 2))).toBe('allied_avoid');
    });

    it('nothing else is a conflict', () => {
        for (const reading of [null, ...ALLIANCE_READINGS]) {
            expect(conflictOf(facts('Neutral', reading, 5)), `Neutral, ${reading}`).toBeNull();
            if (reading !== 'working_well') expect(conflictOf(facts('Rivalry', reading, 5)), `Rivalry, ${reading}`).toBeNull();
            if (reading !== 'avoid') expect(conflictOf(facts('Alliance', reading, 0)), `Alliance, ${reading}`).toBeNull();
        }
    });
});

describe('quiet at 90 days', () => {
    it('measured from the last message: 90 days to the millisecond', () => {
        expect(QUIET_DAYS).toBe(90);
        expect(isQuiet(T0, at(-400), at(90, -1))).toBe(false);
        expect(isQuiet(T0, at(-400), at(90))).toBe(true);
    });

    it('with no message ever, from when the relationship began (never estimated, never quiet on day one)', () => {
        expect(isQuiet(null, T0, at(1))).toBe(false);
        expect(isQuiet(null, T0, at(90, -1))).toBe(false);
        expect(isQuiet(null, T0, at(90))).toBe(true);
    });
});

describe('a request expires at 30 days', () => {
    it('sent at T, it expires at T + 30 days, from that instant (the clock reads expires_at <= now)', () => {
        expect(REQUEST_DAYS).toBe(30);
        const expires = requestExpiresAt(T0);
        expect(expires).toEqual(at(30));
        expect(requestExpired(expires, at(30, -1))).toBe(false);
        expect(requestExpired(expires, at(30))).toBe(true);
    });
});

describe('the nudge, once in 7 days', () => {
    it('never nudged, or 7 days since: allowed; sooner: refused', () => {
        expect(NUDGE_DAYS).toBe(7);
        expect(nudgeAllowed(null, T0)).toBe(true);
        expect(nudgeAllowed(T0, at(7, -1))).toBe(false);
        expect(nudgeAllowed(T0, at(7))).toBe(true);
    });
});

describe('the cold limit', () => {
    it('one message a day to an org that accepts approaches; the second refused', () => {
        expect(COLD_PER_DAY).toBe(1);
        expect(coldRefusal({ allied: false, acceptsApproaches: true, sentInWindow: 0 })).toBeNull();
        expect(coldRefusal({ allied: false, acceptsApproaches: true, sentInWindow: 1 })).toBe('COLD_TODAY');
    });

    it('refused outright when they accept no approaches', () => {
        expect(coldRefusal({ allied: false, acceptsApproaches: false, sentInWindow: 0 })).toBe('NOT_ACCEPTING');
    });

    it('an Active alliance overrides both', () => {
        expect(coldRefusal({ allied: true, acceptsApproaches: false, sentInWindow: 9 })).toBeNull();
    });

    it('each refusal has its words and status', () => {
        expect(ALLIANCE_WORDS.COLD_TODAY.status).toBe(429);
        expect(ALLIANCE_WORDS.NOT_ACCEPTING.status).toBe(409);
    });
});

describe('the org code: a label, never an identity', () => {
    it('reads the RSI organisation id off an RSI org link, in capitals', () => {
        expect(rsiOrgIdOf('https://robertsspaceindustries.com/orgs/LYRAR')).toBe('LYRAR');
        expect(rsiOrgIdOf('https://robertsspaceindustries.com/en/orgs/lyrar/members')).toBe('LYRAR');
        expect(rsiOrgIdOf('https://www.robertsspaceindustries.com/orgs/TEST10')).toBe('TEST10');
    });

    it('reads nothing off any other link', () => {
        for (const url of [null, '', 'not a url', 'https://evil.example/orgs/LYRAR', 'https://robertsspaceindustries.com.evil.example/orgs/LYRAR',
            'https://robertsspaceindustries.com/citizens/LYRAR', 'https://robertsspaceindustries.com/orgs/', 'javascript:alert(1)',
            'https://robertsspaceindustries.com/orgs/ELEVENCHARS']) {
            expect(rsiOrgIdOf(url), String(url)).toBeNull();
        }
    });

    it('the RSI id when no other org names it, else the first ten letters and digits of the address in capitals', () => {
        const none = new Set<string>();
        expect(orgCodeOf({ slug: 'lyrar-ops', rsiOrgUrl: 'https://robertsspaceindustries.com/orgs/LYRAR' }, none)).toBe('LYRAR');
        const shared = sharedRsiIdsOf(['https://robertsspaceindustries.com/orgs/LYRAR', 'https://robertsspaceindustries.com/en/orgs/lyrar', 'https://robertsspaceindustries.com/orgs/OTHER', null]);
        expect([...shared]).toEqual(['LYRAR']);
        expect(orgCodeOf({ slug: 'lyrar-ops', rsiOrgUrl: 'https://robertsspaceindustries.com/orgs/LYRAR' }, shared)).toBe('LYRAROPS');
        expect(orgCodeOf({ slug: 'the-9th-fleet-command', rsiOrgUrl: null }, none)).toBe('THE9THFLEE');
        expect(orgCodeOf({ slug: 'aurora', rsiOrgUrl: 'https://example.com/aurora' }, none)).toBe('AURORA');
    });
});

describe('the wired-term registry', () => {
    const allOn = { featureOn: (_feature: TermFeature) => true };

    it('every term but a written one, once, in alliance_terms.kind\'s order', () => {
        expect(WIRED_TERMS.map((t) => t.kind)).toEqual(TERM_KINDS.filter((k) => k !== 'written'));
    });

    it('the mutual kinds are joint operations, intelligence exchange and allied trade', () => {
        expect(WIRED_TERMS.filter((t) => t.mutual).map((t) => t.kind).sort()).toEqual(['allied_trade', 'intel_exchange', 'joint_ops']);
    });

    it('each names the slice that keeps it; every keeper has landed, every switch on', () => {
        expect(WIRED_TERMS.map((t) => [t.kind, t.keeper])).toEqual([
            ['intel_exchange', 'L4'], ['partner_priority', 'L5a'], ['kit_on_request', 'L5a'], ['wiki_pages', 'L5b'],
            ['allied_trade', 'M08 K7'], ['joint_ops', 'L4'], ['hull_loans', 'L14'],
        ]);
        for (const term of WIRED_TERMS) expect(term.available(allOn), term.kind).toBe(true);
        expect(offerableTerms(allOn)).toEqual(['intel_exchange', 'partner_priority', 'kit_on_request', 'wiki_pages', 'allied_trade', 'joint_ops', 'hull_loans']);
        // A kept term whose module is off is not offered.
        expect(offerableTerms({ featureOn: (f: TermFeature) => f !== 'fleet' })).not.toContain('hull_loans');
        expect(offerableTerms({ featureOn: (f: TermFeature) => f !== 'operations' && f !== 'marketplace' && f !== 'warehouse' && f !== 'fleet' })).toEqual(['intel_exchange', 'partner_priority', 'wiki_pages']);
        expect(offerableTerms({ featureOn: (f: TermFeature) => f !== 'wiki' })).not.toContain('wiki_pages');
        // Partner priority needs no module (dispatch is none): offered with every switch off.
        expect(offerableTerms({ featureOn: () => false })).toEqual(['partner_priority']);
        expect(ALLIANCE_WORDS.TERM_NOT_OFFERED.words).toBe('That term is not something the app can keep yet.');
        expect(ALLIANCE_WORDS.TERM_MODULE_OFF.words).toBe('That term needs a module switched on in both orgs.');
    });

    it('the registry cannot be edited at run time', () => {
        expect(Object.isFrozen(WIRED_TERMS)).toBe(true);
        for (const term of WIRED_TERMS) expect(Object.isFrozen(term), term.kind).toBe(true);
    });
});

describe('signing is never conferred by an office', () => {
    it('released or not, an office naming alliance:sign confers nothing of it', () => {
        expect(isNeverOfficeGrantable('alliance:sign')).toBe(true);
        expect(effectiveOfficeGrants(['alliance:sign', 'alliance:view'], ['alliance:sign', 'alliance:view'])).toEqual(['alliance:view']);
    });
});

describe('the refusals in words', () => {
    it('no em dash, each a status the dispatcher answers', () => {
        for (const [key, { status, words }] of Object.entries(ALLIANCE_WORDS)) {
            expect(words, key).not.toContain('—');
            expect([403, 404, 409, 429], key).toContain(status);
        }
    });
});

// Held under `npm run typecheck` (expectTypeOf is checked by tsc, not at run time): each Row interface a reader applies has
// exactly the generated row's keys and fits inside it; its word columns are the CHECK's unions.
describe('the Row interfaces match lib/database.types.ts', () => {
    it('every key, and nothing a generated row could not hold', () => {
        expectTypeOf<keyof OrgAllianceRow>().toEqualTypeOf<keyof Tables<'org_alliances'>>();
        expectTypeOf<OrgAllianceRow>().toExtend<Tables<'org_alliances'>>();
        expectTypeOf<keyof AllianceReadingRow>().toEqualTypeOf<keyof Tables<'diplomatic_health_ratings'>>();
        expectTypeOf<AllianceReadingRow>().toExtend<Tables<'diplomatic_health_ratings'>>();
        expectTypeOf<keyof AllianceSharingRow>().toEqualTypeOf<keyof Tables<'alliance_sharing'>>();
        expectTypeOf<AllianceSharingRow>().toExtend<Tables<'alliance_sharing'>>();
        expectTypeOf<keyof AllianceShareLedgerRow>().toEqualTypeOf<keyof Tables<'alliance_share_ledger'>>();
        expectTypeOf<AllianceShareLedgerRow>().toExtend<Tables<'alliance_share_ledger'>>();
        expectTypeOf<keyof AllianceTermRow>().toEqualTypeOf<keyof Tables<'alliance_terms'>>();
        expectTypeOf<AllianceTermRow>().toExtend<Tables<'alliance_terms'>>();
        expectTypeOf<AllianceTermPageRow>().toEqualTypeOf<Tables<'alliance_term_pages'>>();
        expectTypeOf<AllianceTermStockroomRow>().toEqualTypeOf<Tables<'alliance_term_stockrooms'>>();
        expectTypeOf<AllianceMemberLineRow>().toEqualTypeOf<Tables<'alliance_member_lines'>>();
        expectTypeOf<DiplomaticConversationClaimRow>().toEqualTypeOf<Tables<'diplomatic_conversation_claims'>>();
        expectTypeOf<DiplomaticReadRow>().toEqualTypeOf<Tables<'diplomatic_reads'>>();
        expectTypeOf<AllianceSharedCertificationRow>().toEqualTypeOf<Tables<'alliance_shared_certifications'>>();
        expectTypeOf<OperationGuestCertificationRow>().toEqualTypeOf<Tables<'operation_guest_certifications'>>();
        expectTypeOf<AlliancePartnerClientRow>().toEqualTypeOf<Tables<'alliance_partner_clients'>>();
        expectTypeOf<FeedPullRow>().toExtend<Pick<Tables<'trusted_intel_feeds'>, keyof FeedPullRow>>();
        expect(true).toBe(true);
    });
});
