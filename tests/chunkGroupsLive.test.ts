import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import viteConfig from '../vite.config';

// =============================================================================
// Every vendor chunk group names a package the browser can load
// =============================================================================
// A group is a priority claim in the browser build (vite.config.ts, codeSplitting). One for a package nobody declares
// (vendor-charts, after recharts left package.json) or one only the server imports (vendor-genai: @google/genai is read
// by lib/ai.ts alone) is dead config on the 4 GB box. Each named group must match a declared dependency, and none may
// claim a server-only package.

const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
const declared = Object.keys(pkg.dependencies ?? {});
const SERVER_ONLY = ['@google/genai', 'stripe', '@supabase/supabase-js'];

type Group = { name: string; test: RegExp | ((id: string) => boolean) };
const config = (typeof viteConfig === 'function'
    ? (viteConfig as (env: { mode: string; command: string }) => unknown)({ mode: 'production', command: 'build' })
    : viteConfig) as { build: { rolldownOptions: { output: { codeSplitting: { groups: Group[] } } } } };
const allGroups = config.build.rolldownOptions.output.codeSplitting.groups;
// The one group of the app's own files claims no package; the rest are vendors'.
const OWN = ['shell-state'];
const groups = allGroups.filter((g) => !OWN.includes(g.name)) as Array<{ name: string; test: RegExp }>;
const asPath = (name: string) => `/repo/node_modules/${name}/dist/index.js`;

describe('the vendor chunk groups', () => {
    it('each named group (not the catch-all) claims at least one declared dependency', () => {
        const dead = groups.filter((g) => g.name !== 'vendor').filter((g) => !declared.some((d) => g.test.test(asPath(d)))).map((g) => g.name);
        expect(dead).toEqual([]);
    });

    it('every group but the app\'s own is a vendor\'s, and the app\'s own claims no package', () => {
        expect(groups.every((g) => g.name.startsWith('vendor') && g.test instanceof RegExp)).toBe(true);
        const own = allGroups.filter((g) => OWN.includes(g.name));
        expect(own.map((g) => g.name)).toEqual(OWN);
        for (const g of own) expect(declared.filter((d) => (g.test as (id: string) => boolean)(asPath(d)))).toEqual([]);
    });

    it('no named group claims a package only the server imports', () => {
        const claims = groups.filter((g) => g.name !== 'vendor').flatMap((g) => SERVER_ONLY.filter((p) => g.test.test(asPath(p))).map((p) => `${g.name}: ${p}`));
        expect(claims).toEqual([]);
    });
});
