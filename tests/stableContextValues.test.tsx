import React, { Profiler, useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, act, fireEvent } from '@testing-library/react';
import type { User } from '../types';

// A context value changes only when its contents do, and a component that only moves keeps its render when the route
// changes. Each case fails if its memo, the ref the movers read or the actions context is undone.

const h = vi.hoisted(() => ({
    session: { currentUser: null, sessionStartTime: { current: '' }, logout: () => undefined },
    noteMaintenance: () => undefined,
}));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => h.session }));
vi.mock('../contexts/ConfigContext', () => ({
    usePlatformNoticesFeed: () => null,
    useMaintenanceStampNote: () => h.noteMaintenance,
}));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({ data: {} })) } }));
vi.mock('../hooks/useJumpTo', () => {
    const gate = { hasPermission: () => true, isClient: false, features: { intel: { enabled: true } }, governmentsEnabled: false };
    return { useViewGateContext: () => gate };
});

import { NavigationProvider, useNavigation, type NavigationActions } from '../contexts/NavigationContext';
import { useNavActions } from '../contexts/useNavActions';
import { useShellFlags } from '../contexts/useShellFlags';
import { ModalRegistryProvider, useModalRegistry } from '../contexts/ModalRegistryContext';
import { useModalActions } from '../contexts/useModalActions';
import { ActivityProvider, useActivity } from '../contexts/ActivityContext';
import { PushNotificationProvider, usePushNotification } from '../contexts/PushNotificationContext';
import { HIDPTTProvider, useHIDPTT } from '../contexts/HIDPTTContext';
import MemberChip from '../components/shared/ui/surface/MemberChip';
import { ChipLinksProvider } from '../components/layout/ChipLinksProvider';
import SubjectChip from '../components/shared/ui/surface/SubjectChip';
import { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } from '../components/shared/ui/surface/memberChipRoster';

describe('the navigation split', () => {
    function mount() {
        const seen = { movers: 0, place: 0, view: '', reopen: 0, actions: [] as NavigationActions[] };
        const Movers = React.memo(function Movers() {
            seen.actions.push(useNavActions());
            seen.movers += 1;
            return null;
        });
        const Place = React.memo(function Place() {
            const { activeView, wikiReopenSeq } = useNavigation();
            seen.place += 1;
            seen.view = activeView;
            seen.reopen = wikiReopenSeq;
            return null;
        });
        render(<NavigationProvider><Movers /><Place /></NavigationProvider>);
        return seen;
    }

    it('a route change re-renders a reader of the place and never a reader of the movers alone', () => {
        const seen = mount();
        expect(seen.movers).toBe(1);
        const placeBefore = seen.place;
        act(() => seen.actions[0].setActiveView('roster'));
        act(() => seen.actions[0].openIntel('index', { has: 'advisory' }));
        act(() => seen.actions[0].openFleet('hulls'));
        expect(seen.view).toBe('fleet');
        expect(seen.place).toBeGreaterThan(placeBefore);
        expect(seen.movers).toBe(1);
        expect(seen.actions).toHaveLength(1);
    });

    it('the movers read the place the last commit left (the same Wiki section asked again only counts a reopen)', () => {
        const seen = mount();
        act(() => seen.actions[0].openWiki('home'));
        expect(seen.view).toBe('wiki');
        expect(seen.reopen).toBe(0);
        act(() => seen.actions[0].openWiki('home'));
        expect(seen.reopen).toBe(1);
        // A plain move away and back: the mover sees it left the Wiki, so walking back in is a move, not a reopen.
        act(() => seen.actions[0].setActiveView('dashboard'));
        act(() => seen.actions[0].openWiki('home'));
        expect(seen.view).toBe('wiki');
        expect(seen.reopen).toBe(1);
    });

    it('the real MemberChip and SubjectChip, under the shell\'s chip links, read the movers alone: a route change commits neither, and the chip still moves', () => {
        const ann = { id: 1, name: 'Ann Vale', avatarUrl: '', rsiHandle: 'annv', rank: null, unit: null, createdAt: '2021-07-14T00:00:00Z' } as unknown as User;
        const roster = { ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map([[1, ann]]), shiftFor: () => null, shiftsVisible: false };
        let commits = 0;
        let actions: NavigationActions | null = null;
        let view = '';
        function Grab() { actions = useNavActions(); return null; }
        function Place() { view = useNavigation().activeView; return null; }
        // The shell answers the chips' gate once (ChipLinksProvider, which reads the movers alone too).
        const chips = (
            <ChipLinksProvider>
                <MemberChipRosterContext value={roster}>
                    <Profiler id="chips" onRender={() => { commits += 1; }}>
                        <MemberChip userId={1} density="inline" now={Date.parse('2026-11-29T00:00:00Z')} peek={false} />
                        <SubjectChip density="inline" peek={false} subject={{ id: '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f', handle: 'Drayton', kind: 'person', standing: 'hostile', confidence: 'confirmed' }} />
                    </Profiler>
                </MemberChipRosterContext>
            </ChipLinksProvider>
        );
        const { container } = render(<NavigationProvider><Grab /><Place />{chips}</NavigationProvider>);
        const before = commits;
        act(() => actions!.setActiveView('roster'));
        act(() => actions!.openIntel('index', { has: 'advisory' }));
        act(() => actions!.openFleet('hulls'));
        expect(view).toBe('fleet');
        expect(commits - before).toBe(0);
        // The movers they read are the live ones: the member chip still opens the record.
        const link = container.querySelector('a[href*="member-record"]');
        expect(link).not.toBeNull();
        act(() => { fireEvent.click(link!); });
        expect(view).toBe('member-record');
        // And the subject chip opens its file through the same movers.
        const file = container.querySelector('a[href*="intel"]');
        expect(file).not.toBeNull();
        act(() => { fireEvent.click(file!); });
        expect(view).toBe('intel');
    });

    it('useNavigation still carries both the place and the movers', () => {
        let nav: ReturnType<typeof useNavigation> | null = null;
        function Reader() { nav = useNavigation(); return null; }
        render(<NavigationProvider><Reader /></NavigationProvider>);
        expect(nav!.activeView).toBe('dashboard');
        expect(typeof nav!.setActiveView).toBe('function');
        expect(typeof nav!.viewMemberProfile).toBe('function');
    });
});

