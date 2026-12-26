import { useMemo, useState } from 'react';
import type { User } from '../../../../../types';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useRequests } from '../../../../../contexts/RequestsContext';
import { REQUEST_BOARD_PERMS } from '../../../../../lib/db/requestScope';
import type { BandTone } from '../../../../../lib/reputation';
import { grouped } from '../shell/consoleNav';
import {
    clientRequestStats, requestScopeOf, splitPeople, type ClientRequestStats, type RequestScope,
} from './peopleModel';

/**
 * What the client register and a client's record read, from the data this viewer already holds — and only as far as
 * it is known: the requests are the viewer's own window (`scope`). A client's intel word is the server's.
 */
export type ClientFilterKey = 'all' | 'poor' | 'affiliates' | 'never';

/** The register's order: lowest standing first (the default), or the newest accounts first. */
export type ClientOrder = 'standing' | 'newest';

export interface ClientsState {
    search: string;
    setSearch: (s: string) => void;
    filter: ClientFilterKey;
    setFilter: (f: ClientFilterKey) => void;
    order: ClientOrder;
    setOrder: (o: ClientOrder) => void;
}

export function useClientsState(): ClientsState {
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<ClientFilterKey>('all');
    const [order, setOrder] = useState<ClientOrder>('standing');
    return { search, setSearch, filter, setFilter, order, setOrder };
}

/** The band's hue on a number and its word (colour is for status). */
export const BAND_TEXT: Readonly<Record<BandTone, string>> = Object.freeze({ risk: 'text-risk', info: 'text-info', ok: 'text-ok', neutral: 'text-dim' });

export interface ClientFacts {
    /** Null while the roster cannot be read as clients (no Client role id, or a failed read). */
    clients: User[] | null;
    stats: ReadonlyMap<number, ClientRequestStats>;
    scope: RequestScope;
    /** The cut window's size, for the "newest {n} requests" line. */
    windowSize: number | null;
}

export function useClientFacts(): ClientFacts {
    const { hasPermission } = useAuth();
    const { allUsers, clientRoleId } = useMembers();
    const { hydratedServiceRequests } = useData();
    const { requestsMeta } = useRequests();
    const readsBoard = REQUEST_BOARD_PERMS.some((p) => hasPermission(p));
    const clients = useMemo(() => splitPeople(allUsers, clientRoleId)?.clients ?? null, [allUsers, clientRoleId]);
    const scope = requestScopeOf(readsBoard, requestsMeta);
    const stats = useMemo(() => (scope === 'none' ? new Map<number, ClientRequestStats>() : clientRequestStats(hydratedServiceRequests ?? [])), [scope, hydratedServiceRequests]);
    return { clients, stats, scope, windowSize: requestsMeta?.returned ?? null };
}

/**
 * What the register's request figures rest on, said only when they rest on less than the whole board: "Requests
 * counted from the newest 300 you can see.". The total is the page footer's and "never filed" the No requests yet
 * choice's count, so a complete board, or none, needs no line.
 */
export function requestScopeNote(facts: Pick<ClientFacts, 'scope' | 'windowSize'>): string | null {
    if (facts.scope !== 'partial') return null;
    return facts.windowSize !== null
        ? `Requests counted from the newest ${grouped(facts.windowSize)} you can see.`
        : 'Requests counted from the newest you can see.';
}
