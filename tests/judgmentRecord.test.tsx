import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The judgment record (Government 24t, lower) over its own strict read (`gov_judgment?id=`), rendered. The document in
// the serif with a framed signature per judge who signed and each dissent on its own line; "What the app did" with each
// line's state ("Couldn't carry this out: <why>" where it failed) and "Recommendations" with each desk's answer (Owed,
// Accepted, Refused with the signed reason); a judgment an appeal replaced always says so. The record re-reads on a relay
// naming its own id AND on a judgment relay naming none (a closed hearing's), never on another's.
// =============================================================================

const JUDGMENT = '7b8c9d0e-1f2a-4b3c-8d4e-5f6071829304';
const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const LATER = '9d0e1f2a-3b4c-4d5e-8f60-718293a4b5c6';
const h = vi.hoisted(() => ({
    reads: [] as string[],
    answer: (_q: string): unknown => null,
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => iso ?? '', { date: (iso?: string | null) => (iso ? iso.slice(0, 10) : ''), time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 5, name: 'Viewer' }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: vi.fn(async (q: string) => { h.reads.push(q); return h.answer(q); }) },
}));

import { JudgmentRecordPage } from '../components/views/government/justice/JusticeRecords';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const action = (over: Record<string, unknown>) => ({
    id: `a-${String(over.kind)}`, kind: 'conduct', mode: 'does', state: 'done', words: 'Recorded on their conduct record now', desk: null,
    answeredAt: null, answeredBy: null, answer: null, ...over,
});
const record = (over: { judgment?: Record<string, unknown>; appeal?: Record<string, unknown>; [k: string]: unknown } = {}) => {
    const { judgment = {}, appeal = {}, ...rest } = over;
    return {
        judgment: {
            id: JUDGMENT, caseId: CASE, ref: '2026-04', kind: 'contested_conduct', mode: 'tribunal', finding: 'proven', appealOutcome: null,
            body: 'Standing order 4 was broken. Proven.', enteredAt: '2026-09-15T10:00:00Z', appealDueAt: '2026-09-29T10:00:00Z',
            accused: person(40, 'T. Vance'), otherParty: null, ...judgment,
        },
        signatures: [
            { person: person(9, 'Lt Raghunathan'), officeLabel: 'Judge', kind: 'sign', dissent: null, signedAt: '2026-09-15T09:00:00Z' },
            { person: person(11, 'Cdr Osei'), officeLabel: 'Judge', kind: 'sign', dissent: null, signedAt: '2026-09-15T10:00:00Z' },
            { person: person(12, 'Lt Mora'), officeLabel: 'Judge', kind: 'dissent', dissent: 'The second hull withdrew first.', signedAt: '2026-09-15T09:30:00Z' },
        ],
        actions: [],
        appeal: { lodged: null, replaced: false, replacedBy: null, appealOf: null, ...appeal },
        may: { appeal: false },
        ...rest,
    };
};
const crumbs = [{ label: 'Government' }, { label: 'Judgments' }];
const onOpenJudgment = vi.fn();
const onOpenCase = vi.fn();
const mount = () => render(<JudgmentRecordPage id={JUDGMENT} icon="fa-landmark" crumbs={crumbs} bodyClassName="" onOpenJudgment={onOpenJudgment} onOpenCase={onOpenCase} />);
const recordReads = () => h.reads.filter((r) => r.startsWith(`gov_judgment&id=${JUDGMENT}`)).length;
const relay = async (detail: Record<string, unknown>) => { await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail })); }); };

beforeEach(() => {
    h.reads = [];
    h.answer = () => record();
    onOpenJudgment.mockReset();
    onOpenCase.mockReset();
});
afterEach(cleanup);

describe('the document', () => {
    it('the text in the serif, a framed signature per judge who signed, and the dissent on its own line', async () => {
        mount();
        const doc = await screen.findByTestId('judgment-document');
        expect(within(doc).getByTestId('judgment-text')).toHaveTextContent('Standing order 4 was broken. Proven.');
        const signers = within(doc).getByTestId('judgment-signers');
        expect(signers.querySelectorAll('[data-signed-line]')).toHaveLength(2);
        expect(signers).toHaveTextContent('Signed by Lt Raghunathan · Judge · 2026-09-15');
        expect(signers).not.toHaveTextContent('Lt Mora');
        const dissent = screen.getByTestId('judgment-dissent');
        expect(dissent).toHaveTextContent('The second hull withdrew first.');
        expect(dissent).toHaveTextContent('Dissent by Lt Mora · Judge');
        expect(screen.getByTestId('government-record-status')).toHaveTextContent('Proven');
        fireEvent.click(screen.getByTestId('judgment-case-link'));
        expect(onOpenCase).toHaveBeenCalledWith(CASE);
    });

    it('a lapse has no text of its own: its words stand in, and nobody signed it', async () => {
        h.answer = () => record({ judgment: { body: null, finding: 'lapsed' }, signatures: [] });
        mount();
        expect(await screen.findByTestId('judgment-text')).toHaveTextContent('Lapsed: not proven. No judgment was entered within 30 days.');
        expect(screen.queryByTestId('judgment-signers')).toBeNull();
    });
});