/** Re-renders a provider for a reason of its own and counts how often a reader under it renders. */
function readerRendersAcrossProviderRender(Provider: React.FC<{ children: React.ReactNode }>, useValue: () => unknown): number {
    let renders = 0;
    const Reader = React.memo(function Reader() { useValue(); renders += 1; return null; });
    const reader = <Reader />;
    let bump = () => undefined as void;
    function Host() {
        const [n, setN] = useState(0);
        bump = () => setN((v) => v + 1);
        return <Provider><span data-n={n} />{reader}</Provider>;
    }
    render(<Host />);
    act(() => bump());
    act(() => bump());
    return renders;
}

describe('stable provider values', () => {
    it('ActivityContext: a provider render with the same idle minute re-renders no reader', () => {
        expect(readerRendersAcrossProviderRender(ActivityProvider, useActivity)).toBe(1);
    });
    it('PushNotificationContext: a provider render with the same subscription flag re-renders no reader', () => {
        expect(readerRendersAcrossProviderRender(PushNotificationProvider, usePushNotification)).toBe(1);
    });
    it('HIDPTTContext: a provider render with the same pairing re-renders no reader', () => {
        expect(readerRendersAcrossProviderRender(HIDPTTProvider, useHIDPTT)).toBe(1);
    });
    it('NavigationContext: a provider render with the same place re-renders no reader of either value', () => {
        expect(readerRendersAcrossProviderRender(NavigationProvider, useNavigation)).toBe(1);
        expect(readerRendersAcrossProviderRender(NavigationProvider, useNavActions)).toBe(1);
        expect(readerRendersAcrossProviderRender(NavigationProvider, useShellFlags)).toBe(1);
    });
    it('ModalRegistryContext: a provider render with the same dialogs re-renders no reader of the state or the movers', () => {
        // The registry opens a dialog on a record through the navigation's movers, so it sits under the navigation.
        const Registry = ({ children }: { children: React.ReactNode }) => <NavigationProvider><ModalRegistryProvider>{children}</ModalRegistryProvider></NavigationProvider>;
        expect(readerRendersAcrossProviderRender(Registry, useModalRegistry)).toBe(1);
        expect(readerRendersAcrossProviderRender(Registry, useModalActions)).toBe(1);
    });
});

// The shell's volatile flags and the dialogs' open flags are values of their own. Each case fails if a flag is put back on
// the place (useNavigation) or the registry's movers are handed out with its state.
describe('the shell flags and the dialogs apart from the place', () => {
    it('a flag re-renders a reader of the flags and never a reader of the place or the movers', () => {
        const seen = { place: 0, flags: 0, movers: 0, radio: false, actions: null as NavigationActions | null };
        const Place = React.memo(function Place() { useNavigation(); seen.place += 1; return null; });
        const Flags = React.memo(function Flags() { seen.radio = useShellFlags().isRadioOpen; seen.flags += 1; return null; });
        const Movers = React.memo(function Movers() { seen.actions = useNavActions(); seen.movers += 1; return null; });
        render(<NavigationProvider><Place /><Flags /><Movers /></NavigationProvider>);
        act(() => seen.actions!.setIsRadioOpen(true));
        act(() => seen.actions!.setIsMobileSidebarOpen(true));
        act(() => seen.actions!.setIsTogglingDuty(true));
        expect(seen.radio).toBe(true);
        expect(seen.flags).toBe(4);
        expect(seen.place).toBe(1);
        expect(seen.movers).toBe(1);
    });

    it('a dialog opening re-renders a reader of the dialogs and never a reader of the registry\'s movers', () => {
        const seen = { state: 0, movers: 0, open: false, actions: null as ReturnType<typeof useModalActions> | null };
        const State = React.memo(function State() { seen.open = useModalRegistry().isCreateModalOpen; seen.state += 1; return null; });
        const Movers = React.memo(function Movers() { seen.actions = useModalActions(); seen.movers += 1; return null; });
        render(<NavigationProvider><ModalRegistryProvider><State /><Movers /></ModalRegistryProvider></NavigationProvider>);
        act(() => seen.actions!.setIsCreateModalOpen(true));
        act(() => seen.actions!.setIsCreateModalOpen(false));
        expect(seen.open).toBe(false);
        expect(seen.state).toBe(3);
        expect(seen.movers).toBe(1);
    });
});
