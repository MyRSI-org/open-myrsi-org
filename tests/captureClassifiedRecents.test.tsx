import React from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

// =============================================================================
// A recent record carries no marking, so its title reaches the picture unmarked; the recents' re-check holds it for the
// classified net, which judges it against the stores when the sheet opens: a classified operation, and a wiki page the tree
// has not read this session (fail closed), are out; an open operation stays. Through the REAL Jump to, the real recents hook
// and the real takeSnapshot + prepareFrame + frameSvg.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn(), perms: ['operations:view', 'wiki:view'] as string[] }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { role: 'Member' }, hasPermission: (p: string) => permissionSatisfied(h.perms, p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: (...a: unknown[]) => h.rpc(...a) } }));

import { NavigationProvider } from '../contexts/NavigationContext';
import { SearchProvider } from '../contexts/SearchContext';
import JumpTo from '../components/layout/JumpTo';
import { preloadJumpToCode } from '../components/layout/jumpToCode';
import { JumpToSourcesValueProvider } from '../components/layout/jumpToSourcesContext';
import { addSearchRecent, type RecentsScope } from '../hooks/useSearchRecents';
import { takeSnapshot, prepareFrame } from '../lib/capture/frameClone';
import { buildNameNet, netCatches } from '../lib/capture/frameNets';
import { frameSvg } from '../lib/capture/drawFrame';
import { forgetHeldClassified, heldCandidates, heldClassified } from '../lib/capture/heldClassified';
import { classifiedTitlesOf } from '../components/help/report/classifiedTitles';
import type { HydratedOperation } from '../types';
// The palette is code of its own: here, as a first ⌘K leaves it.
await preloadJumpToCode();

const SCOPE: RecentsScope = { organizationId: 'org-1', memberId: 10 };
const KESTREL = 'KESTREL strike on Yela outpost';
const FUEL_RUN = 'Fuel run to Daymar';
const INGRESS = 'Operation KESTREL ingress plan';
const P_INGRESS = '5a000000-0000-4000-8000-000000000001';
const OP1 = 'a0000000-0000-4000-8000-000000000001';
const OP3 = 'a0000000-0000-4000-8000-000000000003';
const OPS = [
    { id: OP1, name: KESTREL, clearanceLevel: 3, limitingMarkers: [] },
    { id: OP3, name: FUEL_RUN, clearanceLevel: 0, limitingMarkers: [] },
] as unknown as HydratedOperation[];

const realToDataUrl = HTMLCanvasElement.prototype.toDataURL;
beforeAll(() => { HTMLCanvasElement.prototype.toDataURL = () => 'data:,'; });
afterAll(() => { HTMLCanvasElement.prototype.toDataURL = realToDataUrl; });
beforeEach(() => {
    localStorage.clear();
    forgetHeldClassified();
    h.rpc.mockReset();
});

const words = (n: Node) => (n.textContent ?? '').replace(/\s+/g, ' ');

describe('Search\'s recents in Jump to', () => {
    it('a classified operation and an unread wiki page are in the net; Jump to as a whole is shapes, a layer over the page', async () => {
        addSearchRecent(SCOPE, { kind: 'operation', id: OP3 });
        addSearchRecent(SCOPE, { kind: 'wiki', id: P_INGRESS });
        addSearchRecent(SCOPE, { kind: 'operation', id: OP1 });
        h.rpc.mockResolvedValue({ data: { records: [
            { kind: 'operation', id: OP1, title: KESTREL, sub: 'Combat · Active', link: `?view=operation-detail&operation=${OP1}` },
            { kind: 'wiki', id: P_INGRESS, title: INGRESS, sub: '', link: `?view=wiki&page=${P_INGRESS}` },
            { kind: 'operation', id: OP3, title: FUEL_RUN, sub: 'Logistics · Active', link: `?view=operation-detail&operation=${OP3}` },
        ], failed: [] } });
        render(
            <NavigationProvider>
                <SearchProvider>
                    <main data-capture-content=""><p>Page body</p></main>
                    <JumpToSourcesValueProvider value={{ candidates: [], openLink: vi.fn(), scope: SCOPE }}><JumpTo /></JumpToSourcesValueProvider>
                </SearchProvider>
            </NavigationProvider>,
        );
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        await waitFor(() => expect(screen.getByText('RECENT')).toBeInTheDocument());
        for (const s of [KESTREL, INGRESS, FUEL_RUN]) expect(document.body.textContent).toContain(s);

        // The sheet's net as it opens: the operations store holds both operations, the wiki tree is not read this session.
        const net = buildNameNet([], new Set(), classifiedTitlesOf({ operations: OPS, wikiPages: [], held: heldClassified(), candidates: heldCandidates() }));
        const snap = takeSnapshot({ view: 'dashboard', names: net });
        const copy = words(prepareFrame(snap, { reveal: false, brush: [] }));
        const svg = words(await frameSvg({ snapshot: snap, reveal: false, brush: [] }, { font: false }));
        for (const s of [KESTREL, INGRESS]) { expect(copy).not.toContain(s); expect(svg).not.toContain(s); expect(netCatches(s, net), s).toBe(true); }
        expect(netCatches(FUEL_RUN, net)).toBe(false);
        // Verify5: Jump to's rows reach the reporter through relations of their own (a request they respond to), and the picture
        // is judged by the page beneath: the palette is shapes on every view (classifiedViews.ts layerRootsOf), the open one too.
        expect(copy).not.toContain(FUEL_RUN);
        expect(copy).toContain('Page body');
    });
});
