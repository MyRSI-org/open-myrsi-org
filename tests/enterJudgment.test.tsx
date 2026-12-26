import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { JUSTICE_WORDS } from '../lib/justice';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Enter judgment (Government 24t, upper), rendered. It is offered on the case record only to the case's live bench (the
// read's `may.enterJudgment`). Each chosen line says what it will do in the SERVER's words (`gov:preview_judgment` for
// exactly those picks) before the click, and the commit band says the same; the dialog offers only what the server offers
// (no fine while Finances is off). A Tribunal's judge reads the draft and signs or dissents on its version; a new version
// says before saving that it voids every signature on the old one. Refusals are the server's words.
// =============================================================================

const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
type Payload = Record<string, unknown>;
const h = vi.hoisted(() => ({
    me: 9,
    reads: [] as string[],
    calls: [] as Array<{ action: string; payload: Record<string, unknown> }>,
    preview: (_p: Record<string, unknown>): unknown => null,
    act: (_action: string, _p: Record<string, unknown>): unknown => ({ entered: true }),
    toast: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => iso ?? '', { date: (iso?: string | null) => (iso ? iso.slice(0, 10) : ''), time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: h.me, name: 'Viewer' }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string, payload: Record<string, unknown>) => {
            h.calls.push({ action, payload });
            if (action === 'gov:preview_judgment') return h.preview(payload);
            return h.act(action, payload);
        },
    }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [], ranks: [{ id: 2, name: 'Ensign' }], units: [{ id: 6, name: 'Salvage wing' }], usersMeta: { cap: 500, returned: 0, saturated: false } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: vi.fn(async (q: string) => { h.reads.push(q); return CASE_READ(q); }) },
}));

import EnterJudgmentDialog from '../components/views/government/justice/EnterJudgmentDialog';
import CaseRecordPage from '../components/views/government/justice/CaseRecordPage';

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const MAY = { speak: false, proceed: false, callMember: false, nameAdvocate: false, answerAdvocacy: false, setHearingClosed: false, withdraw: false, enterJudgment: false };
const caseRecord = (mode: 'court' | 'tribunal', may: Partial<typeof MAY> = {}) => ({
    case: {
        id: CASE, ref: '2026-04', kind: 'contested_conduct', mode, state: 'hearing', stage: 'hearing', basis: 'hr',
        allegation: 'That the member took a salvage contract without a second hull.', links: [], accused: person(40, 'T. Vance'), otherParty: null,
        referredBy: person(7, 'CPO Okonkwo'), putter: person(7, 'CPO Okonkwo'), advocate: null, called: null, closed: false,
        openedAt: '2026-09-10T10:00:00Z', lapseDueAt: '2026-10-10T10:00:00Z', paused: false, endedAt: null, endReason: null, appealOfJudgmentId: null,
    },
    bench: [9, 11, 12].slice(0, mode === 'court' ? 1 : 3).map((id, i) => ({ person: person(id, ['Lt Raghunathan', 'Cdr Osei', 'Lt Mora'][i]), office: { id: 3, name: 'Judge' }, termEndsAt: null, seatedAt: '2026-09-10T10:00:00Z' })),
    benchChecks: ['Holds a seat that can judge cases'],
    draws: [{ drawNo: 1, reason: 'opening', eligibleCount: 5, drawn: [], drawnAt: '2026-09-10T10:00:00Z' }],
    statements: [], plan: [{ turn: 1, holder: 'putter' }, { turn: 2, holder: 'bench' }], turn: { at: 2, dueAt: null, awaiting: 'the bench' },
    judgmentId: null, involved: true, may: { ...MAY, ...may },
});
let CASE_READ: (q: string) => unknown = () => null;

