import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { REFRESH_MONTHS_WORDS } from '../lib/certCurrency';
import type { Certification } from '../types';

// =============================================================================
// Credentials' certificate editor (the v15 body, kept mounted) gains the refresh interval: "Refresh interval N months",
// and "Counted from today for current holders." once the months differ from the ones set now (the server stamps the
// change, so every holder counts from it).
//   - The field shows the months the org's certificate list carries; a list that carried none draws no field and says
//     it could not be read (never "none" for "could not tell"); adding a certificate takes no interval (the server's
//     admin:add_certification ignores one), so no field is drawn there.
//   - 1 to 60, or empty for none; anything else is refused in the server's own words and nothing is sent.
//   - A refusal from the server is shown in its words.
// =============================================================================

const h = vi.hoisted(() => ({
    add: vi.fn(async (_d: Record<string, unknown>): Promise<void> => undefined),
    update: vi.fn(async (_d: Record<string, unknown>): Promise<void> => undefined),
    toast: vi.fn(),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ addCertification: h.add, updateCertification: h.update }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));
vi.mock('../services/apiService', () => ({ default: {} }));

const CertificationModal = (await import('../components/modals/CertificationModal')).default;
const { REFRESH_COUNTED_WORDS } = await import('../components/modals/CertificationModal');

const CERT: Certification = { id: 9, name: 'Field Medic', description: 'Patches people up.', icon: 'fa-solid fa-kit-medical', refreshMonths: 12 };
const open = (certification?: Certification) => render(<CertificationModal isOpen onClose={vi.fn()} certification={certification} />);
const field = () => screen.queryByLabelText('Refresh interval') as HTMLInputElement | null;
const save = async (name = /Save changes|Create certification/) => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
};
const words = () => screen.queryByTestId('cert-refresh-words')?.textContent ?? null;

beforeEach(() => { h.add.mockClear(); h.update.mockClear(); h.update.mockImplementation(async () => undefined); h.toast.mockClear(); });
afterEach(() => cleanup());

describe('Credentials: the certificate\'s refresh interval', () => {
    it('shows the months set now, says nothing until they change, and saves the same months back unchanged', async () => {
        open(CERT);
        expect(field()).toHaveValue('12');
        expect(words()).toBe('');
        await save();
        expect(h.update).toHaveBeenCalledTimes(1);
        expect(h.update.mock.calls[0][0]).toMatchObject({ id: 9, name: 'Field Medic', refreshMonths: 12 });
    });

    it('new months say "Counted from today for current holders." and are what is sent', async () => {
        open(CERT);
        fireEvent.change(field()!, { target: { value: '6' } });
        expect(words()).toBe(REFRESH_COUNTED_WORDS);
        expect(REFRESH_COUNTED_WORDS).toBe('Counted from today for current holders.');
        await save();
        expect(h.update.mock.calls[0][0]).toMatchObject({ id: 9, refreshMonths: 6 });
    });

    it('a certificate with no interval can be given one; emptied, an interval is cleared (none is sent as null)', async () => {
        open({ ...CERT, refreshMonths: null });
        expect(field()).toHaveValue('');
        fireEvent.change(field()!, { target: { value: '24' } });
        expect(words()).toBe(REFRESH_COUNTED_WORDS);
        cleanup();
        open(CERT);
        fireEvent.change(field()!, { target: { value: '' } });
        expect(words()).toBe('');
        await save();
        expect(h.update.mock.calls[0][0]).toMatchObject({ refreshMonths: null });
    });

    it('outside 1 to 60, or not a whole number, is refused in the server\'s words and nothing is sent', async () => {
        for (const bad of ['0', '61', 'ab', '1.5']) {
            open(CERT);
            fireEvent.change(field()!, { target: { value: bad } });
            expect(words(), bad).toBe(REFRESH_MONTHS_WORDS);
            expect(field()).toHaveAttribute('aria-invalid', 'true');
            await save();
            expect(h.update, bad).not.toHaveBeenCalled();
            cleanup();
        }
    });

    it('an interval the list did not carry draws no field and says so; nothing about the interval is sent', async () => {
        const unread: Certification = { id: 9, name: 'Field Medic' };
        open(unread);
        expect(field()).toBeNull();
        expect(screen.getByTestId('cert-refresh-unread')).toHaveTextContent("Couldn't load refresh interval");
        await save();
        expect(h.update.mock.calls[0][0]).not.toHaveProperty('refreshMonths');
    });

    it('a new certificate takes no interval (the server adds none), so no field is drawn and none is sent', async () => {
        open();
        expect(field()).toBeNull();
        expect(screen.queryByTestId('cert-refresh-unread')).toBeNull();
        fireEvent.change(screen.getByLabelText(/Certification name/), { target: { value: 'Rescue Pilot' } });
        await save();
        expect(h.add).toHaveBeenCalledTimes(1);
        expect(h.add.mock.calls[0][0]).not.toHaveProperty('refreshMonths');
    });

    it('a refusal from the server is shown in its words', async () => {
        h.update.mockImplementation(async () => { throw new Error(REFRESH_MONTHS_WORDS); });
        open(CERT);
        await save();
        // Said in the dialog (a toast would sit under its backdrop), in the server's words.
        expect(screen.getByRole('alert')).toHaveTextContent(REFRESH_MONTHS_WORDS);
        expect(h.toast).not.toHaveBeenCalled();
    });
});

describe('the org\'s certificate list carries the months (the main reference read)', () => {
    it('selects refresh_months by name and maps it; a row without it is none, never a guess', async () => {
        const { CERTIFICATION_REF_SELECT, toCertificationRef } = await import('../lib/db/mappers');
        expect(CERTIFICATION_REF_SELECT.split(',').map((c) => c.trim())).toContain('refresh_months');
        expect(CERTIFICATION_REF_SELECT).not.toMatch(/\*/);
        const row = { id: 9, organization_id: 'o', name: 'Field Medic', description: null, icon: null, image_url: null, created_at: '' } as never;
        expect(toCertificationRef({ ...(row as object), refresh_months: 12 } as never)).toMatchObject({ id: 9, refreshMonths: 12 });
        expect(toCertificationRef(row)).toMatchObject({ id: 9, refreshMonths: null });
    });
});
