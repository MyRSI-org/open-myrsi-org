import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import React, { useState } from 'react';
import { ACCENT_PRESETS } from '../lib/accentPresets';
import { brandInk, INK_DARK, INK_LIGHT } from '../lib/orgTheme';

/**
 * A radiogroup of seven swatches painted from lib/accentPresets, the tick in the computed ink,
 * and a hex field that fires only with a canonical hex.
 */

const AccentPicker = (await import('../components/views/admin/appearance/AccentPicker')).default;

const radios = () => within(screen.getByRole('radiogroup', { name: 'Accent' })).getAllByRole('radio');
const hexField = () => screen.getByLabelText('Or your own') as HTMLInputElement;

/** jsdom serialises an inline hex as rgb(r, g, b); compare on that form. */
const rgbOf = (hex: string): string => {
    const c = hex.slice(1);
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16));
    return `rgb(${r}, ${g}, ${b})`;
};

/** Controlled host, as the step and the tab drive it. */
function Host({ initial, onChange }: { initial: string; onChange?: (hex: string) => void }) {
    const [value, setValue] = useState(initial);
    return <AccentPicker label="Accent" value={value} onChange={(hex) => { setValue(hex); onChange?.(hex); }} />;
}

describe('AccentPicker — the curated seven', () => {
    it('renders exactly the seven presets as radios, in the canvas order, named by their preset name and painted from lib/accentPresets', () => {
        render(<Host initial={ACCENT_PRESETS[0].hex} />);
        const rs = radios();
        expect(rs).toHaveLength(7);
        expect(rs.map((r) => r.getAttribute('aria-label'))).toEqual(ACCENT_PRESETS.map((p) => p.name));
        rs.forEach((r, i) => {
            expect(r.getAttribute('data-hex')).toBe(ACCENT_PRESETS[i].hex);
            // The swatch is painted its own preset hex, through style.
            expect((r as HTMLElement).style.background).toBe(rgbOf(ACCENT_PRESETS[i].hex));
            expect(r).toHaveAttribute('type', 'button');
        });
    });

    it('the checked swatch carries aria-checked, the tab stop, the ink ring and the tick in the COMPUTED ink; no other swatch has a tick', () => {
        const amber = ACCENT_PRESETS[0];
        render(<Host initial={amber.hex} />);
        const rs = radios();
        expect(rs[0]).toHaveAttribute('aria-checked', 'true');
        expect(rs[0]).toHaveAttribute('tabindex', '0');
        expect(rs[0].className.split(/\s+/)).toContain('border-ink');
        const tick = within(rs[0]).getByTestId('accent-tick');
        expect(brandInk(amber.hex)?.ink).toBe(INK_DARK);
        expect(tick.style.color).toBe(rgbOf(INK_DARK));
        for (const r of rs.slice(1)) {
            expect(r).toHaveAttribute('aria-checked', 'false');
            expect(r).toHaveAttribute('tabindex', '-1');
            expect(within(r).queryByTestId('accent-tick')).toBeNull();
        }
    });

    it('every preset’s tick wears brandInk(hex).ink — the plate’s own rule, one of the two canonical inks (all seven take the dark ink today)', () => {
        render(<Host initial={ACCENT_PRESETS[0].hex} />);
        for (const [i, preset] of ACCENT_PRESETS.entries()) {
            fireEvent.click(radios()[i]);
            const ink = brandInk(preset.hex)?.ink;
            expect([INK_DARK, INK_LIGHT]).toContain(ink);
            expect(within(radios()[i]).getByTestId('accent-tick').style.color).toBe(rgbOf(ink as string));
        }
    });

    it('clicking a swatch fires onChange with that preset hex and moves the check; the hex field follows', () => {
        const onChange = vi.fn();
        render(<Host initial={ACCENT_PRESETS[0].hex} onChange={onChange} />);
        fireEvent.click(radios()[4]);
        expect(onChange).toHaveBeenCalledWith(ACCENT_PRESETS[4].hex);
        expect(radios()[4]).toHaveAttribute('aria-checked', 'true');
        expect(radios()[0]).toHaveAttribute('aria-checked', 'false');
        expect(hexField().value).toBe(ACCENT_PRESETS[4].hex);
    });

    it('arrows move focus AND selection with wrap; Home / End jump; Enter selects once', () => {
        const onChange = vi.fn();
        render(<Host initial={ACCENT_PRESETS[0].hex} onChange={onChange} />);
        fireEvent.keyDown(radios()[0], { key: 'ArrowLeft' });
        expect(onChange).toHaveBeenLastCalledWith(ACCENT_PRESETS[6].hex);
        expect(document.activeElement).toBe(radios()[6]);
        fireEvent.keyDown(radios()[6], { key: 'ArrowRight' });
        expect(onChange).toHaveBeenLastCalledWith(ACCENT_PRESETS[0].hex);
        fireEvent.keyDown(radios()[0], { key: 'End' });
        expect(onChange).toHaveBeenLastCalledWith(ACCENT_PRESETS[6].hex);
        fireEvent.keyDown(radios()[6], { key: 'Home' });
        expect(onChange).toHaveBeenLastCalledWith(ACCENT_PRESETS[0].hex);
        onChange.mockClear();
        fireEvent.keyDown(radios()[0], { key: 'Enter' });
        expect(onChange).toHaveBeenCalledTimes(1);
    });
});

