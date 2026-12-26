// A lib/db writer that stores an id taken from the payload (a `*_id` column set from a client-shaped object; `data.x`,
// `input.x`, `payload.x`, ...) calls an org or parent check before the write, in the same function; an `assert…(` helper, a
// `…InOrg(` / `…OfOrg(` reader, or the operation-child check. A client-supplied foreign key is asserted in-org (and against
// its parent where the parent is narrower than the org) BEFORE it is persisted.
//
// This is a SOURCE scan, and it says so: it is the tripwire for a NEW sibling, not the proof that any writer is safe. The
// proof of each fixed writer is its behaviour test (tests/secStage1ClientIds.test.ts runs the writers over two orgs). The
// scan is conservative by shape: it sees only the literal `col_id: obj.field` and `updates.col_id = obj.field` forms in
// lib/db. Today's sites without a check in their own function are frozen below, each judged in the lane's report; a new one
// is red until it is checked or judged into the list, and a listed one that is now checked (or gone) is red until it is
// taken out, so the list only shrinks.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const DB_DIR = join(__dirname, '..', 'lib', 'db');
const PAYLOAD_OBJECTS = '(?:data|req|input|payload|patch|body|config|params|args|opts|update|fields|draft|values)';
const SITE = new RegExp(`(?:\\b([a-z][a-z0-9_]*_id)\\s*:\\s*${PAYLOAD_OBJECTS}\\.[A-Za-z]+|\\bupdates?\\.([a-z][a-z0-9_]*_id)\\s*=\\s*${PAYLOAD_OBJECTS}\\.[A-Za-z]+)`, 'g');
const CHECK = /\bassert[A-Z]\w*\(|\w+InOrg\(|\w+OfOrg\(|\w+OfOperation\(|\bassertIdsInOrg\(/;
const FN_HEAD = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(|(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*=\s*async\s*\(/g;

function files(dir: string, prefix = ''): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) out.push(...files(join(dir, e.name), `${prefix}${e.name}/`));
        else if (e.name.endsWith('.ts')) out.push(`${prefix}${e.name}`);
    }
    return out;
}

/** Each payload-id write site as `file › function › column`, with whether its own function checks before it. */
function sites(): Array<{ key: string; checked: boolean }> {
    const out: Array<{ key: string; checked: boolean }> = [];
    for (const f of files(DB_DIR)) {
        const src = readFileSync(join(DB_DIR, f), 'utf8').replace(/\r\n/g, '\n');
        const heads: Array<{ at: number; name: string }> = [];
        for (const m of src.matchAll(FN_HEAD)) heads.push({ at: m.index ?? 0, name: m[1] ?? m[2] });
        for (const m of src.matchAll(SITE)) {
            const at = m.index ?? 0;
            const head = [...heads].reverse().find((x) => x.at < at);
            const body = src.slice(head?.at ?? 0, at);
            out.push({ key: `${f} › ${head?.name ?? '(top)'} › ${m[1] ?? m[2]}`, checked: CHECK.test(body) });
        }
    }
    return out;
}

// Today's unchecked sites.
const FROZEN_UNCHECKED: readonly string[] = [
    'academy.ts › createCourse › course_id', // the row this call just inserted, not the payload's
    'blueprints.ts › raiseMissingBuilds › marketplace_contract_id', // server-built from the contract its caller read
    'blueprints.ts › raiseMissingBuilds › qm_catalog_id', // server-built from the contract its caller read
    'hr.ts › applyForJob › applicant_id', // the dispatcher-forced caller, read in the posting's org first
    'hr.ts › applyForJob › job_id', // read in this org first (inline, before the insert)
    'marketplace.ts › createMarketplaceListing › category_id', // the game catalogue (no org), held by its FK
    'marketplace.ts › createMarketplaceReport › contract_id', // read as visible to the reporter's org first (inline)
    'marketplace.ts › createMarketplaceReport › listing_id', // read as visible to the reporter's org first (inline)
    'marketplace.ts › upsertMarketplaceCategory › parent_id', // the platform operator's catalogue (no org)
    'quartermaster.ts › returnIssuance › p_issuance_id', // read in this org first (inline)
    'quartermaster.ts › writeOffIssuance › p_issuance_id', // read in this org first (inline)
    'system.ts › addServiceType › discord_channel_id', // a Discord channel id, not a row of ours
    'system.ts › updateServiceType › discord_channel_id', // a Discord channel id, not a row of ours
    'system.ts › verifyApiKey › organization_id', // the key's own stored row
    'warehouse.ts › askUnderLock › stock_id', // writes nothing here: 075's routine finds and locks the line in p_org before its insert (prove075 'no_stock')
    'warehouse.ts › createWithdrawalRequest › stock_id', // read in this org first (inline)
];

describe('a lib/db writer that stores a payload id checks it first', () => {
    const found = sites();
    const unchecked = [...new Set(found.filter((s) => !s.checked).map((s) => s.key))].sort();

    it('finds the shape it guards (the scan is not blind)', () => {
        expect(found.length).toBeGreaterThan(20);
        expect(found.some((s) => s.key === 'ops.ts › addCommandNode › assigned_user_id' && s.checked)).toBe(true);
    });

    it('no NEW unchecked site: each is checked in its own function or judged into the frozen list', () => {
        expect(unchecked.filter((k) => !FROZEN_UNCHECKED.includes(k))).toEqual([]);
    });

    it('the frozen list only shrinks: a listed site that is now checked or gone is taken out', () => {
        expect(FROZEN_UNCHECKED.filter((k) => !unchecked.includes(k))).toEqual([]);
    });
});
