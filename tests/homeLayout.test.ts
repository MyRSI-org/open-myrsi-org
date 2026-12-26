import { describe, it, expect } from 'vitest';
import {
    DEFAULT_HOME_LAYOUT,
    HOME_LAYOUT_MAX_WIDGETS,
    HOME_WIDGET_KEYS,
    WIDGET_SPAN,
    effectiveHomeLayout,
    parseHomeLayout,
    sameHomeLayout,
} from '../lib/homeLayout';

// =============================================================================
// The home layout parser (lib/homeLayout.ts), the ONE module the server validates a write
// through and the client renders from. What it must hold: a layout is `{ v: 1, widgets }` and
// nothing else is one (envelope refusals); inside a valid envelope an unknown key is DROPPED,
// not fatal (a retired widget must not void the whole arrangement); a repeated key keeps its
// first placement; an unknown size falls back to S; nothing but key and size survives; and the
// walk is bounded before it starts.
// =============================================================================

describe('parseHomeLayout — the envelope', () => {
    it.each([
        ['null', null],
        ['undefined', undefined],
        ['a string', '{"v":1,"widgets":[]}'],
        ['a number', 1],
        ['an array', [{ key: 'assigned_work', size: 'L' }]],
        ['no version', { widgets: [] }],
        ['the wrong version', { v: 2, widgets: [] }],
        ['a string version', { v: '1', widgets: [] }],
        ['widgets missing', { v: 1 }],
        ['widgets not an array', { v: 1, widgets: { key: 'assigned_work' } }],
    ])('refuses %s with null', (_label, input) => {
        expect(parseHomeLayout(input)).toBeNull();
    });

    it('accepts an empty arrangement — a member may hide everything', () => {
        expect(parseHomeLayout({ v: 1, widgets: [] })).toEqual({ v: 1, widgets: [] });
    });

    it('bounds the walk: more than four times the registry is refused outright, not trimmed', () => {
        const tooMany = Array.from({ length: HOME_LAYOUT_MAX_WIDGETS * 4 + 1 }, () => ({ key: 'assigned_work', size: 'S' }));
        expect(parseHomeLayout({ v: 1, widgets: tooMany })).toBeNull();
        const atTheBound = Array.from({ length: HOME_LAYOUT_MAX_WIDGETS * 4 }, () => ({ key: 'assigned_work', size: 'S' }));
        // At the bound the walk runs and the repeats collapse to the one placement.
        expect(parseHomeLayout({ v: 1, widgets: atTheBound })).toEqual({ v: 1, widgets: [{ key: 'assigned_work', size: 'S' }] });
    });
});

