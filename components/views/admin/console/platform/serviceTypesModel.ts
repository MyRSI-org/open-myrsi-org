import type { ServiceTypeConfig } from '../../../../../types';
import { DEFAULT_SERVICE_TYPE_COLOUR } from '../../../../../lib/serviceTypeDefaults';

/**
 * Platform › Service types: the dialog's draft, what it refuses before any write, and the ONE payload the page sends. The
 * payload is the six fields `admin:add_service_type` / `admin:update_service_type` write (lib/db/system.ts builds the row from
 * them by name), plus the id on an edit: nothing else of the row ever leaves the page.
 */
export interface ServiceTypeDraft {
    name: string;
    description: string;
    icon: string;
    color: string;
    isActive: boolean;
    discordChannelId: string;
}

export type ServiceTypePayload = ServiceTypeDraft & { id?: number };

/** A new type's stored colour (lib/serviceTypeDefaults.ts: data the org edits, not a style of this page). */
export { DEFAULT_SERVICE_TYPE_COLOUR };
/** The server's own test (api/actions/admin.ts validateDiscordChannelIdField): a Discord snowflake. */
const SNOWFLAKE = /^\d{17,19}$/;

export function draftOf(type: ServiceTypeConfig | null): ServiceTypeDraft {
    return type
        ? {
            name: type.name,
            description: type.description ?? '',
            // A stored null icon is an empty field, never a crash; a stored colour is kept as stored (the picker draws the
            // default for an empty one), so an untouched Edit never writes a colour nobody chose.
            icon: type.icon ?? '',
            color: type.color ?? '',
            isActive: type.isActive,
            discordChannelId: type.discordChannelId ?? '',
        }
        : { name: '', description: '', icon: '', color: DEFAULT_SERVICE_TYPE_COLOUR, isActive: true, discordChannelId: '' };
}

export interface ServiceTypeProblems { name?: string; icon?: string; discordChannelId?: string }

export const SERVICE_TYPE_WORDS = {
    name: 'Give the type a name.',
    icon: 'Give it an icon, such as fa-solid fa-truck.',
    channel: 'A Discord channel ID is 17 to 19 digits.',
} as const;

export function serviceTypeProblems(d: ServiceTypeDraft): ServiceTypeProblems {
    const out: ServiceTypeProblems = {};
    if (!d.name.trim()) out.name = SERVICE_TYPE_WORDS.name;
    if (!d.icon.trim()) out.icon = SERVICE_TYPE_WORDS.icon;
    const channel = d.discordChannelId.trim();
    if (channel !== '' && !SNOWFLAKE.test(channel)) out.discordChannelId = SERVICE_TYPE_WORDS.channel;
    return out;
}

export function serviceTypePayload(d: ServiceTypeDraft, id: number | null): ServiceTypePayload {
    const body: ServiceTypeDraft = {
        name: d.name.trim(),
        description: d.description.trim(),
        icon: d.icon.trim(),
        color: d.color,
        isActive: d.isActive,
        discordChannelId: d.discordChannelId.trim(),
    };
    return id === null ? body : { ...body, id };
}

/** The status a row and the facet say: on the new-request form, or hidden from it. */
export const statusWord = (t: Pick<ServiceTypeConfig, 'isActive'>): 'Offered' | 'Hidden' => (t.isActive ? 'Offered' : 'Hidden');
