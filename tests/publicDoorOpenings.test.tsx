// The door's openings. Unauthenticated, so the payload is the allowlist and nothing more: the opaque id, the title,
// the department and the reader as a POSITION word. Apply is the sign-in; "Apply without an opening" stands only where
// the org's model takes general applications, read as one word from hr_settings. No member's name reaches the door.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, within } from '@testing-library/react';

const h = vi.hoisted(() => ({
    rows: [] as unknown[],
    settings: null as Record<string, unknown> | null,
    error: null as { code: string } | null,
    reads: [] as Array<{ table: string; cols: string; calls: unknown[][] }>,
}));

vi.mock('../lib/db/common', () => {
    const from = (table: string) => {
        const rec = { table, cols: '', calls: [] as unknown[][] };
        const b: Record<string, unknown> = {};
        b.select = (cols: string) => { rec.cols = cols; h.reads.push(rec); return b; };
        for (const m of ['eq', 'in', 'or', 'order', 'limit', 'is']) b[m] = (...args: unknown[]) => { rec.calls.push([m, ...args]); return b; };
        b.maybeSingle = async () => (h.error ? { data: null, error: h.error } : { data: table === 'hr_settings' ? h.settings : null, error: null });
        b.then = (resolve: (v: unknown) => unknown) => resolve(h.error ? { data: null, error: h.error } : { data: h.rows, error: null });
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: [], error: null }) },
        handleSupabaseError: () => {}, safeFetch: async () => [], broadcastToOrg: () => {}, getSystemRoles: async () => ({}),
    };
});

const { pickPublicOpenings, getPublicGeneralApply } = await import('../lib/db/public');
const DoorShell = (await import('../components/public/DoorShell')).default;
const { normalizeDoorPayload } = await import('../components/public/doorCopy');

const ORG = '00000000-0000-4000-8000-0000000000a1';
const NOW = Date.UTC(2026, 9, 15, 12);
const row = (id: string, over: Record<string, unknown> = {}) => ({
    id, title: 'Field medic', department: 'Medical', closes_at: null, reader_label: 'the recruiting officer',
    description: 'INTERNAL BRIEF', requirements: ['INTERNAL REQ'], seats: 2, commitment: 'Weekends', created_by_id: 7,
    created_by: { name: 'Rhea Voss' }, assigned_recruiter: 'Kael Drexler', position: { advertise: 'external', name: 'POSITION' },
    ...over,
});

beforeEach(() => { cleanup(); h.rows = []; h.settings = null; h.error = null; h.reads = []; });

describe('Only the allowlist\'s fields leave the server', () => {
    it('each opening is { id, title, department, readerLabel } and no member name, brief or bar rides with it', () => {
        const out = pickPublicOpenings([row('job-1'), row('job-2', { reader_label: '  the quartermaster  ' })], NOW);
        for (const o of out) expect(Object.keys(o).sort()).toEqual(['department', 'id', 'readerLabel', 'title']);
        expect(out.map((o) => o.readerLabel)).toEqual(['the recruiting officer', 'the quartermaster']);
        const wire = JSON.stringify(out);
        for (const leak of ['Rhea Voss', 'Kael Drexler', 'INTERNAL', 'POSITION', 'Weekends', 'job-1', 'seats']) expect(wire).not.toContain(leak);
    });

    it('a reader line that is blank or over 60 characters is none (the writer\'s bound, re-checked on the door)', () => {
        const out = pickPublicOpenings([row('a', { reader_label: '   ' }), row('b', { reader_label: 'x'.repeat(61) }), row('c', { reader_label: null })], NOW);
        expect(out.map((o) => o.readerLabel)).toEqual([null, null, null]);
    });
});

describe('the general path is one word from the org\'s model', () => {
    it('named only (or no settings row) offers none; named and general, or general, offers it; a failed read offers none', async () => {
        expect(await getPublicGeneralApply(ORG)).toBe(false);
        h.settings = { openings_model: 'named' };
        expect(await getPublicGeneralApply(ORG)).toBe(false);
        h.settings = { openings_model: 'named_and_general' };
        expect(await getPublicGeneralApply(ORG)).toBe(true);
        h.settings = { openings_model: 'general' };
        expect(await getPublicGeneralApply(ORG)).toBe(true);
        h.error = { code: 'XX000' };
        expect(await getPublicGeneralApply(ORG)).toBe(false);
        const read = h.reads.find((r) => r.table === 'hr_settings');
        expect(read?.cols).toBe('openings_model');
        expect(read?.calls).toContainEqual(['eq', 'organization_id', ORG]);
    });

    it('fails closed on a missing org', async () => {
        await expect(getPublicGeneralApply('')).rejects.toThrow(/organizationId is required/);
    });
});

describe('the door draws the openings (5b)', () => {
    const payload = (over: Record<string, unknown> = {}) => normalizeDoorPayload({
        enabled: true, org: { name: 'Lyra Rescue', iconUrl: '' }, purpose: 'recruiting', modules: { stats: false, testimonials: false, services: false, links: false },
        openings: [{ id: 'o1', title: 'Field medic', department: 'Medical', readerLabel: 'the recruiting officer', postedBy: 'Rhea Voss' }],
        generalApply: true, ...over,
    })!;

    it('the reader as a position word, never a name; Apply and Apply without an opening are the sign-in', () => {
        const signIn = vi.fn();
        render(<DoorShell payload={payload()} onSignIn={signIn} />);
        const card = screen.getByRole('region', { name: 'Openings' });
        expect(within(card).getByTestId('door-opening-reader')).toHaveTextContent('Read by the recruiting officer');
        expect(card.textContent).not.toContain('Rhea Voss');
        fireEvent.click(within(card).getByRole('button', { name: 'Sign in to apply' }));
        fireEvent.click(within(card).getByRole('button', { name: 'Apply without an opening' }));
        expect(signIn).toHaveBeenCalledTimes(2);
        expect(within(card).getByTestId('door-general-apply')).toHaveTextContent('None of these you? Send a general application');
    });

    it('a model that takes no general application draws no general path', () => {
        render(<DoorShell payload={payload({ generalApply: false })} onSignIn={vi.fn()} />);
        expect(screen.queryByTestId('door-general-apply')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Apply without an opening' })).toBeNull();
    });

    it('no named opening but a general path: the card stands for the general path alone', () => {
        render(<DoorShell payload={payload({ openings: [] })} onSignIn={vi.fn()} />);
        const card = screen.getByRole('region', { name: 'Openings' });
        expect(within(card).queryByTestId('door-openings')).toBeNull();
        expect(within(card).getByRole('button', { name: 'Apply without an opening' })).toBeInTheDocument();
        expect(within(card).queryByRole('button', { name: 'Sign in to apply' })).toBeNull();
    });
});
