import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The threat word with its colour (StandingMark), how sure the file is (ConfidencePips), a subject as a chip with its
// peek (SubjectChip, MemberChip's twin), a span of time as a rail (WindowRail) and the dial's needle. Each rule is
// pinned by a behaviour that fails when it is undone.
//   - a reading that could not be taken says "Not checked", never Unknown.
//   - rose is risk's alone (Hostile), and the word always travels with its colour;
//   - one word per subject for the whole org: no part says a reader's own word.
//   - the chip links only for a viewer who may open Intelligence AND read a file (intel:view), only by id, never a handle,
//     never fetches, and is named by what it says (the handle and its threat word);
//   - the six words are six hues (Hostile risk, Caution the caution orange, Watch warn, Unknown dim, Clear info,
//     Trusted ok), each a solid dot, keyed by the standing (the vocabulary's Clear stays ok for Fleet), the orange
//     worn by Caution alone, and a classification is never cut.
//   - the peek's last row is led by "Open the full file";
//   - a window rail says what the clock says (Starts, the caller's word, Went dark) and dates read as a person writes them;
//   - the pulse and the scan are asked for and fold under reduced motion (CSS); the needle is decoration.
// =============================================================================

const h = vi.hoisted(() => ({
    gate: { hasPermission: (_p: string) => false, isClient: false, features: {}, governmentsEnabled: false } as {
        hasPermission: (p: string) => boolean; isClient: boolean; features: Record<string, { enabled?: boolean }>; governmentsEnabled: boolean;
    },
    openIntel: vi.fn(),
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => h.gate }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: h.openIntel }) }));

import StandingMark from '../components/shared/ui/surface/StandingMark';
import ConfidencePips from '../components/shared/ui/surface/ConfidencePips';
import SubjectChip from '../components/shared/ui/surface/SubjectChip';
import { SubjectChipGateContext } from '../components/shared/ui/surface/subjectChipGate';
import { ChipLinksProvider } from '../components/layout/ChipLinksProvider';
import WindowRail from '../components/shared/ui/surface/WindowRail';
import Dial from '../components/shared/ui/surface/Dial';
import IntelligenceKitPreview from '../components/shared/ui/surface/IntelligenceKitPreview';
import { STANDING_KEYS, STANDING_HUE, standingHue, CONFIDENCE_STEPS, railMeasure, railWhen, timeLeftWords, standingWord, confidenceFill, isSubjectId, markingBreaks, subjectHref } from '../components/shared/ui/surface/intelMeasure';
import { subjectChipLinks } from '../components/shared/ui/surface/subjectChipGate';
import { resolveStatus } from '../lib/statusVocabulary';

const ID = '3F2A1C4D-5E6F-4A7B-8C9D-0E1F2A3B4C5D';
const id = ID.toLowerCase();

beforeEach(() => {
    h.gate = { hasPermission: () => false, isClient: false, features: {}, governmentsEnabled: false };
    h.openIntel.mockReset();
});
afterEach(cleanup);

