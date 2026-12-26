// Openings. A card says each requirement by name, met or short with its remedy, the vacancy's own lines as "Not checked",
// and "You meet 3 of 4" from the server's count; Apply never refuses (it reads "Send it anyway" when short, never
// disabled); a nomination takes no Apply; an applicant sees their stage and Withdraw in Apply's place, a declined one
// their date; Edit and Close only for hr:manager; the FilterBar and the Pager only when many.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, screen, within } from '@testing-library/react';
import OpeningsPage from '../components/views/peopleOps/openings/OpeningsPage';
import { cardStateOf, landOpenings, requirementLines, type MyApplicationsView, type Names, type OpeningsRead } from '../components/views/peopleOps/openings/openingsModel';
import type { JobPosting } from '../types';
import { pickMember } from './helpers/memberPick';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// The nomination's member picker reads the roster's window (useRosterWindow).
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ usersMeta: { cap: 5000, returned: 2, saturated: false, oldestIncludedAt: null }, rosterState: 'ready' }) }));

const NOW = Date.parse('2026-09-10T12:00:00Z');
const NAMES: Names = {
    units: new Map([[3, 'Training Wing']]),
    ranks: new Map([[2, 'Lieutenant']]),
    certifications: new Map([[11, 'SAR Basic certification'], [12, 'Instructor Cert']]),
    specialisations: new Map(),
};
const opening = (id: string, over: Partial<JobPosting> = {}): JobPosting => ({
    id, title: `Flight Instructor ${id}`, department: 'Training Wing', description: 'Run the conversion courses.', requirements: ['Patient with new pilots'],
    status: 'Open' as JobPosting['status'], createdAt: '2026-09-01T00:00:00Z', mode: 'open', seats: 2, closesAt: '2026-09-30T23:59:59.000Z',
    commitment: 'Two nights a week', readerLabel: 'the training officer', positionId: 61,
    inheritedRequirements: { state: 'ok', data: { unitId: null, minRankId: 2, requirements: [{ kind: 'tenure_days', days: 360 }, { kind: 'certification', certificationId: 11 }, { kind: 'certification', certificationId: 12 }] } },
    viewerMatch: { met: 3, of: 4, gaps: [{ kind: 'certification', certificationId: 12 }] },
    ...over,
});
const NONE_MINE: MyApplicationsView = { rows: [], stages: new Map() };

const act = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
const confirm = vi.fn(async () => true);
const onToast = vi.fn();
let rows: JobPosting[] = [];
let mine: MyApplicationsView = NONE_MINE;
const load = vi.fn(async (): Promise<OpeningsRead> => ({ audience: 'member', rows, meta: null, policy: { general: false, named: true, sponsorship: 'not_required' } }));
const loadMine = vi.fn(async () => mine);

function renderPage(perms: string[] = [], onEdit?: (j: JobPosting) => void) {
    return render(
        <OpeningsPage load={load} loadMine={loadMine} act={act} now={NOW} names={NAMES} can={(p) => perms.includes(p)} onEdit={onEdit} onToast={onToast} confirm={confirm} />,
    );
}

beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [opening('a')];
    mine = NONE_MINE;
});

