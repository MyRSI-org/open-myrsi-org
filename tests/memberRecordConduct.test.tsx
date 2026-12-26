import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// The court on the member record's Conduct card
// =============================================================================
//   - an entry the court wrote reads "By judgment 2026-04": a link only where the viewer may open a judgment's address
//     (the case-only frame's ONE rule, canOpenGovernmentAddress: Government on, never a Client), else text; the server
//     names the judgment only where the viewer may read its case;
//   - "Disputed" on an entry while its Dispute is heard, never after it was decided or withdrawn;
//   - The member's own Dispute in the card's `conductActions` slot, on the same rules as the case file's.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_action: string, _payload: unknown): Promise<unknown> => ({ data: null })),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? '').slice(0, 10), time: () => '', prefs: {} }),
    gate: { hasPermission: (_p: string) => false, isClient: false, features: {}, governmentsEnabled: true } as Record<string, unknown>,
    openLink: vi.fn(),
}));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getStateSubset: vi.fn(), getOperation: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => h.fmt }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: vi.fn() }) }));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.openLink, useOpenLinkSettled: () => h.openLink, LINK_FAILED_MESSAGE: 'f', LINK_REFUSED_MESSAGE: 'r' }));
vi.mock('../components/views/personnel/record/useViewGate', () => ({ useViewGate: () => h.gate }));

import ConductSection, { CONDUCT_LINKS_UNREAD, type ConductEntry } from '../components/views/personnel/record/ConductSection';
import { useHistoryOpeners } from '../components/views/personnel/record/useHistoryOpeners';
import { RecordDisputeSlot } from '../components/views/government/justice/CourtSlots';
import { mayAskToDisputeEntry } from '../components/views/government/justice/courtSlotsModel';
import { caseLink, judgmentLink } from '../lib/governmentLinks';
import { JUDGMENTS_PUBLISHED_WORDS } from '../lib/justice';

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const JUDGMENT = '1b2c3d4e-0000-4000-8000-000000000004';
const DISPUTE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' } as never;
const ON = { governmentsEnabled: true, isClient: false, government: { justice: { mayRefer: true } } };
const FORECAST = '3 judges can sit; a bench of 3 will be drawn at random.';

/** A People Ops entry on the member's own record, its finding upheld 3 days ago: the server marked it disputable. */
const entry = (o: Partial<ConductEntry> = {}): ConductEntry => ({
    id: 7, type: 'Warning' as ConductEntry['type'], reason: 'Late to the brief.', createdAt: new Date(NOW - 3 * DAY).toISOString(), enteredBy: null,
    disputeClosesAt: new Date(NOW + 11 * DAY).toISOString(), ...o,
});
const card = (rows: ConductEntry[], props: Partial<React.ComponentProps<typeof ConductSection>> = {}) =>
    render(<ConductSection rows={rows} prefs={PREFS} loading={false} isSelf {...props} />);

beforeEach(() => {
    h.rpc.mockReset();
    h.openLink.mockReset();
    h.gate = { hasPermission: () => false, isClient: false, features: {}, governmentsEnabled: true };
});
afterEach(cleanup);

describe('"By judgment 2026-04"', () => {
    it('a link where the viewer may open a judgment, opening it; text where they may not', () => {
        const open = vi.fn();
        card([entry({ judgment: { id: JUDGMENT, ref: '2026-04' } })], { openers: { judgment: open } });
        fireEvent.click(screen.getByRole('button', { name: 'By judgment 2026-04' }));
        expect(open).toHaveBeenCalledWith(JUDGMENT);
        cleanup();
        card([entry({ judgment: { id: JUDGMENT, ref: '2026-04' } })], { openers: {} });
        expect(screen.getByText('By judgment 2026-04')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /By judgment/ })).toBeNull();
    });

    it('nothing names a judgment the server did not name', () => {
        card([entry()], { openers: { judgment: vi.fn(), courtCase: vi.fn() } });
        expect(screen.queryByText(/By judgment/)).toBeNull();
        expect(document.querySelector('[data-conduct-court]')).toBeNull();
    });

    it('the record mount gives the openers only where a Government address opens (canOpenGovernmentAddress): never a Client, never with Government off', () => {
        // A member without gov:view: the case-only frame opens a judgment or a case for them.
        let o = renderHook(() => useHistoryOpeners()).result.current;
        expect(o.judgment).toBeTypeOf('function');
        o.judgment!(JUDGMENT);
        o.courtCase!(DISPUTE);
        o.judgment!('not-an-id');
        expect(h.openLink.mock.calls).toEqual([[judgmentLink(JUDGMENT)], [caseLink(DISPUTE)]]);
        h.gate = { ...h.gate, governmentsEnabled: false };
        o = renderHook(() => useHistoryOpeners()).result.current;
        expect(o.judgment).toBeUndefined();
        expect(o.courtCase).toBeUndefined();
        h.gate = { ...h.gate, governmentsEnabled: true, isClient: true };
        o = renderHook(() => useHistoryOpeners()).result.current;
        expect(o.judgment).toBeUndefined();
        expect(o.courtCase).toBeUndefined();
    });

    it('a failed links read is said on the card, never an entry that silently lost its link', () => {
        card([entry()], { linksUnavailable: true });
        expect(screen.getByTestId('conduct-links-unread')).toHaveTextContent(CONDUCT_LINKS_UNREAD);
        cleanup();
        card([entry()]);
        expect(screen.queryByTestId('conduct-links-unread')).toBeNull();
    });
});

