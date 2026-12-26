// v16 Events EA: "From allies". A member of an org that holds joint operations with another org BOTH ways
// (`partnersWithTermBoth`: granted ∩ received) reads that org's upcoming events posted "Allies too": the org's name, the
// title, the start and the place. Nothing else crosses: no id, no names, no answers, no page, no way to answer. Less every org
// withheld from the reader (orgsWithheldFrom; a failed read withholds all), less any host suspended or with Operations or
// Alliances off. Alliances off in the reader's own org: no section (undefined). Any failed read: null, never a confident
// empty.
import { supabase, isModuleOn } from './common.js';
import { moduleOn } from '../modules.js';
import { log } from '../log.js';
import { partnersWithTermBoth } from './alliances/terms.js';
import { orgsWithheldFrom } from './alliances/reads/partners.js';
import { ALLIED_EVENTS_CAP, type AlliedEventRow } from '../events.js';
import { orgShownNamesOf } from './orgShownName.js';

/** The org ids that hold joint operations with this org in force both ways. Strict: a failed read throws. */
export async function jointOpsBothWays(organizationId: string): Promise<string[]> {
    if (!organizationId) throw new Error('jointOpsBothWays: organizationId is required');
    const { granted, received } = await partnersWithTermBoth(organizationId, 'joint_ops');
    const back = new Set(received.map((o) => o.toLowerCase()));
    return granted.map((o) => o.toLowerCase()).filter((o) => back.has(o) && o !== organizationId.toLowerCase());
}

/**
 * The allies an "Allies too" post by this member can reach: none while Alliances is off here; else the orgs holding joint
 * operations with ours both ways, less those withheld from the poster (the form's own offer, held on the server). Strict: a
 * failed read throws, so a post is never let through on "could not tell".
 */
export async function jointOpsAlliesFor(organizationId: string, viewer: { id: number; permissions?: readonly string[] | null }): Promise<string[]> {
    if (!organizationId) throw new Error('jointOpsAlliesFor: organizationId is required');
    if (!(await isModuleOn(organizationId, 'alliances'))) return [];
    const partners = await jointOpsBothWays(organizationId);
    if (partners.length === 0) return [];
    const withheld = await orgsWithheldFrom(organizationId, viewer as Parameters<typeof orgsWithheldFrom>[1], partners);
    return partners.filter((o) => !withheld.has(o));
}

/** "From allies" for this reader: undefined (Alliances off here: no section), null (unread), or the rows (exact keys). */
export async function readAlliedEvents(organizationId: string, viewer: { id: number; permissions?: readonly string[] | null }): Promise<AlliedEventRow[] | null | undefined> {
    if (!organizationId) throw new Error('readAlliedEvents: organizationId is required');
    try {
        if (!(await isModuleOn(organizationId, 'alliances'))) return undefined;
        const partners = await jointOpsBothWays(organizationId);
        if (partners.length === 0) return [];
        const withheld = await orgsWithheldFrom(organizationId, viewer as Parameters<typeof orgsWithheldFrom>[1], partners);
        const candidates = partners.filter((o) => !withheld.has(o));
        if (candidates.length === 0) return [];
        // Each host: not suspended, its Operations and Alliances on (one read of the candidates' own rows).
        const { data: orgs, error: orgError } = await supabase.from('organizations').select('id, features, suspended_at')
            .in('id', candidates).limit(candidates.length);
        if (orgError) return null;
        const hostIds: string[] = [];
        for (const o of (orgs ?? []) as Array<{ id: string; features: unknown; suspended_at: string | null }>) {
            const features = (o.features && typeof o.features === 'object' ? o.features : {}) as Record<string, { enabled?: boolean } | undefined>;
            if (o.suspended_at !== null || !moduleOn(features, 'operations') || !moduleOn(features, 'alliances')) continue;
            hostIds.push(o.id);
        }
        // Each host by the name other orgs are shown it by: its Branding (the copy), else its account name.
        const shown = await orgShownNamesOf(hostIds);
        const names = new Map<string, string>();
        for (const id of hostIds) names.set(String(id).toLowerCase(), shown.get(id) ?? '');
        const hosts = [...names.keys()];
        if (hosts.length === 0) return [];
        const { data, error } = await supabase.from('org_events').select('organization_id, title, starts_at, place_label')
            .in('organization_id', hosts).eq('kind', 'event').eq('audience', 'allies').is('cancelled_at', null)
            .gte('starts_at', new Date().toISOString())
            .order('starts_at', { ascending: true }).order('id', { ascending: true }).limit(ALLIED_EVENTS_CAP);
        if (error) return null;
        const out: AlliedEventRow[] = [];
        for (const r of (data ?? []) as Array<{ organization_id: string; title: string; starts_at: string; place_label: string | null }>) {
            const orgName = names.get(String(r.organization_id).toLowerCase());
            if (orgName === undefined) continue;
            out.push({ orgName, title: r.title, startsAt: r.starts_at, placeLabel: r.place_label ?? null });
        }
        return out;
    } catch (err) {
        log.warn('allied events read failed', { organizationId, err });
        return null;
    }
}