describe('StandingMark', () => {
    // Six words, six hues, as 1a and 12a draw them.
    const HUE: Record<string, string> = { hostile: 'risk', caution: 'caution', watch: 'warn', unknown: 'dim', clear: 'info', trusted: 'ok' };
    /** The utility a hue is drawn with (neutral is the quiet ink, mute). */
    const ink = (hue: string) => (hue === 'neutral' ? 'mute' : hue);

    it('the six words, each in its own hue with a solid dot of that hue beside it', () => {
        for (const k of STANDING_KEYS) {
            const { container, unmount } = render(<StandingMark standing={k} />);
            const mark = container.querySelector('[data-standing]')!;
            const dot = container.querySelector('[data-standing-dot]')!;
            expect(mark.getAttribute('data-standing')).toBe(k);
            expect(mark.textContent).toBe(standingWord(k));
            expect(mark.getAttribute('data-tone'), k).toBe(HUE[k]);
            // The word and the dot wear the hue: text-<hue> on the word's line, a filled bg-<hue> dot, never a ring.
            expect(dot.parentElement!.className.split(/\s+/), k).toContain(`text-${ink(HUE[k])}`);
            expect(dot.getAttribute('data-standing-dot'), k).toBe('solid');
            expect(dot.className.split(/\s+/), k).toContain(`bg-${ink(HUE[k])}`);
            expect(dot.className, k).not.toMatch(/\bborder/);
            // Each word is still a known word app-wide (a chip that says it never reads Unknown).
            expect(resolveStatus(standingWord(k)).registered, k).toBe(true);
            unmount();
        }
    });

    it('six standings, six distinct hues by key; Clear is info here while the vocabulary\'s Clear stays ok', () => {
        expect(STANDING_HUE).toEqual(HUE);
        expect(new Set(STANDING_KEYS.map((k) => STANDING_HUE[k])).size).toBe(6);
        const drawn = STANDING_KEYS.map((k) => {
            const { container, unmount } = render(<StandingMark standing={k} />);
            const tone = container.querySelector('[data-standing]')!.getAttribute('data-tone');
            unmount();
            return tone;
        });
        expect(new Set(drawn).size).toBe(6);
        // The standing map is the kit's own: Fleet's "Clear" (a hull clear to fly) keeps the vocabulary's ok, and the
        // vocabulary's Caution is untouched, while the threat words wear blue and the orange.
        expect(STANDING_HUE.clear).toBe('info');
        expect(resolveStatus('Clear').tone).toBe('ok');
        expect(STANDING_HUE.caution).toBe('caution');
        expect(resolveStatus('Caution').tone).toBe('warn');
        // Anything that is not a standing is neutral (Not checked), never one of the six's hues by accident.
        for (const v of [null, undefined, 'bogus', 'Clear', 'CAUTION']) expect(standingHue(v), String(v)).toBe('neutral');
    });

    it('the orange is Caution\'s alone: no other mark (Not checked included) carries a caution utility', () => {
        for (const k of [...STANDING_KEYS, null]) {
            const { container, unmount } = render(<StandingMark standing={k} size="lg" />);
            expect(/\b(text|bg|border)-caution\b/.test(container.innerHTML), String(k)).toBe(k === 'caution');
            unmount();
        }
    });

    it('a reading that could not be taken is "Not checked", never Unknown, with a hollow dot', () => {
        for (const v of [null, undefined, 'bogus', 'UNKNOWN ', 'Hostile']) {
            const { container, unmount } = render(<StandingMark standing={v as never} size="lg" />);
            const mark = container.querySelector('[data-standing]')!;
            expect(mark.textContent, String(v)).toBe('Not checked');
            expect(mark.textContent).not.toMatch(/unknown/i);
            expect(mark.getAttribute('data-standing')).toBe('not-checked');
            expect(container.querySelector('[data-standing-dot]')?.getAttribute('data-standing-dot')).toBe('hollow');
            // A dashed ring, the only ring a mark wears (every standing is a solid dot).
            expect(container.querySelector('[data-standing-dot]')?.className).toContain('border-dashed');
            expect(container.querySelector('[data-standing-dot]')?.className).not.toMatch(/\bbg-(?!transparent)/);
            unmount();
        }
        // "Not checked" is registered quiet (rose and amber are threat words here); the hollow dot sets it apart from Unknown.
        expect(resolveStatus('Not checked')).toEqual({ word: 'Not checked', tone: 'neutral', registered: true });
    });

    it('Unknown is a verdict in its own quieter grey (dim), never Not checked\'s mute and never Clear\'s blue', () => {
        const { container, unmount } = render(<><StandingMark standing="unknown" /><StandingMark standing={null} /><StandingMark standing="clear" /></>);
        const [unknown, notChecked, clear] = [...container.querySelectorAll('[data-standing]')];
        const word = (m: Element) => m.querySelector('[data-standing-dot]')!.parentElement!.className.split(/\s+/);
        expect(word(unknown)).toContain('text-dim');
        expect(unknown.querySelector('[data-standing-dot]')!.className.split(/\s+/)).toContain('bg-dim');
        expect(word(notChecked)).toContain('text-mute');
        expect(word(notChecked)).not.toContain('text-dim');
        expect(word(clear)).toContain('text-info');
        unmount();
    });

    it('rose is risk\'s alone: only Hostile wears a rose or red hue (never Not checked), and every mark says its word', () => {
        for (const k of [...STANDING_KEYS, null]) {
            const { container, unmount } = render(<StandingMark standing={k} size="lg" />);
            const html = container.innerHTML;
            expect(/\b(text|bg|border)-(risk|alert)\b/.test(html), String(k)).toBe(k === 'hostile');
            expect(container.textContent?.trim().length, String(k)).toBeGreaterThan(0);
            unmount();
        }
    });

    it('the one pulse: only a Hostile mark that is asked for breathes', () => {
        const { container, rerender } = render(<StandingMark standing="hostile" live />);
        expect(container.querySelector('[data-live]')).not.toBeNull();
        expect(container.querySelector('[data-standing-dot]')?.className).toContain('motion-safe:animate-pulse-live');
        rerender(<StandingMark standing="caution" live />);
        expect(container.querySelector('[data-live]')).toBeNull();
        expect(container.querySelector('[data-standing-dot]')?.className).not.toContain('animate-pulse-live');
        rerender(<StandingMark standing="hostile" />);
        expect(container.querySelector('[data-standing-dot]')?.className).not.toContain('animate-pulse-live');
    });

    it('a detail line rides under the word, the caller\'s words', () => {
        render(<StandingMark standing="hostile" size="lg" detail="Computed · score 7 of 6" />);
        expect(screen.getByText('Computed · score 7 of 6')).toBeInTheDocument();
    });
});

describe('ConfidencePips', () => {
    it('four steps fill one to four pips; one image to a screen reader, said in words', () => {
        CONFIDENCE_STEPS.forEach((step, i) => {
            const { container, unmount } = render(<ConfidencePips step={step} />);
            const pips = container.querySelectorAll('[data-pip]');
            expect(pips).toHaveLength(4);
            expect(container.querySelectorAll('[data-pip="on"]'), step).toHaveLength(i + 1);
            const img = screen.getByRole('img');
            expect(img.getAttribute('aria-label')).toMatch(new RegExp(`^Confidence: .+, ${i + 1} of 4$`));
            // The pips and the word are pictures of the label.
            expect(container.querySelector('[data-confidence-pips]')?.getAttribute('aria-hidden')).toBe('true');
            unmount();
        });
        expect(confidenceFill('corroborated')).toBe(3);
    });

    it('nothing on file: "No record", no pip filled', () => {
        const { container } = render(<ConfidencePips step="none" />);
        expect(container.querySelectorAll('[data-pip="on"]')).toHaveLength(0);
        expect(screen.getByRole('img', { name: 'Confidence: No record, 0 of 4' })).toBeInTheDocument();
    });

    it('a reading not taken: "Not checked" and NO pips at all (an empty row would read as a value)', () => {
        for (const v of [null, undefined, 'certain']) {
            const { container, unmount } = render(<ConfidencePips step={v as never} />);
            expect(container.querySelector('[data-confidence-pips]'), String(v)).toBeNull();
            expect(screen.getByRole('img', { name: 'Confidence: Not checked' })).toBeInTheDocument();
            unmount();
        }
    });

    it('without its word it is still said; a detail line is its own text', () => {
        const { container } = render(<ConfidencePips step="single_source" word={false} detail="1 reporter" />);
        expect(screen.getByRole('img', { name: 'Confidence: Single source, 2 of 4' })).toBeInTheDocument();
        expect(container.textContent).toBe('1 reporter');
    });
});

