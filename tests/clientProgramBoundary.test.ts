/**
 * The build type-checks the browser app as its own program (tsconfig.client.json) so it fits the 4 GB box. One
 * `import type` from browser code into server code, or into a package only the server uses, pulls that tree back into
 * the browser program, and the browser step then needs far more memory with no clear cause. This fails first.
 *
 * Three rules over the browser program's file list (`tsc -p tsconfig.client.json --listFilesOnly`):
 * - no server path: api/, server.ts, lib/db/ (bar the two import-free modules), lib/storage.ts, lib/supabaseServer.ts;
 * - no server-only package. That list is derived, never hand-kept: every package declared in package.json whose files
 *   the server program loads (`tsc -p tsconfig.server.json --listFilesOnly`; `@types/x` counts as `x`), minus
 *   SHARED_PACKAGES, the few the browser also uses at run time. A new server dependency is server-only by default.
 * - no Supabase (the keyless browser): the whole `@supabase/` scope is server-only, declared or not (a package another one
 *   brings in is refused too), and no browser file imports from it in any form, a type-only import included.
 * And every script index.html loads must be a root of tsconfig.client.json, so a new vite entry cannot go unchecked.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

const ROOT = process.cwd();
const FORBIDDEN_PATH = /^(api\/|server\.ts$|lib\/db\/(?!(requestScope|platformWire)\.ts$)|lib\/storage\.ts$|lib\/supabaseServer\.ts$)/;
/**
 * Packages both programs load because the browser really uses them at run time (or, for `node`, `react` and
 * `react-dom`, their type packages). Add one here only when browser code imports it for real; a type that arrived
 * through a server package moves into an import-free module instead.
 */
const SHARED_PACKAGES = ['livekit-client', 'node', 'react', 'react-dom'];
/** Only the server speaks to Supabase: no package of this scope is ever shared, whatever package.json declares. */
const SUPABASE_SCOPE = /^@supabase\//;

