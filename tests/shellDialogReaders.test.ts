import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// =============================================================================
// Who reads the shell's changing state. tests/shellRedraw.test.tsx proves a dialog opening or a toast leaves the open page alone
// with sentinel pages; this holds the real pages to it. A page that opens a dialog with useModalRegistry() reads every dialog's
// open flag, so opening ANY dialog re-renders it (Dispatch, People Ops, Broadcasts, a unit, a member record, Settings and Home's
// tools widget all did, before the review moved them to the movers). So.
// - the registry's whole value (useModalRegistry, useOptionalModalRegistry) is read only by the registry's own modules and
//   UIContext, and through UIContext's useModalState only by DashboardApp's dialog host and the request record's wrapper;
// - useUI(), the whole UI surface, is read by nothing a page draws (SessionContext, a provider, alone).
// A new caller is red here until it reads the movers (useModalActions, useOptionalModalActions, useUIActions) instead.
// =============================================================================

const ROOT = join(import.meta.dirname, '..');
const SCANNED = ['components', 'contexts', 'hooks', 'lib', 'DashboardApp.tsx', 'App.tsx'];

function sourceFiles(path: string): string[] {
    const full = join(ROOT, path);
    if (statSync(full).isFile()) return [path];
    return readdirSync(full).flatMap((name) => {
        const child = join(path, name);
        if (statSync(join(ROOT, child)).isDirectory()) return sourceFiles(child);
        return /\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name) ? [child] : [];
    });
}

/** The code without its comments, so a comment naming a hook is no call. */
const codeOf = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

function callersOf(hook: string): string[] {
    const call = new RegExp(`\\b${hook}\\s*\\(`);
    return SCANNED.flatMap(sourceFiles)
        .filter((file) => call.test(codeOf(readFileSync(join(ROOT, file), 'utf8'))))
        .map((file) => relative('.', file).split('\\').join('/'))
        .sort();
}

describe('who reads the shell\'s changing state', () => {
    it('the registry\'s whole value: its own modules and UIContext alone', () => {
        expect(callersOf('useModalRegistry')).toEqual(['contexts/UIContext.tsx', 'contexts/useModalActions.ts']);
        expect(callersOf('useOptionalModalRegistry')).toEqual(['contexts/useModalActions.ts']);
    });

    it('which dialog is open (useModalState): the shell\'s dialog host and the request record\'s wrapper alone', () => {
        expect(callersOf('useModalState')).toEqual(['DashboardApp.tsx']);
        const shell = codeOf(readFileSync(join(ROOT, 'DashboardApp.tsx'), 'utf8'));
        expect(shell.match(/\buseModalState\s*\(/g)).toHaveLength(2);
    });

    it('the whole UI surface (useUI): no page and no shell layer, only SessionContext\'s provider', () => {
        expect(callersOf('useUI')).toEqual(['contexts/SessionContext.tsx']);
    });
});