const OFFERS = ['conduct', 'fine', 'suspension', 'seat_removal', 'rank_demotion', 'unit_transfer', 'org_removal'];
const SAID: Record<string, { words: string; desk: string | null }> = {
    conduct: { words: 'Written to the conduct record by the server', desk: null },
    fine: { words: 'Put on the treasury desk by the server', desk: null },
    org_removal: { words: 'Sent to the ban desk by the server', desk: 'admin:user:ban' },
};
const previewOf = (o: { mode?: 'court' | 'tribunal'; finances?: boolean; draft?: unknown } = {}) => (p: Payload) => ({
    caseId: CASE, mode: o.mode ?? 'court', kind: 'contested_conduct',
    offers: p.finding === 'proven' ? OFFERS.filter((k) => k !== 'fine' || o.finances !== false).map((kind) => ({ kind, preselected: false })) : [],
    privileges: ['kit'],
    accounts: o.finances === false ? [] : [{ id: 3, name: 'Org treasury' }],
    peopleOps: [],
    lines: ((p.sanctions ?? []) as Array<{ kind: string }>).map((s) => ({ kind: s.kind, ...(SAID[s.kind] ?? { words: 'Done by the server', desk: null }) })),
    draft: o.draft ?? null,
});
const onClose = vi.fn();
const onDone = vi.fn();
const open = (mode: 'court' | 'tribunal' = 'court') =>
    render(<EnterJudgmentDialog record={caseRecord(mode, { enterJudgment: true }) as never} meId={h.me} onClose={onClose} onDone={onDone} />);
const lastOf = (action: string) => h.calls.filter((c) => c.action === action).at(-1)?.payload;
const line = (kind: string) => document.querySelector(`[data-sanction-line="${kind}"]`) as HTMLElement | null;
const pickFinding = async (label: string) => fireEvent.click(await screen.findByRole('radio', { name: label }));

beforeEach(() => {
    h.me = 9;
    h.reads = [];
    h.calls = [];
    h.preview = previewOf();
    h.act = () => ({ entered: true });
    h.toast.mockReset();
    onClose.mockReset();
    onDone.mockReset();
    CASE_READ = () => caseRecord('court');
});
afterEach(cleanup);

describe('only the bench', () => {
    it("the case record offers Enter judgment only on the read's may.enterJudgment (the case's live bench)", async () => {
        CASE_READ = () => caseRecord('court');
        const first = render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={[{ label: 'Cases' }]} bodyClassName="" />);
        await screen.findByTestId('case-record');
        expect(screen.queryByTestId('case-enter-judgment')).toBeNull();
        first.unmount();
        CASE_READ = () => caseRecord('court', { enterJudgment: true });
        render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={[{ label: 'Cases' }]} bodyClassName="" />);
        fireEvent.click(await screen.findByTestId('case-enter-judgment'));
        expect(await screen.findByTestId('enter-judgment')).toBeInTheDocument();
        await waitFor(() => expect(lastOf('gov:preview_judgment')).toEqual({ caseId: CASE }));
    });

    // Enter judgment is a page of the case with its own address (`form=judgment`), never a dialog.
    it('under the shell the button names the form (onJudge), and the address naming it draws the page in place of the record, crumbs back to the case', async () => {
        CASE_READ = () => caseRecord('court', { enterJudgment: true });
        const onJudge = vi.fn();
        const crumbs = [{ label: 'Government' }, { label: 'Cases' }];
        const first = render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={crumbs} bodyClassName="" onJudge={onJudge} />);
        fireEvent.click(await screen.findByTestId('case-enter-judgment'));
        expect(onJudge).toHaveBeenCalledWith(true);
        expect(screen.queryByTestId('enter-judgment')).toBeNull();
        first.unmount();
        render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={crumbs} bodyClassName="" judging onJudge={onJudge} />);
        expect(await screen.findByTestId('enter-judgment')).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByTestId('case-record')).toBeNull();
        expect(screen.getByRole('heading', { level: 1, name: 'Enter judgment' })).toBeInTheDocument();
        onJudge.mockReset();
        fireEvent.click(screen.getByRole('button', { name: /^Case / }));
        await waitFor(() => expect(onJudge).toHaveBeenCalledWith(false));
    });

    it('an address naming Enter judgment for a viewer the read does not seat draws the record and takes the form off', async () => {
        CASE_READ = () => caseRecord('court');
        const onJudgeRefused = vi.fn();
        render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={[{ label: 'Cases' }]} bodyClassName="" judging onJudge={vi.fn()} onJudgeRefused={onJudgeRefused} />);
        await screen.findByTestId('case-record');
        await waitFor(() => expect(onJudgeRefused).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('enter-judgment')).toBeNull();
    });

    it("a judge the server no longer seats reads its refusal, and nothing can be entered", async () => {
        h.preview = () => { throw new Error('Only the judges on this case can do that.'); };
        open();
        expect(await screen.findByTestId('judgment-unavailable')).toHaveTextContent('Only the judges on this case can do that.');
        expect(screen.queryByTestId('judgment-enter')).toBeNull();
        expect(screen.queryByRole('radio', { name: 'Proven' })).toBeNull();
    });
});

