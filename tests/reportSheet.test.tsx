import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EnvelopeDraft } from '../lib/capture/envelope';

// =============================================================================
// The report sheet and the feature ask. One required field; one urgency bit; the nine envelope lines shown in full, each
// struck with a tap and sent empty, named in `struck`; the changelog credit unticked until the reporter ticks it. A refusal
// the server words is shown as said. Filed through the real client to the RPC boundary: the payload is what
// api/actions/support.ts reads.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc } }));

const ReportSheet = (await import('../components/help/report/ReportSheet')).default;
const FeatureAskSheet = (await import('../components/help/report/FeatureAskSheet')).default;
const { SUPPORT_ENVELOPE_LINES } = await import('../lib/support/envelope');
const { screenLabelOf } = await import('../components/help/report/screenLabel');

const DRAFT: EnvelopeDraft = {
    screen: { view: 'dispatch', record: 'SR-4471' },
    build: { version: '16.0.0', deploy: 'd4a91f2c9e' },
    when: { at: '2026-09-14T20:41:00.000Z', timeZone: 'Europe/London' },
    running: { app: 'installed', browser: 'Chrome 141', os: 'Windows' },
    viewport: { width: 1512, height: 842, zoom: 125 },
    role: { name: 'Responder', clearance: { level: 2, name: 'L2' }, onDuty: true },
    network: { online: true, realtime: 'connected' },
    clicks: ['Dispatch', 'SR-4471', 'Refuse request'],
    console: ['403 POST /api/services request:triage SecurityDenial: permission not held'],
};
const label = (v: string) => (v === 'dispatch' ? 'Dispatch' : v);

const sentPayload = () => {
    expect(h.rpc).toHaveBeenCalledTimes(1);
    return h.rpc.mock.calls[0] as [string, Record<string, unknown>];
};

function mountBug(onSent = vi.fn()) {
    render(<ReportSheet open onClose={() => {}} draft={DRAFT} screenLabel={label} orgName="Jim's Rescue" onSent={onSent} />);
    const sheet = screen.getByRole('dialog', { name: 'Report a problem' });
    return { sheet, onSent, words: within(sheet).getByRole('textbox', { name: /What went wrong\?/ }), send: within(sheet).getByRole('button', { name: 'Send it' }) };
}

beforeEach(() => {
    h.rpc.mockReset();
    // What the dispatcher answers (api/services.ts): the handler's result under `data`.
    h.rpc.mockResolvedValue({ success: true, data: { reportId: 'r-1', witnessed: false } });
});
afterEach(cleanup);