describe('the card: each requirement by name, its remedy, and the count', () => {
    it('"2 seats · closes 30 Sep", "You meet 3 of 4", met and short by name, the remedy, and the free line Not checked', async () => {
        renderPage();
        const card = await screen.findByTestId('opening-card');
        expect(within(card).getByTestId('opening-facts')).toHaveTextContent('2 seats · closes 30 Sep');
        expect(within(card).getByTestId('opening-meet')).toHaveTextContent('You meet 3 of 4');
        const reqs = within(card).getByTestId('opening-requirements');
        expect(reqs).toHaveTextContent('Lieutenant or above');
        expect(reqs).toHaveTextContent("12 months' service");
        expect(reqs).toHaveTextContent('SAR Basic certification');
        const short = reqs.querySelector('[data-requirement="short"]') as HTMLElement;
        expect(short).toHaveTextContent('Instructor Cert');
        expect(short).toHaveTextContent('Earned through the Academy.');
        const free = [...reqs.querySelectorAll('[data-requirement="unchecked"]')];
        expect(free).toHaveLength(1);
        expect(free[0]).toHaveTextContent('Patient with new pilots');
        expect(free[0]).toHaveTextContent('Not checked');
        expect(card).toHaveTextContent('Read by the training officer');
        expect(within(card).getByTestId('opening-footnote')).toHaveTextContent('You can apply without Instructor Cert. It is flagged on your case, not hidden.');
    });

    it('a bar nobody could read says so, never an empty bar; a vacancy naming no position checks nothing (no "0 of 0")', async () => {
        rows = [opening('a', { inheritedRequirements: { state: 'unavailable' }, viewerMatch: undefined }), opening('b', { inheritedRequirements: undefined, viewerMatch: undefined, requirements: [] })];
        renderPage();
        const [a, b] = await screen.findAllByTestId('opening-card');
        expect(within(a).getByTestId('opening-bar-unreadable')).toHaveTextContent("Couldn't read this opening's requirements.");
        expect(within(a).queryByTestId('opening-meet')).toBeNull();
        expect(within(b).queryByTestId('opening-requirements')).toBeNull();
        expect(b.textContent).not.toMatch(/0 of 0/);
    });

    it('a tenure shortfall names the day it is reached; a unit one names the unit and the way there', () => {
        const o = opening('t', {
            inheritedRequirements: { state: 'ok', data: { unitId: 3, minRankId: null, requirements: [{ kind: 'tenure_days', days: 30 }] } },
            viewerMatch: { met: 0, of: 2, gaps: [{ kind: 'unit', unitId: 3 }, { kind: 'tenure_days', days: 30, served: 20 }] },
            requirements: [],
        });
        const { lines } = requirementLines(o, NAMES, NOW);
        expect(lines.map((l) => [l.label, l.state])).toEqual([['Training Wing', 'short'], ["1 month's service", 'short']]);
        expect(lines[0].remedy).toBe('It sits in Training Wing. Ask for a transfer.');
        // en-GB's short month is "Sep" or "Sept" by ICU version; the day and the year are the rule.
        expect(lines[1].remedy).toMatch(/^You reach it on 20 Sept? 2026.$/);
    });
});

describe('Apply never refuses', () => {
    it('short: the form says the gap first and its button reads "Send it anyway", never disabled; it sends hr:apply for the opening', async () => {
        renderPage();
        fireEvent.click(await screen.findByTestId('opening-apply'));
        const submit = screen.getByTestId('apply-submit');
        expect(submit).toHaveTextContent('Send it anyway');
        expect(submit).not.toBeDisabled();
        expect(screen.getByTestId('apply-sheet')).toHaveTextContent('You meet 3 of 4. Instructor Cert is flagged on your application, not hidden');
        fireEvent.click(submit);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:apply', { vacancyId: 'a', statement: undefined }));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith('Application sent.', 'success'));
    });

    it('a refusal comes back in the server\'s words: the cooldown with its date', async () => {
        rows = [opening('a', { viewerMatch: { met: 4, of: 4, gaps: [] } })];
        act.mockRejectedValueOnce(new Error('You can apply again from 3 Nov 2026.'));
        renderPage();
        fireEvent.click(await screen.findByTestId('opening-apply'));
        expect(screen.getByTestId('apply-submit')).toHaveTextContent('Send application');
        fireEvent.click(screen.getByTestId('apply-submit'));
        expect(await screen.findByTestId('apply-refusal')).toHaveTextContent('You can apply again from 3 Nov 2026.');
    });

    it('a sponsor is asked for by exact handle where the org\'s mode asks, under "Referred by"', async () => {
        load.mockResolvedValueOnce({ audience: 'member', rows, meta: null, policy: { general: false, named: true, sponsorship: 'required' } });
        renderPage();
        fireEvent.click(await screen.findByTestId('opening-apply'));
        fireEvent.change(screen.getByTestId('apply-sponsor'), { target: { value: ' MiraSovik ' } });
        fireEvent.click(screen.getByTestId('apply-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:apply', { vacancyId: 'a', statement: undefined, sponsorHandle: 'MiraSovik' }));
    });
});

