import { describe, it, expect  } from 'vitest';
import { ALLIANCE_WORDS, TERM_KINDS, WIRED_TERMS, rsiOrgIdOf, type TermFeature 
} from '../lib/alliances';
import { effectiveOfficeGrants, isNeverOfficeGrantable } from '../lib/officeGrants';

describe('the cold limit', () => {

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
});

describe('the wired-term registry', () => {
    const allOn = { featureOn: (_feature: TermFeature) => true };

    it('every term but a written one, once, in alliance_terms.kind\'s order', () => {
        expect(WIRED_TERMS.map((t) => t.kind)).toEqual(TERM_KINDS.filter((k) => k !== 'written'));
    });

    it('the mutual kinds are joint operations, intelligence exchange and allied trade', () => {
        expect(WIRED_TERMS.filter((t) => t.mutual).map((t) => t.kind).sort()).toEqual(['allied_trade', 'intel_exchange', 'joint_ops']);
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