describe('the report sheet', () => {
    it('has one required field, and sending it blank, or only spaces, sends nothing and says so', async () => {
        const { sheet, send, words } = mountBug();
        const required = sheet.querySelectorAll('[required], [aria-required="true"]');
        expect(required).toHaveLength(1);
        expect(required[0]).toBe(within(sheet).getByRole('textbox', { name: /What went wrong\?/ }));
        fireEvent.click(send);
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(words, { target: { value: '   ' } });
        fireEvent.click(send);
        expect(await within(sheet).findByText('Say what went wrong.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
    });


    it('shows nine lines in full, in order, each one a button that strikes it', () => {
        const { sheet } = mountBug();
        const envelope = within(sheet).getByRole('region', { name: 'Attached automatically' });
        const lines = within(envelope).getAllByRole('button');
        expect(lines.map((b) => b.getAttribute('data-envelope-line'))).toEqual([...SUPPORT_ENVELOPE_LINES]);
        expect(lines).toHaveLength(9);
        for (const b of lines) expect(b).toHaveAttribute('aria-pressed', 'false');
        expect(within(envelope).getByText('Dispatch · SR-4471')).toBeInTheDocument();
        expect(within(envelope).getByText('1512 × 842 · 125% zoom')).toBeInTheDocument();
        expect(within(envelope).getByText('Dispatch › SR-4471 › Refuse request')).toBeInTheDocument();
        expect(within(envelope).getByText(/permission not held/)).toBeInTheDocument();
        fireEvent.click(lines[8]);
        expect(lines[8]).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(lines[8]);
        expect(lines[8]).toHaveAttribute('aria-pressed', 'false');
    });

    it('a struck line is sent empty and named in struck; every other line goes as drawn, with the urgency bit', async () => {
        const { sheet, words, send } = mountBug();
        const envelope = within(sheet).getByRole('region', { name: 'Attached automatically' });
        fireEvent.click(within(envelope).getByRole('button', { name: /^Console/ }));
        fireEvent.click(within(envelope).getByRole('button', { name: /^Role/ }));
        fireEvent.click(within(sheet).getByRole('switch', { name: 'This is stopping me working' }));
        fireEvent.change(words, { target: { value: 'Refuse does nothing' } });
        fireEvent.click(send);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        const [, payload] = sentPayload();
        expect(Object.keys(payload).sort()).toEqual(['blocking', 'creditOk', 'envelope', 'words']);
        expect(payload.words).toBe('Refuse does nothing');
        expect(payload.blocking).toBe(true);
        const env = payload.envelope as Record<string, unknown>;
        expect(env.console).toBeNull();
        expect(env.role).toBeNull();
        expect(env.struck).toEqual(['role', 'console']);
        for (const line of ['screen', 'build', 'when', 'running', 'viewport', 'network', 'clicks'] as const) expect(env[line]).toEqual(DRAFT[line]);
    });

    it('a refusal the server words is shown as said, and the words stay', async () => {
        h.rpc.mockRejectedValue(Object.assign(new Error('You can send another in 50 minutes. (ref: abc123)'), { status: 429 }));
        const { sheet, words, send, onSent } = mountBug();
        fireEvent.change(words, { target: { value: 'Refuse does nothing' } });
        fireEvent.click(send);
        expect(await within(sheet).findByRole('alert')).toHaveTextContent('You can send another in 50 minutes.');
        expect(within(sheet).getByRole('alert')).not.toHaveTextContent('ref:');
        expect(words).toHaveValue('Refuse does nothing');
        expect(onSent).not.toHaveBeenCalled();
    });

    it('the Console label is in the risk colour only when there are errors; "No errors" is drawn plain', () => {
        const { sheet } = mountBug();
        expect(within(within(sheet).getByRole('button', { name: /^Console/ })).getByText('Console')).toHaveClass('text-risk');
        cleanup();
        render(<ReportSheet open onClose={() => {}} draft={{ ...DRAFT, console: [] }} screenLabel={label} orgName="Jim's Rescue" onSent={vi.fn()} />);
        const quiet = screen.getByRole('dialog', { name: 'Report a problem' });
        const line = within(quiet).getByRole('button', { name: /^Console/ });
        expect(line).toHaveTextContent('No errors');
        expect(within(line).getByText('Console')).not.toHaveClass('text-risk');
        expect(within(line).getByText('Console')).toHaveClass('text-faint');
    });

    it('a failure the server does not word says it did not send', async () => {
        h.rpc.mockRejectedValue(Object.assign(new Error('relation "support_reports" violates check'), { status: 500 }));
        const { sheet, words, send } = mountBug();
        fireEvent.change(words, { target: { value: 'Refuse does nothing' } });
        fireEvent.click(send);
        expect(await within(sheet).findByRole('alert')).toHaveTextContent("Couldn't send it. Try again.");
    });
});

describe('the feature ask', () => {
    it('asks what you want and what you do today; sends the words, what instead, the screen line alone', async () => {
        const onSent = vi.fn();
        render(<FeatureAskSheet open onClose={() => {}} draft={DRAFT} screenLabel={label} onSent={onSent} />);
        const sheet = screen.getByRole('dialog', { name: 'Ask for a feature' });
        expect(sheet.querySelectorAll('[required], [aria-required="true"]')).toHaveLength(1);
        expect(within(sheet).queryByRole('checkbox')).toBeNull();
        expect(within(within(sheet).getByRole('region', { name: 'Where it belongs' })).getAllByRole('button')).toHaveLength(1);
        fireEvent.change(within(sheet).getByRole('textbox', { name: /What do you want to be able to do\?/ }), { target: { value: 'Minimum stock per item' } });
        fireEvent.change(within(sheet).getByRole('textbox', { name: 'What do you do today instead?' }), { target: { value: 'A spreadsheet every Sunday' } });
        fireEvent.click(within(sheet).getByRole('button', { name: "Send to my org's admins" }));
        await waitFor(() => expect(onSent).toHaveBeenCalled());
        const [action, payload] = sentPayload();
        expect(action).toBe('support:file_ask');
        expect(payload).toEqual({
            words: 'Minimum stock per item', whatInstead: 'A spreadsheet every Sunday', creditOk: false,
            envelope: { screen: DRAFT.screen, struck: [] },
        });
    });

    it('names the screen by its title: asked from My record, Where it belongs reads My record', () => {
        const draft: EnvelopeDraft = { ...DRAFT, screen: { view: 'me', record: null } };
        render(<FeatureAskSheet open onClose={() => {}} draft={draft} screenLabel={(v) => screenLabelOf(v, false)} onSent={vi.fn()} />);
        const where = within(screen.getByRole('dialog', { name: 'Ask for a feature' })).getByRole('region', { name: 'Where it belongs' });
        expect(within(where).getByRole('button', { name: /^Screen/ })).toHaveTextContent('My record');
        expect(screenLabelOf('radio-control', false)).toBe('Comms');
        expect(screenLabelOf('no-such-place', false)).toBe('No such place');
    });

    it('its screen line strikes like any line and is sent empty', async () => {
        render(<FeatureAskSheet open onClose={() => {}} draft={DRAFT} screenLabel={label} onSent={vi.fn()} />);
        const sheet = screen.getByRole('dialog', { name: 'Ask for a feature' });
        fireEvent.click(within(within(sheet).getByRole('region', { name: 'Where it belongs' })).getByRole('button'));
        fireEvent.change(within(sheet).getByRole('textbox', { name: /What do you want to be able to do\?/ }), { target: { value: 'Minimum stock per item' } });
        fireEvent.click(within(sheet).getByRole('button', { name: "Send to my org's admins" }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        expect(sentPayload()[1]).toMatchObject({ whatInstead: null, envelope: { screen: null, struck: ['screen'] } });
    });
});