describe('parseHomeLayout — inside the envelope', () => {
    it('drops an unknown key and keeps the rest (forward compatibility)', () => {
        const out = parseHomeLayout({ v: 1, widgets: [
            { key: 'retired_widget', size: 'L' },
            { key: 'on_duty_now', size: 'M' },
            { key: 'finances', size: 'S' },
            { key: 'intel', size: 'S' },
        ] });
        expect(out).toEqual({ v: 1, widgets: [{ key: 'on_duty_now', size: 'M' }, { key: 'intel', size: 'S' }] });
    });

    it('drops a placement that is not an object, or has no key', () => {
        const out = parseHomeLayout({ v: 1, widgets: ['assigned_work', null, 7, [], { size: 'L' }, { key: 'operations', size: 'L' }] });
        expect(out).toEqual({ v: 1, widgets: [{ key: 'operations', size: 'L' }] });
    });

    it('a repeated key keeps its FIRST placement', () => {
        const out = parseHomeLayout({ v: 1, widgets: [
            { key: 'operations', size: 'L' },
            { key: 'intel', size: 'S' },
            { key: 'operations', size: 'S' },
        ] });
        expect(out).toEqual({ v: 1, widgets: [{ key: 'operations', size: 'L' }, { key: 'intel', size: 'S' }] });
    });

    it.each([
        ['an unknown letter', 'XL'],
        ['lower case', 'm'],
        ['a number', 6],
        ['missing', undefined],
        ['null', null],
    ])('an unknown size (%s) falls back to S', (_label, size) => {
        expect(parseHomeLayout({ v: 1, widgets: [{ key: 'recruitment', size }] })).toEqual({ v: 1, widgets: [{ key: 'recruitment', size: 'S' }] });
    });

    it('keeps each of the three sizes as given', () => {
        const out = parseHomeLayout({ v: 1, widgets: [
            { key: 'assigned_work', size: 'L' },
            { key: 'on_duty_now', size: 'M' },
            { key: 'operations', size: 'S' },
        ] });
        expect(out?.widgets.map((w) => w.size)).toEqual(['L', 'M', 'S']);
    });

    it('nothing but key and size survives — a third field never reaches the column', () => {
        const out = parseHomeLayout({ v: 1, widgets: [{ key: 'assigned_work', size: 'L', data: { secret: 1 }, permission: 'admin:access' }], extra: true });
        expect(out).toEqual({ v: 1, widgets: [{ key: 'assigned_work', size: 'L' }] });
        expect(Object.keys(out ?? {})).toEqual(['v', 'widgets']);
        expect(Object.keys(out?.widgets[0] ?? {})).toEqual(['key', 'size']);
    });

    it('accepts every registry key', () => {
        const out = parseHomeLayout({ v: 1, widgets: HOME_WIDGET_KEYS.map((key) => ({ key, size: 'S' })) });
        expect(out?.widgets.map((w) => w.key)).toEqual([...HOME_WIDGET_KEYS]);
    });
});

describe('effectiveHomeLayout / sameHomeLayout / the default', () => {
    it('nothing stored, or garbage stored, is the default arrangement — nobody arrives at an empty page', () => {
        expect(effectiveHomeLayout(null)).toBe(DEFAULT_HOME_LAYOUT);
        expect(effectiveHomeLayout(undefined)).toBe(DEFAULT_HOME_LAYOUT);
        expect(effectiveHomeLayout({ v: 3 })).toBe(DEFAULT_HOME_LAYOUT);
        expect(effectiveHomeLayout('nope')).toBe(DEFAULT_HOME_LAYOUT);
    });

    it('a valid stored layout wins over the default, canonicalised', () => {
        const out = effectiveHomeLayout({ v: 1, widgets: [{ key: 'intel', size: 'bogus' }, { key: 'nope' }] });
        expect(out).toEqual({ v: 1, widgets: [{ key: 'intel', size: 'S' }] });
    });

    it('the default lists every key exactly once, and every size is one the grid spans', () => {
        const keys = DEFAULT_HOME_LAYOUT.widgets.map((w) => w.key);
        expect([...keys].sort()).toEqual([...HOME_WIDGET_KEYS].sort());
        expect(new Set(keys).size).toBe(keys.length);
        for (const w of DEFAULT_HOME_LAYOUT.widgets) expect(WIDGET_SPAN[w.size]).toBeGreaterThan(0);
    });

    it('sameHomeLayout compares order, key and size — and nothing else', () => {
        const a = { v: 1 as const, widgets: [{ key: 'intel' as const, size: 'S' as const }, { key: 'operations' as const, size: 'M' as const }] };
        expect(sameHomeLayout(a, { v: 1, widgets: [{ key: 'intel', size: 'S' }, { key: 'operations', size: 'M' }] })).toBe(true);
        expect(sameHomeLayout(a, { v: 1, widgets: [{ key: 'operations', size: 'M' }, { key: 'intel', size: 'S' }] })).toBe(false);
        expect(sameHomeLayout(a, { v: 1, widgets: [{ key: 'intel', size: 'L' }, { key: 'operations', size: 'M' }] })).toBe(false);
        expect(sameHomeLayout(a, { v: 1, widgets: [{ key: 'intel', size: 'S' }] })).toBe(false);
        expect(sameHomeLayout({ v: 1, widgets: [] }, { v: 1, widgets: [] })).toBe(true);
    });
});
