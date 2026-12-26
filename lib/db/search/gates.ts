// =============================================================================
// One gate order, the handler's own. Search has no permission of its own: each kind is gated as the read it mirrors
// is, from the SAME maps that read is gated by, never restated here.
// =============================================================================
//   1. the Client: every kind is absent for the system Client ROLE ID (the `search:` namespace refuses them first; held
//      again so a kind can never outlive that), a Client role that cannot be placed included (fail closed);
//   2. the permission, through permissionSatisfied on the resolved set: absent;
//   3. the module switch, read once a call: `off` only for a kind the viewer would otherwise read; a switch that could not
//      be read is `failed` (fail closed, never a guess);
//   4. the reader, with the module's own row gate on its read path (the adapter);
//   5. the deadline and the slots (run.ts, limits.ts).
// `searchGateParity` holds every kind's facts equal to the maps.

import { permissionSatisfied } from '../../permissionImplications.js';
import { isClientCaller, moduleSwitchOf } from '../common.js';

/** What a kind's gate is read from: a subset of `GET /api/query`, an action of `POST /api/services`, or one permission. */
export type SearchMirror =
    | { readonly subset: string }
    | { readonly action: string }
    | { readonly permission: string };

/**
 * The maps the two front doors gate by (api/query.ts and api/services.ts), handed in by the action: lib/db never imports an
 * api module, and the search action reads them where they live.
 */
export interface SearchGateMaps {
    readonly subsetPermission: Readonly<Record<string, string>>;
    readonly subsetFeature: Readonly<Record<string, string>>;
    readonly subsetDeniedToClients: readonly string[];
    readonly actionPermission: Readonly<Record<string, string>>;
    readonly optionalNamespaces: Readonly<Record<string, { feature: string; source: 'features' | 'government'; exempt?: readonly string[] }>>;
    readonly clientDeniedNamespaces: readonly string[];
    readonly clientDeniedActions: ReadonlySet<string>;
    readonly clientAllowedActions: ReadonlySet<string>;
}

/** A kind's gate facts, as its mirror's maps state them. */
export interface SearchGateFacts {
    clientDenied: boolean;
    /** The permission it needs, or null for none (any member of the org). `user:manage:self` is none. */
    permission: string | null;
    /** The module switch it sits behind (a lib/modules.ts key), or null. */
    feature: string | null;
}

/**
 * The facts for a mirror. A mirrored action with no permission entry FAILS CLOSED (a permission nobody holds), as the
 * dispatcher refuses an unmapped protected action.
 */
export function gateFactsOf(mirror: SearchMirror, maps: SearchGateMaps): SearchGateFacts {
    if ('subset' in mirror) {
        return {
            clientDenied: maps.subsetDeniedToClients.includes(mirror.subset),
            permission: maps.subsetPermission[mirror.subset] ?? null,
            feature: maps.subsetFeature[mirror.subset] ?? null,
        };
    }
    if ('action' in mirror) {
        const a = mirror.action;
        const mapped = Object.prototype.hasOwnProperty.call(maps.actionPermission, a) ? maps.actionPermission[a] : undefined;
        const ns = Object.entries(maps.optionalNamespaces).find(([prefix, g]) => a.startsWith(prefix) && !(g.exempt ?? []).includes(a));
        return {
            clientDenied: (maps.clientDeniedNamespaces.some((p) => a.startsWith(p)) && !maps.clientAllowedActions.has(a)) || maps.clientDeniedActions.has(a),
            permission: mapped === undefined ? UNMAPPED : mapped === 'user:manage:self' ? null : mapped,
            feature: ns ? (ns[1].source === 'government' ? 'government' : ns[1].feature) : null,
        };
    }
    return { clientDenied: false, permission: mirror.permission, feature: null };
}

/** The permission an unmapped mirrored action needs: none holds it, so the kind is absent for everyone. */
export const UNMAPPED = 'search:unmapped';

export interface SearchViewer {
    id: number;
    roleId?: number | null;
    permissions?: string[];
}

export type GateVerdict = 'absent' | 'off' | 'failed' | 'open';

/** One mirror of a kind's parts (registry.ts SearchPart): its gate, and whether it is an "else" read. */
export interface GatedPart { readonly key: string; readonly mirrors: SearchMirror; readonly otherwise?: true }

/** The parts a viewer holds, by verdict. */
export interface PartVerdicts<P extends GatedPart> { open: P[]; off: P[]; failed: P[] }

/**
 * A kind's parts through the gate, each on its own mirror, in order: a part the viewer does not hold is left out; an
 * "else" part (`otherwise`) only when no earlier part is held; a part held but switched off is left out with no word; a
 * switch that could not be read is that part's `failed`. Null (the kind is absent) when the viewer holds no part. A
 * one-mirror kind is one part, so every kind passes through here.
 */
export async function gateParts<P extends GatedPart>(gate: (mirror: SearchMirror) => Promise<GateVerdict>, parts: readonly P[]): Promise<PartVerdicts<P> | null> {
    const out: PartVerdicts<P> = { open: [], off: [], failed: [] };
    let held = false;
    for (const part of parts) {
        if (part.otherwise && held) continue;
        const verdict = await gate(part.mirrors);
        if (verdict === 'absent') continue;
        held = true;
        out[verdict].push(part);
    }
    return held ? out : null;
}

/** One call's gate: the Client answer and each switch read once, whatever the number of kinds asked. */
export function makeGate(organizationId: string, viewer: SearchViewer, maps: SearchGateMaps) {
    if (!organizationId) throw new Error('makeGate: organizationId is required');
    let client: Promise<boolean> | null = null;
    const switches = new Map<string, Promise<boolean | null>>();
    const isClient = () => (client ??= isClientCaller(organizationId, viewer).catch(() => true));
    const switchOf = (feature: string) => {
        let s = switches.get(feature);
        if (!s) {
            s = moduleSwitchOf(organizationId, feature).catch(() => null);
            switches.set(feature, s);
        }
        return s;
    };
    return async function gate(mirror: SearchMirror): Promise<GateVerdict> {
        const facts = gateFactsOf(mirror, maps);
        // Every kind refuses a Client (My requests holds their own), whatever its mirror says: a read a Client may make
        // elsewhere (their own requests) is still not theirs to search.
        if (await isClient()) return 'absent';
        if (facts.permission !== null && !permissionSatisfied(viewer.permissions ?? [], facts.permission)) return 'absent';
        if (facts.feature !== null) {
            const on = await switchOf(facts.feature);
            if (on === null) return 'failed';
            if (!on) return 'off';
        }
        return 'open';
    };
}
