/**
 * Capability groups (per-org mapping later). Pure.
 *
 * The catalogue's role and career words, matched in order (the first group whose word appears wins). Manufacturer
 * and size are filters, not groupings (1f).
 */

export const CAPABILITY_GROUPS = ['medical', 'search_recovery', 'transport_salvage', 'escort', 'industrial', 'other'] as const;
export type CapabilityGroup = typeof CAPABILITY_GROUPS[number];

export const CAPABILITY_WORDS: Readonly<Record<CapabilityGroup, string>> = Object.freeze({
    medical: 'Medical',
    search_recovery: 'Search & recovery',
    transport_salvage: 'Transport & salvage',
    escort: 'Escort',
    industrial: 'Industrial',
    other: 'Other',
});

export const isCapabilityGroup = (v: unknown): v is CapabilityGroup =>
    typeof v === 'string' && (CAPABILITY_GROUPS as readonly string[]).includes(v);

const RULES: ReadonlyArray<readonly [CapabilityGroup, RegExp]> = [
    ['medical', /\b(medic|medical|ambulance|hospital)/],
    ['search_recovery', /\b(rescue|search|exploration|expedition|pathfind|recon|scout|reporting)/],
    ['transport_salvage', /\b(transport|cargo|freight|haul|salvage|passenger|data|luxury|touring|starter)/],
    ['escort', /\b(combat|fighter|gunship|interdiction|interceptor|bomber|escort|military|stealth|dropship|frigate|corvette|destroyer|heavy fighter)/],
    ['industrial', /\b(mining|industrial|refin|repair|construction|refuel|engineering|support)/],
];

/** The group of a catalogue model, from its role and career words. */
export function capabilityOf(ship: { role?: string | null; career?: string | null } | null | undefined): CapabilityGroup {
    const text = `${ship?.role ?? ''} ${ship?.career ?? ''}`.toLowerCase();
    for (const [group, re] of RULES) if (re.test(text)) return group;
    return 'other';
}
