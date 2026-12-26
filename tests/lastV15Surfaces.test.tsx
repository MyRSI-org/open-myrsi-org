// The look, the last of v15's surfaces: what a colour MEANT survives its move onto the tokens. A toast says whether it went well
// by its token class; an application's, a transfer's and a vacancy's word keep their hue; a list that could not be read is not
// drawn as an empty one; a wiki page's level keeps its own; and the splash and the crash page, which paint outside every surface
// root, are roots of their own (or no token resolves on them). That no palette class comes back is the lint rule's
// (tests/colourLiteralLint.test.ts).
import React, { useEffect } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react';
import { ApplicationStatus, JobPostingStatus, TransferRequestStatus } from '../types';

const h = vi.hoisted(() => ({
    applicants: [] as unknown[],
    transfers: [] as unknown[],
    jobs: [] as unknown[],
    read: { answered: true, applicants: true, interviews: true },
    openMeRequest: vi.fn(),
    openCreateJob: vi.fn(),
    rpc: vi.fn(async () => ({})),
    fmt: Object.assign((v: string) => v, { prefs: {} }),
}));
vi.mock('../lib/audioCache', () => ({ playCachedAudio: vi.fn(), warmAudio: vi.fn(), preloadAudio: vi.fn(), playAudio: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, name: 'Kael', unit: { id: 1, name: 'Salvage' } } }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/HRContext', () => ({
    useHR: () => ({ hrApplicants: h.applicants, hrInterviews: [], hrTransfers: h.transfers, hrJobs: h.jobs, setHrJobs: vi.fn(), hrRead: h.read }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMeRequest: h.openMeRequest }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openCreateJobModal: h.openCreateJob }) }));

const { NotificationProvider, useNotification, useToasts } = await import('../contexts/NotificationContext');
const { TOAST_FAILURE, TOAST_SUCCESS } = await import('../components/views/places/placeHelpers');
const { default: MyApplicationsTab } = await import('../components/views/hr/MyApplicationsTab');
const { default: MyTransfersTab } = await import('../components/views/hr/MyTransfersTab');
const { default: AdminJobsTab } = await import('../components/views/admin/AdminJobsTab');
const { PlainFrame } = await import('../components/views/wiki/reader/wikiFrames');
const { default: BootSplash } = await import('../components/shared/BootSplash');
const { bootSplashMarkup } = await import('../lib/bootSplashMarkup');
const { default: ErrorBoundary } = await import('../components/utility/ErrorBoundary');

afterEach(cleanup);

describe('a toast says what it is by its token class', () => {
    /** The variant the stack ends up with for a class string, through the provider (its clock and chime follow the variant). */
    const variantOf = (className: string): string => {
        let seen = '';
        const Probe: React.FC = () => {
            const { addToast } = useNotification();
            const toasts = useToasts();
            useEffect(() => { addToast('Said', null, className, { silent: true }); }, [addToast]);
            seen = toasts[0]?.variant ?? seen;
            return null;
        };
        render(<NotificationProvider><Probe /></NotificationProvider>);
        cleanup();
        return seen;
    };

    it.each([
        ['bg-ok/10 text-ok border-ok/50', 'success'],
        ['bg-risk/10 text-risk border-risk/50', 'error'],
        ['bg-warn/10 text-warn border-warn/50', 'warning'],
        ['bg-accent-soft text-accent', 'info'],
        ['border-ok/40 text-ok bg-ok/10', 'success'],
        // a place that could not be saved is a failure, with a failure's clock and chime
        [TOAST_FAILURE, 'error'],
        [TOAST_SUCCESS, 'success'],
        // what is left of v15 is still read
        ['bg-red-500/10 text-red-400', 'error'],
        // a token's name inside another word is not the token
        ['bg-okapi', 'info'],
    ])('%s is %s', (className, variant) => { expect(variantOf(className)).toBe(variant); });
});