describe("each consequence is the server's, before the click", () => {
    it("a chosen line and the commit band say the preview's words for exactly those picks; Enter sends them", async () => {
        open();
        await pickFinding('Proven');
        await waitFor(() => expect(line('conduct')).not.toBeNull());
        // Before it is chosen a line says the kit's general words; chosen, the server's.
        expect(line('conduct')).not.toHaveTextContent('Written to the conduct record by the server');
        fireEvent.click(within(line('conduct') as HTMLElement).getByRole('checkbox'));
        fireEvent.click(within(line('org_removal') as HTMLElement).getByRole('checkbox'));
        await waitFor(() => expect(line('conduct')).toHaveTextContent('Written to the conduct record by the server'));
        expect(lastOf('gov:preview_judgment')).toEqual({ caseId: CASE, finding: 'proven', sanctions: [{ kind: 'conduct', type: 'Warning' }, { kind: 'org_removal' }] });
        // The desk's line sits under the recommendations, and the band says who gets it.
        expect(line('org_removal')?.closest('[data-sanction-column]')).toHaveAttribute('data-sanction-column', 'recommends');
        const band = screen.getByTestId('judgment-summary');
        expect(band).toHaveTextContent('An entry on the conduct record: Written to the conduct record by the server.');
        expect(band).toHaveTextContent('Removal from the org: Whoever can ban members.');
        // The text is required.
        expect(screen.getByTestId('judgment-enter')).toBeDisabled();
        fireEvent.change(screen.getByTestId('judgment-text'), { target: { value: 'Proven on the statements heard.' } });
        await waitFor(() => expect(screen.getByTestId('judgment-enter')).not.toBeDisabled());
        expect(screen.getByTestId('judgment-enter')).toHaveTextContent('Enter judgment');
        fireEvent.click(screen.getByTestId('judgment-enter'));
        await waitFor(() => expect(lastOf('gov:enter_judgment')).toEqual({
            caseId: CASE, finding: 'proven', sanctions: [{ kind: 'conduct', type: 'Warning' }, { kind: 'org_removal' }], body: 'Proven on the statements heard.',
        }));
        await waitFor(() => expect(onDone).toHaveBeenCalled());
    });

    // The load flake of this file (a tick on a line just drawn, lost): the lines are drawn a commit before the passive effect
    // that ticks the case's own lines first, and that effect replaced what had been ticked in between.
    it("a line ticked the moment it is drawn stays ticked beside the case's own first ticks", async () => {
        h.preview = (p: Payload) => {
            const v = previewOf()(p);
            return { ...v, offers: v.offers.map((o) => ({ ...o, preselected: o.kind === 'conduct' })) };
        };
        open();
        const seen = new Promise<void>((resolve) => {
            const watch = new MutationObserver(() => {
                const box = line('suspension')?.querySelector<HTMLElement>('input[type="checkbox"], [role="checkbox"]');
                if (!box) return;
                watch.disconnect();
                box.click();
                resolve();
            });
            watch.observe(document.body, { childList: true, subtree: true });
        });
        await pickFinding('Proven');
        await seen;
        expect(await screen.findByTestId('judgment-suspension-privilege', {}, { timeout: timeBudget(2_000) })).toBeInTheDocument();
        await waitFor(() => expect(within(line('conduct') as HTMLElement).getByRole('checkbox')).toBeChecked(), { timeout: timeBudget(2_000) });
    });

    it('a picked line that is not complete is never entered (the fine needs its amount)', async () => {
        open();
        await pickFinding('Proven');
        await waitFor(() => expect(line('fine')).not.toBeNull());
        fireEvent.click(within(line('fine') as HTMLElement).getByRole('checkbox'));
        fireEvent.change(screen.getByTestId('judgment-text'), { target: { value: 'Proven.' } });
        await waitFor(() => expect(lastOf('gov:preview_judgment')).toMatchObject({ finding: 'proven', sanctions: [] }));
        // The preview's answer lands a render after the call is recorded; under full-suite load the check ran first.
        await waitFor(() => expect(screen.getByTestId('judgment-enter')).toBeDisabled());
        fireEvent.change(screen.getByTestId('judgment-fine-amount'), { target: { value: '5000' } });
        await waitFor(() => expect(line('fine')).toHaveTextContent('Put on the treasury desk by the server'));
        expect(lastOf('gov:preview_judgment')).toMatchObject({ sanctions: [{ kind: 'fine', amount: 5000, accountId: 3 }] });
        await waitFor(() => expect(screen.getByTestId('judgment-enter')).not.toBeDisabled());
    });

    it('A suspension names hull loans: the sentence before the click, the privilege the server offers, sent as hull_loan', async () => {
        h.preview = (p: Payload) => ({ ...previewOf()(p), privileges: ['kit', 'hull_loan'] });
        open();
        await pickFinding('Proven');
        await waitFor(() => expect(line('suspension')).not.toBeNull());
        expect(line('suspension')).toHaveTextContent('Kit issue, marketplace listing or hull loans, for 1 to 90 days.');
        fireEvent.click(within(line('suspension') as HTMLElement).getByRole('checkbox'));
        const pick = await screen.findByTestId('judgment-suspension-privilege', {}, { timeout: timeBudget(5000) });
        expect(within(pick).getAllByRole('option').map((o) => o.textContent)).toEqual(['Kit issue', 'Hull loans']);
        fireEvent.change(pick, { target: { value: 'hull_loan' } });
        await waitFor(() => expect(lastOf('gov:preview_judgment')).toMatchObject({ sanctions: [expect.objectContaining({ kind: 'suspension', privilege: 'hull_loan' })] }));
    });

    it('Finances off: the server offers no fine, so no fine line is drawn', async () => {
        h.preview = previewOf({ finances: false });
        open();
        await pickFinding('Proven');
        await waitFor(() => expect(line('conduct')).not.toBeNull());
        expect(line('fine')).toBeNull();
        expect(screen.queryByTestId('judgment-fine-amount')).toBeNull();
    });

    it('a refusal comes back in the server\'s words and the dialog stays open', async () => {
        h.act = () => { throw new Error('The judgment is due once every turn has been heard. Waiting on: the member\'s answer.'); };
        open();
        await pickFinding('Not proven');
        fireEvent.change(screen.getByTestId('judgment-text'), { target: { value: 'Not made out.' } });
        await waitFor(() => expect(screen.getByTestId('judgment-enter')).not.toBeDisabled());
        fireEvent.click(screen.getByTestId('judgment-enter'));
        expect(await screen.findByTestId('judgment-refusal')).toHaveTextContent("Waiting on: the member's answer.");
        expect(onDone).not.toHaveBeenCalled();
        expect(screen.getByTestId('enter-judgment')).toBeInTheDocument();
    });
});