describe('AccentPicker — or your own', () => {
    it('the hex field is a labelled text input with the mandatory attributes and the first preset as its placeholder', () => {
        render(<Host initial={ACCENT_PRESETS[0].hex} />);
        const f = hexField();
        expect(f).toHaveAttribute('type', 'text');
        expect(f).toHaveAttribute('inputmode', 'text');
        expect(f).toHaveAttribute('autocomplete', 'off');
        expect(f).toHaveAttribute('placeholder', ACCENT_PRESETS[0].hex);
        expect(f.value).toBe(ACCENT_PRESETS[0].hex);
    });

    it('typing fires ONLY when the text is a hex normalizeHexColor accepts — canonical lowercase, #rgb expanded; a half-typed value fires nothing and is not refused', () => {
        const onChange = vi.fn();
        render(<Host initial={ACCENT_PRESETS[0].hex} onChange={onChange} />);
        fireEvent.change(hexField(), { target: { value: '#12' } });
        expect(onChange).not.toHaveBeenCalled();
        expect(hexField().value).toBe('#12');
        expect(hexField()).toHaveAttribute('aria-invalid', 'true');
        fireEvent.change(hexField(), { target: { value: 'zzzzzz' } });
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.change(hexField(), { target: { value: '#ABC' } });
        expect(onChange).toHaveBeenLastCalledWith('#aabbcc');
        expect(hexField()).not.toHaveAttribute('aria-invalid');
        fireEvent.change(hexField(), { target: { value: '#1A2A6C' } });
        expect(onChange).toHaveBeenLastCalledWith('#1a2a6c');
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    // Typing a six-digit hex a key at a time was overwritten at the third digit, "#d94" sent as "#dd9944" and written
    // back over the field, so the rest of the colour could not be typed.
    it('typing a hex a key at a time keeps every key: a three-digit stop on the way is sent, never written back over the field', () => {
        const onChange = vi.fn();
        render(<Host initial={ACCENT_PRESETS[0].hex} onChange={onChange} />);
        let text = '';
        for (const key of '#d94f5c') {
            text += key;
            fireEvent.change(hexField(), { target: { value: text } });
            expect(hexField().value).toBe(text);
        }
        expect(onChange).toHaveBeenNthCalledWith(1, '#dd9944');
        expect(onChange).toHaveBeenLastCalledWith('#d94f5c');
        fireEvent.change(hexField(), { target: { value: '#ABC' } });
        expect(hexField().value).toBe('#ABC');
        expect(onChange).toHaveBeenLastCalledWith('#aabbcc');
        // A preset from outside still lands in the field.
        fireEvent.click(radios()[1]);
        expect(hexField().value).toBe(ACCENT_PRESETS[1].hex);
    });

    // Kill: `text-[11.5px]` on either sentence — the canvas value the F lens found under the floor.
    it('the sans sentences — "Or your own —" and the hex hint — sit ON the law’s 12px prose floor, never under it', () => {
        render(<Host initial={ACCENT_PRESETS[0].hex} />);
        const classesOf = (el: Element) => el.className.split(/\s+/).filter(Boolean);
        const label = screen.getByText('Or your own');
        expect(label.tagName).toBe('LABEL');
        expect(classesOf(label)).toContain('text-[12px]');
        expect(classesOf(label).some((c) => /^text-\[(?:9|10|11)(?:\.\d+)?px\]$/.test(c))).toBe(false);
        fireEvent.change(hexField(), { target: { value: '#12' } });
        const hint = document.getElementById(hexField().getAttribute('aria-describedby') as string) as HTMLElement;
        expect(hint).toHaveTextContent(`Six hex digits, like ${ACCENT_PRESETS[0].hex}`);
        expect(classesOf(hint)).toContain('text-[12px]');
        expect(classesOf(hint).some((c) => /^text-\[(?:9|10|11)(?:\.\d+)?px\]$/.test(c))).toBe(false);
    });

    it('a custom hex checks NO swatch, keeps the first swatch as the group tab stop, and a preset click lands back in the field', () => {
        render(<Host initial="#1a2a6c" />);
        const rs = radios();
        expect(rs.every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
        expect(rs[0]).toHaveAttribute('tabindex', '0');
        expect(rs.slice(1).every((r) => r.getAttribute('tabindex') === '-1')).toBe(true);
        expect(hexField().value).toBe('#1a2a6c');
        fireEvent.click(rs[2]);
        expect(hexField().value).toBe(ACCENT_PRESETS[2].hex);
        expect(rs[2]).toHaveAttribute('aria-checked', 'true');
    });
});
