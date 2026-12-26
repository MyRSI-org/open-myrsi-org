import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

/**
 * First-time setup, step 5 — FeaturesStep
 * (components/views/onboarding/setup/FeaturesStep.tsx). Pins.
 *   - The four fundamentals, then the three recommended, each with the registry's name,
 *     `does` and a switch named by the name.
 *   - init is the EFFECTIVE state (`moduleOn`) — default-ON keys at `features = {}` read ON,
 *     `enabled: false` reads OFF, an off-by-default key needs `enabled: true`;
 *   - FINISH SETUP writes ONLY the diffs, as `{ key: { enabled } }`, THEN `admin:complete_setup`,
 *     THEN the main refresh, THEN `onContinue` — in that order;
 *   - skipping (no toggles) writes no features but still completes;
 *   - a failed write stops there, names itself in a risk Banner, and does not continue;
 *   - BACK writes nothing; the foot counts the `later` modules from the registry.
 * The kit (Panel, MonoLabel, Switch, ActionButton, Banner) is real; only the two contexts are mocked.
 */

const h = vi.hoisted(() => ({
    features: undefined as Record<string, unknown> | undefined,
    order: [] as string[],
    updateOrgFeatures: vi.fn(async (_patch: Record<string, unknown>) => { h.order.push('updateOrgFeatures'); }),
    rpcAction: vi.fn(async (action: string, _payload?: unknown) => { h.order.push(action); return {}; }),
    refreshMainState: vi.fn(async () => { h.order.push('refreshMainState'); }),
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: h.features }, rpcAction: h.rpcAction, refreshMainState: h.refreshMainState }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ updateOrgFeatures: h.updateOrgFeatures }),
}));

const FeaturesStep = (await import('../components/views/onboarding/setup/FeaturesStep')).default;
const { MODULES } = await import('../lib/modules');
const { FEATURES_STEP_COPY, featuresPatch, laterFoot, STEP_ROWS } = await import('../components/views/onboarding/setup/featuresStepCopy');
const { SETUP_STEPS } = await import('../components/views/onboarding/setup/setupTypes');
const { placeOf } = await import('../lib/adminConsole/pages');

const FUNDAMENTALS = MODULES.filter(m => m.kind === 'fundamental');
const RECOMMENDED = MODULES.filter(m => m.kind === 'recommended');
const LATER = MODULES.filter(m => m.kind === 'later');

const stepIndex = SETUP_STEPS.findIndex(s => s.key === 'features');
const stepCount = SETUP_STEPS.length;

const mount = (over: { onBack?: () => void; onContinue?: () => void } = {}) => {
    // onContinue logs into the same order as the writes, so "after the save landed" is pinned literally.
    const onContinue = over.onContinue ?? vi.fn(() => { h.order.push('onContinue'); });
    const onBack = 'onBack' in over ? over.onBack : vi.fn();
    render(<FeaturesStep onBack={onBack} onContinue={onContinue} stepIndex={stepIndex} stepCount={stepCount} />);
    return { onContinue, onBack };
};

const rowOf = (key: string) => screen.getByTestId(`features-row-${key}`);
const switchOf = (name: string) => screen.getByRole('switch', { name });
const finishButton = () => screen.getByRole('button', { name: /finish setup/i });

beforeEach(() => {
    h.features = {};
    h.order = [];
    h.updateOrgFeatures.mockClear();
    h.updateOrgFeatures.mockImplementation(async () => { h.order.push('updateOrgFeatures'); });
    h.rpcAction.mockClear();
    h.rpcAction.mockImplementation(async (action: string) => { h.order.push(action); return {}; });
    h.refreshMainState.mockClear();
    h.refreshMainState.mockImplementation(async () => { h.order.push('refreshMainState'); });
});

