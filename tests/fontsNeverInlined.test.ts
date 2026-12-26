import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import viteConfig from '../vite.config';

// =============================================================================
// No font file is inlined into the stylesheet
// =============================================================================
// Under Vite's 4 kB default, nine small JetBrains Mono subsets (cyrillic-ext, woff and woff2, and vietnamese woff2) went into the
// one render-blocking stylesheet as base64 (27,760 characters): a real build measured index.css at 566.37 kB, 107.51 kB gz,
// and 539.15 kB, 87.21 kB gz once they are files. A face a page draws only when it meets those letters is fetched only then,
// and the service worker keeps it with the other built fonts (api/sw.ts, FONT_FILE). Every other asset keeps Vite's default.

type InlineLimit = (file: string, content: Buffer) => boolean | undefined;
const config = (typeof viteConfig === 'function'
    ? (viteConfig as (env: { mode: string; command: string }) => unknown)({ mode: 'production', command: 'build' })
    : viteConfig) as { build: { assetsInlineLimit?: number | InlineLimit } };
const limit = config.build.assetsInlineLimit;
const asked = (file: string) => (typeof limit === 'function' ? limit(file, Buffer.alloc(100)) : limit);

describe('the build inlines no font', () => {
    it('a woff2 or woff file of any size is never inlined', () => {
        expect(typeof limit).toBe('function');
        for (const file of [
            '/repo/node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-cyrillic-ext-400-normal.woff2',
            '/repo/node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-cyrillic-ext-400-normal.woff',
            '/repo/node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-vietnamese-700-normal.woff2',
        ]) expect(asked(file)).toBe(false);
    });

    it('nor a font of any other kind: the CSP\'s font-src is \'self\' alone', () => {
        for (const file of ['/repo/fonts/face.ttf', '/repo/fonts/face.otf', '/repo/fonts/face.eot', '/repo/fonts/FACE.TTF']) expect(asked(file)).toBe(false);
    });

    it('every other asset is left to the default (undefined)', () => {
        for (const file of ['/repo/assets/mark.svg', '/repo/assets/hero.png']) expect(asked(file)).toBeUndefined();
    });

    it('the service worker keeps the built fonts that now load as files', () => {
        const sw = readFileSync(join(process.cwd(), 'api/sw.ts'), 'utf8');
        const m = /const FONT_FILE = \/(.+)\/;/.exec(sw);
        expect(m).not.toBeNull();
        // The source holds the pattern inside a template literal, its backslashes doubled.
        const fontFile = new RegExp((m as RegExpExecArray)[1].replace(/\\\\/g, '\\'));
        for (const name of ['jetbrains-mono-cyrillic-ext-400-normal-Zz9.woff2', 'jetbrains-mono-cyrillic-ext-500-normal-Zz9.woff', 'jetbrains-mono-vietnamese-700-normal-Zz9.woff2']) {
            expect(fontFile.test(`/assets/${name}`)).toBe(true);
        }
    });
});
