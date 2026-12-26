// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// =============================================================================
// The two users position slots are retired
// =============================================================================
// From then on a member's positions are their OPEN holdings and nothing may read or write either slot (a read would
// show a stale or empty position, a write would hold a position nobody can see; the 16.1 clean-up drops the columns).
// This is a RATCHET over the shipped source (lib/, api/, components/, contexts/, hooks/, types.ts): each file that
// still names a slot is frozen below WITH ITS COUNT, and the counts must equal the real ones, so the list can only
// shrink. What it looks for.
//   - the second slot by any spelling (secondary_position_id, secondaryPositionId, secondaryPosition);
//   - the first slot as a users embed hint (`personnel_positions!position_id`);
//   - the first slot in a users read or write: a `.from('users')` statement naming position_id, or a column list
//     naming position_id beside a users-only column (role_id, discord_id, rsi_handle, display_name, tenure_start_date).
// The behaviour twins (no request names the slots on the writers' paths; the screens read holdings) are
// tests/positionsMany.test.ts, tests/positionDeleteKeepsHistory.test.ts and tests/consolePositions.test.ts.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['lib', 'api', 'components', 'contexts', 'hooks'];

/**
 * Who still names a slot, and how often. Each line says why it stays; fixing a site lowers its count here.
 * lib/database.types.ts — generated from the schema, the columns exist until 16.1. lib/db/exportColumns.ts
 * — the export mirrors the schema. lib/structure/readers.ts — a row per foreign key while the keys exist
 * (tests/structureReaders.test.ts). lib/db/structure.ts — readerCount answers those two rows from the
 * holdings (the second counts nothing).
 */
const FROZEN: Readonly<Record<string, number>> = {
    'lib/database.types.ts': 5,
    'lib/db/exportColumns.ts': 2,
    'lib/structure/readers.ts': 2,
    'lib/db/structure.ts': 1,
};

function files(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...files(rel)); }
        else if (/\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(rel);
    }
    return out;
}

const USERS_ONLY = /\b(role_id|discord_id|rsi_handle|display_name|tenure_start_date)\b/;

/** Comments out: a comment naming a slot reads nothing (CRLF-safe: a carriage return is whitespace). */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/** The slot mentions in one file's code. */
export function slotMentions(raw: string): number {
    const text = code(raw);
    let n = (text.match(/secondary_position_id|secondaryPositionId|\bsecondaryPosition\b/g) ?? []).length;
    n += (text.match(/personnel_positions!position_id\b/g) ?? []).length;
    // A users statement naming position_id: from `.from('users')` to the end of the statement.
    for (const m of text.matchAll(/\.from\((['"`])users\1\)/g)) {
        const rest = text.slice(m.index ?? 0);
        const end = rest.search(/;\s*(\n|$)/);
        const stmt = end < 0 ? rest : rest.slice(0, end);
        if (/\bposition_id\b/.test(stmt.replace(/secondary_position_id/g, ''))) n += 1;
    }
    // A column list naming position_id beside a users-only column (a users select kept in a const).
    for (const m of text.matchAll(/(['`])((?:(?!\1)[^\n])*)\1/g)) {
        const s = m[2];
        if (/(^|[\s,])position_id\b/.test(s) && USERS_ONLY.test(s)) n += 1;
    }
    return n;
}

describe('positionSlotRetired — nothing reads or writes users.position_id / secondary_position_id', () => {
    const found: Record<string, number> = {};
    for (const f of [...ROOTS.flatMap(files), 'types.ts']) {
        const n = slotMentions(readFileSync(path.join(repoRoot, f), 'utf8'));
        if (n > 0) found[f] = n;
    }

    it('only the frozen files name a slot, each exactly as often as frozen (the list only shrinks)', () => {
        expect(found).toEqual(FROZEN);
    });

    it('the scanner sees each shape it is for', () => {
        expect(slotMentions("x.secondaryPosition?.id")).toBe(1);
        expect(slotMentions("const S = 'id, name, role_id, position_id, unit_id';")).toBe(1);
        expect(slotMentions("await supabase.from('users').update({ position_id: 3 }).eq('id', 1);\n")).toBe(1);
        expect(slotMentions("position:personnel_positions!position_id(name)")).toBe(1);
        // Not a slot: another table's position_id (a posting, a requirement, a holding).
        expect(slotMentions("await supabase.from('hr_job_postings').select('id, position_id').eq('status', 'Open');\n")).toBe(0);
        expect(slotMentions("const H = 'id, user_id, position_id, position_label';")).toBe(0);
    });
});
