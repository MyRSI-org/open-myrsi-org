import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(__dirname, '..');
const tsFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? tsFiles(full) : e.name.endsWith('.ts') ? [full] : [];
});

describe("a log line never copies an error's own words", () => {
    it('no log call in api/ or lib/ puts an error message into its fields, but our own two', () => {
        const LOG_WITH_MESSAGE = /log[A-Za-z]*\.(?:warn|error|info|debug)\(.*\b[a-zA-Z_]+\.message\b/;
        // The setup page says in the server's own log why a database file did not run: only the owner can put it right. The others are this codebase's own words: FeedScopeUnavailable's, and hrCases' code after its prefix.
        const OURS = ['lib/db/feedGate.ts', 'lib/db/hrCases.ts', 'lib/setup/databaseDoor.ts'];
        const found = [...tsFiles(path.join(repoRoot, 'api')), ...tsFiles(path.join(repoRoot, 'lib'))]
            .filter((f) => !f.endsWith(`${path.sep}log.ts`))
            .flatMap((f) => readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => LOG_WITH_MESSAGE.test(l)).map(() => path.relative(repoRoot, f).split(path.sep).join('/')));
        expect(found.sort()).toEqual(OURS);
    });
});
