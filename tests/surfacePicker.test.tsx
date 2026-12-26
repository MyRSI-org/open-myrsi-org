import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import React, { useState } from 'react';
import { ACCENT_PRESETS, SURFACE_SWATCHES } from '../lib/accentPresets';
import { describeFit, fitAccentForGround, type ThemeGround } from '../lib/orgTheme';

/**
 * Two radio cards with the fitted-text ratio each, the fit note for the SELECTED ground, the
 * scope line.
 */

const SurfacePicker = (await import('../components/views/admin/appearance/SurfacePicker')).default;

const NAVY = '#1a2a6c';
const AMBER = ACCENT_PRESETS[0].hex;

const radios = () => within(screen.getByRole('radiogroup', { name: 'Surface' })).getAllByRole('radio');
const classesOf = (el: Element | null | undefined): string[] => (el?.className ?? '').split(/\s+/).filter(Boolean);

function Host({ initial, accent, onChange }: { initial: ThemeGround; accent: string; onChange?: (g: ThemeGround) => void }) {
    const [value, setValue] = useState<ThemeGround>(initial);
    return <SurfacePicker label="Surface" value={value} accent={accent} onChange={(g) => { setValue(g); onChange?.(g); }} />;
}

describe('SurfacePicker — Dark / Light with the fitted ratio each', () => {
    it('two radios, Dark then Light, each with its ground swatch from lib/accentPresets and the accent’s text ratio on THAT ground', () => {
        render(<Host initial="dark" accent={AMBER} />);
        const rs = radios();
        expect(rs).toHaveLength(2);
        expect(rs[0]).toHaveTextContent(/^Dark/);
        expect(rs[1]).toHaveTextContent(/^Light/);
        expect(rs[0].getAttribute('data-ground-option')).toBe('dark');
        expect(rs[1].getAttribute('data-ground-option')).toBe('light');
        // jsdom serialises an inline hex as rgb(r, g, b); compare on that form.
        const rgbOf = (hex: string) => `rgb(${[0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16)).join(', ')})`;
        const swatch = (r: HTMLElement) => (r.querySelector('span[aria-hidden]') as HTMLElement).style.background;
        expect(swatch(rs[0])).toBe(rgbOf(SURFACE_SWATCHES.dark));
        expect(swatch(rs[1])).toBe(rgbOf(SURFACE_SWATCHES.light));
        const dark = fitAccentForGround(AMBER, 'dark');
        const light = fitAccentForGround(AMBER, 'light');
        if (!dark || !light) throw new Error('amber fits');
        expect(screen.getByTestId('surface-ratio-dark')).toHaveTextContent(`${dark.ratio.toFixed(1)}:1`);
        expect(screen.getByTestId('surface-ratio-light')).toHaveTextContent(`${light.ratio.toFixed(1)}:1`);
    });

    it('the ratio chip is ok where the colour carries text as picked and info where the fit moved it (amber: as-is on dark, darkened on light)', () => {
        render(<Host initial="dark" accent={AMBER} />);
        expect(fitAccentForGround(AMBER, 'dark')?.adjusted).toBe(false);
        expect(fitAccentForGround(AMBER, 'light')?.adjusted).toBe(true);
        expect(classesOf(screen.getByTestId('surface-ratio-dark'))).toContain('text-ok');
        expect(classesOf(screen.getByTestId('surface-ratio-light'))).toContain('text-info');
    });

    it('the checked card is the accent-tinted one with the tab stop; the other is plain', () => {
        render(<Host initial="light" accent={AMBER} />);
        const rs = radios();
        expect(rs[1]).toHaveAttribute('aria-checked', 'true');
        expect(rs[1]).toHaveAttribute('tabindex', '0');
        expect(classesOf(rs[1])).toContain('bg-accent-soft');
        expect(rs[0]).toHaveAttribute('aria-checked', 'false');
        expect(rs[0]).toHaveAttribute('tabindex', '-1');
        expect(classesOf(rs[0])).not.toContain('bg-accent-soft');
    });

    it('clicking Light fires onChange("light"); arrows and Enter move the selection on the radio contract', () => {
        const onChange = vi.fn();
        render(<Host initial="dark" accent={AMBER} onChange={onChange} />);
        fireEvent.click(radios()[1]);
        expect(onChange).toHaveBeenLastCalledWith('light');
        expect(radios()[1]).toHaveAttribute('aria-checked', 'true');
        fireEvent.keyDown(radios()[1], { key: 'ArrowRight' });
        expect(onChange).toHaveBeenLastCalledWith('dark');
        expect(document.activeElement).toBe(radios()[0]);
        fireEvent.keyDown(radios()[0], { key: 'End' });
        expect(onChange).toHaveBeenLastCalledWith('light');
        onChange.mockClear();
        fireEvent.keyDown(radios()[1], { key: 'Enter' });
        expect(onChange).toHaveBeenCalledTimes(1);
    });
});

