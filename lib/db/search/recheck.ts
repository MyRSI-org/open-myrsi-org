// =============================================================================
// The recents' re-check. Still one action: `search:global` takes `recheck`, and each kind asked is gated exactly as its
// search is (gates.ts: the Client, the permission, the switch), then read by id through the kind's own row gate (its
// adapter's `recheck`), in its slots and inside its deadline.
// =============================================================================
// What the viewer may no longer open is ABSENT: a kind they may not read, a module switched off, a record behind their
// clearance or a caveat, another org's, a departed member, a deleted page, an id that never existed. Each answers the same
// bytes, so the answer says nothing about which. Only a kind whose check could not run is named (`failed`), so the device
// keeps those ids instead of dropping them as gone. The answer is built field by field; nothing is written, signalled or
// logged but a failed kind's reason and code.

import { SEARCH_KINDS, type SearchedKind, type SearchKind, type SearchRecheckAnswer, type SearchRecheckItem, type SearchRecord } from '../../search/kinds.js';
import { isNotificationLink } from '../../notificationSpine.js';
import { gateParts, makeGate, type SearchGateMaps } from './gates.js';
import { runBounded, SEARCH_DEADLINE_MS } from './limits.js';
import { pgCodeOf } from './text.js';
import { partsOf, SEARCH_ADAPTERS, type SearchKindAdapter, type SearchPart } from './registry.js';
import { log as baseLog } from '../../log.js';
import type { User } from '../../../types.js';

const log = baseLog.child({ module: 'db.search' });

export interface RunRecheckInput {
    organizationId: string;
    viewer: User;
    /** Parsed by lib/search/kinds.ts parseRecheck: one to eight, distinct, each id of its kind's shape. */
    items: readonly SearchRecheckItem[];
    maps: SearchGateMaps;
    /** Tests only: a shorter deadline, a fixed clock, another registry. */
    deadlineMs?: number;
    nowMs?: number;
    adapters?: Readonly<Record<SearchKind, SearchKindAdapter | null>>;
}

/** A record rebuilt field by field: an adapter's extra key never reaches the wire. */
function wireRecord(kind: SearchedKind, r: SearchRecord): SearchRecord {
    const out: SearchRecord = { kind, id: String(r.id), title: String(r.title ?? ''), sub: String(r.sub ?? ''), link: String(r.link) };
    if (typeof r.status === 'string' && r.status !== '') out.status = r.status;
    if (typeof r.mono === 'string' && r.mono !== '') out.mono = r.mono;
    if (typeof r.classified === 'boolean') out.classified = r.classified;
    return out;
}

type KindOutcome = { kind: SearchedKind; failed: true } | { kind: SearchedKind; failed: false; records: SearchRecord[] };

/** Re-check these records for this viewer. Never throws for a kind: each answers alone. */
export async function runRecheck(input: RunRecheckInput): Promise<SearchRecheckAnswer> {
    const { organizationId, viewer, items } = input;
    if (!organizationId) throw new Error('runRecheck: organizationId is required');
    const adapters = input.adapters ?? SEARCH_ADAPTERS;
    const deadlineMs = input.deadlineMs ?? SEARCH_DEADLINE_MS;
    const nowMs = input.nowMs ?? Date.now();
    const gate = makeGate(organizationId, viewer, input.maps);
    const kinds = SEARCH_KINDS.filter((k) => items.some((i) => i.kind === k)) as SearchedKind[];

    const outcomes = await Promise.all(kinds.map(async (kind): Promise<KindOutcome> => {
        const adapter = adapters[kind];
        const ids = items.filter((i) => i.kind === kind).map((i) => i.id);
        // A kind with no adapter is never searched, so nothing of it is openable through search: absent, as a refused gate is.
        if (!adapter) return { kind, failed: false, records: [] };
        // Each part on its own mirror (a one-mirror kind is one part): a part not held or switched off opens nothing; a part
        // whose switch or check could not run fails the kind, so the device keeps its ids rather than dropping them as gone.
        const held = await gateParts(gate, partsOf(adapter));
        if (held === null) return { kind, failed: false, records: [] };
        if (held.failed.length > 0) return { kind, failed: true };
        const two = 'parts' in adapter;
        const reads = await Promise.all(held.open.map(async (part: SearchPart) => {
            const outcome = await runBounded(organizationId, part.recheck.statements, deadlineMs, () => part.recheck.read({ organizationId, viewer, ids, nowMs }));
            if (outcome.ok) return outcome.value;
            log.warn('search: a kind did not answer its re-check', { organizationId, kind, ...(two ? { part: part.key } : {}), reason: outcome.reason, code: pgCodeOf(outcome.error) });
            return null;
        }));
        if (reads.some((r) => r === null)) return { kind, failed: true };
        // Once each, with a link that is a record address; only what was asked reaches the answer (below).
        const found = new Map<string, SearchRecord>();
        for (const r of reads.flatMap((x) => x ?? [])) {
            if (!r || found.has(String(r.id)) || !isNotificationLink(String(r.link))) continue;
            found.set(String(r.id), wireRecord(kind, r));
        }
        return { kind, failed: false, records: [...found.values()] };
    }));

    const byKey = new Map<string, SearchRecord>();
    for (const o of outcomes) if (!o.failed) for (const r of o.records) byKey.set(`${o.kind}:${r.id}`, r);
    return {
        records: items.map((i) => byKey.get(`${i.kind}:${i.id}`)).filter((r): r is SearchRecord => r !== undefined),
        failed: outcomes.filter((o) => o.failed).map((o) => o.kind),
    };
}
