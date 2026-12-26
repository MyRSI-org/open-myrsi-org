import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isMissingRelationError } from '../lib/db/missingRelation';

// WHY THIS INVARIANT MATTERS
// --------------------------
// PostgREST answers an unknown relation out of its SCHEMA CACHE with PGRST205; raw
// Postgres 42P01 essentially never reaches us through it. So a guard that tests only
// 42P01 gives a 500 where it meant to degrade — which is the bug that made a handful
// of sites accept both codes, and made a shared helper worth having.
//
// The reason the helper is NOT simply applied to the ~120 other 42P01 sites is the
// part that must not be forgotten: PGRST205 is ALSO what PostgREST returns for EVERY
// table at once when its schema-cache reload fails on a perfectly healthy, fully
// migrated database. Swallowing it turns a loud fleet-wide 500 into SILENT EMPTY DATA
// for every tenant simultaneously — blank branding, empty rosters, defaulted feature
// flags — with nothing logged as an error anywhere.
//
// Hence a SHRINKING allowlist. Removing an adopter passes. ADDING one fails until
// somebody edits the list here, which is the point: adoption has to be a decision,
// not something that spreads by copy-paste because the helper was in scope.
//
// Two sites are named as permanent carve-outs, because for them the failure mode is
// not "empty dashboard" but "destructive action proceeds":
//   * isCustomerUnderSecurityHold — swallowing would report a held account as NOT
//     held, letting an irreversible customer delete run against it.
//   * recordAdminActionStrict     — swallowing would let that delete run UNAUDITED.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules') continue;
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(full);
    }
    return out;
}

const SOURCES = [...walk(path.join(ROOT, 'lib')), ...walk(path.join(ROOT, 'api'))]
    .map(f => ({ rel: path.relative(ROOT, f).replace(/\\/g, '/'), text: readFileSync(f, 'utf8') }));

describe('isMissingRelationError — behaviour', () => {
    it.each(['42P01', 'PGRST205'])('accepts %s on a { code } error', (code) => {
        expect(isMissingRelationError({ code })).toBe(true);
    });

    it.each(['42P01', 'PGRST205'])('accepts %s on a thrown error wrapping { error: { code } }', (code) => {
        // hr.ts inspects a THROWN error rather than the { data, error } tuple.
        expect(isMissingRelationError({ error: { code } })).toBe(true);
    });

    // PGRST204/200/201 belong to safeFetch's broader migration-lag family (missing
    // COLUMN, ambiguous join). They are NOT a missing relation, and conflating them
    // here would silently widen every adopter.
    it.each(['PGRST204', 'PGRST200', 'PGRST201', '42703', '23505', 'PGRST301', '', 'pgrst205', '42p01'])(
        'rejects %j',
        (code) => { expect(isMissingRelationError({ code })).toBe(false); },
    );

    it.each([null, undefined, '', 0, false, 'PGRST205', 42, []])('rejects non-error input %j', (input) => {
        expect(isMissingRelationError(input)).toBe(false);
    });

    it('rejects an error with no code at all', () => {
        expect(isMissingRelationError({ message: 'relation "x" does not exist' })).toBe(false);
    });
});

describe('the missing-relation code list lives in exactly one place', () => {
    // A second copy of the code list is how the two duplicated local predicates
    // (academy.ts MISSING_TABLE, hr.ts isMissingTable) drifted into existence.
    // common.ts keeps its own, deliberately BROADER migration-lag list for safeFetch
    // (missing COLUMN, ambiguous join), so it is a legitimate second holder of the code.
    const withLiteral = SOURCES.filter(s => /'PGRST205'|"PGRST205"/.test(s.text)).map(s => s.rel).sort();

    it('finds the sources it means to check', () => {
        expect(SOURCES.length, 'source scan came back empty — the walk is broken').toBeGreaterThan(50);
        expect(withLiteral.length, 'nothing references PGRST205 — anchor has gone stale').toBeGreaterThan(0);
    });

    it('quotes the PGRST205 code only where a code list legitimately lives', () => {
        expect(
            withLiteral,
            'the missing-relation code list must not be duplicated — call isMissingRelationError instead',
            // The start-up probe takes a missing table for an empty database, by the code alone and before anything else is asked.
        ).toEqual(['lib/db/common.ts', 'lib/db/missingRelation.ts', 'lib/setup/probe.ts']);
    });
});

describe('adopters of isMissingRelationError may only SHRINK', () => {
    // Pinned deliberately. To add a file, read the warning on the helper first and
    // then edit this list in the same commit.
    const ALLOWED_ADOPTERS = [
        'lib/db/academy.ts',    // academy_* tables, added late; a not-yet-migrated org degrades to empty
        'lib/db/blueprints.ts', // same, for the blueprints module
        'lib/db/hr.ts',         // interview panel members table, behind its own migration
        'lib/db/platform.ts',   // readPlatformSettings ONLY, and latched on platformSettingsTableSeen
    ];

    const adopters = SOURCES
        .filter(s => s.rel !== 'lib/db/missingRelation.ts')
        .filter(s => /\bisMissingRelationError\s*\(/.test(s.text))
        .map(s => s.rel)
        .sort();

    it('finds the adopters it means to check', () => {
        expect(adopters.length, 'no adopters found — the helper name or the scan is stale').toBeGreaterThan(0);
    });

    it('has no adopter outside the pinned list', () => {
        const unexpected = adopters.filter(a => !ALLOWED_ADOPTERS.includes(a));
        expect(
            unexpected,
            'New adopter(s) of isMissingRelationError. PGRST205 also fires when PostgREST\'s ' +
            'schema-cache reload fails on a HEALTHY database, so swallowing it turns a loud ' +
            'fleet-wide 500 into silent empty data for every tenant at once. If that trade is ' +
            'right for this site, add it to ALLOWED_ADOPTERS in the same commit and say why.',
        ).toEqual([]);
    });
});

describe('the settings read keeps its latch', () => {
    const platform = SOURCES.find(s => s.rel === 'lib/db/platform.ts');

    it('readPlatformSettings keeps its seen-the-table latch', () => {
        // The gate is what makes swallowing safe on a security read: once the table has
        // answered in this process, a later PGRST205 is a cache fault, not an absence.
        const text = platform?.text ?? '';
        expect(text).toMatch(/isMissingRelationError\(error\)\s*&&\s*!platformSettingsTableSeen/);
    });
});
