// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import postcss from 'postcss';
import ToastHost from '../components/shared/ui/surface/Toast';
import TopBar from '../components/shared/ui/surface/TopBar';

// =============================================================================
// With `viewport-fit=cover` (tests/viewportMeta.test.ts) the page runs under a phone's home indicator, so every layer
// pinned to the foot of the screen keeps its controls above it: a fixed layer offsets by `max(its own offset,
// var(--shell-inset-bottom))`, a sticky bar pads by `var(--bar-inset-bottom)`. The insets are tokens on :root in
// styles/surfaces.css, read from env(safe-area-inset-*), zero on a desktop. The bar's token is the inset, except inside a
// full-screen view's <main>, which already pads its foot clear of the indicator (so a bar there is not lifted twice), and
// a dialog sets it back (it meets the screen's foot wherever it is mounted).
//
// A RATCHET over components/** and DashboardApp.tsx: every class string that pins a layer (`sticky` or `fixed`, under any
// variant) to a `bottom-*` edge must carry its inset, a fixed layer the screen's and a sticky bar the bar's. The few frozen
// below are counted exactly per file, so the list can only shrink: fix one and lower its count. Comments are masked
// CRLF-safely before the scan. The top edge has its own ratchet: a fixed layer pinned to the top of the screen, or a
// full-screen one that starts its content at the top, clears the status bar and the notch (`--shell-inset-top`).
// =============================================================================

afterEach(cleanup);

const repoRoot = path.resolve(__dirname, '..');
const SCREEN_INSET = /--shell-inset-bottom|safe-area-inset-bottom/;
const BAR_INSET = /var\(--bar-inset-bottom\)/;

/** Exempt, counted per file (a missing file counts as fixed). */
const FROZEN: Record<string, { count: number; why: string }> = {
    'components/shared/ui/surface/FacetMenu.tsx': { count: 1, why: 'a decorative fade at the foot of a menu\'s own scroller, not of the screen' },
    'components/shared/ui/surface/FilterSheet.tsx': { count: 1, why: 'a decorative fade at the foot of the sheet\'s own scroller, not of the screen' },
};

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...walk(p));
        else if (/\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
}

/** Block and line comments blanked, CRLF-safe; string contents kept. */
function maskComments(src: string): string {
    return src.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length));
}

/** Every line of the source whose classes pin a layer to the bottom edge. By line, not by quote pairing: an apostrophe in
 *  JSX text would pair the wrong quotes and hide a class string (a class string is one line in this tree). */
