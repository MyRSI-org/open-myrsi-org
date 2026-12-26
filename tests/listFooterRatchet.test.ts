import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// =============================================================================
// One list footer: "The styling of service requests lists is preferred."
// =============================================================================
// The kit Pager IS Service requests' bar: a box of its own under the list, rounded, ruled all round (`PAGER_BAR`). A
// caller places it (a margin) and never draws it: a Pager's className holds layout only, so no list grows a footer of
// its own again (square corners, a top rule, a padding of its own).
//
// `docked` keeps the old foot strip for the lists whose Pager still sits inside their card (a board panel, a debrief
// card, the screens a sibling lane holds tonight). This is a RATCHET: those uses are frozen below and the frozen counts
// must equal the real ones, so the list can only shrink. A lane that moves a list's Pager out under its card drops
// `docked` and LOWERS the count here.
//
// Comments are masked (CRLF-safe) so a comment naming the prop does not count. `describe('the scanner bites')` pins
// each rule on a fixture, both ways.

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

/** Files still drawing the foot strip, and how many times. Lower it as a list moves; never raise it. */
const FROZEN_DOCKED: Readonly<Record<string, number>> = {
    'components/views/academy/records/RecordsPage.tsx': 2,
    'components/views/academy/runs/runParts.tsx': 1,
    'components/views/account/MyReports.tsx': 1,
    'components/views/alliances/shared/allianceParts.tsx': 1,
    'components/views/broadcasts/BroadcastsView.tsx': 1,
    'components/views/broadcasts/PastNotices.tsx': 1,
    'components/views/finances/ledger/LedgerPage.tsx': 1,
    'components/views/finances/money/MoneySection.tsx': 1,
    'components/views/fleet/groups/GroupsReading.tsx': 2,
    'components/views/fleet/hangar/HangarPage.tsx': 1,
    'components/views/fleet/overview/OverviewPage.tsx': 1,
    'components/views/operations/debrief/LedgerPayout.tsx': 1,
    'components/views/operations/debrief/OnTheNet.tsx': 1,
    'components/views/operations/debrief/WhoFlew.tsx': 1,
    'components/views/operations/run/CommanderWall.tsx': 1,
    'components/views/operations/run/OpsLog.tsx': 2,
    'components/views/quartermaster/record/QRecordBody.tsx': 1,
};

/** A Pager's className may place it, never draw it: margins only. */
const LAYOUT_ONLY = /^-?m[trblxy]?-(\d+(\.\d+)?|px|auto|\[[^\]]+\])$/;

/** Comments out, line breaks kept (CRLF-safe), strings left alone. */
export function maskComments(src: string): string {
    return src.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length));
}

export interface PagerUse { docked: boolean; className: string | null; dynamicClass: boolean }

/** Every `<Pager` / `<CursorPager` opening tag in a source: whether it is docked and what its className holds. */
export function pagerUses(src: string): PagerUse[] {
    const s = maskComments(src);
    const out: PagerUse[] = [];
    const re = /<(Pager|CursorPager)\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
        let j = m.index; let brace = 0;
        for (; j < s.length; j++) {
            const c = s[j];
            if (c === '{') brace++;
            else if (c === '}') brace--;
            else if (c === '>' && brace === 0 && s[j - 1] !== '=') break;
        }
        const tag = s.slice(m.index, j + 1);
        const literal = /\bclassName="([^"]*)"/.exec(tag);
        out.push({
            docked: /\sdocked(?=[\s/>={])/.test(tag) && !/\sdocked=\{false\}/.test(tag),
            className: literal ? literal[1] : null,
            dynamicClass: /\bclassName=\{/.test(tag) && !/\bclassName=\{className\}/.test(tag),
        });
    }
    return out;
}

/** The classes on a non-docked Pager that draw it (anything but a margin). */
export function drawnClasses(use: PagerUse): string[] {
    if (use.docked || use.className === null) return [];
    return use.className.split(/\s+/).filter((c) => c !== '' && !LAYOUT_ONLY.test(c));
}

function walk(dir: string, acc: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, acc);
        else if (/\.tsx$/.test(e.name)) acc.push(p);
    }
    return acc;
}

// The kit's own files define and demonstrate it.
const KIT = /^components\/shared\/ui\/surface\/Pager\.tsx$|^components\/shared\/CursorPager\.tsx$/;

function scan() {
    const docked: Record<string, number> = {};
    const drawn: string[] = [];
    for (const file of walk(path.join(repoRoot, 'components'))) {
        const rel = path.relative(repoRoot, file).split(path.sep).join('/');
        if (KIT.test(rel)) continue;
        for (const use of pagerUses(readFileSync(file, 'utf8'))) {
            if (use.docked) docked[rel] = (docked[rel] ?? 0) + 1;
            const bad = drawnClasses(use);
            if (bad.length > 0) drawn.push(`${rel}: ${bad.join(' ')}`);
            if (!use.docked && use.dynamicClass) drawn.push(`${rel}: a computed className`);
        }
    }
    return { docked, drawn };
}

describe('one list footer: the kit Pager is the bar, a caller only places it', () => {
    const { docked, drawn } = scan();

    it('no Pager outside the kit draws its own footer (a className holds margins only)', () => {
        expect(drawn, 'A Pager drew its own footer: drop the classes, the bar is the kit\'s (PAGER_BAR)').toEqual([]);
    });

    it('the foot strip (`docked`) is frozen per file and only ever shrinks', () => {
        for (const [file, n] of Object.entries(docked)) {
            expect(n, `${file}: NEW docked Pager: move it out under its card as the kit bar instead`).toBeLessThanOrEqual(FROZEN_DOCKED[file] ?? 0);
        }
        // A lane that moved a list lowers its frozen count, so the list can only shrink (stale lines fail).
        for (const [file, n] of Object.entries(FROZEN_DOCKED)) {
            expect(docked[file] ?? 0, `${file}: fewer docked Pagers than frozen: lower FROZEN_DOCKED`).toBe(n);
        }
    });

    it('the frozen list is at most its size at 5 (21 uses in 18 files)', () => {
        expect(Object.values(FROZEN_DOCKED).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(21);
        expect(Object.keys(FROZEN_DOCKED).length).toBeLessThanOrEqual(18);
    });
});

describe('the scanner bites', () => {
    it('a drawn className is caught; a margin is not; a docked one is counted, not judged', () => {
        expect(drawnClasses(pagerUses('<Pager page={1} pages={2} className="rounded-xl border border-line" />')[0])).toEqual(['rounded-xl', 'border', 'border-line']);
        expect(drawnClasses(pagerUses('<Pager page={1} pages={2} className="mt-3" />')[0])).toEqual([]);
        expect(drawnClasses(pagerUses('<Pager\r\n  page={1}\r\n  className="-mt-px md:mt-2"\r\n/>')[0])).toEqual(['md:mt-2']);
        const d = pagerUses('<Pager docked page={1} pages={2} className="border-t border-line-2" />')[0];
        expect(d.docked).toBe(true);
        expect(drawnClasses(d)).toEqual([]);
        expect(pagerUses('<CursorPager pages={p} docked />')[0].docked).toBe(true);
        expect(pagerUses('<Pager docked={false} page={1} />')[0].docked).toBe(false);
        expect(pagerUses('<Pager page={1} className={cx("border-t", x)} />')[0].dynamicClass).toBe(true);
    });

    it('a comment naming the prop is not a use', () => {
        expect(pagerUses('// <Pager docked page={1} />\r\n/* <Pager docked /> */')).toEqual([]);
    });
});
