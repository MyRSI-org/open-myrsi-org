import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

// =============================================================================
// The Academy's kit parts (Academy 1e, 1g, 1n). TwoTrackBar: what was read and what was judged are two bars with two labels,
// never one, each its own share, never rounded up or forced to 100%, each in a plain well and its words keeping their verbs
// (13a: "9 of 14 lessons ticked", "1 of 3 competencies judged"); the hatch is the grid's alone. VerdictCell: Competent or Not
// yet; read back, nothing judged is drawn hatched as "Not assessed", never blank, while the instructor's unjudged control is
// the plain pair (1g, 13C); a not yet needs its note before it is sent; the note carries the capture marking; read-only
// without a writer. AwardSeal: the seal lands once, only where the award has just arrived.
// =============================================================================

import TwoTrackBar from '../components/shared/ui/surface/TwoTrackBar';
import VerdictCell from '../components/shared/ui/surface/VerdictCell';
import AwardSeal from '../components/shared/ui/surface/AwardSeal';
import AcademyKitPreview from '../components/shared/ui/surface/AcademyKitPreview';
import { judgedTrackWords, readTrackWords, trackShare } from '../components/shared/ui/surface/academyMeasure';
import { ACADEMY_WORDS } from '../lib/academy';

const fillOf = (track: 'read' | 'judged') => document.querySelector(`[data-track="${track}"] [data-track-fill]`) as HTMLElement | null;

describe('TwoTrackBar', () => {
    it('two bars, two labels, two claims: Read and Judged each say their own count, with its verb', () => {
        render(<TwoTrackBar read={{ done: 9, total: 14 }} judged={{ done: 1, total: 3 }} />);
        const meters = screen.getAllByRole('meter');
        expect(meters.map((m) => m.getAttribute('aria-label'))).toEqual(['Read', 'Judged']);
        expect(meters[0]).toHaveAttribute('aria-valuetext', '9 of 14 lessons ticked');
        expect(meters[1]).toHaveAttribute('aria-valuetext', '1 of 3 competencies judged');
        expect([...document.querySelectorAll('[data-track-words]')].map((w) => w.textContent)).toEqual(['9 of 14 lessons ticked', '1 of 3 competencies judged']);
        // A percentage reads back to six significant digits, as a browser's CSSOM gives it.
        expect(fillOf('read')?.style.width).toMatch(/%$/);
        expect(parseFloat(fillOf('read')?.style.width ?? '')).toBeCloseTo((9 / 14) * 100, 3);
        expect(fillOf('judged')?.style.width).toMatch(/%$/);
        expect(parseFloat(fillOf('judged')?.style.width ?? '')).toBeCloseTo((1 / 3) * 100, 3);
    });

    it('never forced to 100%: a completed enrolment that ticked 13 of 14 draws 13 of 14, and 199 of 200 is never full', () => {
        const a = render(<TwoTrackBar read={{ done: 13, total: 14 }} judged={{ done: 3, total: 3 }} />);
        expect(fillOf('read')?.style.width).not.toBe('100%');
        expect(fillOf('judged')?.style.width).toBe('100%');
        a.unmount();
        render(<TwoTrackBar read={{ done: 199, total: 200 }} judged={{ done: 0, total: 3 }} />);
        expect(fillOf('read')?.style.width).toBe('99.5%');
        expect(trackShare(199, 200)).toBeLessThan(1);
    });

    it('a full Read says nothing about Judged: nothing judged draws no fill, and its bar is the plain well (13a), never a hatch', () => {
        render(<TwoTrackBar read={{ done: 14, total: 14 }} judged={{ done: 0, total: 3 }} />);
        expect(fillOf('read')?.style.width).toBe('100%');
        expect(fillOf('judged')).toBeNull();
        const well = document.querySelector('[data-track="judged"] [role="meter"]') as HTMLElement;
        expect(well).toHaveClass('bg-well');
        expect(well.querySelector('.sf-hatch')).toBeNull();
        expect(document.querySelector('[data-two-track] .sf-hatch')).toBeNull();
    });

    it('nothing to count claims no share: an assessment has no lessons, said in words, and no meter', () => {
        render(<TwoTrackBar read={{ done: 0, total: 0 }} judged={{ done: 2, total: 4 }} />);
        expect(screen.getAllByRole('meter').map((m) => m.getAttribute('aria-label'))).toEqual(['Judged']);
        expect(document.querySelector('[data-track="read"] [data-track-words]')?.textContent).toBe('No lessons');
        expect(fillOf('read')).toBeNull();
    });

    it('the measures: clamped, never rounded up, null for nothing to count; words in the singular where one', () => {
        expect(trackShare(20, 14)).toBe(1);
        expect(trackShare(-1, 14)).toBeNull();
        expect(trackShare(3, 0)).toBeNull();
        expect(trackShare(Number.NaN, 4)).toBeNull();
        expect(readTrackWords(1, 1)).toBe('1 of 1 lesson ticked');
        expect(judgedTrackWords(0, 1)).toBe('0 of 1 competency judged');
        expect(judgedTrackWords(0, 0)).toBe('Nothing to judge');
    });
});