function bottomPinned(src: string): string[] {
    const out: string[] = [];
    for (const line of maskComments(src).split('\n')) {
        const bases = line.split(/[\s'"`{}(),]+/).map((t) => t.replace(/^(?:[^\s:[\]]+:)+/, ''));
        if (bases.some((b) => b === 'sticky' || b === 'fixed') && bases.some((b) => /^bottom-/.test(b))) out.push(line.trim());
    }
    return out;
}

/** A fixed layer sits on the screen, so it clears the screen's inset; a sticky bar sits in a scroller, so it takes the bar's. */
function clears(line: string): boolean {
    const fixed = line.split(/[\s'"`{}(),]+/).map((t) => t.replace(/^(?:[^\s:[\]]+:)+/, '')).includes('fixed');
    return fixed ? SCREEN_INSET.test(line) : BAR_INSET.test(line);
}

const scanned = [...walk(path.join(repoRoot, 'components')), path.join(repoRoot, 'DashboardApp.tsx')];

describe('every layer pinned to the foot of the screen clears the home indicator', () => {
    it('the scanner bites: a bare bar is caught, a bar with the inset is not', () => {
        expect(bottomPinned(`<div className="sticky bottom-0 px-4 py-3">`)).toHaveLength(1);
        expect(bottomPinned(`cx('max-sm:sticky max-sm:bottom-0 px-5')`)).toHaveLength(1);
        expect(bottomPinned(`<div className="fixed top-0 inset-x-0">`)).toHaveLength(0);
        const fine = bottomPinned(`<div className="sticky bottom-0 py-3 pb-[max(0.75rem,var(--bar-inset-bottom))]">`);
        expect(fine).toHaveLength(1);
        expect(fine.every(clears)).toBe(true);
        expect(bottomPinned(`<div className="fixed bottom-[max(1rem,var(--shell-inset-bottom))]">`).every(clears)).toBe(true);
        // A sticky bar on the screen's inset is lifted twice in a full-screen view; a fixed layer on the bar's misses it there.
        expect(bottomPinned(`<div className="sticky bottom-0 pb-[max(0.75rem,var(--shell-inset-bottom))]">`).every(clears)).toBe(false);
        expect(bottomPinned(`<div className="fixed bottom-[max(1rem,var(--bar-inset-bottom))]">`).every(clears)).toBe(false);
    });

    it('no sticky or fixed bottom layer in components lacks the inset (the frozen list aside)', () => {
        const bare: string[] = [];
        const frozenSeen: Record<string, number> = {};
        for (const file of scanned) {
            const rel = path.relative(repoRoot, file).split(path.sep).join('/');
            const missing = bottomPinned(readFileSync(file, 'utf8')).filter((l) => !clears(l));
            if (!missing.length) continue;
            if (FROZEN[rel]) frozenSeen[rel] = missing.length;
            else bare.push(...missing.map((l) => `${rel}: ${l.slice(0, 120)}`));
        }
        expect(bare).toEqual([]);
        for (const [rel, { count }] of Object.entries(FROZEN)) {
            if (!existsSync(path.join(repoRoot, rel))) continue;
            expect(frozenSeen[rel] ?? 0, `${rel}: lower its frozen count`).toBe(count);
        }
    });

    it('the insets are the platform\'s safe-area edges, zero where there are none', () => {
        const values: Record<string, string> = {};
        postcss.parse(readFileSync(path.join(repoRoot, 'styles', 'surfaces.css'), 'utf8')).walkRules(':root', (r) => {
            r.walkDecls(/^--shell-inset-/, (d) => { values[d.prop] = d.value; });
        });
        for (const edge of ['top', 'bottom', 'left', 'right']) expect(values[`--shell-inset-${edge}`]).toBe(`env(safe-area-inset-${edge}, 0px)`);
    });

    it('a sticky bar\'s inset is the home indicator\'s by default (a full-screen <main> zeroes it, a dialog sets it back)', () => {
        let bar: string | null = null;
        postcss.parse(readFileSync(path.join(repoRoot, 'styles', 'surfaces.css'), 'utf8')).walkDecls('--bar-inset-bottom', (d) => {
            if ((d.parent as { selector?: string }).selector === ':root') bar = d.value;
        });
        expect(bar).toBe('var(--shell-inset-bottom)');
    });

    it('the toast stack sits above the home indicator, and above the bottom bar on a phone', () => {
        const { container } = render(React.createElement(ToastHost, {
            toasts: [{ id: 't1', message: 'Saved', variant: 'success', durationMs: 5000, persistent: true, createdAt: 0 }],
            onDismiss: () => undefined,
        }));
        const host = container.firstElementChild as HTMLElement;
        expect(host.classList).toContain('fixed');
        // And above the phone's radio dock line while it shows (--dock-line-h, zero otherwise).
        expect(host.classList).toContain('bottom-[max(calc(1rem+var(--shell-bottom-nav,0px)+var(--dock-line-h,0px)),var(--shell-inset-bottom))]');
    });

    it('the page makes room for the phone\'s radio dock line while it shows, and only then', () => {
        let raised: string | null = null;
        let base: string | null = null;
        postcss.parse(readFileSync(path.join(repoRoot, 'styles', 'surfaces.css'), 'utf8')).walkDecls('--dock-line-h', (d) => {
            const sel = (d.parent as { selector?: string }).selector;
            if (sel === ':root') base = d.value;
            if (sel === ':root:has([data-dock-line])') raised = d.value;
        });
        expect(base).toBe('0px');
        // Until the line measures itself (tests/radioDockWidget.test.tsx), the room is the line with two nets: the header row
        // (11 + 18 + 11 + a 1px rule), the body (11 + the 20px push-to-talk row + the 8px gap + the 15px headphones line + 11),
        // the card's 2px border: 108px, over its 0.75rem (12px) offset from the screen's foot.
        const rem = /^(\d+(?:\.\d+)?)rem$/.exec(String(raised));
        expect(rem, String(raised)).not.toBeNull();
        expect(Number(rem![1]) * 16).toBeGreaterThanOrEqual(11 + 18 + 11 + 1 + 11 + 20 + 8 + 15 + 11 + 2 + 12);
        // Raised on the document's root, so a layer portalled out of the shell (the tactical board's sheet) reads it too.
        document.body.innerHTML = '<div data-shell-root=""><main></main></div>';
        expect(document.documentElement.matches(':root:has([data-dock-line])')).toBe(false);
        document.body.innerHTML = '<div data-shell-root=""><main></main><div data-dock-line=""></div></div>';
        expect(document.documentElement.matches(':root:has([data-dock-line])')).toBe(true);
        document.body.innerHTML = '';
    });
});

/** The top edge, counted per file like the foot (a missing file counts as fixed). */
const TOP_INSET = /--shell-inset-top|safe-area-inset-top/;
const TOP_FROZEN: Record<string, { count: number; why: string }> = {
    'components/public/DoorShell.tsx': { count: 1, why: 'a skip link, drawn only while it has the keyboard\'s focus' },
    'components/shared/ui/surface/MemberChip.tsx': { count: 1, why: 'one line, two branches: a native peek placed by script (fixed) or below its chip (top-full)' },
    'components/shared/ui/surface/SubjectChip.tsx': { count: 1, why: 'one line, two branches: a native peek placed by script (fixed) or below its chip (top-full)' },
};

const classBases = (line: string) => line.split(/[\s'"`{}(),]+/).map((t) => t.replace(/^(?:[^\s:[\]]+:)+/, ''));

/** Every line whose classes pin a fixed layer to the top of the screen (`top-*`), or cover the screen (`inset-0`) with a
 *  layout that starts at the top: laid out (flex, grid, a scroller or padding) and not centred on the vertical axis. A
 *  scrim (no layout) and a centred dialog's backdrop are not. */
function topPinned(src: string): string[] {
    const out: string[] = [];
    for (const line of maskComments(src).split('\n')) {
        const b = classBases(line);
        if (!b.includes('fixed')) continue;
        const top = b.some((t) => /^top-/.test(t));
        if (!top) {
            if (!b.includes('inset-0')) continue;
            const laidOut = b.some((t) => /^(?:flex|grid|overflow-y-auto)$|^p[ty]?-/.test(t));
            const centred = b.includes('flex-col') ? b.some((t) => t === 'justify-center' || t === 'justify-end') : b.some((t) => t === 'items-center' || t === 'items-end');
            if (!laidOut || centred) continue;
        }
        out.push(line.trim());
    }
    return out;
}

describe('every layer pinned to the top of the screen clears the status bar and the notch', () => {
    it('A sticky TopBar (the portal and the operator) clears it too, its own height kept; a bar that is not sticky adds nothing', () => {
        const sticky = render(React.createElement(TopBar, { sticky: true, brand: 'x' })).container.querySelector('header')!;
        expect(sticky.classList).toContain('pt-[var(--shell-inset-top)]');
        expect(sticky.classList).toContain('box-content');
        cleanup();
        const flat = render(React.createElement(TopBar, { brand: 'x' })).container.querySelector('header')!;
        expect(flat.className).not.toMatch(TOP_INSET);
    });

    it('the scanner bites: a bare top layer or a full sheet laid out from the top is caught; a scrim and a centred backdrop are not', () => {
        expect(topPinned(`<div className="fixed top-0 inset-x-0 z-toast flex justify-center px-4">`)).toHaveLength(1);
        expect(topPinned(`cx('fixed top-[72px] left-1/2 z-live')`)).toHaveLength(1);
        expect(topPinned(`<div className="fixed inset-0 z-sheet flex flex-col bg-chrome">`)).toHaveLength(1);
        expect(topPinned(`<div className="fixed inset-0 z-outage overflow-y-auto">`)).toHaveLength(1);
        expect(topPinned(`<div className="fixed inset-0 bg-ground/75 z-90">`)).toHaveLength(0);
        expect(topPinned(`<div className="fixed inset-0 z-modal flex items-center justify-center p-4">`)).toHaveLength(0);
        expect(topPinned(`<div className="fixed inset-0 flex flex-col items-center justify-center p-6">`)).toHaveLength(0);
        expect(topPinned(`<div className="fixed bottom-0 inset-x-0">`)).toHaveLength(0);
        expect(topPinned(`<div className="fixed top-[calc(5rem+var(--shell-inset-top))] right-6">`).every((l) => TOP_INSET.test(l))).toBe(true);
    });

    it('no fixed top layer in components lacks the top inset (the frozen list aside)', () => {
        const bare: string[] = [];
        const frozenSeen: Record<string, number> = {};
        for (const file of scanned) {
            const rel = path.relative(repoRoot, file).split(path.sep).join('/');
            const missing = topPinned(readFileSync(file, 'utf8')).filter((l) => !TOP_INSET.test(l));
            if (!missing.length) continue;
            if (TOP_FROZEN[rel]) frozenSeen[rel] = missing.length;
            else bare.push(...missing.map((l) => `${rel}: ${l.slice(0, 120)}`));
        }
        expect(bare).toEqual([]);
        for (const [rel, { count }] of Object.entries(TOP_FROZEN)) {
            if (!existsSync(path.join(repoRoot, rel))) continue;
            expect(frozenSeen[rel] ?? 0, `${rel}: lower its frozen count`).toBe(count);
        }
    });
});
