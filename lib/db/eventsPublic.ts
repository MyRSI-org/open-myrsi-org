// v16 Events EA: the open days on an org's public page. Its own small module (common and the log only), so the door's build
// (lib/db/public.ts) loads none of the events server.
import { supabase, isModuleOn } from './common.js';
import { log as baseLog } from '../log.js';
import { PUBLIC_EVENTS_CAP, type PublicEventRow } from '../events.js';

const log = baseLog.child({ module: 'lib.db.eventsPublic' });
/** The door's columns: exactly what a stranger reads. */
const PUBLIC_EVENT_SELECT = 'title, starts_at, place_label';

/**
 * The open days on the org's public page: exactly title, start and place; an event (never a patch day), the switch on, never
 * a unit's, upcoming, not cancelled, PUBLIC_EVENTS_CAP soonest; nothing while the org's Operations is off. A failed read
 * drops the section (logged), never the page.
 */
export async function getPublicEventsForOrg(organizationId: string): Promise<PublicEventRow[]> {
    if (!organizationId) throw new Error('getPublicEventsForOrg: organizationId is required');
    try {
        if (!(await isModuleOn(organizationId, 'operations'))) return [];
        const { data, error } = await supabase.from('org_events').select(PUBLIC_EVENT_SELECT)
            .eq('organization_id', organizationId).eq('kind', 'event').eq('on_public_page', true).neq('audience', 'unit')
            .is('cancelled_at', null).gte('starts_at', new Date().toISOString())
            .order('starts_at', { ascending: true }).order('id', { ascending: true }).limit(PUBLIC_EVENTS_CAP);
        if (error) {
            log.warn('public events read failed', { organizationId, code: error.code });
            return [];
        }
        return ((data ?? []) as Array<{ title: unknown; starts_at: unknown; place_label: unknown }>)
            .filter((r) => typeof r.title === 'string' && typeof r.starts_at === 'string')
            .map((r) => ({ title: r.title as string, startsAt: r.starts_at as string, placeLabel: typeof r.place_label === 'string' ? r.place_label : null }));
    } catch (err) {
        log.warn('public events read failed', { organizationId, err });
        return [];
    }
}