describe('what stands in Apply\'s place', () => {
    it('a nomination takes no application', async () => {
        rows = [opening('n', { mode: 'nomination' })];
        renderPage();
        const card = await screen.findByTestId('opening-card');
        expect(within(card).queryByTestId('opening-apply')).toBeNull();
        expect(within(card).getByTestId('opening-footnote')).toHaveTextContent('Nominated by command. Not open to application.');
    });

    it('applied: their stage by the org\'s name and Withdraw, which sends hr:withdraw_request for their own case', async () => {
        mine = { rows: [{ id: 'case-1', vacancyId: 'a', stageId: 's2', outcome: null, reapplyAfter: null, open: true }], stages: new Map([['s2', 'Read']]) };
        renderPage();
        const card = await screen.findByTestId('opening-card');
        await waitFor(() => expect(within(card).getByTestId('opening-footnote')).toHaveTextContent('Your application: Read.'));
        expect(within(card).queryByTestId('opening-apply')).toBeNull();
        fireEvent.click(within(card).getByTestId('opening-withdraw'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:withdraw_request', { caseId: 'case-1' }));
    });

    it('declined on this opening and still waiting: the date; once it passes, Apply again', () => {
        const declined: MyApplicationsView = { rows: [{ id: 'c', vacancyId: 'a', stageId: null, outcome: 'declined', reapplyAfter: '2026-11-03T00:00:00.000Z', open: false }], stages: new Map() };
        expect(cardStateOf({ id: 'a', mode: 'open' }, declined, NOW)).toEqual({ kind: 'cooldown', until: '2026-11-03T00:00:00.000Z' });
        expect(cardStateOf({ id: 'a', mode: 'open' }, declined, Date.parse('2026-11-04T00:00:00Z'))).toEqual({ kind: 'open' });
        // A decline on another opening is not this one's.
        expect(cardStateOf({ id: 'b', mode: 'open' }, declined, NOW)).toEqual({ kind: 'open' });
    });
});

// hr:apply refuses any opening under openings_model = general, so the card never offers it there.
describe('an org that takes general applications only', () => {
    it('offers no Apply on any opening and says why in the footer', async () => {
        load.mockResolvedValueOnce({ audience: 'member', rows, meta: null, policy: { general: true, named: false, sponsorship: 'not_required' } });
        renderPage();
        const card = await screen.findByTestId('opening-card');
        await waitFor(() => expect(within(card).getByTestId('opening-footnote')).toHaveTextContent('This org takes general applications only, not to an opening.'));
        expect(screen.queryByTestId('opening-apply')).toBeNull();
        expect(cardStateOf({ id: 'a', mode: 'open' }, NONE_MINE, NOW, { general: true, named: false, sponsorship: 'not_required' })).toEqual({ kind: 'general' });
    });
});

// A card whose every checked part is met, with no line of its own, is one line.
describe('meeting every requirement', () => {
    const allMet = (id: string, over: Partial<JobPosting> = {}) => opening(id, {
        requirements: [], description: '', commitment: null, readerLabel: null,
        inheritedRequirements: { state: 'ok', data: { unitId: null, minRankId: 2, requirements: [{ kind: 'tenure_days', days: 360 }, { kind: 'certification', certificationId: 11 }] } },
        viewerMatch: { met: 3, of: 3, gaps: [] },
        ...over,
    });

    it('draws 1d\'s one line: "You meet all 3 requirements" beside Apply, no requirement box and no footer', async () => {
        rows = [allMet('m')];
        renderPage();
        const card = await screen.findByTestId('opening-card');
        expect(card).toHaveAttribute('data-opening-form', 'met');
        expect(within(card).getByTestId('opening-meet')).toHaveTextContent('You meet all 3 requirements');
        expect(within(card).getByTestId('opening-apply')).toBeInTheDocument();
        expect(within(card).queryByTestId('opening-requirements')).toBeNull();
        expect(within(card).queryByTestId('opening-footnote')).toBeNull();
    });

    it('keeps the full card when the opening has a line of its own, or a part is short', async () => {
        rows = [allMet('free', { requirements: ['Patient with new pilots'] }), opening('short')];
        renderPage();
        const cards = await screen.findAllByTestId('opening-card');
        for (const c of cards) {
            expect(c).not.toHaveAttribute('data-opening-form');
            expect(within(c).getByTestId('opening-requirements')).toBeInTheDocument();
        }
    });
});

describe('the header fact is this read\'s', () => {
    it('counts the rows people_openings returned, a floor when the page may be cut', async () => {
        const onFacts = vi.fn();
        rows = [opening('a'), opening('b')];
        load.mockResolvedValueOnce({ audience: 'member', rows, meta: { cap: 100, returned: 2, saturated: false, oldestIncludedAt: null }, policy: null });
        const first = render(<OpeningsPage load={load} loadMine={loadMine} act={act} now={NOW} names={NAMES} can={() => false} onToast={onToast} confirm={confirm} onFacts={onFacts} />);
        await waitFor(() => expect(onFacts).toHaveBeenLastCalledWith(['2 open']));
        first.unmount();
        load.mockResolvedValueOnce({ audience: 'member', rows, meta: { cap: 2, returned: 2, saturated: true, oldestIncludedAt: null }, policy: null });
        render(<OpeningsPage load={load} loadMine={loadMine} act={act} now={NOW} names={NAMES} can={() => false} onToast={onToast} confirm={confirm} onFacts={onFacts} />);
        await waitFor(() => expect(onFacts).toHaveBeenLastCalledWith(['2+ open']));
    });
});

describe('every verb hidden without its permission', () => {
    it('without hr:manager: no Edit, no Close', async () => {
        renderPage([], vi.fn());
        const card = await screen.findByTestId('opening-card');
        expect(within(card).queryByTestId('opening-edit')).toBeNull();
        expect(within(card).queryByTestId('opening-close')).toBeNull();
    });

    it('hr:manager: Edit opens the vacancy form; Close confirms and closes it', async () => {
        const onEdit = vi.fn();
        renderPage(['hr:manager'], onEdit);
        const card = await screen.findByTestId('opening-card');
        fireEvent.click(within(card).getByTestId('opening-edit'));
        expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
        fireEvent.click(within(card).getByTestId('opening-close'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:update_job_status', { id: 'a', status: 'Closed' }));
    });
});

// An opening by nomination only takes no application, and hr:nominate had no control anywhere.
describe('Nominate a member (hr:nominate, hr:recruiter)', () => {
    const NOMINEES = [{ id: 11, name: 'Alpha' }, { id: 12, name: 'Bravo' }];
    const renderFor = (perms: string[]) => render(
        <OpeningsPage load={load} loadMine={loadMine} act={act} now={NOW} names={NAMES} can={(p) => perms.includes(p)} nominees={NOMINEES} onToast={onToast} confirm={confirm} />,
    );

    it('a recruiter nominates a member to a nomination only opening, with a statement; the page reads again', async () => {
        rows = [opening('n', { mode: 'nomination' })];
        renderFor(['hr:recruiter']);
        fireEvent.click(await screen.findByTestId('opening-nominate'));
        expect(screen.getByRole('dialog', { name: 'Nominate a member for Flight Instructor n' })).toBeInTheDocument();
        expect(screen.getByTestId('nominate-submit')).toBeDisabled();
        pickMember('nominate-member', 12);
        fireEvent.change(screen.getByTestId('nominate-statement'), { target: { value: '  Ready for it.  ' } });
        const reads = load.mock.calls.length;
        fireEvent.click(screen.getByTestId('nominate-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:nominate', { vacancyId: 'n', memberId: 12, statement: 'Ready for it.' }));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith('Nomination sent to Recruitment.', 'success'));
        expect(screen.queryByTestId('nominate-dialog')).toBeNull();
        await waitFor(() => expect(load.mock.calls.length).toBe(reads + 1));
    });

    it("a refusal is the server's words, in the dialog, which stays with the pick", async () => {
        act.mockRejectedValueOnce(new Error('They already have an open application here.'));
        renderFor(['hr:recruiter']);
        fireEvent.click(await screen.findByTestId('opening-nominate'));
        pickMember('nominate-member', 11);
        fireEvent.click(screen.getByTestId('nominate-submit'));
        expect(await screen.findByTestId('nominate-refusal')).toHaveTextContent('They already have an open application here.');
        expect(screen.getByTestId('nominate-submit')).toBeEnabled();
        expect(onToast).not.toHaveBeenCalled();
    });

    it('hidden without hr:recruiter, and where the org takes general applications only', async () => {
        rows = [opening('n', { mode: 'nomination' })];
        const plain = renderFor([]);
        await screen.findByTestId('opening-card');
        expect(screen.queryByTestId('opening-nominate')).toBeNull();
        plain.unmount();
        load.mockResolvedValueOnce({ audience: 'member', rows, meta: null, policy: { general: true, named: false, sponsorship: 'not_required' } });
        renderFor(['hr:recruiter']);
        await screen.findByTestId('opening-card');
        expect(screen.queryByTestId('opening-nominate')).toBeNull();
    });
});

describe('many, few, and a failed read', () => {
    it('the FilterBar only past six openings, the Pager only past a page', async () => {
        rows = Array.from({ length: 6 }, (_, i) => opening(`x${i}`));
        const few = renderPage();
        await screen.findAllByTestId('opening-card');
        expect(screen.queryByRole('search')).toBeNull();
        expect(screen.queryByText(/Filter openings/)).toBeNull();
        few.unmount();
        rows = Array.from({ length: 12 }, (_, i) => opening(`y${i}`, { department: i % 2 ? 'Logistics' : 'Training Wing' }));
        renderPage();
        expect(await screen.findAllByTestId('opening-card')).toHaveLength(10);
        fireEvent.change(screen.getByPlaceholderText('Title or department'), { target: { value: 'y11' } });
        await waitFor(() => expect(screen.getAllByTestId('opening-card')).toHaveLength(1));
    });

    it('a failed read says so with Try again, never "No openings"', async () => {
        load.mockRejectedValueOnce(new Error('down'));
        renderPage();
        expect(await screen.findByText("Couldn't read the openings.")).toBeInTheDocument();
        expect(screen.queryByTestId('openings-none')).toBeNull();
    });

    it('the landing keeps only the allowlisted fields of a row, and reads the audience the server named', () => {
        const read = landOpenings({
            peopleOpeningsAudience: 'member', peopleOpeningsMeta: null, peopleOpeningsPolicy: { general: true, named: true, sponsorship: 'referral' },
            peopleOpenings: [{ id: 'a', title: 'T', department: 'D', description: '', requirements: [], mode: 'open', createdById: 7, internalNotes: 'SECRET' }],
        });
        expect(read.audience).toBe('member');
        expect(JSON.stringify(read)).not.toMatch(/SECRET|createdById/);
        expect(landOpenings({ peopleOpeningsAudience: 'none', peopleOpenings: [{ id: 'a', title: 'T' }] }).rows).toEqual([]);
    });
});

// A certificate the viewer holds but past its refresh interval comes as a gap marked `stale`. The landing keeps the
// mark (a parser that drops it would turn "needs review" into "earn it"), the line is short, and its remedy reads
// "Needs review", never "Earned through the Academy". Apply still never refuses.
describe('a held certificate that needs review', () => {
    const wire = (gap: Record<string, unknown>) => landOpenings({
        peopleOpeningsAudience: 'member', peopleOpeningsMeta: null, peopleOpeningsPolicy: null,
        peopleOpenings: [{
            id: 'n', title: 'T', department: 'D', description: '', requirements: [], mode: 'open', positionId: 61,
            inheritedRequirements: { state: 'ok', data: { unitId: null, minRankId: null, requirements: [{ kind: 'certification', certificationId: 12 }] } },
            viewerMatch: { met: 0, of: 1, gaps: [gap] },
        }],
    }).rows[0] as JobPosting;

    it('the landing keeps `stale`, and the line reads Needs review', () => {
        const o = wire({ kind: 'certification', certificationId: 12, stale: true });
        expect(o.viewerMatch?.gaps).toEqual([{ kind: 'certification', certificationId: 12, stale: true }]);
        const { lines } = requirementLines(o, NAMES, NOW);
        expect(lines).toEqual([expect.objectContaining({ label: 'Instructor Cert', state: 'short', remedy: 'Needs review: an awarder can confirm you still hold it.' })]);
    });

    it('a certificate not held keeps the Academy remedy; `stale` is only ever true', () => {
        const o = wire({ kind: 'certification', certificationId: 12, stale: 'yes' });
        expect(o.viewerMatch?.gaps).toEqual([{ kind: 'certification', certificationId: 12 }]);
        expect(requirementLines(o, NAMES, NOW).lines[0].remedy).toBe('Earned through the Academy.');
    });

    it('the card says it, and Apply is still offered', async () => {
        rows = [opening('r', { viewerMatch: { met: 3, of: 4, gaps: [{ kind: 'certification', certificationId: 12, stale: true }] } })];
        renderPage();
        const card = await screen.findByTestId('opening-card');
        const short = within(card).getByTestId('opening-requirements').querySelector('[data-requirement="short"]') as HTMLElement;
        expect(short).toHaveTextContent('Instructor Cert');
        expect(short).toHaveTextContent('Needs review');
        expect(within(card).getByTestId('opening-apply')).toBeEnabled();
    });
});

describe('the advertising prompt (owner, 2026-11-22): once, to whoever may set advertising', () => {
    const withPrompt = (unadvertised: number) => load.mockResolvedValueOnce({ audience: 'member', rows, meta: null, policy: null, advertise: { unadvertised } });
    const mount = (onSetAdvertising?: () => void) => render(
        <OpeningsPage load={load} loadMine={loadMine} act={act} now={NOW} names={NAMES} can={() => false} onToast={onToast} confirm={confirm} onSetAdvertising={onSetAdvertising} />,
    );

    it('says how many are not advertised and leads straight to where advertising is set', async () => {
        const go = vi.fn();
        withPrompt(3);
        mount(go);
        const prompt = await screen.findByTestId('openings-advertise-prompt');
        expect(prompt).toHaveTextContent("3 positions aren't advertised");
        expect(prompt).toHaveTextContent("Members can't see their vacancies or apply for them until you choose where each is advertised.");
        fireEvent.click(within(prompt).getByTestId('openings-advertise-set'));
        expect(go).toHaveBeenCalledTimes(1);
    });

    it('Keep as it is keeps the set-up answer and the prompt goes; a refusal says so and the prompt stays', async () => {
        withPrompt(1);
        mount(vi.fn());
        const prompt = await screen.findByTestId('openings-advertise-prompt');
        expect(prompt).toHaveTextContent("A position isn't advertised");
        act.mockRejectedValueOnce(new Error('Keeping this needs the permission it is about.'));
        fireEvent.click(within(prompt).getByTestId('openings-advertise-keep'));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith('Keeping this needs the permission it is about.', 'error'));
        expect(screen.getByTestId('openings-advertise-prompt')).toBeInTheDocument();
        fireEvent.click(within(prompt).getByTestId('openings-advertise-keep'));
        await waitFor(() => expect(screen.queryByTestId('openings-advertise-prompt')).toBeNull());
        expect(act).toHaveBeenLastCalledWith('admin:keep_advertising', {});
    });

    it('is not drawn without the server\'s prompt, or for a viewer who cannot open Positions', async () => {
        mount(vi.fn());
        await screen.findByTestId('opening-card');
        expect(screen.queryByTestId('openings-advertise-prompt')).toBeNull();
        cleanup();
        withPrompt(2);
        mount(undefined);
        await screen.findByTestId('opening-card');
        expect(screen.queryByTestId('openings-advertise-prompt')).toBeNull();
    });

    it('lands only a whole positive count from the member\'s read', () => {
        const base = { peopleOpeningsAudience: 'member', peopleOpenings: [] };
        const ad = (v: unknown) => { const r = landOpenings({ ...base, peopleOpeningsAdvertise: v }); return r.audience === 'member' ? r.advertise : 'not member'; };
        expect(ad({ unadvertised: 2 })).toEqual({ unadvertised: 2 });
        expect(ad({ unadvertised: 0 })).toBeNull();
        expect(ad({ unadvertised: '2' })).toBeNull();
        expect(ad(undefined)).toBeNull();
        expect(landOpenings({ peopleOpeningsAudience: 'client', peopleOpenings: [], peopleOpeningsAdvertise: { unadvertised: 2 } })).not.toHaveProperty('advertise');
    });
});

describe('The page reads again when a vacancy moves, not when the bundle was read again', () => {
    it('keyed on openingsReadKey: an equal hr read reads nothing, a vacancy saved or added reads once each', async () => {
        const { openingsReadKey } = await import('../components/views/peopleOps/openings/openingsModel');
        const jobs = [opening('a', { updatedAt: '2026-09-01T00:00:00Z' }), opening('b', { updatedAt: '2026-09-01T00:00:00Z' })];
        const page = (key: unknown) => <OpeningsPage load={load} loadMine={loadMine} act={act} now={NOW} names={NAMES} can={() => false} onToast={onToast} confirm={confirm} refreshKey={key} />;
        const r = render(page(openingsReadKey(jobs)));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
        // The hr bundle read again, the same vacancies (new objects): no read. Keyed on the list itself (before), one.
        r.rerender(page(openingsReadKey(structuredClone(jobs))));
        await new Promise((res) => setTimeout(res, 20));
        expect(load).toHaveBeenCalledTimes(1);
        r.rerender(page(structuredClone(jobs)));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        r.rerender(page(openingsReadKey(jobs)));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
        // A vacancy closed, then one added: a read each.
        const closed = jobs.map((j, i) => (i === 0 ? { ...j, status: 'Closed' as JobPosting['status'], updatedAt: '2026-09-02T00:00:00Z' } : j));
        r.rerender(page(openingsReadKey(closed)));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(4));
        r.rerender(page(openingsReadKey([...closed, opening('c')])));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(5));
    });

    it('People Ops hands the page that key', async () => {
        const { readFileSync } = await import('node:fs');
        const { resolve } = await import('node:path');
        const src = readFileSync(resolve(__dirname, '../components/views/peopleOps/shell/PeopleOpsView.tsx'), 'utf8');
        expect(src).toMatch(/const openingsKey = useMemo\(\(\) => openingsReadKey\(hrJobs\), \[hrJobs\]\);/);
        expect(src).toMatch(/refreshKey=\{openingsKey\}/);
        expect(src).not.toMatch(/refreshKey=\{hrJobs\}/);
    });
});
