import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MyReportRow } from '../lib/support/myReports';
import type { EnvelopeDraft } from '../lib/capture/envelope';
import type { ReportFrame } from '../components/help/report/useReportFrame';

// =============================================================================
// The picture on its way and where it opens. A refusal sending again cannot mend (a full space, the hourly limit, too large)
// sends the report WITHOUT the picture and says why; the server's own words for a picture it did not take reach the member
// the same way. My reports opens the picture on the member's own report (support_report, read when opened); a withheld one
// shows the server's words and no image.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(), uploadOrgMedia: vi.fn(), getMyReports: vi.fn(), getStateSubset: vi.fn(),
}));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, uploadOrgMedia: h.uploadOrgMedia, getMyReports: h.getMyReports, getStateSubset: h.getStateSubset } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: null, hasPermission: () => false }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: [], rpcAction: vi.fn(async () => null), orgMeta: { clientRoleId: 9, features: {} } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

const ReportSheet = (await import('../components/help/report/ReportSheet')).default;
const { uploadFrame, FrameRefused } = await import('../components/help/report/frameUpload');
const MyReports = (await import('../components/views/account/MyReports')).default;
const { FRAME_WORDS } = await import('../lib/support/frames');

const DRAFT: EnvelopeDraft = {
    screen: { view: 'dispatch', record: null }, build: { version: '16.0.0', deploy: 'd4a91f2c9e' },
    when: { at: '2026-09-14T20:41:00.000Z', timeZone: 'Europe/London' }, running: { app: 'browser', browser: 'Chrome 141', os: 'Windows' },
    viewport: { width: 1512, height: 842, zoom: 100 }, role: { name: 'Responder', clearance: null, onDuty: false },
    network: { online: true, realtime: 'connected' }, clicks: [], console: [],
};
const BLOB = new Blob(['frame'], { type: 'image/webp' });
const frame = (): ReportFrame => ({
    status: 'ready', url: null, size: { width: 1000, height: 500 }, counts: { classified: 0, names: 1, secrets: 0, hatched: 0 },
    regions: [], revealable: false, reveal: false, redrawing: false, brush: [], setReveal: vi.fn(), stroke: vi.fn(), picture: vi.fn(async () => BLOB),
});

function sheet(upload: (b: Blob) => Promise<string>, frameRecord: string | null = null, frameDrawn: { tie: string; owes?: boolean } | null = null) {
    const onSent = vi.fn();
    const onPictureSent = vi.fn();
    render(<ReportSheet open onClose={() => {}} draft={DRAFT} screenLabel={(v) => v} orgName="Jim's Rescue" onSent={onSent}
        frame={frame()} reviewFirst={false} uploadPicture={upload} onPictureSent={onPictureSent} frameRecord={frameRecord} frameDrawn={frameDrawn} />);
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: /What went wrong\?/ }), { target: { value: 'The board froze.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send it' }));
    return { onSent, onPictureSent };
}
const payload = () => h.rpc.mock.calls[0][1] as Record<string, unknown>;

beforeEach(() => {
    for (const f of Object.values(h)) f.mockReset();
    h.rpc.mockResolvedValue({ success: true, data: { reportId: 'r-1', witnessed: false } });
    window.localStorage.clear();
});
afterEach(cleanup);

describe('the sheet: a picture that cannot go', () => {
    it('a full space: the report goes without the picture and says so', async () => {
        const { onSent, onPictureSent } = sheet(vi.fn(async () => { throw new FrameRefused(FRAME_WORDS.capFull); }));
        await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
        expect('frameKey' in payload()).toBe(false);
        expect(onSent).toHaveBeenCalledWith({ reportId: 'r-1', witnessed: false, frameWords: FRAME_WORDS.capFull });
        expect(onPictureSent).not.toHaveBeenCalled();
    });

    it('the server took the report but not the picture: its words reach the member, and it does not count as a picture sent', async () => {
        h.rpc.mockResolvedValue({ success: true, data: { reportId: 'r-1', witnessed: false, frameWords: FRAME_WORDS.notFound } });
        const { onSent, onPictureSent } = sheet(vi.fn(async () => 'org/o/support/11-k.webp'));
        await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
        expect(payload().frameKey).toBe('org/o/support/11-k.webp');
        expect(onSent).toHaveBeenCalledWith({ reportId: 'r-1', witnessed: false, frameWords: FRAME_WORDS.notFound });
        expect(onPictureSent).not.toHaveBeenCalled();
    });
});

describe('the one record on a relation screen', () => {
    const OP = 'c0000000-0000-4000-8000-000000000001';
    it('goes with the picture, its id alone', async () => {
        const { onSent } = sheet(vi.fn(async () => 'org/o/support/11-k.webp'), OP);
        await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
        expect(payload()).toMatchObject({ frameKey: 'org/o/support/11-k.webp', frameRecord: OP });
    });
    it('the page as drawn goes with the id, and never without it', async () => {
        const first = sheet(vi.fn(async () => 'org/o/support/11-k.webp'), OP, { tie: 'deputy' });
        await waitFor(() => expect(first.onSent).toHaveBeenCalledTimes(1));
        expect(payload()).toMatchObject({ frameRecord: OP, frameDrawn: { tie: 'deputy' } });
        cleanup();
        h.rpc.mockClear();
        const second = sheet(vi.fn(async () => 'org/o/support/11-k.webp'), null, { tie: 'deputy' });
        await waitFor(() => expect(second.onSent).toHaveBeenCalledTimes(1));
        expect('frameDrawn' in payload()).toBe(false);
    });
    it('never without the picture', async () => {
        const { onSent } = sheet(vi.fn(async () => { throw new FrameRefused(FRAME_WORDS.capFull); }), OP);
        await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
        expect('frameKey' in payload()).toBe(false);
        expect('frameRecord' in payload()).toBe(false);
    });
});