const listed = new Map<string, string[]>();
const listFiles = (config: string): string[] => {
    const known = listed.get(config);
    if (known) return known;
    const files = listFilesNow(config);
    listed.set(config, files);
    return files;
};
const listFilesNow = (config: string): string[] =>
    execFileSync(process.execPath, ['node_modules/typescript/lib/tsc.js', '-p', config, '--listFilesOnly'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        .split(/\r?\n/).filter(Boolean).map((f) => path.relative(ROOT, f.trim()).replace(/\\/g, '/'));

const typesTarget = (name: string): string => {
    const bare = name.slice('@types/'.length);
    return bare.includes('__') ? `@${bare.replace('__', '/')}` : bare;
};

/** The package a listed file belongs to (`@types/x` as `x`); null for our own files and TypeScript's default libs. */
function packageOf(file: string): string | null {
    const at = file.lastIndexOf('node_modules/');
    if (at < 0) return null;
    const parts = file.slice(at + 'node_modules/'.length).split('/');
    const name = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    if (name === 'typescript' && /^lib\/lib\.[^/]+\.d\.ts$/.test(parts.slice(1).join('/'))) return null;
    return name.startsWith('@types/') ? typesTarget(name) : name;
}

/** Declared packages the server program loads, minus the shared ones. */
function serverOnlyPackages(serverFiles: string[], declared: string[], shared: string[]): Set<string> {
    const names = new Set(declared.map((n) => (n.startsWith('@types/') ? typesTarget(n) : n)));
    const out = new Set<string>();
    for (const f of serverFiles) {
        const p = packageOf(f);
        if (p && names.has(p) && !shared.includes(p)) out.add(p);
    }
    return out;
}

/** Browser-program files that break the boundary: a server path, or a file of a server-only package. */
function boundaryOffenders(clientFiles: string[], serverOnly: Set<string>): string[] {
    return clientFiles.filter((f) => {
        if (FORBIDDEN_PATH.test(f)) return true;
        const p = packageOf(f);
        return p !== null && (serverOnly.has(p) || SUPABASE_SCOPE.test(p));
    });
}

/**
 * Files of ours that import from the Supabase scope, in any form the compiler's own pre-pass reads: a value or type-only
 * import or re-export, a side-effect import, `import()` (a value or a type), require, and a types reference.
 */
function supabaseImporters(files: Array<{ file: string; text: string }>): string[] {
    const out: string[] = [];
    for (const { file, text } of files) {
        const info = ts.preProcessFile(text, true, true);
        for (const ref of [...info.importedFiles, ...info.typeReferenceDirectives]) {
            if (SUPABASE_SCOPE.test(ref.fileName)) out.push(`${file}:${text.slice(0, ref.pos).split('\n').length}`);
        }
    }
    return out;
}

const declaredPackages = (): string[] => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
};

describe('the browser program stays browser-only', () => {
    it('lists no server file and no server-only package', () => {
        const clientFiles = listFiles('tsconfig.client.json');
        const serverFiles = listFiles('tsconfig.server.json');
        expect(clientFiles.length).toBeGreaterThan(100);
        const serverOnly = serverOnlyPackages(serverFiles, declaredPackages(), SHARED_PACKAGES);
        // The packages the server alone uses today; a derivation that found none would guard nothing.
        for (const p of ['sharp', 'express', 'web-push', 'livekit-server-sdk', '@supabase/supabase-js']) expect(serverOnly.has(p), p).toBe(true);
        expect(
            boundaryOffenders(clientFiles, serverOnly),
            'browser code reached server code or a server-only package: move the type into an import-free module (docs/contracts/build-heap.md)',
        ).toEqual([]);
    }, timeBudget(60_000));

    it('imports nothing from Supabase in any browser file, a type included', () => {
        const own = listFiles('tsconfig.client.json').filter((f) => !f.includes('node_modules/'));
        expect(own).toContain('contexts/DataCoreContext.tsx');
        expect(
            supabaseImporters(own.map((file) => ({ file, text: readFileSync(path.join(ROOT, file), 'utf8') }))),
            'the browser holds no Supabase: reads and live updates come from our own server (docs/contracts/realtime.md)',
        ).toEqual([]);
        expect(SHARED_PACKAGES.filter((p) => SUPABASE_SCOPE.test(p))).toEqual([]);
    }, timeBudget(60_000));

    it('refuses every form of a Supabase import, and nothing that only names one', () => {
        const form = (file: string, text: string) => ({ file, text });
        const refused = [
            form('a.ts', "import { createClient } from '@supabase/supabase-js';"),
            form('b.ts', "\nimport type { SupabaseClient } from '@supabase/supabase-js';"),
            form('c.ts', "import { type Session } from '@supabase/auth-js';"),
            form('d.ts', "export type { RealtimeChannel } from '@supabase/realtime-js';"),
            form('e.ts', "export * from '@supabase/postgrest-js';"),
            form('f.ts', "import '@supabase/supabase-js';"),
            form('g.tsx', "const m = await import('@supabase/supabase-js');"),
            form('h.ts', "type S = import('@supabase/supabase-js').Session;"),
            form('i.ts', "let c: typeof import('@supabase/supabase-js/dist/index.mjs');"),
            form('j.js', "const { createClient } = require('@supabase/supabase-js');"),
            form('k.ts', '/// <reference types="@supabase/supabase-js" />'),
        ];
        expect(supabaseImporters(refused).map((o) => o.split(':')[0])).toEqual(refused.map((f) => f.file));
        expect(supabaseImporters([refused[1]])).toEqual(['b.ts:2']);
        expect(supabaseImporters([
            form('ok.ts', "// import { createClient } from '@supabase/supabase-js';\nexport const s = \"import '@supabase/supabase-js'\";"),
            form('ok2.ts', "import { x } from './supabase/shape';\nimport y from '@supabased/thing';\nimport type { Z } from '@/lib/supabaseWords';"),
        ])).toEqual([]);
    });

    it('keeps SHARED_PACKAGES to declared packages the server program loads', () => {
        const declared = new Set(declaredPackages().map((n) => (n.startsWith('@types/') ? typesTarget(n) : n)));
        const serverPackages = new Set(listFiles('tsconfig.server.json').map(packageOf).filter((p): p is string => p !== null));
        expect(SHARED_PACKAGES.filter((p) => !declared.has(p) || !serverPackages.has(p))).toEqual([]);
    }, timeBudget(60_000));

    // The search shell's three shared modules (the kinds, the parse, the ladder) are compiled ALONE and their program
    // holds no file of ours but themselves: an import added to any of them, even a type, is red here before the page's
    // import carries it into the browser program.
    it('keeps the search shell\'s shared modules import-free', () => {
        const shared = ['lib/search/kinds.ts', 'lib/search/parseQuery.ts', 'lib/search/ladder.ts', 'lib/search/quickFind.ts'];
        const files = execFileSync(process.execPath, [
            'node_modules/typescript/lib/tsc.js', '--ignoreConfig', '--listFilesOnly', '--noEmit', '--target', 'ES2022', '--module', 'ESNext',
            '--moduleResolution', 'bundler', '--types', 'node', '--skipLibCheck', ...shared,
        ], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
            .split(/\r?\n/).filter(Boolean).map((f) => path.relative(ROOT, f.trim()).replace(/\\/g, '/'));
        expect(files.filter((f) => !f.includes('node_modules/')).sort()).toEqual([...shared].sort());
    }, timeBudget(60_000));

    // The week: its kinds, bands, scopes, words and answer shape are shared by the page and the server, compiled ALONE: an
    // import added to it, even a type, is red here.
    it('keeps the week\'s shared module import-free', () => {
        const shared = ['lib/week/kinds.ts'];
        const files = execFileSync(process.execPath, [
            'node_modules/typescript/lib/tsc.js', '--ignoreConfig', '--listFilesOnly', '--noEmit', '--target', 'ES2022', '--module', 'ESNext',
            '--moduleResolution', 'bundler', '--types', 'node', '--skipLibCheck', ...shared,
        ], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
            .split(/\r?\n/).filter(Boolean).map((f) => path.relative(ROOT, f.trim()).replace(/\\/g, '/'));
        expect(files.filter((f) => !f.includes('node_modules/')).sort()).toEqual([...shared].sort());
    }, timeBudget(60_000));

    it('flags a server path and a server-only package file, and nothing else', () => {
        const serverOnly = serverOnlyPackages(
            ['node_modules/stripe/types/index.d.ts', 'node_modules/@types/express/index.d.ts', 'node_modules/react/index.d.ts', 'node_modules/typescript/lib/lib.es2022.d.ts'],
            ['stripe', '@types/express', 'react'],
            ['react'],
        );
        expect([...serverOnly].sort()).toEqual(['express', 'stripe']);
        expect(boundaryOffenders([
            'components/App.tsx',
            'lib/db/platformWire.ts',
            'lib/db/requestScope.ts',
            'lib/db/platform.ts',
            'lib/storage.ts',
            'api/services.ts',
            'node_modules/stripe/types/Customers.d.ts',
            'node_modules/@types/express-serve-static-core/index.d.ts',
            'node_modules/@types/express/index.d.ts',
            // The Supabase scope, named in neither list here: a package another one brings in, and one nested under another.
            'node_modules/@supabase/realtime-js/dist/module/index.d.ts',
            'node_modules/some-kit/node_modules/@supabase/auth-js/dist/index.d.ts',
            'node_modules/@supabased/thing/index.d.ts',
            'node_modules/react/index.d.ts',
            'node_modules/typescript/lib/lib.dom.d.ts',
        ], serverOnly)).toEqual([
            'lib/db/platform.ts',
            'lib/storage.ts',
            'api/services.ts',
            'node_modules/stripe/types/Customers.d.ts',
            'node_modules/@types/express/index.d.ts',
            'node_modules/@supabase/realtime-js/dist/module/index.d.ts',
            'node_modules/some-kit/node_modules/@supabase/auth-js/dist/index.d.ts',
        ]);
        // Sharing it by hand does not open it: the scope is refused whatever the derived list says.
        const shared = serverOnlyPackages(['node_modules/@supabase/supabase-js/dist/index.d.mts'], ['@supabase/supabase-js'], ['@supabase/supabase-js']);
        expect([...shared]).toEqual([]);
        expect(boundaryOffenders(['node_modules/@supabase/supabase-js/dist/index.d.mts'], shared)).toHaveLength(1);
    });

    it('roots every script index.html loads', () => {
        const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        const cfg = JSON.parse(readFileSync(path.join(ROOT, 'tsconfig.client.json'), 'utf8')) as { files: string[] };
        const srcs = [...html.matchAll(/<script\b[^>]*\bsrc="\/?([^"]+)"/g)].map((m) => m[1]);
        expect(srcs.length).toBeGreaterThan(0);
        const roots = new Set(cfg.files);
        const missing = srcs.filter((s) => !roots.has(s) && !roots.has(`public/${s}`));
        expect(missing).toEqual([]);
    });
});
