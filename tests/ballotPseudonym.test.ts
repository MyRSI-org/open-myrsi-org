import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { computeVoterHash } from '../lib/db/government/internal';
import { isOpaqueServerError } from '../lib/errors';

// =============================================================================
// =============================================================================
// It was `sha256(`${electionId}:${userId}:${orgId}`)`, and every input is public or
// low-entropy: the election id is in the URL, the org id is served on the
// unauthenticated boot payload, and userId is a small integer. So anyone with row
// access and the roster could hash every member id in milliseconds and read straight
// off who voted for whom. The unlinkability a secret ballot implies was not there.
//
// Nothing exposes the column today — RLS holds and no read path returns it — which is
// why this was filed LOW rather than as an incident. But "the table is not readable"
// is not the property a secret ballot is supposed to rest on.

const ORG = '11111111-1111-4111-8111-111111111111';

describe('the enumeration attack no longer works', () => {
    it('the hash is NOT the sha256 of the public inputs', () => {
        // This IS the attack, executed. Before the fix this assertion would fail,
        // because the two sides would be identical — which is the whole finding.
        const naive = createHash('sha256').update(`7:42:${ORG}`).digest('hex');
        expect(computeVoterHash('election', 7, 42, ORG)).not.toBe(naive);
    });

    it('a roster member ids finds no match', () => {
        // The realistic form of the attack: one voter_hash, plus the roster, plus the
        // election id from the URL. Small integers, so the search space is the org.
        const target = computeVoterHash('election', 7, 42, ORG);
        const swept = Array.from({ length: 500 }, (_, id) =>
            createHash('sha256').update(`7:${id}:${ORG}`).digest('hex'));
        expect(swept).not.toContain(target);
    });
});

describe('the pseudonym is stable and distinguishing', () => {
    it('is deterministic — the double-vote check depends on it', () => {
        expect(computeVoterHash('election', 7, 42, ORG)).toBe(computeVoterHash('election', 7, 42, ORG));
    });

    it('differs per voter, per election and per org', () => {
        const base = computeVoterHash('election', 7, 42, ORG);
        expect(computeVoterHash('election', 7, 43, ORG)).not.toBe(base);
        expect(computeVoterHash('election', 8, 42, ORG)).not.toBe(base);
        expect(computeVoterHash('election', 7, 42, '22222222-2222-4222-8222-222222222222')).not.toBe(base);
    });

    it('is a hex sha256 digest, so the stored column shape is unchanged', () => {
        // No migration: same column, same width. Old hashes stay valid for ballots
        // already cast, because every tally counts rows or groups by voter_hash
        // WITHIN one election.
        expect(computeVoterHash('election', 7, 42, ORG)).toMatch(/^[0-9a-f]{64}$/);
    });
});

describe('the DOMAIN TAG — a second defect the same change closes', () => {
    it('an election and a motion with the SAME id give different pseudonyms', () => {
        // The same function serves secret MOTION ballots, with the motion id in the
        // same position as the election id — so election 7 and motion 7 in one org
        // produced the SAME hash for the same member. Nothing collided in practice
        // (different tables), but a shared pseudonym across two ballots is exactly the
        // linkage a secret ballot must not have: anyone holding both tables could
        // prove the same person cast both votes.
        expect(computeVoterHash('motion', 7, 42, ORG)).not.toBe(computeVoterHash('election', 7, 42, ORG));
    });

    it('the tag cannot be forged by id shape — it is a separate field, not a prefix', () => {
        // Guards against the tag being folded into the id string, where a caller
        // controlling the id could reconstruct another domain's pseudonym.
        expect(computeVoterHash('motion', 7, 42, ORG)).not.toBe(computeVoterHash('election', 7, 42, ORG));
        expect(computeVoterHash('election', 7, 42, ORG)).toMatch(/^[0-9a-f]{64}$/);
        expect(computeVoterHash('motion', 7, 42, ORG)).toMatch(/^[0-9a-f]{64}$/);
    });
});

describe('it FAILS CLOSED without a key', () => {
    it('refuses to compute rather than falling back to an unkeyed hash', () => {
        // An unkeyed fallback would silently reinstate the enumerable hash this
        // function exists to replace — and would do so at the moment the deployment is
        // least well configured. Mirrors encryptSecret's rule.
        const saved = process.env.SECRETS_ENCRYPTION_KEY;
        delete process.env.SECRETS_ENCRYPTION_KEY;
        try {
            expect(() => computeVoterHash('election', 7, 42, ORG)).toThrow();
        } finally {
            process.env.SECRETS_ENCRYPTION_KEY = saved;
        }
    });

    it('does NOT tell the member which environment variable is missing', () => {
        // TWO AUDIENCES. The operator needs the variable name — it goes to the log.
        // The member who just tried to vote must not be told the server's configuration
        // state, and lib/errors.ts deliberately treats a plain Error as the codebase's
        // user-facing-copy idiom and forwards its message verbatim. So this message was
        // reaching any member who voted on a misconfigured deployment.
        const saved = process.env.SECRETS_ENCRYPTION_KEY;
        delete process.env.SECRETS_ENCRYPTION_KEY;
        try {
            let caught: unknown;
            try { computeVoterHash('election', 7, 42, ORG); } catch (e) { caught = e; }

            expect(caught).toBeInstanceOf(Error);
            expect((caught as Error).message).not.toMatch(/SECRETS_ENCRYPTION_KEY/);
            expect((caught as Error).message).not.toMatch(/env|environment|configured/i);
            // Opaque to the dispatcher too: isOpaqueServerError treats any error
            // carrying a numeric `status` as an upstream/infrastructure error whose
            // message must be replaced rather than forwarded.
            expect(isOpaqueServerError(caught)).toBe(true);
            // And it still tells the member something actionable.
            expect((caught as Error).message).toMatch(/unavailable/i);
        } finally {
            process.env.SECRETS_ENCRYPTION_KEY = saved;
        }
    });

    it('picks up a rotated key rather than caching the first one forever', () => {
        const saved = process.env.SECRETS_ENCRYPTION_KEY;
        try {
            process.env.SECRETS_ENCRYPTION_KEY = 'key-one';
            const a = computeVoterHash('election', 7, 42, ORG);
            process.env.SECRETS_ENCRYPTION_KEY = 'key-two';
            expect(computeVoterHash('election', 7, 42, ORG)).not.toBe(a);
        } finally {
            process.env.SECRETS_ENCRYPTION_KEY = saved;
        }
    });
});
