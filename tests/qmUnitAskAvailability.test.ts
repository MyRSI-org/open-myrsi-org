// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { unitAskAvailability } from '../components/views/quartermaster/qmModel';

// A unit ask's AVAILABLE line over a shelf line a direct issue took below nothing reads none free, never a minus.

describe('unitAskAvailability', () => {
    const line = (free: number | null) => ({ inventoryId: 1, name: 'comms unit', quantityEach: 1, needed: 4, free, enough: false });

    it('a line below nothing reads 0 of what is needed, never a minus', () => {
        const said = unitAskAvailability({ members: 4, issuable: 4, enough: false, lines: [line(-2)] } as never);
        expect(said).toMatchObject({ words: 'Short: 0 of 4 comms unit', tone: 'risk', canIssue: false });
    });

    it('a line short above nothing still says what is free', () => {
        expect(unitAskAvailability({ members: 4, issuable: 4, enough: false, lines: [line(2)] } as never).words).toBe('Short: 2 of 4 comms unit');
    });
});