describe('FeaturesStep — the rows', () => {
    it('is STEP 5 OF 6 on the six-step rail, titled by the canvas, with the canvas lede', () => {
        mount();
        expect(stepIndex).toBe(4);
        expect(screen.getByTestId('features-step-eyebrow')).toHaveTextContent('STEP 5 OF 6');
        // The card's title is the page's h1 (one heading register per shell).
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('What does your org actually do?');
        expect(screen.getByText(FEATURES_STEP_COPY.lede)).toBeInTheDocument();
        // The card is a labelled region: the section is named by its heading.
        expect(screen.getByTestId('features-step')).toHaveAttribute('aria-labelledby', screen.getByRole('heading', { level: 1 }).id);
    });

    it('draws the four fundamentals then the three recommended, in order, from the registry', () => {
        mount();
        const rows = screen.getAllByTestId(/^features-row-/).map(r => r.getAttribute('data-testid'));
        expect(rows).toEqual([...FUNDAMENTALS, ...RECOMMENDED].map(m => `features-row-${m.key}`));
        expect(FUNDAMENTALS.map(m => m.key)).toEqual(['operations', 'hr', 'wiki', 'alliances']);
        expect(RECOMMENDED.map(m => m.key)).toEqual(['fleet', 'academy', 'finances']);
        for (const m of STEP_ROWS) {
            const row = within(rowOf(m.key));
            // The visible name (the switch's own label is visually hidden and only NAMES the control).
            expect(row.getByText(m.name, { selector: '.font-semibold' })).toBeInTheDocument();
            expect(row.getByText(m.does)).toBeInTheDocument();
            expect(row.getByRole('switch', { name: m.name })).toBeInTheDocument();
        }
        // No `later` module is drawn on the step — they live in Admin Console › Modules.
        for (const m of LATER) expect(screen.queryByTestId(`features-row-${m.key}`)).toBeNull();
    });

    it('the two group eyebrows are the canvas words (SUGGESTED without the Search & Rescue clause), each heading its own list', () => {
        mount();
        // h2 under the card's h1 — the outline stays contiguous.
        const eyebrows = screen.getAllByRole('heading', { level: 2 }).map(el => el.textContent);
        expect(eyebrows).toEqual(['THE FUNDAMENTALS · ON, AND YOU CAN TURN THEM OFF', 'SUGGESTED · OFF UNTIL YOU SAY']);
        expect(screen.queryByText(/SEARCH & RESCUE/i)).toBeNull();
        const groups = screen.getAllByRole('list');
        expect(groups).toHaveLength(2);
        expect(within(groups[0]).getAllByRole('listitem')).toHaveLength(4);
        expect(within(groups[1]).getAllByRole('listitem')).toHaveLength(3);
    });

    it('the foot counts the registry\'s `later` modules and names the first three — never a hardcoded three', () => {
        mount();
        const foot = screen.getByTestId('features-step-foot');
        const { count, names } = laterFoot();
        expect(count).toBe(LATER.length);
        expect(count).toBeGreaterThan(3);
        expect(names).toEqual(['Marketplace', 'Government', 'Intelligence']);
        // The place is the console page as it renders, never the retired "Admin › Modules".
        expect(placeOf('modules')).toBe('Admin console › Modules');
        expect(foot).toHaveTextContent(`There are ${count} more · Marketplace, Government, Intelligence and others · in ${placeOf('modules')} whenever you want them.`);
        expect(foot).not.toHaveTextContent('Admin › Modules');
        expect(foot).toHaveTextContent('whenever you want them.');
    });
});

