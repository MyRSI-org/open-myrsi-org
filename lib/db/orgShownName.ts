// The name an org is shown by to other orgs: its Branding name, through the copy other orgs read
// (`org_directory_profiles.display_name`), else the account name (`organizations.name`), else its address. The one rule the
// partner faces use (lib/db/alliances/reads/partners.ts facesOf), for the readers that printed the account name: event allies,
// a new marketplace contract's frozen names, feed and key provenance, and Our face before its copy exists. Explicit columns,
// ids chunked well under the server's 1,000-row ceiling, a failed read throws (never a confident blank).

import { supabase, handleSupabaseError } from './common.js';

const CHUNK = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Each org's shown name by its id (as the id was asked); an org that is gone is absent. */
export async function orgShownNamesOf(ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string' && UUID_RE.test(id)))];
    const out = new Map<string, string>();
    for (let i = 0; i < unique.length; i += CHUNK) {
        const chunk = unique.slice(i, i + CHUNK);
        const [orgs, profiles] = await Promise.all([
            supabase.from('organizations').select('id, name, slug').in('id', chunk).limit(chunk.length),
            supabase.from('org_directory_profiles').select('organization_id, display_name').in('organization_id', chunk).limit(chunk.length),
        ]);
        handleSupabaseError({ error: orgs.error, message: 'Failed to read the organisations' });
        handleSupabaseError({ error: profiles.error, message: 'Failed to read the organisations' });
        const shown = new Map<string, string>();
        for (const p of (profiles.data ?? []) as Array<{ organization_id: string; display_name: string | null }>) {
            const name = (p.display_name ?? '').trim();
            if (name) shown.set(p.organization_id.toLowerCase(), name);
        }
        for (const o of (orgs.data ?? []) as Array<{ id: string; name: string | null; slug: string | null }>) {
            const asked = chunk.find((id) => id.toLowerCase() === o.id.toLowerCase()) ?? o.id;
            out.set(asked, shown.get(o.id.toLowerCase()) || (o.name ?? '').trim() || (o.slug ?? ''));
        }
    }
    return out;
}
