// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isOpaqueServerError, startsWithIdentifier, SecurityDenial, ACTOR_UNKNOWN_WORDS } from '../lib/errors';
// Imported at load, not inside the test: lib/db/ops is heavy, and a dynamic import under a loaded run outlasted the test's budget.
import * as ops from '../lib/db/ops';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';

// =============================================================================
// A SOURCE SCAN: no SecurityDenial, RenderableDenial or refusedDenial in api/ or lib/, and no assertIdsInOrg message, has
// words that start with an identifier and a colon ("deleteUnitPost: ...", "Forbidden: ..."). Such words name our code, and
// the dispatcher now answers them with the generic words anyway (isOpaqueServerError), so the caller would see nothing
// useful. The frozen list only shrinks.
// =============================================================================

const ROOT = join(__dirname, '..');

/** Each entry judged: `file: words`. */
const FROZEN: readonly string[] = [];

const CALL = /(?:new\s+(?:SecurityDenial|RenderableDenial)|refusedDenial)\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
const IDS_MESSAGE = /assertIdsInOrg\([^;]*?message:\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;

function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { if (name !== 'node_modules') sources(p, out); continue; }
        if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
    }
    return out;
}

/** Words that would read as an identifier lead once a template's `${name}` is put in. */
const leadOf = (words: string): boolean => startsWithIdentifier(words.replace(/^\$\{[^}]*\}/, 'name'));

function namedRefusals(): string[] {
    const found: string[] = [];
    for (const file of [...sources(join(ROOT, 'api')), ...sources(join(ROOT, 'lib'))]) {
        const src = readFileSync(file, 'utf8');
        const rel = relative(ROOT, file).split(sep).join('/');
        for (const re of [CALL, IDS_MESSAGE]) {
            re.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = re.exec(src))) if (leadOf(m[2])) found.push(`${rel}: ${m[2]}`);
        }
    }
    return found;
}

describe('a limit is said as a sentence, never "Label: ..." (16.1.0: nine were reworded into it, and nobody could read them)', () => {
    // Any quoted words of lib/ and api/ that name a limit, wherever they are thrown from: a constant is not seen by the scan below.
    const LIMIT = /(['"`])([A-Z][A-Za-z]*: (?:\\.|(?!\1)[^\n])*?(?:characters|whole number|at most|maximum|\bmax\b)(?:\\.|(?!\1)[^\n])*)\1/g;
    it('no words of a limit start with a label and a colon', () => {
        expect('x: `Role: ${N} characters maximum.`'.match(LIMIT), 'vacuity: the scan sees the shape').toHaveLength(1);
        const found = [...sources(join(ROOT, 'api')), ...sources(join(ROOT, 'lib'))]
            .flatMap((file) => [...readFileSync(file, 'utf8').matchAll(LIMIT)].filter((m) => startsWithIdentifier(m[2])).map((m) => `${relative(ROOT, file).split(sep).join('/')}: ${m[2]}`));
        expect(found).toEqual([]);
        for (const words of Object.values(ops.OPERATION_UPDATE_WORDS)) expect(startsWithIdentifier(words), words).toBe(false);
    });
});

describe('LOW 9: no refusal starts with an identifier and a colon (source scan)', () => {
    const found = namedRefusals();

    it('every one found is frozen and judged', () => {
        expect(found.filter((f) => !FROZEN.includes(f))).toEqual([]);
    });

    it('the frozen list only shrinks: each entry is still there', () => {
        expect(FROZEN.filter((f) => !found.includes(f))).toEqual([]);
    });

    it('the scan sees the shapes it is for (a template\'s name, an action name, a capitalised word)', () => {
        for (const words of ['${fnName}: parent slot does not belong', 'operation:create: denied', 'Forbidden: missing x', 'bulkAwardCertification: x']) {
            expect(leadOf(words), words).toBe(true);
        }
        for (const words of ["That is no longer available.", "Nothing was changed: who is making this change couldn't be told.", 'Op radio access denied: missing organization context.', "warrant:view is no longer used and can't be given to a role."]) {
            expect(leadOf(words), words).toBe(false);
        }
    });
});

describe('isOpaqueServerError holds our names back', () => {
    it.each([
        ['a function name and a Postgres code', new Error('hrCases: 23505')],
        ['a guard naming its function', new Error('listThings: organizationId is required')],
        ['an action name', new Error('operation:create: organizationId is required')],
        ['a capitalised lead', new Error('BULK_SYNC_COOLDOWN: 3')],
        ['a lead with nothing after it', new Error('listThings:')],
        ['no words', new Error('')],
        ['a denial naming its function', new SecurityDenial('deleteUnitPost: not yours', { auditEvent: 'authz.cross_org.denied' })],
    ])('%s is opaque', (_n, e) => {
        expect(isOpaqueServerError(e)).toBe(true);
    });

    it.each([
        ['plain words', new Error('That case is closed.')],
        ['words with a colon later on', new Error("Nothing was changed: this org's Client role couldn't be identified.")],
        ['a plain denial', new SecurityDenial('That is no longer available.', { auditEvent: 'authz.not_found.denied' })],
        // Review fix (access MEDIUM 1): a first word that only holds a colon is a name in the caller's words, not our lead.
        ['a permission named first (Console > Links)', new Error("warrant:view is no longer used and can't be a link's audience. Choose who sees it.")],
        ['a denial naming a permission first (the roles editor)', new SecurityDenial("warrant:view is no longer used and can't be given to a role.", { auditEvent: 'authz.role_escalation.denied' })],
        ['a place named with a colon', new Error('Lorville:Teasa is archived. Restore it to put stock there.')],
    ])('%s still reach the caller', (_n, e) => {
        expect(isOpaqueServerError(e)).toBe(false);
    });
});

describe('LOW 9: the words the rewritten refusals are built from are plain', () => {
    it('each named constant reads as words, never an identifier lead', () => {
        for (const words of [
            ops.SLOT_NOT_ON_OPERATION_WORDS, ops.NOT_A_PARTICIPANT_WORDS, ops.MEMBER_NOT_ON_OPERATION_WORDS,
            ops.PHASE_NOT_ON_OPERATION_WORDS, ops.NODE_NOT_ON_OPERATION_WORDS, ACTOR_UNKNOWN_WORDS, RECORD_GONE_WORDS,
        ]) {
            expect(typeof words).toBe('string');
            expect(startsWithIdentifier(words), words).toBe(false);
        }
    });
});