describe('VerdictCell', () => {
    it('read back: no verdict is drawn hatched as Not assessed, never blank; a verdict says its word and its note, marked', () => {
        const a = render(<VerdictCell label="Seals a breach solo, Example" verdict={null} />);
        const none = document.querySelector('[data-verdict="none"]')!;
        expect(none).toHaveClass('sf-hatch');
        expect(none.textContent).toBe('Not assessed');
        expect(screen.queryByRole('radio')).toBeNull();
        a.unmount();
        render(<VerdictCell label="Seals a breach solo, Example" verdict="not_yet_competent" note="  re-run the drill  " />);
        expect(screen.getByText('Not yet')).toBeInTheDocument();
        const note = document.querySelector('[data-verdict-note]')!;
        expect(note).toHaveAttribute('data-capture', 'classified');
        expect(note.textContent).toBe('“re-run the drill”');
        // 1g: a not yet's note is amber, as its word.
        expect(note).toHaveClass('text-warn');
        // Hidden, never greyed: a reader is offered no control at all.
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('the instructor\'s control: two words as a radio pair; Competent is sent at once, with no note', () => {
        const onVerdict = vi.fn();
        render(<VerdictCell label="Seals a breach solo, Example" verdict={null} onVerdict={onVerdict} />);
        const group = screen.getByRole('radiogroup', { name: 'Seals a breach solo, Example' });
        expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Competent', 'Not yet']);
        // 1g and 13C: an unjudged control is the plain pair. The hatch is an absent learner's (read back), so pending
        // never looks like absent.
        const cell = document.querySelector('[data-verdict="none"]')!;
        expect(cell).not.toHaveClass('sf-hatch');
        expect(cell.querySelector('.sf-hatch')).toBeNull();
        fireEvent.click(within(group).getByRole('radio', { name: 'Competent' }));
        expect(onVerdict).toHaveBeenCalledWith('competent', null);
    });

    it('the chosen word is filled solid with dark ink (1g), the other stays plain; a not yet\'s note is amber, a competent\'s quiet', () => {
        const a = render(<VerdictCell label="Seals a breach solo, Example" verdict="competent" note="clean solo seal" onVerdict={vi.fn()} />);
        expect(screen.getByRole('radio', { name: 'Competent' })).toHaveClass('bg-ok', 'text-ground');
        expect(screen.getByRole('radio', { name: 'Not yet' })).not.toHaveClass('bg-warn');
        expect(document.querySelector('[data-verdict-note]')).not.toHaveClass('text-warn');
        a.unmount();
        render(<VerdictCell label="Seals a breach solo, Example" verdict="not_yet_competent" note="re-run the drill" onVerdict={vi.fn()} />);
        expect(screen.getByRole('radio', { name: 'Not yet' })).toHaveClass('bg-warn', 'text-ground');
        expect(screen.getByRole('radio', { name: 'Competent' })).not.toHaveClass('bg-ok');
        expect(document.querySelector('[data-verdict-note]')).toHaveClass('text-warn');
    });

    it('a not yet asks for its note first and is never sent without one', () => {
        const onVerdict = vi.fn();
        render(<VerdictCell label="Seals a breach solo, Example" verdict="competent" onVerdict={onVerdict} />);
        expect(screen.getByRole('radio', { name: 'Competent' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(screen.getByRole('radio', { name: 'Not yet' }));
        const field = screen.getByLabelText('What it was based on');
        expect(field).toHaveAttribute('data-capture', 'classified');
        expect(field).toBeRequired();
        fireEvent.change(field, { target: { value: '   ' } });
        fireEvent.click(screen.getByText('Save not yet'));
        expect(onVerdict).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent(ACADEMY_WORDS.NOT_YET_NEEDS_NOTE.words);
        fireEvent.change(field, { target: { value: ' froze on the second seal ' } });
        fireEvent.click(screen.getByText('Save not yet'));
        expect(onVerdict).toHaveBeenCalledWith('not_yet_competent', 'froze on the second seal');
    });
});

describe('AwardSeal', () => {
    it('the seal lands once, only where the award has just arrived; at rest it is still', () => {
        const a = render(<AwardSeal name="Field medic I" when="20 Oct 2026" fresh />);
        expect(document.querySelector('[data-award-glyph]')).toHaveClass('sf-award-seal');
        expect(screen.getByText('Field medic I')).toBeInTheDocument();
        expect(screen.getByText('Issued 20 Oct 2026')).toBeInTheDocument();
        a.unmount();
        render(<AwardSeal name="Field medic I" issuer={<span>Example signer</span>} when="20 Oct 2026" />);
        expect(document.querySelector('[data-award-glyph]')).not.toHaveClass('sf-award-seal');
        expect(screen.getByText('Issued by')).toBeInTheDocument();
        expect(screen.getByText('Example signer')).toBeInTheDocument();
    });
});

describe('KitPreview', () => {
    it('shows the three parts, and the verdict demo writes through the cell', () => {
        render(<AcademyKitPreview />);
        const kit = screen.getByTestId('academy-kit');
        expect(kit.querySelectorAll('[data-two-track]').length).toBe(4);
        expect(kit.querySelectorAll('[data-award-seal]').length).toBe(2);
        const demo = screen.getByRole('radiogroup', { name: 'Seals a breach solo, example learner' });
        fireEvent.click(within(demo).getByRole('radio', { name: 'Competent' }));
        expect(screen.getByTestId('academy-kit-verdicts')).toHaveTextContent('1 verdict written');
    });
});
