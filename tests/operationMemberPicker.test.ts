import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// =============================================================================
// MemberPicker — the props that decide whether a flat picker works
// =============================================================================
// MemberPicker is the dispatch and roster pickers' shared list. Two props carry the flat (not duty-grouped)
// layout, and both fail SILENTLY if dropped:
//
//   groupByDuty={false} — MemberPicker's default layout splits on-duty from a
//     collapsed off-duty expander whose rows render as OffDutyRow, which has NO
//     onToggle and therefore cannot be selected at all.
//
//   excludeIds — members already on a list must not be offered again.
//
// (An operation's "Add people" is its own picker since the Operations rework: add, or add and seat, in one
// step per row. Its behaviour is tests/opRosterPanel.test.tsx.)
//
// A type check cannot catch either: both props are optional by design, because
// DispatchModal and AddResponderModal rely on the defaults.
//
// This is a source scan, so it asserts the scan actually matched something
// before asserting anything about the contents — an unanchored scan that
// silently matches nothing is the failure mode this repo has already shipped
// once (see the comment-stripper that matched zero CRLF files).

const readRaw = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

/**
 * Source with comments removed.
 *
 * REQUIRED, not tidiness. The first version of this file asserted
 * `toMatch(/groupByDuty=\{false\}/)` against the raw source — and passed even with
 * the prop deleted from the JSX, because the modal's own doc comment contains the
 * string `groupByDuty={false}` while explaining why it is there. A scan that can
 * be satisfied by the prose describing the pattern tests nothing.
 *
 * Only whole-line `//` comments are stripped, so a `https://` inside code is safe.
 * Repo files are CRLF, so normalise before matching — `.` does not match `\r`.
 */
function stripComments(src: string): string {
    const noBlocks = src.replace(/\/\*[\s\S]*?\*\//g, '');
    return noBlocks
        .split('\n')
        .filter(line => !/^\s*\/\//.test(line))
        .join('\n');
}

const read = (rel: string) => {
    const raw = readRaw(rel).split('\r\n').join('\n');
    const code = stripComments(raw);
    // The stripper must actually strip: every file scanned here carries a doc
    // comment, so a no-op stripper means the regex above stopped matching and
    // every assertion below silently reverts to scanning prose again.
    if (code.length >= raw.length) {
        throw new Error(`stripComments removed nothing from ${rel} — the scan would be vacuous`);
    }
    return code;
};

const PICKER = 'components/shared/MemberPicker.tsx';
const DISPATCH = 'components/modals/DispatchModal.tsx';

describe('MemberPicker exposes the props the operation picker depends on', () => {
    const src = read(PICKER);

    it('the file was actually read, and comments are stripped', () => {
        expect(src.length).toBeGreaterThan(500);
        expect(src).toContain('export interface MemberPickerProps');
        // Prose that mentions the props must not be able to satisfy the scans below.
        expect(src).not.toContain('Dispatch asks');
    });

    it('declares groupByDuty and excludeIds as OPTIONAL props', () => {
        // Optional matters: making either required would break DispatchModal and
        // AddResponderModal, which deliberately use the defaults.
        expect(src).toMatch(/groupByDuty\?:\s*boolean/);
        expect(src).toMatch(/excludeIds\?:\s*Set<number>/);
    });

    it('defaults groupByDuty to true so the dispatch layout is unchanged', () => {
        expect(src).toMatch(/groupByDuty\s*=\s*true/);
    });

    it('collapses the off-duty section away entirely when flat', () => {
        // totalOffDuty gates the whole off-duty block. If it stops respecting
        // groupByDuty the expander reappears in flat mode, showing unselectable
        // rows beneath a list that already contains those same people.
        expect(src).toMatch(/const totalOffDuty = groupByDuty \?/);
    });

    it('applies excludeIds before grouping, so counts reflect what is selectable', () => {
        expect(src).toMatch(/selectableMembers/);
        expect(src).toMatch(/excludeIds\s*&&\s*excludeIds\.size\s*>\s*0/);
    });
});

describe('the dispatch picker is left untouched', () => {
    const src = read(DISPATCH);

    it('the file was actually read, and comments are stripped', () => {
        expect(src.length).toBeGreaterThan(500);
        expect(src).toMatch(/<MemberPicker/);
    });

    it('still relies on the grouped default', () => {
        // Dispatch asks "who can respond right now", so duty grouping is correct
        // there. If this ever starts passing groupByDuty, that was a mistake.
        expect(src).not.toMatch(/groupByDuty/);
    });
});
