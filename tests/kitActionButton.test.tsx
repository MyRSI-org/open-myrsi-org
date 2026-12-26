import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ActionButton from '../components/shared/ui/surface/ActionButton';
import Segmented from '../components/shared/ui/surface/Segmented';
import TabStrip from '../components/shared/ui/surface/TabStrip';

// The kit's primary action is a FILLED brand shape: the org's colour exact with the ink
// computed for it (`text-on-brand`) — not the fitted accent, which is for thin marks. The other
// variants keep the accent family.
const classesOf = (el: Element) => el.className.split(/\s+/);

describe('ActionButton — the primary wears the BRAND family', () => {
    it('primary: from- to-brand-deep text-on-brand, and no accent fill', () => {
        render(<ActionButton>Save</ActionButton>);
        const cls = classesOf(screen.getByRole('button', { name: 'Save' }));
        expect(cls).toContain('from-brand-2');
        expect(cls).toContain('to-brand-deep');
        expect(cls).toContain('text-on-brand');
        expect(cls).not.toContain('from-accent-2');
        expect(cls).not.toContain('to-accent-deep');
        expect(cls).not.toContain('text-on-accent');
    });
    it('link and ghost stay on the fitted accent / ink (thin marks, not fills)', () => {
        render(<><ActionButton variant="link">More</ActionButton><ActionButton variant="ghost">Back</ActionButton></>);
        expect(classesOf(screen.getByRole('button', { name: 'More' }))).toContain('text-accent');
        expect(classesOf(screen.getByRole('button', { name: 'Back' }))).not.toContain('from-brand-2');
    });
});

describe('ActionButton — alarm, the filled risk for the one button that raises an alarm', () => {
    it('fills with risk; danger stays the outline', () => {
        render(<><ActionButton variant="alarm">Issue EAM</ActionButton><ActionButton variant="danger">Delete</ActionButton></>);
        expect(screen.getByRole('button', { name: 'Issue EAM' }).className.split(/\s+/)).toContain('bg-risk');
        expect(screen.getByRole('button', { name: 'Delete' }).className.split(/\s+/)).toContain('bg-transparent');
    });
});

// The kit carries the 44px touch floor, so a phone tap target never depends on the call site remembering it. Under md both
// sizes stand at least 44px; a button of a glyph alone is 44px wide too; the bare-text link draws no box and takes neither.
// The radio choices and the tabs hold the same floor.
describe('the touch floor (44px under md)', () => {
    it('both sizes stand 44px under md, whatever the call site passes', () => {
        render(<><ActionButton size="sm">Small</ActionButton><ActionButton size="md">Medium</ActionButton><ActionButton>Default</ActionButton></>);
        for (const name of ['Small', 'Medium', 'Default']) {
            const b = screen.getByRole('button', { name });
            expect(classesOf(b), name).toContain('max-md:min-h-11');
            expect(classesOf(b), name).not.toContain('max-md:min-w-11');
        }
    });

    it('a glyph alone is 44px wide too, at either size; the link variant takes no box', () => {
        render(<>
            <ActionButton size="sm" icon={<i className="fa-solid fa-xmark" />} aria-label="Dismiss" />
            <ActionButton size="md" icon={<i className="fa-solid fa-plus" />} aria-label="Add" />
            <ActionButton variant="link">Read more</ActionButton>
        </>);
        for (const name of ['Dismiss', 'Add']) expect(classesOf(screen.getByRole('button', { name })), name).toEqual(expect.arrayContaining(['max-md:min-h-11', 'max-md:min-w-11']));
        const link = classesOf(screen.getByRole('button', { name: 'Read more' }));
        expect(link.filter((t) => /min-(h|w)-11/.test(t))).toEqual([]);
    });

    it('a link-shaped ActionButton (href) holds the floor the same way', () => {
        render(<ActionButton href="/x" size="sm">Open</ActionButton>);
        expect(classesOf(screen.getByRole('link', { name: 'Open' }))).toContain('max-md:min-h-11');
    });

    it('a Segmented choice and a tab stand 44px under md, at every size', () => {
        render(<>
            <Segmented label="View sm" size="sm" options={[{ value: 'a', label: 'Yours' }, { value: 'b', label: 'All' }]} value="a" onChange={() => {}} />
            <Segmented label="View md" options={[{ value: 'a', label: 'Mine' }, { value: 'b', label: 'Every' }]} value="a" onChange={() => {}} />
            <TabStrip items={[{ key: 'one', label: 'Overview' }, { key: 'two', label: 'History' }]} value="one" onChange={() => {}} />
        </>);
        for (const name of ['Yours', 'All', 'Mine', 'Every']) expect(classesOf(screen.getByRole('radio', { name })), name).toContain('max-md:min-h-11');
        for (const name of ['Overview', 'History']) expect(classesOf(screen.getByRole('tab', { name })), name).toContain('max-md:min-h-11');
    });
});
