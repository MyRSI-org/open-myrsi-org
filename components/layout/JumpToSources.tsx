import React, { useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useOperations } from '../../contexts/OperationsContext';
import { useRequests } from '../../contexts/RequestsContext';
import { useDataField } from '../../contexts/useDataField';
import { useMemberChipRoster, type MemberChipRoster } from '../shared/ui/surface/memberChipRoster';
import { useOpenNotificationLink } from '../../hooks/useOpenNotificationLink';
import { recentsScopeOf } from '../../hooks/useSearchRecents';
import { isOperationStub } from '../../lib/operations/projection';
import { pagesById, wikiPageRecord } from '../views/wiki/wikiJumpModel';
import type { QuickFindCandidate } from '../../lib/search/quickFind';
import type { HydratedOperation, HydratedServiceRequest, WikiPage } from '../../types';
import { JumpToSourcesValueProvider, type JumpToSourcesValue } from './jumpToSourcesContext';

// =============================================================================
// What Jump to may offer beside its destinations: the records the browser ALREADY holds, nothing fetched for it. People from the chip roster, and the operations and requests the member's own slices hold,
// each as the server projected it for them (a PIN stub is never offered), and the Wiki tree once it has been read. Each opens at the address its search hit carries, through the one link path, and Jump to
// adds it to the member's recents. Mounted once around Jump to, where every provider it reads is above it; outside it Jump to offers destinations alone. The candidates are built when the open palette
// first reads them, never as a list lands.
// =============================================================================

const joined = (parts: ReadonlyArray<string | null | undefined>): string => parts.filter((s): s is string => typeof s === 'string' && s !== '').join(' · ');

interface Held {
    people: MemberChipRoster['byId'];
    operations: readonly HydratedOperation[];
    requests: readonly HydratedServiceRequest[];
    wikiPages: readonly WikiPage[];
}

function candidatesOf({ people, operations, requests, wikiPages }: Held): QuickFindCandidate[] {
    const out: QuickFindCandidate[] = [];
    for (const u of people.values()) {
        const names = [u.name, u.rsiHandle].filter((s): s is string => typeof s === 'string' && s !== '');
        out.push({
            record: { kind: 'member', id: String(u.id), title: u.name, sub: joined([u.rank?.name, u.unit?.name]), link: `?view=member-record&member=${u.id}`, ...(u.rsiHandle ? { mono: u.rsiHandle } : {}) },
            exact: names, names, at: u.createdAt ?? null,
        });
    }
    for (const op of operations) {
        if (isOperationStub(op) || typeof op.name !== 'string' || op.name === '') continue;
        out.push({
            record: { kind: 'operation', id: op.id, title: op.name, sub: joined([op.type, op.status, op.locationText]), link: `?view=operation-detail&operation=${op.id}`, ...(op.status ? { status: op.status } : {}) },
            exact: [], names: [op.name], at: op.scheduledStart ?? op.createdAt ?? null,
        });
    }
    for (const r of requests) {
        out.push({
            record: { kind: 'request', id: r.id, title: r.serviceType || r.id, sub: joined([r.location, r.client?.rsiHandle || r.unregisteredClientRsiHandle]), link: `?view=request-detail&request=${r.id}`, mono: r.id, ...(r.status ? { status: r.status } : {}) },
            exact: [r.id], names: [r.id, r.serviceType ?? ''], at: r.createdAt ?? null,
        });
    }
    const byId = pagesById(wikiPages);
    for (const page of wikiPages) {
        if (typeof page.title !== 'string' || page.title === '') continue;
        out.push({ record: wikiPageRecord(page, byId), exact: [], names: [page.title], at: page.updatedAt ?? null });
    }
    return out;
}

/** What Jump to reads: the candidates of these lists are built by their first read, and kept until a list moves. */
function sourcesOf(held: Held, openLink: JumpToSourcesValue['openLink'], scope: JumpToSourcesValue['scope']): JumpToSourcesValue {
    let built: readonly QuickFindCandidate[] | null = null;
    return {
        get candidates() {
            built ??= candidatesOf(held);
            return built;
        },
        wikiPages: held.wikiPages,
        openLink,
        scope,
    };
}

export default function JumpToSources({ children }: { children: React.ReactNode }) {
    const { currentUser } = useAuth();
    const { byId: people } = useMemberChipRoster();
    const { operations } = useOperations();
    const { hydratedServiceRequests: requests } = useRequests();
    const wikiPages = useDataField('wikiPages');
    const openLink = useOpenNotificationLink();

    const value = useMemo(
        () => sourcesOf({ people, operations, requests, wikiPages }, openLink, recentsScopeOf(currentUser)),
        [people, operations, requests, wikiPages, openLink, currentUser],
    );
    return <JumpToSourcesValueProvider value={value}>{children}</JumpToSourcesValueProvider>;
}