describe('the header\'s unit (w6)', () => {
    it('opens the unit\'s page by address only where the viewer may open the org chart (canOpenView unit-detail: user:view:roster)', () => {
        let o = renderHook(() => useHistoryOpeners()).result.current;
        expect(o.unit).toBeUndefined();
        h.gate = { ...h.gate, hasPermission: (p: string) => p === 'user:view:roster' };
        o = renderHook(() => useHistoryOpeners()).result.current;
        expect(o.unit).toBeTypeOf('function');
        o.unit!(3);
        o.unit!(0);
        o.unit!(2.5);
        expect(h.openLink.mock.calls).toEqual([['?view=unit-detail&unit=3']]);
    });
});

describe('"Disputed"', () => {
    it('only while the Dispute is heard; a link to its case where the viewer may open it', () => {
        const open = vi.fn();
        card([entry({ disputed: { caseId: DISPUTE, ref: '2026-05', state: 'hearing' } })], { openers: { courtCase: open } });
        fireEvent.click(screen.getByRole('button', { name: 'Disputed: case 2026-05' }));
        expect(open).toHaveBeenCalledWith(DISPUTE);
        cleanup();
        card([entry({ disputed: { caseId: DISPUTE, ref: '2026-05', state: 'hearing' } })]);
        expect(screen.getByText('Disputed')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        for (const state of ['decided', 'concluded', 'lapsed', 'withdrawn', 'ended']) {
            cleanup();
            card([entry({ disputed: { caseId: DISPUTE, ref: '2026-05', state } })], { openers: { courtCase: open } });
            expect(screen.queryByText('Disputed'), state).toBeNull();
        }
    });
});

// "Proven keeps the entry ('Upheld by judgment 2026-04')"; the server names that judgment only where the viewer may read
// the Dispute's case (conductLinks `upheld`).
describe('"Upheld by judgment 2026-04"', () => {
    const decided = { disputed: { caseId: DISPUTE, ref: '2026-04', state: 'decided' }, upheld: { id: JUDGMENT, ref: '2026-04' } };
    it('once the Dispute kept the entry: a link to its judgment where the viewer may open one, else text', () => {
        const open = vi.fn();
        card([entry(decided)], { openers: { judgment: open, courtCase: vi.fn() } });
        fireEvent.click(screen.getByRole('button', { name: 'Upheld by judgment 2026-04' }));
        expect(open).toHaveBeenCalledWith(JUDGMENT);
        expect(screen.queryByText('Disputed')).toBeNull();
        cleanup();
        card([entry(decided)], { openers: {} });
        expect(screen.getByText('Upheld by judgment 2026-04')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Upheld/ })).toBeNull();
    });

    it('never where the server named no upholding judgment (a decided Dispute alone says nothing)', () => {
        card([entry({ disputed: decided.disputed })], { openers: { judgment: vi.fn(), courtCase: vi.fn() } });
        expect(screen.queryByText(/Upheld by judgment/)).toBeNull();
        expect(document.querySelector('[data-conduct-court]')).toBeNull();
    });
});

