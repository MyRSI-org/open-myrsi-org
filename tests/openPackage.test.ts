import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import ts from 'typescript';

// A package that is imported and not named in package.json is there only because another package brought it: it goes, or changes its
// version, without anybody here having asked.
const root = process.cwd();
const json = (f: string): unknown => JSON.parse(readFileSync(path.join(root, f), 'utf8'));
interface Named { dependencies: Record<string, string>; devDependencies: Record<string, string> }
const pkg = json('package.json') as Named;
const lock = json('package-lock.json') as { packages: Record<string, Partial<Named> & { version?: string }> };

const OURS = ['server.ts', 'App.tsx', 'vite.config.ts', 'eslint.config.js', ...['api', 'components', 'contexts', 'hooks', 'lib', 'scripts', 'tests'].flatMap((d) => readdirSync(path.join(root, d), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(?:tsx?|mjs)$/.test(f)).map((f) => `${d}/${f.replaceAll('\\', '/')}`))];
const nameOf = (from: string): string => from.split('/').slice(0, from.startsWith('@') ? 2 : 1).join('/');

describe('package.json', () => {
    it('names every package that is imported', () => {
        const named = new Set([...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies), ...builtinModules]);
        const missing = new Set<string>();
        for (const file of OURS) {
            for (const { fileName } of ts.preProcessFile(readFileSync(path.join(root, file), 'utf8'), true, true).importedFiles) {
                if (/^@?[a-z]/.test(fileName) && !fileName.startsWith('node:') && !named.has(nameOf(fileName))) missing.add(`${nameOf(fileName)}  ${file}`);
            }
        }
        expect(OURS.length).toBeGreaterThan(1_000);
        expect([...missing]).toEqual([]);
    });
    it('says the same as the lock file', () => {
        const held = lock.packages[''];
        expect(held.dependencies).toEqual(pkg.dependencies);
        expect(held.devDependencies).toEqual(pkg.devDependencies);
        expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => !lock.packages[`node_modules/${n}`]?.version)).toEqual([]);
    });
});