describe("each line and each desk's answer", () => {
    it('what the app did, with a failure in its words; the recommendations, Owed, Accepted, Refused with the signed reason', async () => {
        h.answer = () => record({
            actions: [
                action({ kind: 'conduct' }),
                action({ kind: 'fine', state: 'failed', words: 'On the treasury desk as a receivable', answer: "Finances was off, so the fine wasn't put on the treasury desk." }),
                action({ kind: 'org_removal', mode: 'owes', state: 'owed', words: 'Sent to whoever can ban members', desk: 'admin:user:ban' }),
                action({ kind: 'seat_removal', mode: 'owes', state: 'accepted', words: 'Sent to the government administrator', desk: 'gov:admin', answeredAt: '2026-09-17T10:00:00Z', answeredBy: person(3, 'Adm Kell') }),
                action({ kind: 'rank_demotion', mode: 'owes', state: 'refused', words: 'Sent to whoever can change ranks', desk: 'admin:user:update', answeredAt: '2026-09-18T10:00:00Z', answeredBy: person(4, 'Cpt Rhee'), answer: 'Already demoted last month.' }),
            ],
        });
        mount();
        const did = await screen.findByTestId('judgment-did');
        expect(within(did).getByText('An entry on the conduct record').closest('li')).toHaveAttribute('data-action-state', 'done');
        expect(within(did).getByTestId('action-failed')).toHaveTextContent("Couldn't carry this out: Finances was off, so the fine wasn't put on the treasury desk.");
        const rec = screen.getByTestId('judgment-recommended');
        const line = (kind: string) => rec.querySelector(`[data-action-line="${kind}"]`) as HTMLElement;
        expect(line('org_removal')).toHaveTextContent('Owed');
        expect(line('seat_removal')).toHaveTextContent('Accepted by Adm Kell · 2026-09-17');
        expect(line('rank_demotion')).toHaveTextContent('Refused');
        expect(within(line('rank_demotion')).getByTestId('action-refused')).toHaveTextContent('"Already demoted last month." Refused by Cpt Rhee · 2026-09-18');
        // A desk's line is never on the app's side, and the app's never on a desk's.
        expect(did.querySelector('[data-action-line="org_removal"]')).toBeNull();
        expect(rec.querySelector('[data-action-line="conduct"]')).toBeNull();
    });
});

describe('the appeal block', () => {
    it('a judgment an appeal replaced says so, naming the judgment that replaced it when it is readable', async () => {
        h.answer = () => record({ appeal: { replaced: true, replacedBy: { id: LATER, ref: '2026-07' } } });
        mount();
        expect(await screen.findByTestId('judgment-replaced')).toHaveTextContent('Replaced by judgment 2026-07 on appeal');
        expect(screen.getByTestId('government-record-status')).toHaveTextContent('Replaced on appeal');
        fireEvent.click(screen.getByTestId('judgment-replaced-by'));
        expect(onOpenJudgment).toHaveBeenCalledWith(LATER);
    });

    it('replaced is said even when the replacing judgment is not readable to this viewer', async () => {
        h.answer = () => record({ appeal: { replaced: true, replacedBy: null } });
        mount();
        expect(await screen.findByTestId('judgment-replaced')).toHaveTextContent('Replaced on appeal');
        expect(screen.queryByTestId('judgment-replaced-by')).toBeNull();
    });

    it("an appeal's judgment says what it replaced; an appeal lodged against this one opens its case", async () => {
        h.answer = () => record({
            judgment: { ref: '2026-07', appealOutcome: 'replaced' },
            appeal: { appealOf: { id: LATER, ref: '2026-04' }, lodged: null },
        });
        const first = mount();
        expect(await screen.findByTestId('judgment-appeal-of')).toHaveTextContent('This judgment replaced 2026-04.');
        first.unmount();
        h.answer = () => record({ appeal: { lodged: { caseId: LATER, ref: '2026-09', state: 'hearing' } } });
        mount();
        expect(await screen.findByTestId('judgment-appeal-lodged')).toHaveTextContent('Appealed: case 2026-09, being heard.');
        fireEvent.click(screen.getByTestId('judgment-appeal-case-link'));
        expect(onOpenCase).toHaveBeenCalledWith(LATER);
    });
});

describe('the relay', () => {
    it('re-reads on its own id and on a judgment relay naming none, never on another judgment or a case', async () => {
        mount();
        await screen.findByTestId('judgment-record');
        expect(recordReads()).toBe(1);
        await relay({ kind: 'judgment', id: LATER });
        await relay({ kind: 'case' });
        expect(recordReads()).toBe(1);
        await relay({ kind: 'judgment' });
        await waitFor(() => expect(recordReads()).toBe(2));
        await relay({ kind: 'judgment', id: JUDGMENT });
        await waitFor(() => expect(recordReads()).toBe(3));
    });
});