describe("the member's own Dispute in the Conduct card's slot", () => {
    const onOpened = vi.fn();
    const answerPreview = (answer: unknown) => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'gov:preview_case') {
                if (answer instanceof Error) throw answer;
                return { data: answer };
            }
            return { data: { caseId: DISPUTE, ref: '2026-07', mode: 'tribunal', benchSize: 3 } };
        });
    };
    const slot = (e: ConductEntry, gate: Record<string, unknown> = ON) =>
        card([e], { entryActions: (c) => <RecordDisputeSlot entry={c} nowMs={NOW} gate={gate} onOpened={onOpened} /> });
    const previews = () => h.rpc.mock.calls.filter(([a]) => a === 'gov:preview_case');
    beforeEach(() => {
        onOpened.mockReset();
        answerPreview({ forecast: FORECAST, refusal: null, disputeClosesAt: new Date(NOW + 11 * DAY).toISOString() });
    });

    it("on the server's forecast: its window, the line before the click, gov:refer_case naming the entry", async () => {
        slot(entry());
        const box = await screen.findByTestId('record-dispute');
        expect(previews()).toEqual([['gov:preview_case', { basis: 'subject', conductRecordId: 7 }]]);
        expect(box).toHaveTextContent(`You can dispute it until ${new Date(NOW + 11 * DAY).toISOString().slice(0, 10)} · 11 days left.`);
        fireEvent.click(within(box).getByTestId('record-dispute-verb'));
        const dialog = await screen.findByTestId('dispute-dialog');
        expect(within(dialog).getByTestId('dispute-published')).toHaveTextContent(JUDGMENTS_PUBLISHED_WORDS);
        expect(within(dialog).getByTestId('dispute-submit')).toBeDisabled();
        fireEvent.click(within(dialog).getByTestId('dispute-in-game'));
        fireEvent.click(within(dialog).getByTestId('dispute-submit'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:refer_case', { basis: 'subject', conductRecordId: 7, inGame: true }));
        await waitFor(() => expect(onOpened).toHaveBeenCalledWith(DISPUTE));
    });

    it("never asked for a judgment's entry, one under a heard or decided Dispute, past 14 days, with Justice off, Government off or for a Client", async () => {
        const g = ON;
        expect(mayAskToDisputeEntry(entry(), NOW, g)).toBe(true);
        expect(mayAskToDisputeEntry(entry({ judgment: { id: JUDGMENT, ref: '2026-04' } }), NOW, g)).toBe(false);
        expect(mayAskToDisputeEntry(entry({ disputed: { caseId: DISPUTE, ref: '2026-05', state: 'hearing' } }), NOW, g)).toBe(false);
        expect(mayAskToDisputeEntry(entry({ disputed: { caseId: DISPUTE, ref: '2026-05', state: 'concluded' } }), NOW, g)).toBe(false);
        // A withdrawn Dispute may be brought again.
        expect(mayAskToDisputeEntry(entry({ disputed: { caseId: DISPUTE, ref: '2026-05', state: 'withdrawn' } }), NOW, g)).toBe(true);
        // Up to the close the server marked (from the finding's decided_at), never after it.
        expect(mayAskToDisputeEntry(entry({ disputeClosesAt: new Date(NOW).toISOString() }), NOW, g)).toBe(true);
        expect(mayAskToDisputeEntry(entry({ disputeClosesAt: new Date(NOW - 1).toISOString() }), NOW, g)).toBe(false);
        // An entry the server did not mark (a Commendation, a hand-written entry, any entry after a failed links read) is
        // never asked about, however recent, so the court never refuses it as NOT_A_REFERRER (an audited 403).
        expect(mayAskToDisputeEntry(entry({ disputeClosesAt: undefined, createdAt: new Date(NOW - DAY).toISOString() }), NOW, g)).toBe(false);
        expect(mayAskToDisputeEntry(entry(), NOW, { ...g, government: { justice: { mayRefer: false } } })).toBe(false);
        expect(mayAskToDisputeEntry(entry(), NOW, { ...g, governmentsEnabled: false })).toBe(false);
        expect(mayAskToDisputeEntry(entry(), NOW, { ...g, isClient: true })).toBe(false);
        slot(entry({ disputeClosesAt: undefined }));
        await new Promise((r) => setTimeout(r, 10));
        expect(previews()).toEqual([]);
        expect(screen.queryByTestId('record-dispute')).toBeNull();
    });

    it("a refusal in a hearing's words is said with no verb; a thrown refusal, or a window the server says has shut, draws nothing", async () => {
        answerPreview({ forecast: null, refusal: { code: 'NO_BENCH', words: "Not enough judges without a conflict to hear this case. It can't be heard." } });
        slot(entry());
        expect(await screen.findByTestId('record-dispute-refusal')).toHaveTextContent("It can't be heard.");
        expect(screen.queryByTestId('record-dispute-verb')).toBeNull();
        cleanup();
        answerPreview(Object.assign(new Error('The time to dispute this finding has passed.'), { status: 409 }));
        slot(entry());
        await waitFor(() => expect(previews().length).toBeGreaterThan(0));
        await new Promise((r) => setTimeout(r, 10));
        expect(screen.queryByTestId('record-dispute')).toBeNull();
        expect(screen.queryByTestId('record-dispute-refusal')).toBeNull();
        cleanup();
        answerPreview({ forecast: FORECAST, refusal: null, disputeClosesAt: new Date(NOW - 1).toISOString() });
        slot(entry());
        await waitFor(() => expect(previews().length).toBeGreaterThan(0));
        await new Promise((r) => setTimeout(r, 10));
        expect(screen.queryByTestId('record-dispute-verb')).toBeNull();
    });
});
