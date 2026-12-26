// A withheld row's opaque handle, lib/caseHandle.ts. It opens only for the org, the viewer and the kind it was sealed for, inside
// its day; anything else (forged, expired, another org's, another viewer's) is the ONE 404 in words at the boundary (caseTarget,
// the case writers' own words), never a crypto error's text. Two reads of the same case share nothing. Mutation-proved: with the
// viewer left out of the bound data, "another viewer" turns red.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { CASE_HANDLE_TTL_MS, caseTarget, openCaseHandle, sealCaseHandle } = await import('../lib/caseHandle');
const { isCaseHandle } = await import('../lib/peopleOpsReads');
const { caseRefOf } = await import('../lib/sanctions');
const { CASE_WORDS } = await import('../lib/db/hrCases');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');

const ID = 'c0ffee12-3456-4789-8abc-def012345678';
const ME = { organizationId: 'org-1', userId: 11 };
const NOW = Date.now();

const KEY = process.env.SECRETS_ENCRYPTION_KEY;
afterEach(() => { process.env.SECRETS_ENCRYPTION_KEY = KEY; });

/** Flip one character of the sealed part (never the prefix), keeping the shape. */
const tamper = (h: string, at: number): string => {
    const i = 3 + at;
    return h.slice(0, i) + (h[i] === 'A' ? 'B' : 'A') + h.slice(i + 1);
};

describe('a handle opens for its own org, viewer and kind', () => {
    it('round trip: the case id comes back, and nothing of it is on the handle', () => {
        const h = sealCaseHandle(ME, 'case', ID);
        expect(isCaseHandle(h)).toBe(true);
        expect(openCaseHandle(ME, 'case', h)).toBe(ID);
        for (const part of [ID, ID.replace(/-/g, ''), ID.toUpperCase(), ID.slice(0, 8), caseRefOf(ID), caseRefOf(ID).slice(2)]) {
            expect(h).not.toContain(part);
        }
    });

    it('two reads of the same case, or two viewers, get handles that share nothing', () => {
        const a = sealCaseHandle(ME, 'case', ID);
        const b = sealCaseHandle(ME, 'case', ID);
        const c = sealCaseHandle({ ...ME, userId: 12 }, 'case', ID);
        expect(new Set([a, b, c]).size).toBe(3);
        // Not even a shared run of 12 characters past the prefix (a fixed IV or a deterministic seal would share one).
        for (const [x, y] of [[a, b], [a, c], [b, c]]) {
            for (let i = 3; i + 12 <= x.length; i++) expect(y.includes(x.slice(i, i + 12))).toBe(false);
        }
        expect(openCaseHandle(ME, 'case', a)).toBe(ID);
        expect(openCaseHandle(ME, 'case', b)).toBe(ID);
    });

    it('another viewer in the same org opens nothing', () => {
        const h = sealCaseHandle(ME, 'case', ID);
        expect(openCaseHandle({ ...ME, userId: 12 }, 'case', h)).toBeNull();
    });

    it('another org opens nothing, for the same member id', () => {
        const h = sealCaseHandle(ME, 'case', ID);
        expect(openCaseHandle({ ...ME, organizationId: 'org-2' }, 'case', h)).toBeNull();
    });

    it('another kind opens nothing: a case handle is not an interview, an appeal or a cursor', () => {
        const h = sealCaseHandle(ME, 'case', ID);
        for (const kind of ['interview', 'appeal', 'casework-cursor', 'interviews-cursor', 'appeals-cursor'] as const) {
            expect(openCaseHandle(ME, kind, h)).toBeNull();
        }
    });

    it('expires after a day, and not before', () => {
        const h = sealCaseHandle(ME, 'case', ID, NOW);
        expect(openCaseHandle(ME, 'case', h, NOW + CASE_HANDLE_TTL_MS - 1)).toBe(ID);
        expect(openCaseHandle(ME, 'case', h, NOW + CASE_HANDLE_TTL_MS)).toBeNull();
        expect(openCaseHandle(ME, 'case', sealCaseHandle(ME, 'case', ID, NOW - CASE_HANDLE_TTL_MS - 1), NOW)).toBeNull();
    });

    it('a forged handle opens nothing: any changed character, a cut one, a made-up one', () => {
        const h = sealCaseHandle(ME, 'case', ID);
        for (const at of [0, 5, 13, 20, 30, h.length - 5]) expect(openCaseHandle(ME, 'case', tamper(h, at))).toBeNull();
        expect(openCaseHandle(ME, 'case', h.slice(0, -4))).toBeNull();
        expect(openCaseHandle(ME, 'case', `h1_${'A'.repeat(104)}`)).toBeNull();
        expect(openCaseHandle(ME, 'case', ID)).toBeNull();
        expect(openCaseHandle(ME, 'case', 42)).toBeNull();
    });

    it('fails closed without the key: nothing is sealed (a withheld row is never sent with its id instead), nothing opens', () => {
        const h = sealCaseHandle(ME, 'case', ID);
        delete process.env.SECRETS_ENCRYPTION_KEY;
        expect(() => sealCaseHandle(ME, 'case', ID)).toThrow(/SECRETS_ENCRYPTION_KEY/);
        expect(openCaseHandle(ME, 'case', h)).toBeNull();
    });

    it('the key is derived for this purpose: a handle sealed under one secret does not open under another', () => {
        const h = sealCaseHandle(ME, 'case', ID);
        process.env.SECRETS_ENCRYPTION_KEY = `${KEY}-rotated`;
        expect(openCaseHandle(ME, 'case', h)).toBeNull();
    });
});

describe('at the boundary, a handle that does not open is the ONE 404 in words', () => {
    it('opens to the case for its viewer; an id passes through untouched', () => {
        expect(caseTarget('org-1', 11, sealCaseHandle(ME, 'case', ID))).toBe(ID);
        expect(caseTarget('org-1', 11, ID)).toBe(ID);
    });

    for (const [why, h, org, user] of [
        ['forged', () => tamper(sealCaseHandle(ME, 'case', ID), 9), 'org-1', 11],
        ['expired', () => sealCaseHandle(ME, 'case', ID, Date.now() - CASE_HANDLE_TTL_MS - 1), 'org-1', 11],
        ['another org\'s', () => sealCaseHandle(ME, 'case', ID), 'org-2', 11],
        ['another viewer\'s', () => sealCaseHandle(ME, 'case', ID), 'org-1', 12],
    ] as const) {
        it(`${why}: 404, the missing case's words, nothing of the crypto`, async () => {
            const r = await refusal(Promise.resolve().then(() => caseTarget(org, user, h())));
            expect(r).toMatchObject({ httpStatus: 404, message: CASE_WORDS.notFound, clientCode: 'CASE_NOT_FOUND' });
            expect(JSON.stringify(r.message)).not.toMatch(/decipher|auth|tag|crypto|GCM/i);
        });
    }
});
