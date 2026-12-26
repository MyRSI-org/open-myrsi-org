import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, within, cleanup } from '@testing-library/react';
import { Timeline, TimelineItem } from '../components/shared/ui';

// =============================================================================
// v16 kit — the timeline: one entry per item, in the caller's order, one flat list
// =============================================================================

afterEach(cleanup);

describe('Timeline', () => {
    it('one named list of plain entries, in order: the time, the words, the aside', () => {
        render(
            <Timeline label="Entries">
                <TimelineItem icon="fa-solid fa-medal" tone="warn" time="2026-09-20" aside={<span>Personnel</span>} data-kind="awards" highlight>
                    Commended
                </TimelineItem>
                <TimelineItem icon="fa-solid fa-crosshairs" tone="accent" time="2026-09-19">Halo Sweep</TimelineItem>
            </Timeline>,
        );
        const list = screen.getByRole('list', { name: 'Entries' });
        const entries = within(list).getAllByRole('listitem');
        expect(entries).toHaveLength(2);
        expect(entries[0]).toHaveTextContent('2026-09-20CommendedPersonnel');
        expect(entries[1]).toHaveTextContent('2026-09-19Halo Sweep');
        // Pass-through attributes land on the entry; no list nests inside one.
        expect(entries[0]).toHaveAttribute('data-kind', 'awards');
        entries.forEach((li) => expect(li.querySelector('ul, ol')).toBeNull());
    });

    it('the node is decoration in its tone; the entry says what it is in words', () => {
        render(
            <Timeline label="Entries">
                <TimelineItem icon="fa-solid fa-ban" tone="risk" time="2026-09-01">Rescue Star withdrawn</TimelineItem>
            </Timeline>,
        );
        const node = document.querySelector('[data-timeline-node]') as HTMLElement;
        expect(node).toHaveAttribute('data-timeline-node', 'risk');
        expect(node.closest('[aria-hidden="true"]')).not.toBeNull();
        expect(screen.getByRole('listitem')).toHaveTextContent('Rescue Star withdrawn');
    });

    it('an entry asked for its edge draws a thin rule in its node\'s tone at its start, never a fill; others draw none', () => {
        render(
            <Timeline label="Entries">
                <TimelineItem icon="fa-solid fa-briefcase" tone="ok" time="2026-09-03" edge>Posted to Rescue Pilot</TimelineItem>
                <TimelineItem icon="fa-solid fa-life-ring" tone="info" time="2026-09-02" edge>Medical</TimelineItem>
                <TimelineItem icon="fa-solid fa-pen" time="2026-09-01">Record changed</TimelineItem>
            </Timeline>,
        );
        const [posted, request, plain] = screen.getAllByRole('listitem');
        expect(posted).toHaveAttribute('data-timeline-edge', 'ok');
        expect(Array.from(posted.classList)).toEqual(expect.arrayContaining(['before:absolute', 'before:left-0', 'before:w-0.5', 'before:bg-ok/50']));
        expect(request).toHaveAttribute('data-timeline-edge', 'info');
        expect(request.classList).toContain('before:bg-info/50');
        for (const li of [posted, request]) expect(Array.from(li.classList).filter((c) => /^bg-(ok|info)/.test(c))).toEqual([]);
        expect(plain).not.toHaveAttribute('data-timeline-edge');
        expect(Array.from(plain.classList).filter((c) => c.startsWith('before:'))).toEqual([]);
    });

    it('lays out by its own width (a container), never the viewport', () => {
        render(<Timeline label="Entries"><TimelineItem icon="fa-solid fa-pen" time="t">x</TimelineItem></Timeline>);
        const list = screen.getByRole('list', { name: 'Entries' });
        expect((list.parentElement as HTMLElement).className).toContain('@container/tl');
        expect(screen.getByRole('listitem').className).toContain('@md/tl:grid-cols-');
        expect(screen.getByRole('listitem').className).not.toMatch(/(^|\s)(sm|md|lg|xl):grid-cols/);
    });
});
