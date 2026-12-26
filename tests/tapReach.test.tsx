import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import TabStrip from '../components/shared/ui/surface/TabStrip';
import ActionButton from '../components/shared/ui/surface/ActionButton';
import { TAP_REACH } from '../components/shared/ui/surface/tapReach';

// A control drawn smaller than 44px (a filter pill, a text link, a Try again in a line) takes a 44px tap on a touch
// screen and keeps its look: a transparent :before, 44px tall, centred on it, never sideways.

afterEach(cleanup);
const classes = (el: Element) => el.className.split(/\s+/);
const reach = TAP_REACH.split(/\s+/);

describe('the touch floor for small controls', () => {
    it('the reach is 44px tall on a touch screen only, and never wider than the control', () => {
        expect(reach).toEqual(expect.arrayContaining(['relative', 'pointer-coarse:before:absolute', 'pointer-coarse:before:h-11', 'pointer-coarse:before:inset-x-0']));
        expect(reach.every((c) => c === 'relative' || c.startsWith('pointer-coarse:'))).toBe(true);
    });

    it('a filter pill carries it; a page tab (44px under md already) does not need it', () => {
        render(<TabStrip variant="pills" items={[{ key: 'a', label: 'Open' }, { key: 'b', label: 'Closed' }]} value="a" onChange={() => undefined} />);
        for (const tab of screen.getAllByRole('tab')) expect(classes(tab)).toEqual(expect.arrayContaining(reach));
    });

    it('a kit link carries it; a sized button keeps its own 44px floor instead', () => {
        render(<><ActionButton variant="link">See all</ActionButton><ActionButton variant="ghost">Save</ActionButton></>);
        expect(classes(screen.getByRole('button', { name: 'See all' }))).toEqual(expect.arrayContaining(reach));
        expect(classes(screen.getByRole('button', { name: 'Save' }))).not.toContain('pointer-coarse:before:h-11');
    });

    it("Home's Open Needs you, the duty pill's Try again and the crash card's Details carry it", () => {
        const src = (rel: string) => readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
        expect(src('components/views/home/NeedsYouRail.tsx')).toMatch(/const LINK = `[^`]*\$\{TAP_REACH\}`;/);
        expect(src('components/layout/Header.tsx')).toMatch(/className=\{`[^`]*\$\{TAP_REACH\}`\} onClick=\{\(\) => \{ void refreshDuty\(\); \}\}/);
        expect(src('components/utility/ErrorBoundary.tsx')).toMatch(/<summary className=\{`[^`]*\$\{TAP_REACH\}`\}>/);
    });
});