describe('uploadFrame', () => {
    it('sends the picture as the support kind and resolves to its key', async () => {
        h.uploadOrgMedia.mockResolvedValue({ url: null, key: 'org/o/support/11-k.webp', visibility: 'private' });
        expect(await uploadFrame(BLOB)).toBe('org/o/support/11-k.webp');
        expect(h.uploadOrgMedia).toHaveBeenCalledWith(BLOB, 'support');
    });

    it.each([[507, FRAME_WORDS.capFull], [429, FRAME_WORDS.uploadLimit], [413, FRAME_WORDS.tooLarge]])('a %i is a refusal in words', async (status, words) => {
        h.uploadOrgMedia.mockRejectedValue(Object.assign(new Error('x'), { status }));
        const e = await uploadFrame(BLOB).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(FrameRefused);
        expect((e as Error).message).toBe(words);
    });

    it('anything else stays a failure (the sheet offers to send without it or try again)', async () => {
        h.uploadOrgMedia.mockRejectedValue(Object.assign(new Error('bucket'), { status: 500 }));
        const e = await uploadFrame(BLOB).catch((x: unknown) => x);
        expect(e).not.toBeInstanceOf(FrameRefused);
        h.uploadOrgMedia.mockResolvedValue({ url: null, key: '', visibility: 'private' });
        expect(await uploadFrame(BLOB).catch((x: unknown) => x)).toBeInstanceOf(Error);
    });
});

const AT = '2026-11-01T10:00:00.000Z';
const row = (over: Partial<MyReportRow>): MyReportRow => ({
    id: 'r-1', kind: 'bug', words: 'Ops calendar shows last week twice', screen: 'operations', build: '16.0.0', state: 'with_org',
    stateWords: null, blocking: false, creditOk: false, merged: false, untouched: false, valveOpen: false, lastMovedAt: AT, createdAt: AT,
    closedAt: null, closedBy: null, fixedIn: null, alreadyIn: false, namedOn: null, canAnswer: false, answered: false, hasFrame: false, ...over,
});
const page = (rows: MyReportRow[]) => ({ supportMine: rows, supportMineMeta: { cap: 50, returned: rows.length, saturated: false, oldestIncludedAt: null }, supportMineNext: null });
const rowOf = (id: string) => document.querySelector(`[data-my-report="${id}"]`) as HTMLElement;

describe('My reports: the picture opens on the member\'s own report', () => {
    it('offered only where a picture went; opened, it is read then and shown', async () => {
        h.getMyReports.mockResolvedValue(page([row({ id: 'r-1', hasFrame: true }), row({ id: 'r-2' })]));
        h.getStateSubset.mockResolvedValue({ frame: { state: 'shown', url: 'https://store.test/sign/x.webp' } });
        render(<MyReports isClient={false} />);
        await waitFor(() => expect(rowOf('r-1')).toBeTruthy());
        expect(within(rowOf('r-2')).queryByRole('button', { name: 'Picture' })).toBeNull();
        expect(h.getStateSubset).not.toHaveBeenCalled();
        fireEvent.click(within(rowOf('r-1')).getByRole('button', { name: 'Picture' }));
        const img = await within(rowOf('r-1')).findByRole('img', { name: 'The redacted picture sent with this report' });
        expect(img).toHaveAttribute('src', 'https://store.test/sign/x.webp');
        expect(h.getStateSubset).toHaveBeenCalledWith('support_report&id=r-1');
    });

    it('a picture the server withholds shows its words and no image; a read that fails says so with Try again', async () => {
        h.getMyReports.mockResolvedValue(page([row({ id: 'r-1', hasFrame: true })]));
        h.getStateSubset.mockResolvedValueOnce({ frame: { state: 'gone', words: FRAME_WORDS.gone } });
        render(<MyReports isClient={false} />);
        await waitFor(() => expect(rowOf('r-1')).toBeTruthy());
        fireEvent.click(within(rowOf('r-1')).getByRole('button', { name: 'Picture' }));
        expect(await within(rowOf('r-1')).findByText(FRAME_WORDS.gone)).toBeInTheDocument();
        expect(rowOf('r-1').querySelector('[data-report-picture], img')).toBeNull();
        fireEvent.click(within(rowOf('r-1')).getByRole('button', { name: 'Hide the picture' }));
        h.getStateSubset.mockRejectedValueOnce(new Error('down'));
        fireEvent.click(within(rowOf('r-1')).getByRole('button', { name: 'Picture' }));
        expect(await within(rowOf('r-1')).findByText(FRAME_WORDS.unavailable)).toBeInTheDocument();
        expect(within(rowOf('r-1')).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });
});
