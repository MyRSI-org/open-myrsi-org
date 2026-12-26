import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { EnvelopeDraft } from '../lib/capture/envelope';
import type { ReportFrame } from '../components/help/report/useReportFrame';

// =============================================================================
// A report with its picture. The review is not skippable for a member's first three pictures: Send it opens it, and only
// "Looks right, send it" sends. After three it is offered, not forced. Send without the picture is always there and sends no
// key. A picture that does not go says so, sends nothing, and keeps the words. The count is kept in this browser and fails
// closed. The picture itself is drawn once and again only when the reveal or the brush moved.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc } }));

const ReportSheet = (await import('../components/help/report/ReportSheet')).default;
const { REVIEW_REQUIRED_FOR, notePictureSent, picturesSent, reviewRequired } = await import('../lib/capture/reviewCount');
const { useReportFrame } = await import('../components/help/report/useReportFrame');

const DRAFT: EnvelopeDraft = {
    screen: { view: 'dispatch', record: null },
    build: { version: '16.0.0', deploy: 'd4a91f2c9e' },
    when: { at: '2026-09-14T20:41:00.000Z', timeZone: 'Europe/London' },
    running: { app: 'browser', browser: 'Chrome 141', os: 'Windows' },
    viewport: { width: 1512, height: 842, zoom: 100 },
    role: { name: 'Responder', clearance: null, onDuty: false },
    network: { online: true, realtime: 'connected' },
    clicks: [],
    console: [],
};

const BLOB = new Blob(['frame'], { type: 'image/webp' });

function fakeFrame(over: Partial<ReportFrame> = {}): ReportFrame {
    return {
        status: 'ready', url: null, size: { width: 1000, height: 500 }, counts: { classified: 1, names: 2, secrets: 0, hatched: 1 },
        regions: [], revealable: true, reveal: false, redrawing: false, brush: [],
        setReveal: vi.fn(), stroke: vi.fn(), picture: vi.fn(async () => BLOB), ...over,
    };
}

function mount(opts: { reviewFirst: boolean; frame?: ReportFrame; upload?: (b: Blob) => Promise<string> }) {
    const upload = opts.upload ?? vi.fn(async () => 'frames/org/abc.webp');
    const onPictureSent = vi.fn();
    const frame = opts.frame ?? fakeFrame();
    render(
        <ReportSheet open onClose={() => {}} draft={DRAFT} screenLabel={(v) => v} orgName="Jim's Rescue" onSent={vi.fn()}
            frame={frame} reviewFirst={opts.reviewFirst} uploadPicture={upload} onPictureSent={onPictureSent} />,
    );
    const sheet = screen.getByRole('dialog');
    fireEvent.change(within(sheet).getByRole('textbox', { name: /What went wrong\?/ }), { target: { value: 'The board froze.' } });
    return { sheet, upload, onPictureSent, frame };
}

const payload = () => h.rpc.mock.calls[0][1] as Record<string, unknown>;

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({ success: true, data: { reportId: 'r-1', witnessed: false } });
    window.localStorage.clear();
});
afterEach(cleanup);

