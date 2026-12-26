import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { STATUS_WORDS, resolveStatus, isRegisteredStatus, StatusTone } from '../lib/statusVocabulary';
import StatusChip from '../components/shared/ui/surface/StatusChip';

// The registry is the mechanism that stops a module inventing a hue or relabelling a status:
// StatusChip takes a WORD, the hue comes from the list, and a word that is not on the list
// renders as Unknown (and throws in development).

describe('the 9 registry', () => {
    it('is one list: no word sits under two hues', () => {
        const seen = new Map<string, StatusTone>();
        for (const tone of Object.keys(STATUS_WORDS) as StatusTone[]) {
            for (const word of STATUS_WORDS[tone]) {
                expect(seen.has(word.toLowerCase()), `"${word}" is registered twice`).toBe(false);
                seen.set(word.toLowerCase(), tone);
            }
        }
    });

    it('carries the Baseline list and the four words the kit adds', () => {
        expect(resolveStatus('Withheld')).toEqual({ word: 'Withheld', tone: 'alert', registered: true });
        expect(resolveStatus('Live').tone).toBe('ok');
        expect(resolveStatus('As of').tone).toBe('info');
        expect(resolveStatus('Frozen').tone).toBe('warn');
        expect(resolveStatus('Recent records only').tone).toBe('warn');
        expect(resolveStatus('Lapsed').tone).toBe('warn');   // Lapsed is the state worth a nudge
        expect(resolveStatus('Unknowable').tone).toBe('neutral');
        expect(resolveStatus('Unknowable').word).not.toBe(resolveStatus('typo').word);
        expect(resolveStatus('Expiring').tone).toBe('warn');
    });

    it('carries Unavailable under alert: a carrier that could not be read, distinct from Unknowable and Unknown', () => {
        expect(resolveStatus('Unavailable')).toEqual({ word: 'Unavailable', tone: 'alert', registered: true });
        expect(resolveStatus('UNAVAILABLE').word).toBe('Unavailable');
        expect(resolveStatus('Unavailable').word).not.toBe(resolveStatus('Unknowable').word);
        expect(resolveStatus('Unavailable').word).not.toBe(resolveStatus('typo').word);
    });

    it('Unavailable never pulses, whatever the caller asks', () => {
        const { container } = render(<StatusChip word="Unavailable" dot live />);
        expect(container.firstElementChild?.className).not.toContain('animate-pulse-live');
        expect(container.firstElementChild?.className).toContain('text-alert');
        expect(container.firstElementChild).toHaveAttribute('data-status', 'Unavailable');
    });

    it('carries the module states the home draws, each under an existing hue — never a new one', () => {
        // The eleven words the 1a widget bodies render through statusChip. A body that draws one of
        // these with a caller-chosen hue is the defect this pins closed; the registry decides.
        expect(resolveStatus('Standing')).toEqual({ word: 'Standing', tone: 'alert', registered: true });
        expect(resolveStatus('Proposed')).toEqual({ word: 'Proposed', tone: 'warn', registered: true });
        expect(resolveStatus('Stalled')).toEqual({ word: 'Stalled', tone: 'warn', registered: true });
        expect(resolveStatus('Delivered')).toEqual({ word: 'Delivered', tone: 'ok', registered: true });
        expect(resolveStatus('Open')).toEqual({ word: 'Open', tone: 'ok', registered: true });
        expect(resolveStatus('In progress')).toEqual({ word: 'In progress', tone: 'info', registered: true });
        expect(resolveStatus('Enrolled')).toEqual({ word: 'Enrolled', tone: 'info', registered: true });
        for (const stage of ['Candidacy', 'Runoff', 'Debate']) {
            expect(resolveStatus(stage)).toEqual({ word: stage, tone: 'info', registered: true });
        }
        // An open vote is every holder's nudge, one amber on a page (the record's chip, the passage rail's current segment,
        // the home widget's row alike).
        expect(resolveStatus('Voting')).toEqual({ word: 'Voting', tone: 'warn', registered: true });
        // The bill words each have their row, so a record's one chip never falls back to Unknown.
        expect(['Passed', 'Vetoed', 'Repealed', 'Amended'].map((w) => resolveStatus(w).tone)).toEqual(['ok', 'risk', 'neutral', 'neutral']);
        // The raw values the modules store still find their row: a contract's `in_progress`
        // does not (it is the module's job to say the word), but the upper-cased chip does.
        expect(resolveStatus('IN PROGRESS').word).toBe('In progress');
        expect(resolveStatus('in_progress').registered).toBe(false);
        // Still exactly seven hues.
        expect(Object.keys(STATUS_WORDS).sort()).toEqual(['accent', 'alert', 'info', 'neutral', 'ok', 'risk', 'warn']);
    });

    it('matches case-insensitively and restores the registered casing', () => {
        expect(resolveStatus('PAST DUE')).toEqual({ word: 'Past due', tone: 'warn', registered: true });
        expect(resolveStatus('  sealed ')).toEqual({ word: 'Sealed', tone: 'alert', registered: true });
    });

    it('resolves anything else to Unknown / neutral, never to a known word — a null column included', () => {
        expect(resolveStatus('Pending review')).toEqual({ word: 'Unknown', tone: 'neutral', registered: false });
        expect(resolveStatus(null)).toEqual({ word: 'Unknown', tone: 'neutral', registered: false });
        expect(resolveStatus(undefined).registered).toBe(false);
        expect(isRegisteredStatus('Pending review')).toBe(false);
        expect(isRegisteredStatus('Unknown')).toBe(true);
    });
});

