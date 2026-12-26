import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import EamBand from '../components/eam/EamBand';
import { PlatformNotice } from '../components/shared/ui';
import type { LiveEam, PlatformNotice as Notice } from '../types';

// =============================================================================
// One measure across the shell's top stack. DashboardApp stacks the org's EAM bands and then MyRSI's notices in one
// full-width column above the sidebar; each band's tint runs the full width while its words sit in a centred measure.
// If the two measures differ, the platform's words start in a different place from the org's on any screen wider than
// that measure (at 1440 px the gap was 80 px). Pinned on the REAL EamBand and the REAL kit strip, so a change to
// either one's measure that the other does not follow fails here.
// =============================================================================

const T0 = Date.parse('2026-10-02T20:14:02.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const eam: LiveEam = {
    id: '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f', rev: 1, sentAt: iso(T0), updatedAt: iso(T0), live: true, stoodDown: null,
    lines: [{
        id: 'aaaaaaaa-0000-4000-8000-000000000001', kind: 'send', rev: 1, body: 'Break off and RTB. All wings to Port Olisar.',
        templateKey: 'rtb', sender: { id: 2, name: 'Kael Drexler' }, at: iso(T0),
    }],
    you: { ackedRev: 1, sender: false }, acks: { count: 23, of: 41 },
};

const notice: Notice = {
    id: '6c1d0e9a-2b3f-4c5d-8e6f-7a8b9c0d1e2f', title: 'Voice channel occupancy isn’t updating', content: 'Voice works.',
    type: 'warning', audience: 'members', createdAt: iso(T0), expiresAt: null, kind: 'degraded', component: 'voice',
    stillWorks: 'Voice works. Boards show Unavailable until this clears.', startsAt: iso(T0), endsAt: null, policyPath: null,
    updatedAt: iso(T0),
};

const noop = vi.fn();

/** The classes that decide where a row's words sit across the page: a max width and the auto margins that centre it. */
const measureOf = (el: Element | null): string[] =>
    [...(el?.classList ?? [])].filter((c) => /^(?:[a-z0-9[\]-]+:)*(?:max-w-\S+|mx-auto|ml-auto|mr-auto)$/.test(c)).sort();

/** A band's content row: the strip's is the child after its tape, the EAM band's its one child. */
const stripRow = (root: ParentNode) => root.querySelector('[data-platform-notice] > div:not([data-tape])');
const eamRow = (root: ParentNode) => root.querySelector('[data-testid="eam-band"] > div');

afterEach(cleanup);

describe('the top stack: MyRSI’s strip and the org’s EAM band share one measure', () => {
    it('the strip centres its words in the EAM band’s measure', () => {
        const { container } = render(
            <div>
                <EamBand
                    eam={eam} now={T0 + 5_000} timezone="UTC" holder={false}
                    onAcknowledge={noop} onRetryAck={noop} onWhoDidntGetIt={noop} onStandDown={noop} onHide={noop}
                />
                <PlatformNotice notice={notice} now={T0 + 5_000} variant="strip" />
            </div>,
        );
        const eamMeasure = measureOf(eamRow(container));
        // Not vacuous: the EAM band does centre its words in a measure.
        expect(eamMeasure).toContain('mx-auto');
        expect(eamMeasure.some((c) => c.startsWith('max-w-'))).toBe(true);
        expect(measureOf(stripRow(container))).toEqual(eamMeasure);
    });

    it('the tint, the edge and the tape still run the full width: the measure is on the content row only', () => {
        const { container } = render(<PlatformNotice notice={notice} now={T0 + 5_000} variant="strip" />);
        const band = container.querySelector('[data-platform-notice]');
        expect(measureOf(band)).toEqual([]);
        expect(measureOf(container.querySelector('[data-tape]'))).toEqual([]);
    });

    it('a card keeps the width it is given (the operator’s preview, the kit)', () => {
        const { container } = render(<PlatformNotice notice={notice} now={T0 + 5_000} variant="card" />);
        expect(stripRow(container)).not.toBeNull();
        expect(measureOf(stripRow(container))).toEqual([]);
    });
});