describe('FeaturesStep — init is the EFFECTIVE state', () => {
    it('an org at `features = {}` shows the default-ON keys ON and the off-by-default keys OFF — the `moduleOn` reading', () => {
        mount();
        for (const m of STEP_ROWS) {
            expect(switchOf(m.name)).toHaveAttribute('aria-checked', m.defaultOn ? 'true' : 'false');
        }
        // Concretely: the fundamentals + Fleet on; Academy + Finances off.
        expect(switchOf('Operations')).toHaveAttribute('aria-checked', 'true');
        expect(switchOf('Fleet')).toHaveAttribute('aria-checked', 'true');
        expect(switchOf('Academy')).toHaveAttribute('aria-checked', 'false');
        expect(switchOf('Finances')).toHaveAttribute('aria-checked', 'false');
    });

    it('a fresh org (the claim seed: fleet OFF) draws Fleet OFF; `enabled: true` on an off-by-default key draws it ON', () => {
        h.features = { fleet: { enabled: false }, intel: { enabled: false }, finances: { enabled: true } };
        mount();
        expect(switchOf('Fleet')).toHaveAttribute('aria-checked', 'false');
        expect(switchOf('Finances')).toHaveAttribute('aria-checked', 'true');
        expect(switchOf('People Ops')).toHaveAttribute('aria-checked', 'true');
    });

    it('the row icon is `text-ok` when on and `text-faint` when off, and the row carries data-on only when on', () => {
        h.features = { fleet: { enabled: false } };
        mount();
        const onIcon = rowOf('operations').querySelector('i.fa-solid');
        const offIcon = rowOf('fleet').querySelector('i.fa-solid');
        expect(onIcon).toHaveClass('text-ok');
        expect(onIcon).toHaveClass('fa-crosshairs');
        expect(offIcon).toHaveClass('text-faint');
        expect(offIcon).not.toHaveClass('text-ok');
        expect(rowOf('operations')).toHaveAttribute('data-on');
        expect(rowOf('fleet')).not.toHaveAttribute('data-on');
        fireEvent.click(switchOf('Fleet'));
        expect(rowOf('fleet')).toHaveAttribute('data-on');
        expect(rowOf('fleet').querySelector('i.fa-solid')).toHaveClass('text-ok');
    });
});

