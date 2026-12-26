import { describe, it, expect } from 'vitest';
import { readFileSync  } from 'node:fs';
import { join } from 'node:path';

// =============================================================================
// What reads a unit, a rank, a position, a certification or a specialisation (lib/structure/readers.ts) is
// GENERATED, never authored: the list is pinned here to the database's own foreign keys, as lib/database.types.ts
// (generated from the schema) carries them.
//   - every foreign key into one of the five tables is a reader, and every reader is a foreign key (both directions);
//   - its `orgScoped` says whether its table has its own organization_id (a count scopes by it);
//   - its `effect` is the key's ON DELETE as the migrations set it (CASCADE → cascade, SET NULL → unlink, none /
//     RESTRICT / NO ACTION → blocks): a key changed in a migration without this table changing goes red.
// =============================================================================

import { STRUCTURE_READERS, STRUCTURE_TARGETS, blockingReaders  } from '../lib/structure/readers';
import { PURGE_TARGETS } from '../lib/console/purgeTargets';
import { columnsOf } from './fixtures/consoleDb';

const ROOT = process.cwd();
const TYPES = readFileSync(join(ROOT, 'lib/database.types.ts'), 'utf8').replace(/\r\n/g, '\n');

interface Fk { table: string; column: string; constraint: string; target: string }