describe('one word per subject for the whole org: no part speaks for one reader', () => {
    it('no word a mark, a pip or a chip says is a reader\'s own', () => {
        const { container } = render(
            <SubjectChipGateContext value={{ canOpen: true, open: () => undefined }}>
                {STANDING_KEYS.map((k) => <StandingMark key={k} standing={k} />)}
                {CONFIDENCE_STEPS.map((c) => <ConfidencePips key={c} step={c} />)}
                <SubjectChip density="card" subject={{ id: ID, handle: 'Drayton', kind: 'person', standing: 'hostile', confidence: 'confirmed' }} />
            </SubjectChipGateContext>,
        );
        expect(container.textContent).not.toMatch(/\byour\b|\bown key\b|\bfor you\b|\bto you\b/i);
    });
});

describe('SubjectChip', () => {
    const subject = { id: ID, handle: 'DeadeyeDrayton', kind: 'person' as const, standing: 'hostile' as const, confidence: 'confirmed' as const, classification: 'CONFIDENTIAL (NOFORN/SEC)', meta: 'Nine-Tails Collective · 11 records' };
    const open = vi.fn();
    const withGate = (ui: React.ReactElement, canOpen = true) => render(<SubjectChipGateContext value={{ canOpen, open }}>{ui}</SubjectChipGateContext>);
    beforeEach(() => open.mockReset());

    it('a link by id, never by handle: the address names the subject\'s uuid, lower case', () => {
        withGate(<SubjectChip density="inline" subject={subject} />);
        // Named by what it says: the handle and its threat word (a screen reader hears the word a sighted reader sees).
        const link = screen.getByRole('link', { name: 'DeadeyeDrayton, Hostile' });
        expect(link.getAttribute('href')).toBe(`?view=intel&subject=${id}`);
        expect(link.getAttribute('href')).not.toContain('Deadeye');
        expect(subjectHref(ID)).toBe(`?view=intel&subject=${id}`);
    });

    it('a row\'s link also says its classification, and a "Not checked" reading is said as such', () => {
        withGate(<SubjectChip density="row" subject={subject} />);
        expect(screen.getByRole('link', { name: 'DeadeyeDrayton, Hostile, CONFIDENTIAL (NOFORN/SEC)' })).toBeInTheDocument();
        cleanup();
        withGate(<SubjectChip density="inline" subject={{ ...subject, standing: null }} />);
        expect(screen.getByRole('link', { name: 'DeadeyeDrayton, Not checked' })).toBeInTheDocument();
    });

    it('a classification is never cut: it wraps at its seams and every caveat is drawn', () => {
        const long = { ...subject, classification: 'CONFIDENTIAL (NOFORN/SEC/RELIDO/ORCON)' };
        const { container } = withGate(<SubjectChip density="card" subject={long} />);
        const chip = container.querySelector('[data-subject-classification]')!;
        expect(chip.textContent).toBe('CONFIDENTIAL (NOFORN/SEC/RELIDO/ORCON)');
        expect(chip.className).not.toMatch(/\btruncate\b|\bline-clamp/);
        // A break may fall after each slash and bracket, and nowhere inside a caveat.
        expect(chip.querySelectorAll('wbr').length).toBe(markingBreaks(long.classification).length - 1);
        expect(markingBreaks('CONFIDENTIAL (NOFORN/SEC)')).toEqual(['CONFIDENTIAL ', '(NOFORN/', 'SEC)']);
        for (const line of container.querySelectorAll('[data-subject-line]')) expect(line.className).not.toMatch(/\btruncate\b/);
    });

    it('a click opens the file (and keeps the browser\'s own meaning for a modified click)', () => {
        withGate(<SubjectChip density="row" subject={subject} />);
        const link = screen.getByRole('link');
        fireEvent.click(link);
        expect(open).toHaveBeenCalledWith(id);
        open.mockReset();
        fireEvent.click(link, { ctrlKey: true });
        expect(open).not.toHaveBeenCalled();
    });

    it('a viewer who may not open Intelligence gets plain text, never a link', () => {
        withGate(<SubjectChip density="row" subject={subject} />, false);
        expect(screen.queryByRole('link')).toBeNull();
        expect(screen.getByText('DeadeyeDrayton')).toBeInTheDocument();
    });

    it('a handle with no id on file is text: a handle never becomes an address', () => {
        for (const bad of [null, 'DeadeyeDrayton', '12', '../intel']) {
            const { unmount } = withGate(<SubjectChip density="inline" subject={{ ...subject, id: bad }} />);
            expect(screen.queryByRole('link'), String(bad)).toBeNull();
            unmount();
        }
        expect(isSubjectId('DeadeyeDrayton')).toBe(false);
    });

    it('link="none" draws text inside a row whose click already does something', () => {
        withGate(<SubjectChip density="row" link="none" subject={subject} />);
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('the peek opens on keyboard focus, shows what it is handed, and its last row is led by "Open the full file"', async () => {
        const sighting = vi.fn();
        withGate(
            <SubjectChip
                density="inline"
                subject={subject}
                peek={{
                    advisory: { instruction: 'Do not engage single-ship.', signed: 'Advisory · Extreme' },
                    facts: [{ label: 'Last seen', value: '2h ago' }],
                    recent: [{ key: 'a', text: 'First line' }, { key: 'b', text: 'Second line' }, { key: 'c', text: 'Third line' }],
                    more: '9 more in the file',
                }}
                actions={[{ key: 'sighting', label: 'Log a sighting', icon: 'fa-eye', onSelect: sighting }, { key: 'watch', label: 'Watch', icon: 'fa-thumbtack', onSelect: () => undefined }]}
            />,
        );
        const link = screen.getByRole('link');
        expect(link).toHaveAttribute('aria-expanded', 'false');
        await act(async () => { link.focus(); });
        const peek = screen.getByRole('group', { name: 'DeadeyeDrayton at a glance' });
        expect(link).toHaveAttribute('aria-expanded', 'true');
        // The open peek describes its link, as MemberChip's does.
        expect(link.getAttribute('aria-describedby')).toBe(peek.id);
        // The verdict is the focal point (the large word) with how sure the file is under it; the facts line is whole.
        const verdict = peek.querySelector('[data-peek-verdict]')!;
        expect(verdict.textContent).toBe('HostileConfirmed');
        expect(verdict.querySelector('.text-\\[26px\\]')).not.toBeNull();
        expect(within(peek).getByText((_c, el) => el?.getAttribute('data-subject-line') === '' && el.textContent === 'Individual · Nine-Tails Collective · 11 records')).toBeInTheDocument();
        expect(within(peek).getByText('Do not engage single-ship.')).toBeInTheDocument();
        expect(within(peek).getByText('Last seen')).toBeInTheDocument();
        // Two latest, never more.
        expect(within(peek).getByText('First line')).toBeInTheDocument();
        expect(within(peek).getByText('Second line')).toBeInTheDocument();
        expect(within(peek).queryByText('Third line')).toBeNull();
        const acts = peek.querySelector('[data-peek-acts]')!;
        expect(acts).toBe(peek.querySelector(':scope > span')!.lastElementChild);
        expect(within(acts as HTMLElement).getAllByRole('button').map((b) => b.textContent)).toEqual(['Open the full file', 'Log a sighting', 'Watch']);
        fireEvent.click(within(peek).getByRole('button', { name: 'Log a sighting' }));
        expect(sighting).toHaveBeenCalledTimes(1);
        fireEvent.click(within(peek).getByRole('button', { name: 'Open the full file' }));
        expect(open).toHaveBeenCalledWith(id);
    });

    it('Escape closes the peek and hands focus back to the link', async () => {
        withGate(<SubjectChip density="row" subject={subject} />);
        const link = screen.getByRole('link');
        await act(async () => { link.focus(); });
        const openFile = screen.getByRole('button', { name: 'Open the full file' });
        await act(async () => { openFile.focus(); });
        expect(screen.getByRole('group')).toBeInTheDocument();
        await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
        expect(screen.queryByRole('group')).toBeNull();
        expect(document.activeElement).toBe(link);
    });

    it('a pointer press is not a peek (a tap always opens the file)', async () => {
        withGate(<SubjectChip density="inline" subject={subject} />);
        const link = screen.getByRole('link');
        await act(async () => {
            fireEvent.mouseDown(link);
            link.focus();
        });
        expect(screen.queryByRole('group')).toBeNull();
    });

    it('the card is the peek: it never peeks itself', async () => {
        withGate(<SubjectChip density="card" subject={subject} />);
        const link = screen.getByRole('link');
        expect(link).not.toHaveAttribute('aria-expanded');
        await act(async () => { link.focus(); });
        expect(screen.queryByRole('group')).toBeNull();
        expect(document.querySelector('[data-subject-classification]')).toHaveTextContent('CONFIDENTIAL (NOFORN/SEC)');
        expect(screen.getByText('Hostile')).toBeInTheDocument();
    });

    /** The app's gate is the shell's, answered once for every chip (ChipLinksProvider). */
    const inShell = (ui: React.ReactElement) => render(<ChipLinksProvider>{ui}</ChipLinksProvider>);

    it('with no host gate it asks the app: Intelligence\'s view gate, and opens Intelligence on the subject', () => {
        h.gate = { ...h.gate, hasPermission: (p) => p === 'intel:view', features: { intel: { enabled: true } } };
        inShell(<SubjectChip density="inline" subject={subject} />);
        fireEvent.click(screen.getByRole('link'));
        expect(h.openIntel).toHaveBeenCalledWith('index', { subject: id });
    });

    it('a filer who may only file (intel:create) gets text: a link would land on a file they cannot read', () => {
        h.gate = { ...h.gate, hasPermission: (p) => p === 'intel:create', features: { intel: { enabled: true } } };
        inShell(<SubjectChip density="inline" subject={subject} />);
        expect(screen.queryByRole('link')).toBeNull();
        expect(subjectChipLinks({ isClient: false, hasPermission: (p) => p === 'intel:create' }, true)).toBe(false);
        expect(subjectChipLinks({ isClient: false, hasPermission: (p) => p === 'intel:view' }, true)).toBe(true);
        expect(subjectChipLinks({ isClient: false, hasPermission: () => true }, false)).toBe(false);
        expect(subjectChipLinks({ isClient: true, hasPermission: () => true }, true)).toBe(false);
    });

    it('a Client never gets a link, whatever they hold (by the Client ROLE ID, the gate\'s isClient)', () => {
        h.gate = { ...h.gate, hasPermission: () => true, isClient: true, features: { intel: { enabled: true } } };
        inShell(<SubjectChip density="inline" subject={subject} />);
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('with no host gate and no shell around it, never a link, whatever the viewer holds', () => {
        h.gate = { ...h.gate, hasPermission: () => true, features: { intel: { enabled: true } } };
        render(<SubjectChip density="inline" subject={subject} />);
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('a viewer without Intelligence, or with the module off, gets text', () => {
        h.gate = { ...h.gate, hasPermission: (p) => p === 'intel:view', features: { intel: { enabled: false } } };
        const { unmount } = inShell(<SubjectChip density="inline" subject={subject} />);
        expect(screen.queryByRole('link')).toBeNull();
        unmount();
        h.gate = { ...h.gate, hasPermission: () => false, features: { intel: { enabled: true } } };
        inShell(<SubjectChip density="inline" subject={subject} />);
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('a fact that is the verdict\'s reason wears the verdict\'s own hue (tone "standing"), never a second warm hue', async () => {
        const facts = [{ label: 'With us', value: '2 refused', tone: 'standing' as const }, { label: 'Last seen', value: '2h ago' }, { label: 'Paid', value: '0', tone: 'warn' as const }];
        const valueClasses = async (standing: 'caution' | 'hostile' | 'unknown' | null) => {
            const { unmount } = withGate(<SubjectChip density="inline" subject={{ ...subject, standing }} peek={{ facts }} />);
            await act(async () => { screen.getByRole('link').focus(); });
            const peek = screen.getByRole('group', { name: /at a glance$/ });
            const out = [...peek.querySelectorAll('[data-peek-fact-value]')].map((v) => v.className.split(/\s+/));
            unmount();
            return out;
        };
        const caution = await valueClasses('caution');
        expect(caution[0]).toContain('text-caution');
        expect(caution[1]).toContain('text-ink');
        expect(caution[2]).toContain('text-warn');
        expect((await valueClasses('hostile'))[0]).toContain('text-risk');
        expect((await valueClasses('unknown'))[0]).toContain('text-dim');
        // No verdict to follow ("Not checked"): plain ink, never a hue that would read as one.
        const none = (await valueClasses(null))[0];
        expect(none).toContain('text-ink');
        expect(none.some((c) => /^text-(risk|caution|warn|info|ok|dim|mute)$/.test(c))).toBe(false);
    });

    it('a row and a card take the chip\'s width: the threat word sits at the right edge, and a card\'s handle wraps, never cut', () => {
        for (const density of ['row', 'card'] as const) {
            for (const canOpen of [true, false]) {
                const { container, unmount } = withGate(<SubjectChip density={density} subject={{ ...subject, handle: 'Red-Wake Haulage' }} />, canOpen);
                const chip = container.querySelector('[data-subject-chip]')!;
                // The body fills the chip (a link or a plain span), so the word's column is pushed to the far edge.
                const body = (canOpen ? chip.querySelector('a')! : chip).firstElementChild!;
                expect(body.className.split(/\s+/), `${density} ${canOpen}`).toContain('flex-1');
                const column = density === 'card' ? chip.querySelector('[data-subject-standing]')! : chip.querySelector('[data-standing]')!;
                expect(column.className.split(/\s+/), `${density} ${canOpen}`).toContain('ml-auto');
                const handle = within(chip as HTMLElement).getByText('Red-Wake Haulage');
                expect(handle.className.split(/\s+/).includes('truncate'), `${density} ${canOpen}`).toBe(density === 'row');
                unmount();
            }
        }
    });

    it('never fetches: everything it draws is what it was handed', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        withGate(<SubjectChip density="inline" subject={subject} peek />);
        await act(async () => { screen.getByRole('link').focus(); });
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
    });
});

describe('WindowRail', () => {
    const T0 = Date.parse('2026-10-13T10:00:00Z');
    const H = 3_600_000;
    const at = (ms: number) => new Date(ms).toISOString();

    it('railMeasure: each segment\'s share, how much of it has run, where now sits', () => {
        const m = railMeasure(at(T0), [
            { key: 'hostile', endsAt: at(T0 + 30 * H) },
            { key: 'caution', endsAt: at(T0 + 75 * H) },
            { key: 'watch', endsAt: at(T0 + 135 * H) },
        ], T0 + 15 * H);
        expect(m.state).toBe('running');
        expect(m.current).toBe('hostile');
        expect(m.parts.map((p) => Math.round(p.widthPct))).toEqual([22, 33, 44]);
        expect(m.parts.reduce((n, p) => n + p.widthPct, 0)).toBeCloseTo(100, 6);
        expect(m.parts.map((p) => p.runPct)).toEqual([50, 0, 0]);
        expect(m.nowPct).toBeCloseTo((15 / 135) * 100, 6);
    });

    it('a segment that is not a date or runs backwards is left out; nothing left is an empty rail with no now', () => {
        const m = railMeasure(at(T0), [{ key: 'a', endsAt: 'soon' }, { key: 'b', endsAt: at(T0 - H) }, { key: 'c', endsAt: at(T0 + H) }], T0);
        expect(m.parts.map((p) => p.key)).toEqual(['c']);
        expect(railMeasure('never', [{ key: 'c', endsAt: at(T0 + H) }], T0)).toEqual({ parts: [], nowPct: null, state: 'over', current: null });
        expect(railMeasure(at(T0), [], T0).parts).toEqual([]);
    });

    it('before and after the rail, now is not drawn', () => {
        expect(railMeasure(at(T0), [{ key: 'a', endsAt: at(T0 + H) }], T0 - 1)).toMatchObject({ state: 'before', nowPct: null });
        expect(railMeasure(at(T0), [{ key: 'a', endsAt: at(T0 + H) }], T0 + H)).toMatchObject({ state: 'over', nowPct: null });
    });

    it('timeLeftWords: two units at most, nothing once it has passed', () => {
        expect(timeLeftWords(T0 + 2 * H + 14 * 60_000, T0)).toBe('2h 14m');
        expect(timeLeftWords(T0 + 26 * H, T0)).toBe('1d 2h');
        expect(timeLeftWords(T0 + 45 * 60_000, T0)).toBe('45m');
        expect(timeLeftWords(T0 + 20_000, T0)).toBe('under a minute');
        expect(timeLeftWords(T0, T0)).toBeNull();
    });

    it('a decay path: each segment says its word and the date it ends; the group is named; the bar is decoration', () => {
        const { container } = render(
            <WindowRail variant="decay" startsAt={at(T0 - 10 * H)} now={T0} label="Hostile for 20 more hours, then Caution" prefs={{ timezone: 'UTC', dateFormat: 'iso_24h' }} segments={[
                { key: 'hostile', label: 'Hostile', endsAt: at(T0 + 20 * H), tone: 'risk' },
                { key: 'caution', label: 'Caution', endsAt: at(T0 + 80 * H), tone: 'caution' },
            ]} />,
        );
        const group = screen.getByRole('group', { name: 'Hostile for 20 more hours, then Caution' });
        const items = within(group).getAllByRole('listitem');
        expect(items.map((li) => li.querySelector('span')?.textContent)).toEqual(['Hostile', 'Caution']);
        const times = container.querySelectorAll('time');
        expect(times[0].getAttribute('dateTime')).toBe(at(T0 + 20 * H));
        expect(items[0].textContent).toMatch(/^Hostileuntil /);
        expect(container.querySelector('[data-rail-now]')).not.toBeNull();
        expect(container.querySelector('[data-rail-part]')?.closest('[aria-hidden="true"]')).not.toBeNull();
    });

    it('the one scan: only a running window that asks for it', () => {
        const seg = [{ key: 'live', label: 'Live', endsAt: at(T0 + H), tone: 'risk' as const }];
        const { container, rerender } = render(<WindowRail startsAt={at(T0 - H)} segments={seg} now={T0} live label="x" />);
        expect(container.querySelector('[data-rail-scan]')?.className).toContain('sf-window-scan');
        rerender(<WindowRail startsAt={at(T0 - H)} segments={seg} now={T0} label="x" />);
        expect(container.querySelector('[data-rail-scan]')).toBeNull();
        rerender(<WindowRail startsAt={at(T0 - H)} segments={seg} now={T0 + 2 * H} live label="x" />);
        expect(container.querySelector('[data-rail-scan]')).toBeNull();
        expect(container.querySelector('[data-rail-now]')).toBeNull();
    });

    it('railWhen: the 24-hour time within a day, else day and month, the year only when it is not this one', () => {
        expect(railWhen(Date.parse('2026-10-13T14:41:00Z'), T0, 'UTC')).toBe('14:41');
        expect(railWhen(Date.parse('2026-10-13T02:05:00Z'), T0, 'UTC')).toBe('02:05');
        expect(railWhen(Date.parse('2026-11-23T14:41:00Z'), T0, 'UTC')).toBe('23 Nov');
        expect(railWhen(Date.parse('2026-09-14T14:55:00Z'), T0, 'UTC')).toBe('14 Sep');
        expect(railWhen(Date.parse('2027-01-04T09:00:00Z'), T0, 'UTC')).toBe('4 Jan 2027');
        // In the reader's zone: 23:30 UTC is the next morning in Tokyo.
        expect(railWhen(Date.parse('2026-10-13T23:30:00Z'), T0, 'Asia/Tokyo')).toBe('08:30');
        // An unknown zone reads in the runtime's own, never a thrown render.
        expect(railWhen(Date.parse('2026-11-23T14:41:00Z'), T0, 'Not/AZone')).toMatch(/^[0-9]{1,2} Nov$/);
    });

    it('a window says what the clock says: Starts before it opens, the caller\'s word while it runs, Went dark once ended', () => {
        const seg = [{ key: 'live', label: 'Live', endsAt: at(T0 + 3 * H), tone: 'risk' as const }];
        const word = (c: HTMLElement) => c.querySelector('[data-rail-label] span')?.textContent;
        const { container, rerender } = render(<WindowRail startsAt={at(T0 + H)} segments={seg} now={T0} label="x" prefs={{ timezone: 'UTC' }} />);
        expect(word(container)).toBe('Starts');
        expect(container.querySelector('[data-rail-label]')!.textContent).toBe('Starts11:00');
        expect(container.textContent).not.toMatch(/Live/);
        rerender(<WindowRail startsAt={at(T0 - H)} segments={seg} now={T0} label="x" prefs={{ timezone: 'UTC' }} />);
        expect(word(container)).toBe('Live');
        expect(container.querySelector('[data-rail-label]')!.textContent).toBe('Liveuntil 13:00');
        rerender(<WindowRail startsAt={at(T0 - 5 * H)} segments={seg} now={T0 + 4 * H} label="x" remaining="ended" prefs={{ timezone: 'UTC' }} />);
        expect(word(container)).toBe('Went dark');
        expect(container.querySelector('[data-rail-label]')!.textContent).toBe('Went darkended 13:00');
        // An ended window mutes whole: no state hue left on its bar, its word or its figure.
        expect(container.querySelector('[data-rail-part]')!.getAttribute('data-rail-tone')).toBe('neutral');
        expect(container.querySelector('[data-rail-part]')!.hasAttribute('data-rail-muted')).toBe(true);
        expect(container.querySelector('[data-rail-run]')!.className).toContain('bg-line-strong');
        expect(container.innerHTML).not.toMatch(/\b(bg|text)-risk\b/);
    });

    it('a decay segment already past mutes and says when it ended; each segment wears its own word\'s hue, none lighter', () => {
        const { container } = render(
            <WindowRail variant="decay" startsAt={at(T0 - 50 * H)} now={T0} label="x" prefs={{ timezone: 'UTC' }} segments={[
                { key: 'hostile', label: 'Hostile', endsAt: at(T0 - 20 * H) },
                { key: 'caution', label: 'Caution', endsAt: at(T0 + 80 * H) },
                { key: 'watch', label: 'Watch', endsAt: at(T0 + 200 * H) },
            ]} />,
        );
        const part = (k: string) => container.querySelector(`[data-rail-part="${k}"]`)!;
        expect(part('hostile').getAttribute('data-rail-tone')).toBe('neutral');
        expect(container.querySelector('[data-rail-label="hostile"]')!.textContent).toMatch(/^Hostileended /);
        expect(container.querySelector('[data-rail-label="caution"]')!.textContent).toBe('Cautionuntil 16 Oct');
        // Keyed by the threat words and given no tone, each segment wears its word's hue (STANDING_HUE), at full strength.
        expect(part('caution').getAttribute('data-rail-tone')).toBe('caution');
        expect(part('watch').getAttribute('data-rail-tone')).toBe('warn');
        // A decay path's tracks are drawn stronger than a window's: Hostile, Caution and Watch are three warm hues side by side.
        // The strength is the step-track token: 35% on dark, 50% on light (tests/lightKitMeasures.test.ts).
        expect(part('caution').className.split(/\s+/)).toContain('bg-caution/(--sf-step-track)');
        expect(part('watch').className.split(/\s+/)).toContain('bg-warn/(--sf-step-track)');
        expect(part('caution').querySelector('[data-rail-run]')!.className.split(/\s+/)).toContain('bg-caution');
        expect(container.querySelector('[data-rail-label="caution"] span')!.className.split(/\s+/)).toContain('text-caution');
        expect(container.querySelector('[data-rail-label="watch"] span')!.className.split(/\s+/)).toContain('text-warn');
        expect(container.querySelector('[data-rail-soft]')).toBeNull();
        expect(container.innerHTML).not.toMatch(/opacity-80|\/55\b|\/\[0\.08\]/);
        // The words wrap under a narrow rail; nothing in them is cut.
        for (const li of container.querySelectorAll('[data-rail-label]')) expect(li.innerHTML).not.toMatch(/\btruncate\b/);
    });

    it('a decay segment keyed by something that is not a threat word, given no tone, is neutral; a given tone wins', () => {
        const { container } = render(
            <WindowRail variant="decay" startsAt={at(T0 - H)} now={T0} label="x" segments={[
                { key: 'phase-1', label: 'Phase one', endsAt: at(T0 + H) },
                { key: 'clear', label: 'Clear', endsAt: at(T0 + 2 * H), tone: 'ok' },
            ]} />,
        );
        expect(container.querySelector('[data-rail-part="phase-1"]')!.getAttribute('data-rail-tone')).toBe('neutral');
        expect(container.querySelector('[data-rail-part="clear"]')!.getAttribute('data-rail-tone')).toBe('ok');
        // A window rail never borrows a threat word's hue from its key: its segment is the caller's.
        const { container: w } = render(<WindowRail startsAt={at(T0 - H)} now={T0} label="y" segments={[{ key: 'caution', label: 'Live', endsAt: at(T0 + H) }]} />);
        expect(w.querySelector('[data-rail-part]')!.getAttribute('data-rail-tone')).toBe('neutral');
    });

    it('a grey step still to come never looks ended: its track is not the ended fill, its word not the ended words\' mute', () => {
        const { container } = render(
            <WindowRail variant="decay" startsAt={at(T0 - 50 * H)} now={T0} label="x" prefs={{ timezone: 'UTC' }} segments={[
                { key: 'watch', label: 'Watch', endsAt: at(T0 - 20 * H) },
                { key: 'unknown', label: 'Unknown', endsAt: at(T0 + 80 * H) },
                { key: 'phase-2', label: 'Later', endsAt: at(T0 + 200 * H) },
            ]} />,
        );
        const part = (k: string) => container.querySelector(`[data-rail-part="${k}"]`)!;
        const cls = (el: Element) => el.className.split(/\s+/);
        const ended = part('watch');
        expect(ended.hasAttribute('data-rail-muted')).toBe(true);
        // The ended fill is line-strong, and it is the ended segment's alone.
        expect(cls(ended.querySelector('[data-rail-run]')!)).toContain('bg-line-strong');
        for (const k of ['unknown', 'phase-2']) {
            expect(part(k).hasAttribute('data-rail-muted'), k).toBe(false);
            expect(cls(part(k)), k).not.toContain('bg-line-strong');
            expect(cls(part(k)), k).not.toContain('bg-line');
        }
        // Unknown, keyed and given no tone, wears its own grey; a key that is not a threat word, with no tone, is neutral.
        expect(part('unknown').getAttribute('data-rail-tone')).toBe('dim');
        expect(cls(part('unknown'))).toContain('bg-dim/50');
        expect(cls(part('phase-2'))).toContain('bg-mute/50');
        const word = (k: string) => cls(container.querySelector(`[data-rail-label="${k}"] span`)!);
        expect(word('watch')).toContain('text-mute');
        expect(word('unknown')).toContain('text-dim');
        // A window that has not started, on a neutral segment, is not drawn as one that has ended either.
        const { container: w } = render(<WindowRail startsAt={at(T0 + H)} now={T0} label="y" segments={[{ key: 'live', label: 'Live', endsAt: at(T0 + 2 * H) }]} />);
        expect(cls(w.querySelector('[data-rail-part]')!)).toContain('bg-mute/50');
        expect(cls(w.querySelector('[data-rail-part]')!)).not.toContain('bg-line-strong');
    });

    it('the remaining figure wears the current segment\'s hue', () => {
        render(<WindowRail startsAt={at(T0 - H)} now={T0} label="x" remaining="2h left" segments={[{ key: 'live', label: 'Live', endsAt: at(T0 + 2 * H), tone: 'risk' }]} />);
        expect(screen.getByText('2h left').className).toContain('text-risk');
    });
});

describe('Dial needle', () => {
    it('draws the threshold across the ring at its angle; the label says it in words', () => {
        const { container } = render(<Dial value={7} max={10} needle={6} label="Score 7, threshold 6">7</Dial>);
        const needle = container.querySelector<HTMLElement>('[data-dial-needle]')!;
        expect(needle).not.toBeNull();
        expect(needle.style.getPropertyValue('--sf-needle')).toBe('216deg');
        expect(needle.getAttribute('aria-hidden')).toBe('true');
        expect(screen.getByRole('img', { name: 'Score 7, threshold 6' })).toBeInTheDocument();
    });

    it('is additive: no needle unless asked, and none for a value that is not a number', () => {
        const { container, rerender } = render(<Dial value={7} max={10} label="x" />);
        expect(container.querySelector('[data-dial-needle]')).toBeNull();
        rerender(<Dial value={7} max={10} needle={Number.NaN} label="x" />);
        expect(container.querySelector('[data-dial-needle]')).toBeNull();
        rerender(<Dial value={7} max={0} needle={3} label="x" />);
        expect(container.querySelector('[data-dial-needle]')).toBeNull();
        rerender(<Dial value={7} max={10} needle={99} label="x" />);
        expect(container.querySelector<HTMLElement>('[data-dial-needle]')!.style.getPropertyValue('--sf-needle')).toBe('360deg');
    });

    it('draws no needle on a 28px dial, where it would read as a scratch', () => {
        const { container, rerender } = render(<Dial value={5} max={10} needle={6} size={28} label="Score 5, threshold 6" />);
        expect(container.querySelector('[data-dial-needle]')).toBeNull();
        rerender(<Dial value={5} max={10} needle={6} size={96} label="Score 5, threshold 6" />);
        expect(container.querySelector('[data-dial-needle]')).not.toBeNull();
    });

    it('a verdict at Caution wears the caution tone, its data-tone (the stylesheet maps it to the orange)', () => {
        render(<Dial value={5} max={10} needle={5} tone="caution" label="Score 5, threshold 5: Caution" />);
        expect(screen.getByRole('img', { name: 'Score 5, threshold 5: Caution' }).getAttribute('data-tone')).toBe('caution');
    });
});

describe('IntelligenceKitPreview', () => {
    it('shows every part in every state', async () => {
        const { container } = render(<IntelligenceKitPreview />);
        const kit = screen.getByTestId('kit-intelligence');
        for (const w of ['Hostile', 'Caution', 'Watch', 'Unknown', 'Clear', 'Trusted']) expect(within(kit).getAllByText(w).length, w).toBeGreaterThan(0);
        expect(within(kit).getAllByText('Not checked').length).toBeGreaterThan(1);
        expect(within(kit).getAllByRole('img', { name: /^Confidence: / }).length).toBeGreaterThanOrEqual(6);
        expect(container.querySelectorAll('[data-subject-chip]')).toHaveLength(5);
        expect(container.querySelectorAll('[data-window-rail]')).toHaveLength(4);
        expect(new Set([...container.querySelectorAll('[data-window-rail]')].map((r) => r.getAttribute('data-state')))).toEqual(new Set(['running', 'before', 'over']));
        expect(container.querySelectorAll('[data-dial-needle]')).toHaveLength(3);
        // Six words, six hues on the decay rail too: each segment its own word's hue, none drawn lighter.
        const decay = container.querySelector('[data-window-rail="decay"]')!;
        expect([...decay.querySelectorAll('[data-rail-part]')].map((p) => p.getAttribute('data-rail-tone'))).toEqual(['risk', 'caution', 'warn']);
        expect(decay.querySelector('[data-rail-soft]')).toBeNull();
        expect([...container.querySelectorAll('.sf-dial')].map((d) => d.getAttribute('data-tone'))).toEqual(['risk', 'caution', 'warn', 'neutral']);
        expect(within(kit).getAllByText('Threshold 6').length).toBeGreaterThan(0);
        // A handle not on file has no assessment to fail: it is never paired with "Not checked".
        const notOnFile = [...container.querySelectorAll('[data-subject-chip]')].find((c) => c.textContent?.includes('Wrenna_Kade'))!;
        expect(notOnFile.textContent).not.toMatch(/Not checked/);
        expect(screen.getByTestId('kit-classification')).toHaveTextContent('CONFIDENTIAL (NOFORN/SEC)');
        // The peek opens on focus in the preview too.
        await act(async () => { screen.getAllByRole('link')[0].focus(); });
        expect(screen.getByRole('group', { name: /at a glance$/ })).toBeInTheDocument();
    });

    it('a withheld record carries its kind, level, date and a generic grantor, and no name or count', () => {
        const { container } = render(<IntelligenceKitPreview />);
        const row = container.querySelector('[data-withheld-row], [data-withheld]') ?? screen.getByText('Above your clearance').closest('div')!;
        expect(row.textContent).toMatch(/Report/);
        expect(row.textContent).toMatch(/Secret/);
        expect(row.textContent).not.toMatch(/\b\d+ (members|people|holders)\b/i);
    });
});
