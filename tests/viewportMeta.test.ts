// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync  } from 'node:fs';
import { resolve  } from 'node:path';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';
import postcss, { type AtRule, type Rule } from 'postcss';
import { TextInput, Select, TextArea } from '../components/shared/ui/surface/Field';
import { KitSearch } from '../components/shared/ui/surface/FilterBar';
import Modal from '../components/shared/ui/surface/Modal';
import WikiEditor from '../components/views/wiki/WikiEditor';

// =============================================================================
// A phone may zoom. The page's viewport fits the screen, runs under the notch and the home indicator
// (`viewport-fit=cover`, the insets are tests/safeAreaStickyBars.test.ts) and never locks pinch-zoom (no maximum-scale,
// no user-scalable). The lock was there to stop iOS zooming into a 13px field on focus, so the same change makes every
// text control 16px on a touch screen: the rule in styles/surfaces.css, read by its own selectors and matched against
// the kit's real controls.
// =============================================================================

afterEach(cleanup);

const html = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8');
const doc = new DOMParser().parseFromString(html, 'text/html');

const viewport = (): Map<string, string> => {
    const content = doc.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '';
    return new Map(content.split(',').map((part) => {
        const [k, v = ''] = part.split('=').map((s) => s.trim().toLowerCase());
        return [k, v] as [string, string];
    }));
};

describe('the viewport lets a phone zoom and use the whole screen', () => {
    it('fits the device width at scale 1 and covers the screen edges', () => {
        const v = viewport();
        expect(v.get('width')).toBe('device-width');
        expect(Number(v.get('initial-scale'))).toBe(1);
        expect(v.get('viewport-fit')).toBe('cover');
    });

    it('never locks zoom', () => {
        const v = viewport();
        expect(v.has('maximum-scale')).toBe(false);
        expect(v.has('minimum-scale')).toBe(false);
        expect(v.has('user-scalable')).toBe(false);
    });

    it('is a dark page before the stylesheet arrives, and the body carries the ground alone', () => {
        expect(doc.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark');
        expect([...doc.body.classList]).toEqual(['bg-ground']);
    });
});

/** The coarse-pointer rules that set a font size, with the layer (if any) each sits in. */
const coarseRules = (): Array<{ rule: Rule; size: string; layered: boolean }> => {
    const out: Array<{ rule: Rule; size: string; layered: boolean }> = [];
    postcss.parse(readFileSync(resolve(__dirname, '..', 'styles', 'surfaces.css'), 'utf8')).walkAtRules('media', (at) => {
        if (!/\(\s*pointer\s*:\s*coarse\s*\)/.test(at.params)) return;
        at.walkRules((rule) => {
            rule.walkDecls('font-size', (d) => {
                let layered = false;
                for (let p = rule.parent; p; p = (p as AtRule).parent) if (p.type === 'atrule' && (p as AtRule).name === 'layer') layered = true;
                out.push({ rule, size: d.value, layered });
            });
        });
    });
    return out;
};
const coarseSelectors = (): string[] => coarseRules().flatMap((r) => r.rule.selectors);
const sixteenOnTouch = (el: Element): boolean => coarseSelectors().some((s) => el.matches(s));

describe('on a touch screen every text control is 16px, so focusing one never zooms the page', () => {
    it('the rule is 16px or more and unlayered (it must outrank the size utility on the control)', () => {
        const rules = coarseRules();
        expect(rules.length).toBeGreaterThan(0);
        for (const r of rules) {
            expect(r.layered, r.rule.selector).toBe(false);
            const px = /^(\d+(?:\.\d+)?)px$/.exec(r.size);
            expect(px, r.size).not.toBeNull();
            expect(Number(px![1])).toBeGreaterThanOrEqual(16);
        }
    });

    it('covers the kit\'s text input, select, text area and the filter bar\'s search', () => {
        const { container } = render(React.createElement('div', null,
            React.createElement(TextInput, { 'aria-label': 'Name', defaultValue: '' }),
            React.createElement(Select, { 'aria-label': 'Kind', defaultValue: 'a' }, React.createElement('option', { value: 'a' }, 'A')),
            React.createElement(TextArea, { 'aria-label': 'Notes', defaultValue: '' }),
            React.createElement(KitSearch, { value: '', onChange: () => {}, placeholder: 'Search members', label: 'Search members' }),
        ));
        const controls = Array.from(container.querySelectorAll('input, select, textarea'));
        expect(controls).toHaveLength(4);
        for (const c of controls) expect(sixteenOnTouch(c), c.outerHTML.slice(0, 80)).toBe(true);
    });

    it('a raw field anywhere in the app is covered too; only a control drawn larger opts out', () => {
        document.body.innerHTML = '<input type="text" class="text-[12px]"><input data-display-control="" class="text-[19px]">';
        const [plain, display] = Array.from(document.body.querySelectorAll('input'));
        expect(sixteenOnTouch(plain)).toBe(true);
        expect(sixteenOnTouch(display)).toBe(false);
    });

    // A rich-text editor (TipTap) is a contenteditable that names no size of its own: in a dialog's body it would be 13px,
    // and focusing it would zoom the page (the motion editor, the bill editor's dialog). Rendered: the kit dialog round the
    // real editor. A read-only editor (contenteditable=false) is reading, not a field, and keeps the page's size.
    it('a rich-text editor in a dialog\'s body is covered; a read-only one is not', async () => {
        render(React.createElement(Modal, {
            open: true, onClose: () => {}, title: 'Raise a motion',
            children: React.createElement(WikiEditor, { profile: 'wiki', content: {}, editable: true }),
        }));
        const field = await waitFor(() => {
            const el = document.querySelector('[contenteditable="true"]');
            if (!el) throw new Error('no editor yet');
            return el;
        });
        expect(field.closest('dialog')).not.toBeNull();
        expect(field.closest('.text-\\[13px\\]'),'the dialog body sets 13px, which the editor inherits').not.toBeNull();
        expect(sixteenOnTouch(field)).toBe(true);
        cleanup();
        document.body.innerHTML = '<div class="ProseMirror" contenteditable="false"><p>Read</p></div>';
        expect(sixteenOnTouch(document.body.firstElementChild as Element)).toBe(false);
    });
});
