import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// =============================================================================
// v15's cached AI summary, `dossier_summaries`, stays as a table (no migration) but nothing reads or writes it. Its one
// writer (saveDossierSummary, called by generateDossierSummary) and its one reader (getDossier's cachedSummary) were
// deleted with no caller; the subject file's AI read is `intel_ai_reads` (lib/db/intelAiRead.ts). A tripwire, not a
// behaviour test: it fails the day server or client code names the table in a query again, so a new reader or writer of an
// ungated whole-file AI summary has to be argued for, not slipped in.
// =============================================================================

const repo = path.resolve(__dirname, '..');
const files: string[] = [];
const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name.startsWith('.')) continue;
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx?|mjs|cjs|js)$/.test(name)) files.push(p);
    }
};
for (const d of ['api', 'lib', 'components', 'contexts', 'hooks', 'services', 'scripts']) walk(path.join(repo, d));
for (const f of ['server.ts', 'App.tsx', 'DashboardApp.tsx']) files.push(path.join(repo, f));

describe('nothing reads or writes dossier_summaries', () => {
    it('vacuity: the walk found the server and client code', () => {
        expect(files.length).toBeGreaterThan(400);
        expect(files.some((f) => f.endsWith(`lib${path.sep}db${path.sep}intel.ts`))).toBe(true);
    });

    it('no query names the table, and the deleted writer and reader are gone', () => {
        const query = /\.from\(\s*['"`]dossier_summaries['"`]/;
        const names = /\b(saveDossierSummary|generateDossierSummary|getDossier)\b/;
        const hits = files.filter((f) => {
            const src = readFileSync(f, 'utf8');
            return query.test(src) || names.test(src);
        });
        expect(hits.map((f) => path.relative(repo, f))).toEqual([]);
    });
});