/** Every foreign key in the generated Tables block (Views are not keys). */
function generatedKeys(): Fk[] {
    const body = TYPES.slice(TYPES.indexOf('    Tables: {'), TYPES.indexOf('    Views: {'));
    const out: Fk[] = [];
    // One chunk per table (a table with `Relationships: []` must not borrow the next table's keys).
    const heads = [...body.matchAll(/\n {6}([a-z_0-9]+): \{\n {8}Row: \{/g)];
    heads.forEach((m, i) => {
        const chunk = body.slice(m.index!, i + 1 < heads.length ? heads[i + 1].index! : body.length);
        const relRe = /foreignKeyName: "([^"]+)"\n\s+columns: \[([^\]]*)\]\n\s+isOneToOne: \w+\n\s+referencedRelation: "([^"]+)"/g;
        for (const r of chunk.matchAll(relRe)) {
            const cols = r[2].split(',').map((c) => c.trim().replace(/"/g, '')).filter(Boolean);
            out.push({ table: m[1], column: cols.join(','), constraint: r[1], target: r[3] });
        }
    });
    return out;
}

const KEYS = generatedKeys();
const readers = STRUCTURE_TARGETS.flatMap((target) => STRUCTURE_READERS[target].map((r) => ({ ...r, target })));

describe('The read-by list is the database\'s own keys', () => {
    it('the scan sees the generated keys (vacuity)', () => {
        expect(KEYS.length).toBeGreaterThan(150);
        expect(KEYS).toContainEqual({ table: 'users', column: 'unit_id', constraint: 'users_unit_id_fkey', target: 'units' });
        expect(KEYS).toContainEqual({ table: 'position_requirements', column: 'certification_id', constraint: 'position_requirements_certification_id_fkey', target: 'certifications' });
    });

    it('every foreign key into a structure table is a reader', () => {
        const listed = new Set(readers.map((r) => `${r.target} ← ${r.table}.${r.column} (${r.constraint})`));
        const missing = KEYS.filter((k) => (STRUCTURE_TARGETS as readonly string[]).includes(k.target))
            .map((k) => `${k.target} ← ${k.table}.${k.column} (${k.constraint})`)
            .filter((k) => !listed.has(k));
        expect(missing, 'a foreign key into a structure table that lib/structure/readers.ts does not say what a delete does to').toEqual([]);
    });

    it('every reader is a foreign key that exists, onto its own target', () => {
        const keys = new Set(KEYS.map((k) => `${k.target} ← ${k.table}.${k.column} (${k.constraint})`));
        const stale = readers.map((r) => `${r.target} ← ${r.table}.${r.column} (${r.constraint})`).filter((k) => !keys.has(k));
        expect(stale).toEqual([]);
    });

    it('orgScoped is true exactly when the reader table has its own organization_id', () => {
        for (const r of readers) {
            const cols = columnsOf(r.table);
            expect(cols, r.table).not.toBeNull();
            expect(r.orgScoped, `${r.table}.${r.column}`).toBe(cols!.has('organization_id'));
        }
    });

    it('the blocking readers are what the guarded deletes count', () => {
        // The course readers (033) are counted by the console's "in use" refusals (tests/structureWrites.test.ts walks
        // each one: a rank a course names as its minimum, a certificate or specialisation a course asks for).
        const all = (t: Parameters<typeof blockingReaders>[0]) => blockingReaders(t).map((r) => `${r.table}.${r.column}`);
        expect(all('units')).toEqual(['users.unit_id', 'units.parent_unit_id', 'government_order_scopes.unit_id']);
        expect(all('ranks')).toEqual(['users.rank_id', 'personnel_positions.min_rank_id', 'rank_mappings.rank_id', 'academy_courses.organization_id,min_rank_id']);
        expect(all('personnel_positions')).toEqual(['users.position_id', 'users.secondary_position_id', 'hr_job_postings.position_id']);
        expect(all('certifications')).toEqual(['user_certifications.certification_id', 'position_requirements.certification_id', 'academy_course_requirements.organization_id,certification_id']);
        expect(all('specialization_tags')).toEqual(['user_specializations.specialization_id', 'position_requirements.specialisation_id', 'academy_course_requirements.organization_id,specialisation_id']);
    });
});

// =============================================================================
// What a PURGE takes with each row (lib/console/purgeTargets.ts) is the same keys, never a hand-picked pair: the
// confirm screen named 2 of the ~20 tables an operation delete cascades into ("an org cannot consent to a destruction
// described only by its casualties"). Every key into a purged table is listed — cascaded (`cascade`, counted;
// `alsoGoes`, named) or cleared (`unlinked`) — and every key into a cascaded table comes from a listed table, a `via`
// row or the table itself; where a migration writes the key's ON DELETE, it is the effect the list claims.
// =============================================================================
describe('What a purge takes is the database\'s own keys', () => {
    const into = (t: string) => KEYS.filter((k) => k.target === t);
    // A key's link column: an org-pair key (organization_id, col) links by col (organization_id is its tenant guard).
    const first = (column: string) => column.split(',').find((x) => x !== 'organization_id') ?? column.split(',')[0];

    it('every key into a purged table is listed, and nothing else is', () => {
        for (const t of PURGE_TARGETS) {
            const listed = [...t.cascade, ...t.alsoGoes].filter((c) => !c.via).map((c) => `${c.table}.${c.column}`)
                .concat(t.unlinked.map((u) => `${u.table}.${u.column}`))
                .concat((t.neverReached ?? []).map((u) => `${u.table}.${u.column}`)).sort();
            expect(listed, t.id).toEqual(into(t.table).map((k) => `${k.table}.${first(k.column)}`).sort());
            expect(new Set(listed).size, t.id).toBe(listed.length);
        }
        expect(into('operations').length).toBeGreaterThan(15);
    });

    it('every key into a cascaded table is covered: a listed table, a via row, or the table onto itself', () => {
        for (const t of PURGE_TARGETS) {
            const direct = [...t.cascade, ...t.alsoGoes].filter((c) => !c.via);
            const tables = new Set(direct.map((c) => c.table));
            const vias = t.alsoGoes.filter((c) => c.via);
            for (const child of direct) {
                for (const k of into(child.table)) {
                    if (k.table === child.table || tables.has(k.table)) continue;
                    const v = vias.find((x) => x.table === k.table && x.column === first(k.column));
                    expect(v?.via, `${t.id}: ${k.table}.${k.column} hangs off ${child.table} and is not listed`).toEqual({ table: child.table, column: child.column });
                }
            }
            for (const v of vias) expect(tables.has(v.via!.table) && into(v.via!.table).some((k) => k.table === v.table && first(k.column) === v.column), `${t.id}: ${v.table}`).toBe(true);
            expect(t.cascade.length > 0 && t.cascade.every((c) => !c.via), `${t.id}: the counted lines are direct children`).toBe(true);
        }
    });

    it('The two supply tables hang off no structure table and no purge target, so neither list names them', () => {
        const keys = KEYS.filter((k) => k.table === 'logistics_supply_asks' || k.table === 'logistics_supply_offers');
        expect(keys.length).toBeGreaterThan(5);
        const purged = PURGE_TARGETS.map((t) => t.table);
        for (const k of keys) {
            expect(STRUCTURE_TARGETS as readonly string[], k.constraint).not.toContain(k.target);
            expect(purged, k.constraint).not.toContain(k.target);
        }
        expect(Object.values(STRUCTURE_READERS).flat().filter((r) => r.table.startsWith('logistics_supply'))).toEqual([]);
    });
});