describe('the review before sending', () => {
    it('for the first three, Send it opens the review and sends nothing; Looks right sends with the picture', async () => {
        const { sheet, upload, onPictureSent } = mount({ reviewFirst: true });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Send it' }));
        expect(await screen.findByRole('dialog', { name: "Check what's blurred" })).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(upload).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Looks right, send it' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        expect(upload).toHaveBeenCalledWith(BLOB);
        expect(payload().frameKey).toBe('frames/org/abc.webp');
        expect(onPictureSent).toHaveBeenCalledTimes(1);
    });

    it('after three, Send it sends with the picture without the review', async () => {
        const { sheet, upload } = mount({ reviewFirst: false });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Send it' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        expect(upload).toHaveBeenCalledTimes(1);
        expect(payload().frameKey).toBe('frames/org/abc.webp');
        expect(screen.queryByRole('dialog', { name: "Check what's blurred" })).toBeNull();
    });

    it('Send without the picture is always offered and sends no key, review or not', async () => {
        const { sheet, upload, onPictureSent } = mount({ reviewFirst: true });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Send without the picture' }));
        expect(within(sheet).getByText('Sending without the picture.')).toBeInTheDocument();
        fireEvent.click(within(sheet).getByRole('button', { name: 'Send it' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        expect(upload).not.toHaveBeenCalled();
        expect('frameKey' in payload()).toBe(false);
        expect(onPictureSent).not.toHaveBeenCalled();
    });

    it('a picture that did not go sends nothing, says so and keeps the words', async () => {
        const { sheet } = mount({ reviewFirst: false, upload: vi.fn(async () => { throw new Error('bucket'); }) });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Send it' }));
        expect(await within(sheet).findByRole('alert')).toHaveTextContent("Couldn't send the picture. Send without it, or try again.");
        expect(h.rpc).not.toHaveBeenCalled();
        expect(within(sheet).getByRole('textbox', { name: /What went wrong\?/ })).toHaveValue('The board froze.');
    });

    it('a picture that could not be drawn says so, and the report goes without it', async () => {
        const { sheet, upload } = mount({ reviewFirst: true, frame: fakeFrame({ status: 'failed', counts: null, size: null }) });
        expect(within(sheet).getByText("Couldn't draw the picture. The report sends without it.")).toBeInTheDocument();
        fireEvent.click(within(sheet).getByRole('button', { name: 'Send it' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        expect(upload).not.toHaveBeenCalled();
    });
});

describe('the count of pictures sent', () => {
    it('is required for the first three of a member in an org, then not', () => {
        for (let i = 0; i < REVIEW_REQUIRED_FOR; i += 1) {
            expect(reviewRequired('lyra.example', 7)).toBe(true);
            notePictureSent('lyra.example', 7);
        }
        expect(picturesSent('lyra.example', 7)).toBe(3);
        expect(reviewRequired('lyra.example', 7)).toBe(false);
        expect(reviewRequired('lyra.example', 8)).toBe(true);
        expect(reviewRequired('other.example', 7)).toBe(true);
    });

    it('fails closed: storage that cannot be read, a garbled count, or no member means required', () => {
        window.localStorage.setItem('myrsi.frameReviews.v1.lyra.example.7', 'lots');
        expect(reviewRequired('lyra.example', 7)).toBe(true);
        expect(reviewRequired('lyra.example', null)).toBe(true);
        const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        try {
            window.localStorage.removeItem('myrsi.frameReviews.v1.lyra.example.7');
            expect(reviewRequired('lyra.example', 7)).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('the picture, drawn once', () => {
    it('draws when the sheet opens, again for the reveal, again for sending only when the brush moved', async () => {
        const snapshot = { width: 1000, height: 500, counts: { classified: 0, names: 1, secrets: 0, hatched: 0 }, regions: [], slots: new Map([[1, document.createTextNode('x')]]) };
        const renderFrame = vi.fn(async () => BLOB);
        const snapshotPage = vi.fn(() => snapshot as never);
        const load = vi.fn(async () => ({ snapshotPage, renderFrame }));
        const { result } = renderHook(() => useReportFrame({ enabled: true, view: 'dispatch', roster: [{ id: 7, names: ['Ghostlight'] }], revealIds: [7], load }));
        await waitFor(() => expect(result.current?.status).toBe('ready'));
        expect(snapshotPage).toHaveBeenCalledWith({ view: 'dispatch', roster: [{ id: 7, names: ['Ghostlight'] }], revealIds: [7], classified: [] });
        expect(renderFrame).toHaveBeenCalledTimes(1);
        expect(result.current?.revealable).toBe(true);
        await act(async () => { await result.current?.picture(); });
        expect(renderFrame).toHaveBeenCalledTimes(1);
        await act(async () => { result.current?.setReveal(true); });
        await waitFor(() => expect(renderFrame).toHaveBeenCalledTimes(2));
        expect(renderFrame.mock.calls[1]).toEqual([expect.objectContaining({ reveal: true, brush: [] })]);
        act(() => { result.current?.stroke({ x: 0, y: 0, w: 40, h: 20 }); });
        await act(async () => { await result.current?.picture(); });
        expect(renderFrame).toHaveBeenCalledTimes(3);
        expect(renderFrame.mock.calls[2]).toEqual([expect.objectContaining({ reveal: true, brush: [{ x: 0, y: 0, w: 40, h: 20 }] })]);
    });

    it('a drawing that fails is said, never a blank picture', async () => {
        const load = vi.fn(async () => { throw new Error('chunk'); });
        const { result } = renderHook(() => useReportFrame({ enabled: true, view: 'dispatch', roster: [], revealIds: [], load }));
        await waitFor(() => expect(result.current?.status).toBe('failed'));
    });
});