describe('FeaturesStep — FINISH SETUP is the one save', () => {
    it('writes ONLY the diffs as `{ key: { enabled } }`, then admin:complete_setup, then the main refresh, then onContinue', async () => {
        h.features = { fleet: { enabled: false } };
        const { onContinue } = mount();
        fireEvent.click(switchOf('Fleet'));        // OFF → ON (a diff)
        fireEvent.click(switchOf('Academy'));      // OFF → ON (a diff)
        fireEvent.click(switchOf('Wiki'));         // ON → OFF …
        fireEvent.click(switchOf('Wiki'));         // … → ON again: NOT a diff
        expect(onContinue).not.toHaveBeenCalled();
        fireEvent.click(finishButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateOrgFeatures).toHaveBeenCalledTimes(1);
        expect(h.updateOrgFeatures).toHaveBeenCalledWith({ fleet: { enabled: true }, academy: { enabled: true } });
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(h.rpcAction).toHaveBeenCalledWith('admin:complete_setup', {});
        expect(h.order).toEqual(['updateOrgFeatures', 'admin:complete_setup', 'refreshMainState', 'onContinue']);
    });

    it('a switch turned OFF writes `{ key: { enabled: false } }` — never a bare boolean', async () => {
        const { onContinue } = mount();
        fireEvent.click(switchOf('People Ops'));
        fireEvent.click(finishButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateOrgFeatures).toHaveBeenCalledWith({ hr: { enabled: false } });
    });

    it('skipping — no toggles — writes NO features but still completes setup and continues', async () => {
        const { onContinue } = mount();
        fireEvent.click(finishButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
        expect(h.rpcAction).toHaveBeenCalledWith('admin:complete_setup', {});
        expect(h.order).toEqual(['admin:complete_setup', 'refreshMainState', 'onContinue']);
    });

    it('a failed modules write stops there: the risk banner names it, setup is NOT completed, nothing continues', async () => {
        h.updateOrgFeatures.mockImplementation(async () => { throw new Error('Unknown module.'); });
        const { onContinue } = mount();
        fireEvent.click(switchOf('Academy'));
        fireEvent.click(finishButton());
        const banner = await screen.findByTestId('features-step-failure');
        expect(banner).toHaveAttribute('role', 'alert');
        expect(banner).toHaveTextContent(FEATURES_STEP_COPY.modulesFailed);
        expect(banner).toHaveTextContent('Unknown module.');
        expect(h.rpcAction).not.toHaveBeenCalled();
        expect(h.refreshMainState).not.toHaveBeenCalled();
        expect(onContinue).not.toHaveBeenCalled();
        // The switches are live again for a retry, and the draft is kept.
        expect(switchOf('Academy')).toHaveAttribute('aria-checked', 'true');
        expect(switchOf('Academy')).not.toBeDisabled();
    });

    it('a failed admin:complete_setup names ITSELF (the modules saved) and does not continue', async () => {
        h.rpcAction.mockImplementation(async () => { throw new Error('Setup has not been started for this organization.'); });
        const { onContinue } = mount();
        fireEvent.click(switchOf('Finances'));
        fireEvent.click(finishButton());
        const banner = await screen.findByTestId('features-step-failure');
        expect(banner).toHaveTextContent(FEATURES_STEP_COPY.completeFailed);
        expect(banner).toHaveTextContent('Setup has not been started for this organization.');
        expect(h.updateOrgFeatures).toHaveBeenCalledTimes(1);
        expect(onContinue).not.toHaveBeenCalled();
    });

    it('a failed main refresh never blocks the continue — the writes landed', async () => {
        h.refreshMainState.mockImplementation(async () => { throw new Error('offline'); });
        const { onContinue } = mount();
        fireEvent.click(finishButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('features-step-failure')).toBeNull();
    });

    it('BACK calls onBack and writes nothing; with no onBack there is no Back button', () => {
        const { onBack } = mount();
        fireEvent.click(screen.getByRole('button', { name: /back/i }));
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
        expect(h.rpcAction).not.toHaveBeenCalled();
        cleanupAndRemount();
        expect(screen.queryByRole('button', { name: /back/i })).toBeNull();
        function cleanupAndRemount() {
            document.body.innerHTML = '';
            render(<FeaturesStep onContinue={vi.fn()} stepIndex={stepIndex} stepCount={stepCount} />);
        }
    });

    it('the primary reads FINISH SETUP with the flag glyph and is busy while the save runs', async () => {
        let release: () => void = () => {};
        h.updateOrgFeatures.mockImplementation(() => new Promise<void>(resolve => { release = () => { h.order.push('updateOrgFeatures'); resolve(); }; }));
        const { onContinue } = mount();
        fireEvent.click(switchOf('Academy'));
        const btn = finishButton();
        expect(btn.querySelector('i.fa-flag-checkered')).not.toBeNull();
        fireEvent.click(btn);
        await waitFor(() => expect(btn).toHaveAttribute('aria-busy', 'true'));
        expect(switchOf('Academy')).toBeDisabled();
        // A second click while busy is a no-op.
        fireEvent.click(btn);
        release();
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateOrgFeatures).toHaveBeenCalledTimes(1);
    });
});

describe('featuresPatch — the diff rule, pure', () => {
    it('answers only the rows whose draft differs from the effective value, in `{ enabled }` shape', () => {
        expect(featuresPatch({}, {})).toEqual({});
        // Default-ON keys: asking for ON at `{}` is not a diff; asking for OFF is.
        expect(featuresPatch({}, { operations: true, hr: false })).toEqual({ hr: { enabled: false } });
        // Off-by-default keys: asking for OFF at `{}` is not a diff; ON is.
        expect(featuresPatch({}, { academy: false, finances: true })).toEqual({ finances: { enabled: true } });
        // An explicit server value is the baseline.
        expect(featuresPatch({ fleet: { enabled: false } }, { fleet: true })).toEqual({ fleet: { enabled: true } });
        expect(featuresPatch({ fleet: { enabled: false } }, { fleet: false })).toEqual({});
        // A key that is not one of the step's rows is never written, whatever the draft says.
        expect(featuresPatch({}, { government: true, marketplace: true, intel: false })).toEqual({});
    });

    it('the step writes only registry keys whose switch lives in `features`', () => {
        for (const row of STEP_ROWS) expect(row.source).toBe('features');
    });
});
