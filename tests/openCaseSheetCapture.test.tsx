import React from 'react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';

// =============================================================================
// Open a case's classified words are left out of Alt+B's picture. The conduct case's first statement, the vetting case's
// level and reason, and the transfer's reason are typed into the sheet; each is marked data-capture="classified", so the
// real takeSnapshot + prepareFrame + frameSvg draw none of them, while the sheet's own labels stay words (the control).
// =============================================================================

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));

import OpenCaseSheet from '../components/views/peopleOps/casework/OpenCaseSheet';
import { takeSnapshot, prepareFrame } from '../lib/capture/frameClone';
import { EMPTY_NAME_NET } from '../lib/capture/frameNets';
import { frameSvg } from '../lib/capture/drawFrame';
import { pickMember } from './helpers/memberPick';

const MEMBERS = [
    { id: 11, name: 'Alpha', clearanceLevel: { id: 1, level: 1, name: 'Official' }, unit: { id: 7, name: 'Wing' } },
    { id: 13, name: 'Charlie' },
];
const LEVELS = [{ id: 1, level: 1, name: 'Official' }, { id: 5, level: 5, name: 'Codeword Nightjar' }];
const UNITS = [{ id: 7, name: 'Wing' }, { id: 8, name: 'Flight' }];

const realToDataUrl = HTMLCanvasElement.prototype.toDataURL;
beforeAll(() => { HTMLCanvasElement.prototype.toDataURL = () => 'data:,'; });
afterAll(() => { HTMLCanvasElement.prototype.toDataURL = realToDataUrl; });
afterEach(cleanup);

const words = (n: Node) => (n.textContent ?? '').replace(/\s+/g, ' ');
async function picture() {
    const snap = takeSnapshot({ view: 'home', names: EMPTY_NAME_NET });
    const copy = prepareFrame(snap, { reveal: false, brush: [] });
    const svg = await frameSvg({ snapshot: snap, reveal: false, brush: [] }, { font: false });
    return `${words(copy)} | ${words(svg)}`;
}
function Shell({ children }: { children: React.ReactNode }) {
    return <main data-capture-content="">{children}</main>;
}
const sheet = () => render(<Shell><OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={vi.fn()} levels={LEVELS} units={UNITS} /></Shell>);

describe("Open a case in the report's picture", () => {
    it("conduct: the first statement is left out; the sheet's labels stay", async () => {
        sheet();
        pickMember('people-open-case-subject', 11);
        fireEvent.change(screen.getByTestId('people-open-case-statement'), { target: { value: 'Struck a wingman at Port Olisar' } });
        const p = await picture();
        expect(p).not.toContain('Struck a wingman');
        expect(p).toContain('First statement');
    });

    it('vetting: the level under consideration and the reason are left out', async () => {
        sheet();
        fireEvent.click(screen.getByRole('radio', { name: 'Vetting' }));
        pickMember('people-open-case-subject', 11);
        fireEvent.change(screen.getByTestId('people-open-case-level'), { target: { value: '5' } });
        fireEvent.change(screen.getByTestId('people-open-case-why'), { target: { value: 'Flagged by counter-intel review' } });
        expect(document.body.textContent).toContain('Codeword Nightjar');
        const p = await picture();
        expect(p).not.toContain('Codeword Nightjar');
        expect(p).not.toContain('Flagged by counter-intel');
        expect(p).toContain('Level under consideration');
    });

    it("transfer: the reason is left out", async () => {
        sheet();
        fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
        pickMember('people-open-case-subject', 11);
        fireEvent.change(screen.getByTestId('people-open-case-why'), { target: { value: 'Moved off the black-ops roster' } });
        const p = await picture();
        expect(p).not.toContain('black-ops roster');
    });
});