describe('SurfacePicker — the report says what the fit did', () => {
    it('a navy on DARK reads LIGHTENED with the ratio, tone info, and the note names the lighter shade', () => {
        render(<Host initial="dark" accent={NAVY} />);
        const fit = fitAccentForGround(NAVY, 'dark');
        if (!fit) throw new Error('navy fits');
        expect(fit.direction).toBe('lightened');
        const word = screen.getByTestId('surface-fit-word');
        expect(word).toHaveTextContent(`TEXT LIGHTENED TO ${fit.ratio.toFixed(1)}:1 ON THIS SURFACE`);
        expect(word).toHaveTextContent(describeFit(fit).word);
        expect(classesOf(word)).toContain('text-info');
        const note = screen.getByTestId('surface-fit-note');
        expect(note.getAttribute('data-tone')).toBe('info');
        expect(note).toHaveTextContent(/lightened to clear 4\.5:1/);
        expect(note).toHaveTextContent(/a lighter shade/);
    });

    it('the same navy on LIGHT carries text AS-IS: tone ok, the as-is word, nothing adjusted', () => {
        render(<Host initial="light" accent={NAVY} />);
        const fit = fitAccentForGround(NAVY, 'light');
        if (!fit) throw new Error('navy fits');
        expect(fit.adjusted).toBe(false);
        const word = screen.getByTestId('surface-fit-word');
        expect(word).toHaveTextContent(`YOUR COLOUR CARRIES TEXT AS-IS · ${fit.ratio.toFixed(1)}:1`);
        expect(classesOf(word)).toContain('text-ok');
        expect(screen.getByTestId('surface-fit-note').getAttribute('data-tone')).toBe('ok');
        expect(screen.getByTestId('surface-fit-note')).toHaveTextContent(/Nothing is adjusted/);
    });

    it('amber on LIGHT reads DARKENED — the ’s word, kept where it is true', () => {
        render(<Host initial="light" accent={AMBER} />);
        expect(screen.getByTestId('surface-fit-word')).toHaveTextContent(/^TEXT DARKENED TO \d\.\d:1 ON THIS SURFACE$/);
    });

    it('the report follows the SELECTED ground: switching from dark to light on a navy swaps LIGHTENED for AS-IS', () => {
        render(<Host initial="dark" accent={NAVY} />);
        expect(screen.getByTestId('surface-fit-word')).toHaveTextContent(/^TEXT LIGHTENED/);
        fireEvent.click(radios()[1]);
        expect(screen.getByTestId('surface-fit-word')).toHaveTextContent(/^YOUR COLOUR CARRIES TEXT AS-IS/);
    });

    // The dashboard's light ground is live (lib/themeGround.ts DASHBOARD_LIGHT_LIVE): the line says Light reaches the member
    // dashboard too and each member may choose their own.
    it('says the honest scope under the pair: Light is the public page, the sign-in pages and the member dashboard, each member their own', () => {
        render(<Host initial="dark" accent={AMBER} />);
        expect(screen.getByTestId('surface-scope')).toHaveTextContent('Light applies to your public page, the sign-in pages and the member dashboard, with your accent or the standard one. Each member can choose their own in Settings.');
    });

    // Kill: `text-[11.5px]` on the note paragraph or the scope line — the canvas value the F lens found
    // under the floor. The mono WORD above the note is a microlabel and is the one exemption.
    it('the fit NOTE paragraph and the scope sentence sit ON the law’s 12px prose floor, never under it', () => {
        render(<Host initial="dark" accent={NAVY} />);
        const under = (el: Element) => classesOf(el).some((c) => /^text-\[(?:9|10|11)(?:\.\d+)?px\]$/.test(c));
        const note = screen.getByTestId('surface-fit-note').querySelector('p');
        if (!note) throw new Error('the note paragraph renders');
        expect(note).toHaveTextContent(/lightened to clear 4\.5:1/);
        expect(classesOf(note)).toContain('text-[12px]');
        expect(under(note)).toBe(false);
        const scope = screen.getByTestId('surface-scope');
        expect(scope.tagName).toBe('P');
        expect(classesOf(scope)).toContain('text-[12px]');
        expect(under(scope)).toBe(false);
    });

    it('an accent normalizeHexColor refuses draws the two cards with no ratio and no report — never a throw', () => {
        render(<Host initial="dark" accent="not-a-colour" />);
        expect(radios()).toHaveLength(2);
        expect(screen.queryByTestId('surface-ratio-dark')).toBeNull();
        expect(screen.queryByTestId('surface-fit-note')).toBeNull();
        expect(screen.getByTestId('surface-scope')).toBeInTheDocument();
    });
});