describe('a Tribunal: two signatures on one text', () => {
    const DRAFT = { version: 2, finding: 'proven_no_sanction', appealOutcome: null, body: 'The order was broken for a good reason.', signed: [11], dissented: [], lines: [] };

    it('the first judge signs: it takes effect once two of the three have signed', async () => {
        h.preview = previewOf({ mode: 'tribunal' });
        h.act = () => ({ entered: false, signatures: 1, needed: 2 });
        open('tribunal');
        await pickFinding('Proven, no sanction');
        fireEvent.change(screen.getByTestId('judgment-text'), { target: { value: 'Broken, for a good reason.' } });
        expect(screen.getByTestId('judgment-signing')).toHaveTextContent('It takes effect once 2 of the three judges have signed the same text.');
        await waitFor(() => expect(screen.getByTestId('judgment-enter')).not.toBeDisabled());
        expect(screen.getByTestId('judgment-enter')).toHaveTextContent('Sign');
        fireEvent.click(screen.getByTestId('judgment-enter'));
        await waitFor(() => expect(lastOf('gov:enter_judgment')).toEqual({ caseId: CASE, finding: 'proven_no_sanction', sanctions: [], body: 'Broken, for a good reason.' }));
        await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Signed', expect.anything(), '', expect.objectContaining({ description: 'It takes effect once another judge signs the same text.' })));
    });

    it("another judge reads the draft's text and who signed it, and signs that version", async () => {
        h.preview = previewOf({ mode: 'tribunal', draft: DRAFT });
        open('tribunal');
        expect(await screen.findByTestId('judgment-draft-text')).toHaveTextContent('The order was broken for a good reason.');
        expect(screen.getByTestId('judgment-draft-signatures')).toHaveTextContent('Signed by Cdr Osei.');
        fireEvent.click(screen.getByTestId('judgment-sign'));
        await waitFor(() => expect(lastOf('gov:sign_judgment')).toEqual({ caseId: CASE, version: 2 }));
        await waitFor(() => expect(onDone).toHaveBeenCalled());
    });

    it('a dissent is sent on the version read, with its text', async () => {
        h.preview = previewOf({ mode: 'tribunal', draft: DRAFT });
        h.act = () => ({ judgmentId: 'j', version: 2 });
        open('tribunal');
        fireEvent.click(await screen.findByTestId('judgment-dissent-open'));
        expect(screen.getByTestId('judgment-dissent-send')).toBeDisabled();
        fireEvent.change(screen.getByTestId('judgment-dissent-text'), { target: { value: 'The second hull withdrew first.' } });
        fireEvent.click(screen.getByTestId('judgment-dissent-send'));
        await waitFor(() => expect(lastOf('gov:dissent_judgment')).toEqual({ caseId: CASE, version: 2, text: 'The second hull withdrew first.' }));
    });

    it('a new version says before saving that it voids the signatures on the old one, and names the version it read', async () => {
        h.preview = previewOf({ mode: 'tribunal', draft: DRAFT });
        h.act = () => ({ entered: false, signatures: 1, needed: 2 });
        open('tribunal');
        fireEvent.click(await screen.findByTestId('judgment-new-version'));
        expect(screen.getByTestId('judgment-signing')).toHaveTextContent('A new version voids the 1 signature on version 2.');
        expect(screen.getByTestId('judgment-text')).toHaveValue('The order was broken for a good reason.');
        fireEvent.change(screen.getByTestId('judgment-text'), { target: { value: 'The order was broken. The reason was good.' } });
        await waitFor(() => expect(screen.getByTestId('judgment-enter')).not.toBeDisabled());
        expect(screen.getByTestId('judgment-enter')).toHaveTextContent('Sign the new version');
        fireEvent.click(screen.getByTestId('judgment-enter'));
        await waitFor(() => expect(lastOf('gov:enter_judgment')).toEqual({
            caseId: CASE, finding: 'proven_no_sanction', sanctions: [], body: 'The order was broken. The reason was good.', version: 2,
        }));
    });

    it('a judge who has signed this version is not offered Sign again', async () => {
        h.preview = previewOf({ mode: 'tribunal', draft: { ...DRAFT, signed: [11, 9] } });
        open('tribunal');
        expect(await screen.findByTestId('judgment-draft-signatures')).toHaveTextContent('Signed by Cdr Osei, you.');
        expect(screen.queryByTestId('judgment-sign')).toBeNull();
        expect(screen.queryByTestId('judgment-dissent-open')).toBeNull();
    });

    it("a draft line a switch has turned off since is said in the server's words, never as what the app will do, and Sign is not offered", async () => {
        h.preview = previewOf({ mode: 'tribunal', draft: { ...DRAFT, finding: 'proven', lines: [
            { kind: 'fine', words: 'Put on the treasury desk by the server', desk: null, refused: 'FINE_OFF' },
            { kind: 'conduct', words: 'Written to the conduct record by the server', desk: null },
        ] } });
        open('tribunal');
        expect(await screen.findByTestId('judgment-draft-refused'))
            .toHaveTextContent(`${JUSTICE_WORDS.FINE_OFF.words} This version can't be signed. Write a new version.`);
        expect(screen.queryByTestId('judgment-sign')).toBeNull();
        expect(screen.getByTestId('judgment-new-version')).toBeInTheDocument();
        const said = screen.getByTestId('judgment-summary');
        expect(said.querySelector('[data-said-line="fine"]')).toBeNull();
        expect(said).not.toHaveTextContent('Put on the treasury desk by the server');
        expect(said.querySelector('[data-said-line="conduct"]')).not.toBeNull();
        expect(h.calls.some((c) => c.action === 'gov:sign_judgment')).toBe(false);
    });
});
