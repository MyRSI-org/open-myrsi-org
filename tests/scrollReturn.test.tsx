import React, { useRef } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';

// A Back or Forward the browser replays is a return, so a module shell's scroller (the kit useScrollResetOn) lands where
// the reader left that page; a move of the reader's own (a tab, a section, a link) opens the page at its top. Driven
// through the real NavigationProvider and AddressableRecords on Dispatch's two tabs, with a scroller keyed on the tab as
// a shell keys its pages.

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { role: 'Member' }, hasPermission: (p: string) => p === 'request:dispatch' }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} }, readEntityNow: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useScrollResetOn, forgetScrollPlaces } from '../components/shared/ui/surface/useScrollResetOn';
import { isHistoryReplay } from '../lib/historyReplay';

function Shell() {
    const nav = useNavigation();
    const ref = useRef<HTMLDivElement>(null);
    const page = nav.activeView === 'dispatch' ? `dispatch/${nav.dispatchTab ?? 'cad'}` : null;
    useScrollResetOn(ref, page);
    return (
        <div>
            <span data-testid="page">{page ?? 'none'}</span>
            {page !== null && <div ref={ref} data-testid="scroller"><div key={page}>{page}</div></div>}
            <button type="button" onClick={() => nav.switchDispatchTab('mdt')}>to-mdt</button>
            <button type="button" onClick={() => nav.switchDispatchTab(null)}>to-cad</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-home</button>
        </div>
    );
}

const mount = () => render(<NavigationProvider><AddressableRecords /><Shell /></NavigationProvider>);
const page = () => screen.getByTestId('page').textContent;
const top = () => screen.getByTestId('scroller').scrollTop;
const scrollTo = (to: number) => { const el = screen.getByTestId('scroller'); el.scrollTop = to; fireEvent.scroll(el); };
const click = async (name: string) => { await act(async () => { screen.getByText(name).click(); }); };
const back = async () => { await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 30)); }); };
const fwd = async () => { await act(async () => { window.history.forward(); await new Promise((r) => setTimeout(r, 30)); }); };

beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/?view=dispatch');
});
afterEach(() => forgetScrollPlaces());

describe('a Back lands where the reader was; a move of their own opens the page at its top', () => {
    it('CAD scrolled, MDT opens at its top; Back lands on the CAD where it was, Forward on the MDT where it was', async () => {
        mount();
        await waitFor(() => expect(page()).toBe('dispatch/cad'));
        scrollTo(500);
        await click('to-mdt');
        expect(page()).toBe('dispatch/mdt');
        expect(top()).toBe(0);
        scrollTo(70);
        await back();
        expect(page()).toBe('dispatch/cad');
        expect(top()).toBe(500);
        expect(isHistoryReplay()).toBe(false);
        await fwd();
        expect(page()).toBe('dispatch/mdt');
        expect(top()).toBe(70);
        // The reader's own move back to the CAD is a new visit: its top.
        await click('to-cad');
        expect(page()).toBe('dispatch/cad');
        expect(top()).toBe(0);
    });

    it('walking away and Back remounts the scroller where the reader was', async () => {
        mount();
        await waitFor(() => expect(page()).toBe('dispatch/cad'));
        await click('to-mdt');
        scrollTo(260);
        await click('go-home');
        expect(page()).toBe('none');
        await back();
        expect(page()).toBe('dispatch/mdt');
        expect(top()).toBe(260);
    });
});
