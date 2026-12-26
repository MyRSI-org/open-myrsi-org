import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';

// =============================================================================
// A save settles on the new value, never through the old one.
// =============================================================================
// Branding › Identity and the setup's identity step drop their draft the moment the save resolves (`d.settle()`,
// `clearDirty`). The colour's save resolves at the act's answer (it lands what it sent); the identity's waits for `main`
// (the server cleans what it keeps, so nothing sent is landed). Either way what they settle ON is a slice holding the new
// value. Each page over the REAL ConfigProvider: every committed frame after the press is recorded, and none of them draws
// the value the org had before.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: [] as string[],
    setters: new Map<string, (data: Record<string, unknown>) => void>(),
    mains: 0,
    refuse: null as string | null,
    /** What `main` lands, or null: it never answers. */
    mainLands: null as Record<string, unknown> | null,
}));

vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => CORE,
    DUTY_COVER_RELAY_EVENT: 'x', REALTIME_RECONNECTED_EVENT: 'y',
}));
const CORE = {
    rpcAction: async (action: string) => {
        h.rpc.push(action);
        await new Promise((r) => setTimeout(r, 20));
        if (h.refuse === action) throw new Error('Not yours to change.');
        return undefined;
    },
    registerSliceSetter: (key: string, fn: (data: Record<string, unknown>) => void) => { h.setters.set(key, fn); return () => { h.setters.delete(key); }; },
    applyStateData: (data: Record<string, unknown>) => { for (const fn of [...h.setters.values()]) fn(data); },
};
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async () => { throw new Error('no read'); },
        getPublicPreview: async () => null,
        uploadOrgMedia: vi.fn(),
        onPlatformSignal: () => () => undefined,
    },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, name: 'Jim', roleId: 4, permissions: [], timezone: 'UTC' }, hasPermission: () => true }) }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ hasPermission: () => true }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 } }),
    useDataField: (k: string) => (k === 'orgMeta' ? { features: {}, clientRoleId: 1 } : undefined),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ consolePage: 'public.name', consoleItem: null, openConsole: vi.fn(), replaceConsole: vi.fn() }),
}));

const { ConfigProvider, useConfig } = await import('../contexts/ConfigContext');
const IdentityPage = (await import('../components/views/admin/console/publicFace/IdentityPage')).default;
const IdentityStep = (await import('../components/views/onboarding/setup/IdentityStep')).default;
const { clearKeptDrafts } = await import('../components/views/admin/console/publicFace/draftStore');
const { ACCENT_PRESETS } = await import('../lib/accentPresets');

/** `main` is out for the whole test (it never answers, as it is for 0.95 to 1.3 s on a real link), or lands `mainLands`. */
function Main() {
    const { registerRefreshMainState } = useConfig();
    React.useEffect(() => registerRefreshMainState(() => {
        h.mains += 1;
        const lands = h.mainLands;
        if (lands === null) return new Promise<void>(() => undefined);
        // The answer lands, then the read resolves.
        return Promise.resolve().then(() => { CORE.applyStateData(lands); });
    }), [registerRefreshMainState]);
    return null;
}

let frames: string[] = [];
let read: () => string = () => '';
const mount = async (page: React.ReactElement) => {
    render(
        <ConfigProvider>
            <Main />
            <React.Profiler id="page" onRender={() => { frames.push(read()); }}>{page}</React.Profiler>
        </ConfigProvider>,
    );
    await act(async () => { CORE.applyStateData(saved('Old name', 'Old motto')); });
};
const saved = (name: string, motto: string) => ({
    brandingConfig: { name, iconUrl: '/media/cross-swords.png' },
    themeConfig: { enabled: true, accent: ACCENT_PRESETS[1].hex, surface: 'dark' },
    publicPageConfig: { enabled: false, listed: false, purpose: 'client_services', referral: false, tags: [], founded: null, motto, blurb: '', heroImageUrl: '', profileImageUrl: '', modules: {}, links: [], featuredTestimonialIds: [] },
});
/** What the viewer can see drawn, from the press on. */
const from = (start: number) => frames.slice(start);

beforeEach(() => {
    h.rpc = [];
    h.mains = 0;
    h.refuse = null;
    h.mainLands = null;
    h.setters.clear();
    frames = [];
    clearKeptDrafts();
});
afterEach(cleanup);

