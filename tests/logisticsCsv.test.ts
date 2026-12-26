// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { movementsCsv, shortCsv } from '../components/views/logistics/logisticsModel';

/**
 * The Logistics CSVs (the ledger and the buy list) go through lib/csv: every cell quoted, a member's free text
 * defused as a formula, signed units left numeric, and the first row saying what the file covers.
 */
const row = (over: Record<string, unknown> = {}) => ({
    kind: 'kit' as const, id: 'kit:1', at: '2026-10-05T12:07:00Z', reason: 'issue', delta: -1, itemName: 'Armour', unit: null,
    actor: { id: 1, name: 'D. Okonkwo' }, party: { id: 7, name: '=cmd|calc' }, place: { id: 1, name: '@Hangar' }, eraId: null, ...over,
});

describe('the movements CSV', () => {
    it('states its window, defuses member text and keeps units numeric', () => {
        const lines = movementsCsv([row()], 'Movements, last 30 days').split('\r\n');
        expect(lines[0]).toBe('"Movements, last 30 days"');
        expect(lines[1]).toBe('"When (UTC)","Kind","What happened","Units","From","To","Where","Note","Source"');
        expect(lines[2]).toContain(`"'=cmd|calc"`);
        expect(lines[2]).toContain(`"'@Hangar"`);
        expect(lines[2]).toContain('"-1"');
        expect(lines[2]).not.toContain(`"'-1"`);
    });
});

describe('the buy list CSV', () => {
    it('states its cut and defuses item names', () => {
        const csv = shortCsv([{ kind: 'commodity', refId: 1, placeId: 1, placeName: 'Bay 3', catalogId: 1, itemName: '+SUM(A1)', unit: 'SCU', held: 300, minLevel: 2000 }], 'Below level, the first 1 of 9');
        const lines = csv.split('\r\n');
        expect(lines[0]).toBe('"Below level, the first 1 of 9"');
        expect(lines[2]).toBe(`"'+SUM(A1)","Commodity","Bay 3","300","2000","1700","SCU"`);
    });
});
