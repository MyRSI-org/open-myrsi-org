import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { HydratedOperation, WikiPage } from '../types';

// =============================================================================
// Jump to's candidates are built when the open palette first reads them, never as a list lands with it shut, and the tree is
// indexed once a build. The real JumpToSources over fake lists; wikiJumpModel is real, its two steps counted.
// =============================================================================

const h = vi.hoisted(() => ({
    operations: [] as unknown[], wikiPages: [] as unknown[], records: 0, maps: 0,
    roster: { byId: new Map([[7, { id: 7, name: 'Mara Quill', rsiHandle: 'MaraQ', createdAt: '2026-01-01T00:00:00Z' }]]) },
    requests: [] as unknown[], user: { id: 5 }, open: () => undefined,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.operations }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ hydratedServiceRequests: h.requests }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ wikiPages: h.wikiPages }) }));
vi.mock('../components/shared/ui/surface/memberChipRoster', () => ({ useMemberChipRoster: () => h.roster }));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.open }));
vi.mock('../components/views/wiki/wikiJumpModel', async (orig) => {
    const real = await orig<typeof import('../components/views/wiki/wikiJumpModel')>();
    return {
        ...real,
        wikiPageRecord: (...a: Parameters<typeof real.wikiPageRecord>) => { h.records += 1; return real.wikiPageRecord(...a); },
        pagesById: (...a: Parameters<typeof real.pagesById>) => { h.maps += 1; return real.pagesById(...a); },
    };
});

import JumpToSources from '../components/layout/JumpToSources';
import { useJumpToSources } from '../components/layout/jumpToSourcesContext';

const page = (n: number): WikiPage => ({
    id: `p${n}`, parentPageId: n > 0 ? `p${n - 1}` : null, title: `Page ${n}`, classificationLevel: 0, sortOrder: n, limitingMarkers: [], updatedAt: '2026-10-10T00:00:00Z',
});
const op = (id: string): HydratedOperation => ({ id, name: `Operation ${id}`, type: 'PvE', status: 'Scheduled', createdAt: '2026-10-10T00:00:00Z' }) as unknown as HydratedOperation;

function Palette() {
    const sources = useJumpToSources();
    return <p data-testid="rows">{(sources?.candidates ?? []).map((c) => c.record.title).join(',')}</p>;
}
function Shell() {
    const [open, setOpen] = useState(false);
    return <><button type="button" onClick={() => setOpen((o) => !o)}>toggle</button>{open && <Palette />}</>;
}
const mount = () => render(<JumpToSources><Shell /></JumpToSources>);
const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'toggle' }));

beforeEach(() => {
    h.operations = [op('a')];
    h.requests = [{ id: 'SR-1', serviceType: 'Rescue', status: 'Submitted', location: 'Daymar' }];
    h.wikiPages = Array.from({ length: 40 }, (_, i) => page(i));
    h.records = 0;
    h.maps = 0;
});
afterEach(cleanup);

describe('Jump to builds what it offers when it is asked', () => {
    it('an operations landing with the palette shut builds nothing', () => {
        const { rerender } = mount();
        h.operations = [op('a'), op('b')];
        rerender(<JumpToSources><Shell /></JumpToSources>);
        h.wikiPages = [...h.wikiPages, page(40)];
        rerender(<JumpToSources><Shell /></JumpToSources>);
        expect([h.records, h.maps]).toEqual([0, 0]);
    });

    it('opened, it offers what is held now, built once with the tree indexed once; a landing while open is seen', () => {
        const { rerender } = mount();
        h.operations = [op('a'), op('b')];
        rerender(<JumpToSources><Shell /></JumpToSources>);
        toggle();
        const titles = () => screen.getByTestId('rows').textContent ?? '';
        expect(titles().startsWith('Mara Quill,Operation a,Operation b,Rescue,Page 0')).toBe(true);
        expect([h.records, h.maps]).toEqual([40, 1]);
        // The palette drawing itself again reads the same build.
        toggle();
        toggle();
        expect([h.records, h.maps]).toEqual([40, 1]);
        h.operations = [op('c')];
        rerender(<JumpToSources><Shell /></JumpToSources>);
        expect(titles()).toContain('Operation c');
        expect([h.records, h.maps]).toEqual([80, 2]);
    });

    it('a page keeps where it sits: the ancestors from the one index', () => {
        let rows: ReadonlyArray<{ record: { title: string; sub?: string } }> = [];
        const Read = () => { const sources = useJumpToSources(); React.useEffect(() => { rows = sources?.candidates ?? []; }, [sources]); return null; };
        render(<JumpToSources><Read /></JumpToSources>);
        expect(rows.find((c) => c.record.title === 'Page 3')?.record.sub).toBe('Page 0 › Page 1 › Page 2');
    });
});