const nameField = () => screen.getByLabelText(/^Org name/) as HTMLInputElement;

describe('a save settles on the new value', () => {
    it('Identity: the new name stays drawn from the press on while main is out; the address is not written before it lands', async () => {
        read = () => nameField().value;
        await mount(<IdentityPage page="public.name" item={null} />);
        fireEvent.change(nameField(), { target: { value: 'New name' } });
        const start = frames.length;
        fireEvent.click(screen.getByTestId('identity-save'));
        await waitFor(() => expect(h.rpc).toEqual(['admin:update_branding_identity']));
        await waitFor(() => expect(h.mains).toBe(1));
        expect(from(start).length).toBeGreaterThan(0);
        for (const f of from(start)) expect(f).toBe('New name');
        expect(screen.getByTestId('identity-unsaved')).toHaveTextContent('1 unsaved');
    });

    it('Identity: main lands the cleaned name, the draft settles on it, then the address is written', async () => {
        h.mainLands = saved('New name', 'Old motto');
        read = () => nameField().value;
        await mount(<IdentityPage page="public.name" item={null} />);
        fireEvent.change(nameField(), { target: { value: 'New name' } });
        const start = frames.length;
        fireEvent.click(screen.getByTestId('identity-save'));
        await waitFor(() => expect(h.rpc).toEqual(['admin:update_branding_identity', 'admin:update_system_config']));
        await waitFor(() => expect(screen.getByTestId('identity-unsaved')).toHaveTextContent('Saved.'));
        for (const f of from(start)) expect(f).toBe('New name');
    });

    it('Identity\'s colour: the picked accent stays drawn after its save', async () => {
        const picked = ACCENT_PRESETS[2];
        const on = () => within(screen.getByRole('radiogroup', { name: 'Accent' })).getAllByRole('radio').findIndex((r) => r.getAttribute('aria-checked') === 'true');
        read = () => String(on());
        await mount(<IdentityPage page="public.name" item={null} />);
        const radios = within(screen.getByRole('radiogroup', { name: 'Accent' })).getAllByRole('radio');
        const old = on();
        const at = radios.findIndex((r) => r.getAttribute('aria-label')?.includes(picked.name) || r.textContent?.includes(picked.name));
        expect(at).toBeGreaterThanOrEqual(0);
        fireEvent.click(radios[at]);
        expect(on()).toBe(at);
        expect(at).not.toBe(old);
        const start = frames.length;
        fireEvent.click(screen.getByTestId('identity-save'));
        await waitFor(() => expect(h.rpc).toEqual(['admin:update_theme_config']));
        await waitFor(() => expect(h.mains).toBe(1));
        for (const f of from(start)) expect(f).toBe(String(at));
    });

    it('the identity step: the name and the motto stay drawn through both writes, and it continues', async () => {
        h.mainLands = saved('New name', 'New motto');
        const motto = () => screen.getByLabelText(/^Motto/) as HTMLInputElement;
        read = () => `${nameField().value} / ${motto().value}`;
        const onContinue = vi.fn();
        await mount(<IdentityStep onBack={vi.fn()} onContinue={onContinue} stepIndex={2} stepCount={6} />);
        fireEvent.change(nameField(), { target: { value: 'New name' } });
        fireEvent.change(motto(), { target: { value: 'New motto' } });
        const start = frames.length;
        fireEvent.click(screen.getByRole('button', { name: /Save and continue/i }));
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.rpc).toEqual(['admin:update_branding_identity', 'admin:update_theme_config']);
        expect(h.mains).toBeGreaterThanOrEqual(1);
        for (const f of from(start)) expect(f).toBe('New name / New motto');
    });

    it('a refused name save says why and keeps the typed name as the unsaved draft', async () => {
        h.refuse = 'admin:update_branding_identity';
        read = () => nameField().value;
        await mount(<IdentityPage page="public.name" item={null} />);
        fireEvent.change(nameField(), { target: { value: 'New name' } });
        fireEvent.click(screen.getByTestId('identity-save'));
        expect(await screen.findByText(/Not yours to change/)).toBeInTheDocument();
        expect(nameField().value).toBe('New name');
        expect(h.rpc).toEqual(['admin:update_branding_identity']);
    });
});