describe('People Ops: a word keeps its hue', () => {
    beforeEach(() => { h.applicants = []; h.transfers = []; h.jobs = []; h.read = { answered: true, applicants: true, interviews: true }; });

    const application = (id: string, status: ApplicationStatus) => ({ id, linkedUserId: 7, status, referralSource: null, createdAt: '2026-11-01T00:00:00.000Z' });
    const chipsOf = (word: string) => screen.getAllByText(word);

    it.each([
        [ApplicationStatus.Hired, 'text-ok'], [ApplicationStatus.Accepted, 'text-ok'], [ApplicationStatus.Rejected, 'text-risk'],
        [ApplicationStatus.Screening, 'text-warn'], [ApplicationStatus.Interviewing, 'text-info'], [ApplicationStatus.Offered, 'text-info'],
        [ApplicationStatus.Applied, 'text-accent'], [ApplicationStatus.OnHold, 'text-mute'], [ApplicationStatus.Withdrawn, 'text-mute'],
    ])('an application %s is %s, one chip on the kit table (its phone row the same cell)', (status, hue) => {
        h.applicants = [application('a1b2c3d4-0000-4000-8000-000000000001', status)];
        render(<MyApplicationsTab />);
        const chips = chipsOf(status);
        expect(chips).toHaveLength(1);
        for (const c of chips) expect(c).toHaveClass(hue);
    });

    it.each([
        [TransferRequestStatus.Approved, 'text-ok'], [TransferRequestStatus.Denied, 'text-risk'], [TransferRequestStatus.Pending, 'text-warn'],
    ])('a transfer %s is %s; the request button opens Me › Requests', (status, hue) => {
        h.transfers = [{ id: 't1', userId: 7, status, reason: 'Closer to the yard', createdAt: '2026-11-01T00:00:00.000Z', targetUnit: { name: 'Hauling' } }];
        render(<MyTransfersTab />);
        for (const c of chipsOf(status)) expect(c).toHaveClass(hue);
        fireEvent.click(screen.getByRole('button', { name: 'Request a transfer' }));
        expect(h.openMeRequest).toHaveBeenCalledWith('transfer');
    });

    it.each([
        [JobPostingStatus.Open, 'text-ok', 'bg-ok'], [JobPostingStatus.Closed, 'text-risk', 'bg-risk'],
        [JobPostingStatus.Filled, 'text-info', 'bg-info'], [JobPostingStatus.Draft, 'text-mute', 'bg-line-strong'],
    ])('a vacancy %s: its chip and its rail say the same', (status, hue, rail) => {
        h.jobs = [{ id: 'j1', title: 'Loadmaster', department: 'Cargo', description: '', status }];
        const { container } = render(<NotificationProvider><AdminJobsTab /></NotificationProvider>);
        const chip = screen.getAllByText(status).find((el) => el.tagName !== 'OPTION')!;
        expect(chip).toHaveClass(hue);
        expect(container.querySelector(`.${rail}.absolute`)).not.toBeNull();
    });

    it('Request a transfer and Create vacancy meet the phone target; a long department keeps its whole name readable', () => {
        h.transfers = [];
        const transfers = render(<MyTransfersTab />);
        expect(screen.getByRole('button', { name: 'Request a transfer' })).toHaveClass('max-md:min-h-11');
        transfers.unmount();
        const long = 'Interstellar Logistics and Salvage Operations Wing';
        h.jobs = [{ id: 'j1', title: 'Loadmaster', department: long, description: '', status: JobPostingStatus.Open }];
        const { container } = render(<NotificationProvider><AdminJobsTab /></NotificationProvider>);
        expect(screen.getByRole('button', { name: 'Create vacancy' })).toHaveClass('max-md:min-h-11');
        const chip = container.querySelector('[data-job-department]') as HTMLElement;
        expect(chip).toHaveAttribute('title', long);
        expect(chip).toHaveClass('max-w-full', 'min-w-0');
        expect(chip.querySelector('.truncate')).toHaveTextContent(long);
    });

    it('a vacancy is named by its controls: status, edit, delete', () => {
        const job = { id: 'j1', title: 'Loadmaster', department: 'Cargo', description: '', status: JobPostingStatus.Open };
        h.jobs = [job];
        render(<NotificationProvider><AdminJobsTab /></NotificationProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Edit Loadmaster' }));
        expect(h.openCreateJob).toHaveBeenLastCalledWith(job);
        expect(screen.getByRole('button', { name: 'Delete Loadmaster' })).toBeEnabled();
        fireEvent.change(screen.getByRole('combobox', { name: 'Status of Loadmaster' }), { target: { value: JobPostingStatus.Closed } });
        expect(h.rpc).toHaveBeenCalledWith('hr:update_job_status', { id: 'j1', status: JobPostingStatus.Closed });
    });

    it('a list that could not be read is a warning, an empty one is quiet', () => {
        h.read = { answered: true, applicants: false, interviews: false };
        const { container, unmount } = render(<MyApplicationsTab />);
        expect(container.querySelectorAll('i.text-warn').length).toBe(2);
        unmount();
        h.read = { answered: true, applicants: true, interviews: true };
        const empty = render(<MyApplicationsTab />);
        expect(empty.container.querySelector('i.text-warn')).toBeNull();
        expect(screen.getByText('No applications yet')).toBeInTheDocument();
    });
});

describe('My applications and My posting are the kit table', () => {
    beforeEach(() => { h.applicants = []; h.transfers = []; h.read = { answered: true, applicants: true, interviews: true }; });

    it('each list is a RowTable named by its caption, never a hand-rolled table; a phone row carries what its hidden columns say', () => {
        h.applicants = [{ id: 'a1b2c3d4-0000-4000-8000-000000000001', linkedUserId: 7, status: ApplicationStatus.Screening, referralSource: null, createdAt: '2026-11-01T00:00:00.000Z' }];
        const apps = render(<MyApplicationsTab />);
        expect(apps.container.querySelector('table')).toBeNull();
        const files = screen.getByRole('table', { name: 'Active files' });
        expect(within(files).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['File', 'Opened', 'Case officer', 'Status']);
        expect(screen.getByRole('table', { name: 'My interviews' })).toBeInTheDocument();
        // The phone's two lines are the file over its status; the opened date and the officer ride under the file, phone only.
        const phone = within(files).getAllByRole('row')[1].querySelector('[data-phone-line]') as HTMLElement;
        expect(phone).toHaveClass('sm:hidden');
        expect(phone).toHaveTextContent('2026-11-01T00:00:00.000Z');
        expect(phone).toHaveTextContent('Not assigned yet');
        apps.unmount();
        h.transfers = [{ id: 't1', userId: 7, status: TransferRequestStatus.Pending, reason: 'Closer to the yard', createdAt: '2026-11-01T00:00:00.000Z', targetUnit: { name: 'Hauling' } }];
        const posting = render(<MyTransfersTab />);
        expect(posting.container.querySelector('table')).toBeNull();
        const history = screen.getByRole('table', { name: 'Transfer history' });
        expect(within(history).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['To', 'Date', 'Reason', 'Status']);
        expect(within(history).getAllByRole('row')[1].querySelector('[data-phone-line]')).toHaveTextContent('Closer to the yard');
        // The posting is the kit card, never a hand-rolled frame.
        expect(screen.getByText('Current assignment').closest('.rounded-card')).not.toBeNull();
    });

    it("On a phone a transfer's reason is drawn whole, wrapping under the unit, never cut to one line", () => {
        const reason = 'Closer to the yard at Lorville, and the hauling wing runs the night shifts I can make after the move';
        h.transfers = [{ id: 't1', userId: 7, status: TransferRequestStatus.Pending, reason, createdAt: '2026-11-01T00:00:00.000Z', targetUnit: { name: 'Hauling' } }];
        render(<MyTransfersTab />);
        const phone = within(screen.getByRole('table', { name: 'Transfer history' })).getAllByRole('row')[1].querySelector('[data-phone-line]') as HTMLElement;
        const words = within(phone).getByText(reason);
        // The cell is cut to one line (RowTable's truncate): the reason undoes it for itself, and nothing between them cuts it.
        expect(words).toHaveClass('whitespace-normal', 'break-words');
        expect(words).not.toHaveClass('truncate');
        for (let el: HTMLElement | null = words; el && el.getAttribute('role') !== 'cell'; el = el.parentElement) {
            expect(el).not.toHaveClass('truncate');
            expect(el).not.toHaveClass('whitespace-nowrap');
        }
    });

    it('an empty list says so inside its table', () => {
        h.transfers = [];
        h.read = { answered: true, applicants: true, interviews: true, transfers: true } as typeof h.read;
        render(<MyTransfersTab />);
        expect(within(screen.getByRole('table', { name: 'Transfer history' })).getByText('No transfers yet')).toBeInTheDocument();
    });
});

describe('a level keeps its hue', () => {
    const page = (level: number) => ({ id: 'p1', parentPageId: null, title: 'Yard drill', classificationLevel: level, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-11-01T00:00:00Z', template: 'plain' });
    const frame = (level: number) => render(<PlainFrame page={page(level) as never} lastEditorId={null} date={(v) => v} classificationName="Restricted" markerCodes="" actions={null} deleteError={null} body={null} />);

    it.each([[1, 'text-warn'], [2, 'text-alert'], [3, 'text-risk'], [4, 'text-risk']])('a wiki page at level %s: its bands and its chip are %s, each out of a report\'s picture', (level, hue) => {
        const { container } = frame(level);
        const bands = [...container.querySelectorAll('[data-wiki-band]')];
        expect(bands).toHaveLength(2);
        for (const el of [...bands, screen.getByText(`Level ${level}`)]) {
            expect(el).toHaveClass(hue);
            expect(el).toHaveAttribute('data-capture', 'classified');
        }
    });
    it('a page with no level draws neither', () => {
        const { container } = frame(0);
        expect(container.querySelector('[data-wiki-band]')).toBeNull();
        expect(screen.queryByText(/^Level/)).toBeNull();
    });
});

describe('what paints outside every surface root is a root of its own', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined); });
    afterEach(() => { vi.restoreAllMocks(); });
    const Boom: React.FC<{ chunk?: boolean }> = ({ chunk }) => { throw new Error(chunk ? 'Failed to fetch dynamically imported module: /assets/x.js' : 'boom'); };

    // The boot's node drawn by React (no server painted one): a console root of its own.
    it('the boot splash', () => {
        render(<BootSplash branding={{ name: 'Lyra Rescue' }} />);
        expect(document.querySelector('[data-boot-splash]')).toHaveAttribute('data-surface', 'console');
    });

    it.each<[string, React.ReactElement]>([
        ['the crash page', <ErrorBoundary key="e" root><Boom /></ErrorBoundary>],
        ['the update page', <ErrorBoundary key="u" root><Boom chunk /></ErrorBoundary>],
    ])('%s', (_name, el) => {
        const { container } = render(el);
        expect(container.firstElementChild).toHaveAttribute('data-surface', 'console');
    });

    // Plain words, the org's name as written, never v15's uplink, TERMINAL or Termlink; the server's node is the same markup
    // (lib/bootSplashMarkup.ts).
    it("the boot splash says what it is doing in plain words, never v15's uplink", () => {
        render(<BootSplash branding={{ name: 'Lyra Rescue' }} />);
        expect(screen.getByRole('status')).toHaveTextContent('Loading Lyra Rescue');
        expect(screen.getByText(/^CONNECTING · v16/)).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/Uplink|Establishing|TERMINAL|Termlink/i);
    });

    it("the crash page says something broke and reloads, never the error's own words or our component stack; the update page is calm", () => {
        const Secret: React.FC = () => { throw new Error('secret detail'); };
        render(<ErrorBoundary root><Secret /></ErrorBoundary>);
        expect(screen.getByRole('heading', { name: 'Something broke' })).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/secret detail|Error:/);
        expect(document.body.textContent).not.toMatch(/component stack|What it said|Secret/);
        // Details is collapsed and holds only what a report needs (version, build, when), never what the error said.
        expect(document.querySelector('pre')).toBeNull();
        const details = document.querySelector('details') as HTMLDetailsElement;
        expect(details.open).toBe(false);
        expect(details.querySelector('p')?.textContent).toMatch(/^v16\.\S+( · build \S+)? · \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
        expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled();
        cleanup();
        act(() => { render(<ErrorBoundary root><Boom chunk /></ErrorBoundary>); });
        expect(screen.getByRole('button', { name: 'Reload to update' })).toBeEnabled();
        expect(screen.queryByText(/dynamically imported/)).toBeNull();
    });

    it('the splash the server paints is the same picture: the console\'s own ink, accent, well and line', () => {
        const css = postcss.parse(readFileSync(resolve(__dirname, '..', 'styles', 'surfaces.css'), 'utf8'));
        const token = (name: string): string => {
            let v = '';
            css.walkRules((r) => { if (r.selectors.length === 1 && r.selector === "[data-surface='console']") r.walkDecls(name, (d) => { v = d.value; }); });
            expect(v, name).toMatch(/^#[0-9a-f]{6}$/);
            return v;
        };
        const server = readFileSync(resolve(__dirname, '..', 'api', 'index.ts'), 'utf8');
        const splash = bootSplashMarkup({ name: 'Lyra Rescue', iconUrl: 'https://cdn.example/i.png', version: 'v16.0.0', adopt: true });
        // Every fallback is the console's own value for the token it stands in for.
        const fallbacks = [...splash.matchAll(/var\(--sf-([a-z0-9-]+),(#[0-9a-f]{6})\)/gi)];
        expect(fallbacks.length).toBeGreaterThan(8);
        for (const [, name, fallback] of fallbacks) expect(fallback, name).toBe(token(`--sf-${name}`));
        const bare = splash.replace(/var\(--sf-[a-z0-9-]+,(#[0-9a-f]{6}|rgb\([^)]*\))\)/gi, '');
        expect(bare.match(/#[0-9a-f]{3,8}(?![0-9a-z])/gi) ?? []).toEqual([]);
        for (const name of ['--sf-ink', '--sf-well', '--sf-panel', '--sf-faint']) expect(splash, name).toContain(`var(${name},${token(name)})`);
        // The accent is the console token, its fallback the organisation's own or the v16 default (api/index.ts V16_ACCENT).
        expect(bootSplashMarkup({ version: 'v', accent: '#E11D48' })).toContain('var(--sf-accent,#e11d48)');
        expect(server).toContain(`const V16_ACCENT = '${token('--sf-accent')}';`);
    });
});