describe('StatusChip', () => {
    it('takes the hue from the registry, not the call site', () => {
        const { getByText } = render(<StatusChip word="Frozen" />);
        const chip = getByText('Frozen');
        expect(chip.className).toContain('text-warn');
        expect(chip).toHaveAttribute('data-status', 'Frozen');
    });

    it('throws in development on an unregistered word', () => {
        vi.stubEnv('DEV', true);
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(() => render(<StatusChip word="Kinda fine" />)).toThrow(/not a registered status word/);
        quiet.mockRestore();
        vi.unstubAllEnvs();
    });

    it('renders an unregistered word as Unknown in production', () => {
        vi.stubEnv('DEV', false);
        const { getByText } = render(<StatusChip word="Kinda fine" />);
        const chip = getByText('Unknown');
        expect(chip.className).toContain('text-mute');
        expect(chip).toHaveAttribute('data-status', 'Unknown');
        vi.unstubAllEnvs();
    });

    it('the registry wins over a loosely typed spread: tone and the data-status hook cannot be overridden', () => {
        const spoof = { tone: 'risk', 'data-status': 'Active' } as object;
        const { getByText } = render(<StatusChip word="Frozen" {...spoof} />);
        const chip = getByText('Frozen');
        expect(chip.className).toContain('text-warn');
        expect(chip.className).not.toContain('text-risk');
        expect(chip).toHaveAttribute('data-status', 'Frozen');
    });

    it('pulses only the dot shape, only for Live (and an open vote, Voting: tests/kitGovernment), only when asked', () => {
        const live = render(<StatusChip word="Live" dot live />);
        expect(live.container.firstElementChild?.className).toContain('animate-pulse-live');
        live.unmount();
        const boxed = render(<StatusChip word="Live" live />);
        expect(boxed.container.firstElementChild?.className).not.toContain('animate-pulse-live');
        boxed.unmount();
        const frozen = render(<StatusChip word="Frozen" dot live />);
        expect(frozen.container.firstElementChild?.className).not.toContain('animate-pulse-live');
        frozen.unmount();
        // ok-toned but static: never pulses, whatever the caller asks.
        const resolved = render(<StatusChip word="Resolved" dot live />);
        expect(resolved.container.firstElementChild?.className).not.toContain('animate-pulse-live');
        resolved.unmount();
        const still = render(<StatusChip word="Live" dot />);
        expect(still.container.firstElementChild?.className).not.toContain('animate-pulse-live');
    });
});
