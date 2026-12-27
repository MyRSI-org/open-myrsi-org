import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

// =============================================================================
// The return, in words, where the record and the console offer it: a departed member (or a deleted account) who signs in
// again comes back as a client, with nothing the org granted. Said in the record's Record a departure (and Onboarding's
// Part ways, the same list), under the roster's departed list (managePeoplePage.test.tsx), and in the delete dialog's
// words (settingsModel.test.ts). Never "comes back with its rank".
// =============================================================================

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));

const { DepartureDialog } = await import('../components/views/personnel/record/PeopleOpsManage');
const { DEPARTURE_CONSEQUENCES, DEPARTED_RETURN_LINE } = await import('../lib/departureWords');
const { deleteWords } = await import('../components/views/personnel/settings/settingsModel');

afterEach(cleanup);

describe('coming back is a client, said before the act', () => {
    it('Record a departure lists the return with what happens, before the one confirm', () => {
        render(<DepartureDialog memberId={7} memberName="Kova Sen" onClose={() => undefined} onDone={() => undefined} />);
        const list = screen.getByTestId('departure-consequences');
        expect(list).toHaveTextContent(DEPARTED_RETURN_LINE);
        expect(DEPARTURE_CONSEQUENCES).toContain(DEPARTED_RETURN_LINE);
        expect(DEPARTED_RETURN_LINE).toBe('If they sign in again, they come back as a client. What the org gave them does not come back.');
    });

    it('the delete dialog says the same of an account: a client, nothing granted restored, never "with its rank"', () => {
        for (const tier of ['member', 'unknown'] as const) {
            const words = deleteWords(tier).join(' ');
            expect(words, tier).toMatch(/restores your records, as a client/);
            expect(words, tier).not.toMatch(/with its rank/);
        }
        expect(deleteWords('member').join(' ')).toMatch(/Your rank, unit, positions, clearance, profile and RSI handle are not restored/);
    });
});
