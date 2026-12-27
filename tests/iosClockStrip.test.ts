// @vitest-environment node
// The installed iOS app's clock, on the BUILT css (the project's own Tailwind 4 compiler).
//
// iOS reads `apple-mobile-web-app-status-bar-style` once, at launch, from the org's document: a dark org's is black-translucent
// (the white clock over the page), a light org's the default bar, and that document alone marks the body `data-org-ground`
// (api/index.ts; tests/splashThemeColour.test.ts holds the server's half). A member's own Light over a dark org cannot reach the
// tag, so in the installed iOS app alone a strip of the dark console's chrome sits under the white clock:
//   - only in an installed app (display-mode standalone) on iOS (-webkit-touch-callout, which no other engine supports);
//   - only on a tenant body wearing light whose org is dark (no `data-org-ground`): a light org's member has iOS's own bar;
//   - the strip is the top inset's height, fixed over everything, the dark chrome (THEME_CHROME), and takes no taps.
// Killed by: dropping either condition, the org-ground exclusion or the light ground in the selector; another colour; a strip
// that catches taps or sits under the outage layer.

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { THEME_CHROME } from '../lib/themeGround';
import { timeBudget } from './helpers/timeBudget';

const ROOT = join(__dirname, '..');
const SELECTOR = "body[data-tenant-surface][data-ground='light']:not([data-org-ground='light'])::before";

/** The body of the block whose `{` is at `open`. */
function blockAt(s: string, open: number): string {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === '{') depth++;
        if (s[i] === '}' && --depth === 0) return s.slice(open + 1, i);
    }
    throw new Error('unbalanced braces');
}

let built = '';
beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(['z-outage']).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}, timeBudget(60_000));

/** Every rule for `selector` in the built sheet, with the at-rules it sits inside (outermost first). */
function rulesFor(selector: string): Array<{ within: string[]; body: string }> {
    const out: Array<{ within: string[]; body: string }> = [];
    const walk = (s: string, within: string[]) => {
        let i = 0;
        while (i < s.length) {
            const open = s.indexOf('{', i);
            if (open < 0) break;
            const prelude = s.slice(i, open).replace(/^[\s;]*/, '').replace(/\s+/g, ' ').trim();
            const body = blockAt(s, open);
            if (prelude.startsWith('@')) walk(body, [...within, prelude]);
            else if (prelude === selector) out.push({ within, body: body.replace(/\s+/g, ' ').trim() });
            i = open + body.length + 2;
        }
    };
    walk(built, []);
    return out;
}

describe("the installed iOS app's clock: a dark chrome strip under it for a member's Light over a dark org", () => {
    it('one rule, inside the installed-app and iOS conditions, on a light tenant body whose org is dark', () => {
        const hits = rulesFor(SELECTOR);
        expect(hits).toHaveLength(1);
        const [{ within }] = hits;
        expect(within.some((w) => /^@media \(display-mode: ?standalone\)$/.test(w)), within.join(' | ')).toBe(true);
        expect(within.some((w) => /^@supports \(-webkit-touch-callout: ?none\)$/.test(w)), within.join(' | ')).toBe(true);
    });

    it('the strip is the top inset, fixed over every layer, the dark console chrome, and takes no taps', () => {
        const [{ body }] = rulesFor(SELECTOR);
        expect(body).toContain("content: ''");
        expect(body).toContain('position: fixed');
        expect(body).toMatch(/inset: 0 0 auto( 0)?;/);
        expect(body).toContain('height: var(--shell-inset-top)');
        expect(body).toContain(`background-color: ${THEME_CHROME}`);
        expect(body).toContain('z-index: calc(var(--z-index-outage) + 1)');
        expect(body).toContain('pointer-events: none');
        // the layer it rises over and the inset it is as tall as are declared in the built sheet
        expect(built).toMatch(/--z-index-outage: ?1000;/);
        expect(built).toMatch(/--shell-inset-top: ?env\(safe-area-inset-top, ?0px\);/);
    });

    it('no other rule draws on the clock: nothing else sits in the iOS installed-app conditions', () => {
        const all: string[] = [];
        const walk = (s: string, inApp: boolean) => {
            let i = 0;
            while (i < s.length) {
                const open = s.indexOf('{', i);
                if (open < 0) break;
                const prelude = s.slice(i, open).replace(/^[\s;]*/, '').replace(/\s+/g, ' ').trim();
                const body = blockAt(s, open);
                if (prelude.startsWith('@')) walk(body, inApp || /-webkit-touch-callout/.test(prelude));
                else if (inApp) all.push(prelude);
                i = open + body.length + 2;
            }
        };
        walk(built, false);
        expect(all).toEqual([SELECTOR, FOOT, SHELL_FOOT]);
    });
});

// The app's foot: iOS opens the installed app a status bar short and grows it only for a document a full screen tall. Killed by:
// dropping either condition (a browser tab's 100vh runs under its bars), the light org's exclusion (its app is that much shorter
// for good, so the page would scroll), dvh in place of vh (what the bug shortens).
const LIGHT_ORG_OUT = "body:not([data-org-ground='light'])";
const FOOT = LIGHT_ORG_OUT;
const SHELL_FOOT = `:root:has(${LIGHT_ORG_OUT} [data-shell-root]), ${LIGHT_ORG_OUT}:has([data-shell-root])`;

describe("the installed iOS app's foot: the document is a full screen tall, so the bottom bar meets the screen's edge", () => {
    it.each([[FOOT, ['min-height: 100vh']], [SHELL_FOOT, ['height: 100vh', 'overflow: hidden']]])('%s', (selector, wanted) => {
        const hits = rulesFor(selector);
        expect(hits).toHaveLength(1);
        const [{ within, body }] = hits;
        expect(within.some((w) => /^@media \(display-mode: ?standalone\)$/.test(w)), within.join(' | ')).toBe(true);
        expect(within.some((w) => /^@supports \(-webkit-touch-callout: ?none\)$/.test(w)), within.join(' | ')).toBe(true);
        expect(body.split(';').map((d) => d.trim()).filter(Boolean)).toEqual(wanted);
    });

    it('the member shell is what the rule names', () => {
        expect(readFileSync(join(ROOT, 'DashboardApp.tsx'), 'utf8')).toMatch(/h-dvh[^"]*" data-shell-root=""/);
    });
});
