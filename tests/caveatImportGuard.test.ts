import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

// =============================================================================
// Every writer of an intelligence record's caveat links (intel_report_limiting_markers, intel_bulletin_limiting_markers) from server
// code is an import that must honour an ally's caveat through the ONE rule (lib/db/intel.ts caveatsAllMatched; every code matched, a
// partial match is no match). A file that writes them is named here with its count of writes and calls the helper at least as often;
// a new writer is red until it is judged and listed. The behaviour is tests/intelFeedSecurity.test.ts's ("an ally caveat with no
// marker of ours holds the record back"); this only keeps a new import from skipping it.
// =============================================================================

const ROOT = path.resolve(__dirname, '..');
const WRITE = /\.from\(\s*['"]intel_(?:report|bulletin)_limiting_markers['"]\s*\)\s*\.(?:insert|upsert)\(/g;
const HELPER_CALL = /(?<!function\s)\bcaveatsAllMatched\(/g;

/** The files that write caveat links, with how many writes each holds (frozen: a change here is a judged change). */
const WRITERS: Record<string, number> = {
    'lib/db/intel.ts': 2, // the feed import's report and bulletin legs
};
/**
 * The frozen exceptions: local writes that link OUR OWN markers chosen by id (asserted in-org by their callers), never a partner's
 * codes, so there is no foreign caveat to honour. Each with its count of writes.
 */
const LOCAL_WRITERS: Record<string, number> = {
    'lib/db/intelBulletins.ts': 2, // a bulletin's caveats, and the record a bulletin files, by marker id
    'lib/db/intelRecords.ts': 1, // a record's caveats, by marker id
    'lib/db/requestIntel.ts': 1, // a request decision's record, by marker id
};

/**
 * Writes that add a marker to a copy already here, because its partner added one since. No copy is let in here, and one with a code we
 * have no marker for is closed (partnerLinkPull.test.ts, "gets the marker we have, and is closed while we do not have it").
 */
const FOLLOWING_WRITERS: Record<string, number> = { 'lib/link/followed.ts': 2 };

function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name.startsWith('.')) continue;
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) sourceFiles(full, out);
        else if (/\.ts$/.test(name) && !/\.d\.ts$/.test(name) && name !== 'database.types.ts') out.push(full);
    }
    return out;
}

describe('every caveat-link writer goes through the one all-codes-matched rule', () => {
    const found: Record<string, number> = {};
    const helperCalls: Record<string, number> = {};
    for (const dir of ['lib', 'api']) {
        for (const file of sourceFiles(path.join(ROOT, dir))) {
            const text = readFileSync(file, 'utf8');
            const writes = (text.match(WRITE) ?? []).length;
            if (writes === 0) continue;
            const rel = path.relative(ROOT, file).split(path.sep).join('/');
            found[rel] = writes;
            helperCalls[rel] = (text.match(HELPER_CALL) ?? []).length;
        }
    }

    it('the writers are exactly the judged list', () => {
        expect(found).toEqual({ ...WRITERS, ...LOCAL_WRITERS, ...FOLLOWING_WRITERS });
    });

    it('each import calls caveatsAllMatched at least once per write', () => {
        for (const [file, writes] of Object.entries(WRITERS)) expect(helperCalls[file] ?? 0, file).toBeGreaterThanOrEqual(writes);
        for (const file of Object.keys(FOLLOWING_WRITERS)) expect(helperCalls[file] ?? 0, file).toBe(1);
    });
});
