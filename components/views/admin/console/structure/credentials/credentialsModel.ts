import type { Certification, Commendation, SpecializationTag, User } from '../../../../../../types';

/**
 * Structure › Credentials (was v15's Member achievements tab). One catalogue with three kinds: certifications that gate
 * positions, commendations that carry reputation, specialisations that describe people. Each kind is a page tab, drawn
 * only for the holder of its own permission (the one every write of the kind sits on, its import and export included);
 * Award only for the award permission its action sits on. The tab is addressed by the console's `item`.
 */
export type CredentialKind = 'certifications' | 'commendations' | 'specialisations';

export interface CredentialKindDef {
    key: CredentialKind;
    label: string;
    /** The permission the kind's writes (add, update, delete, import) sit on, and so its tab. */
    permission: string;
    /** The permission its award action sits on (`admin:award_certification` / `admin:award_commendation`); none for specialisations. */
    awardPermission: string | null;
    /** AchievementImportExportModal's kind (the server's action names keep the American spelling). */
    importKind: 'certifications' | 'commendations' | 'specializations';
    one: string;
    many: string;
    /** The name column's header. */
    title: string;
    /** The page's one line while this kind is on screen. */
    explainer: string;
    fallbackIcon: string;
    /** The count column's header: who holds it, as each kind is said. */
    heldHeader: string;
}

export const CREDENTIAL_KINDS: readonly CredentialKindDef[] = [
    {
        key: 'certifications', label: 'Certifications', permission: 'admin:config:certifications', awardPermission: 'admin:award:certification',
        importKind: 'certifications', one: 'certification', many: 'certifications', title: 'Certification',
        explainer: 'Qualifications awarded through training and assessment. A position or a course can ask for one.', fallbackIcon: 'fa-solid fa-certificate', heldHeader: 'Holders',
    },
    {
        key: 'commendations', label: 'Commendations', permission: 'admin:config:commendations', awardPermission: 'admin:award:commendation',
        importKind: 'commendations', one: 'commendation', many: 'commendations', title: 'Commendation',
        explainer: 'Honours awarded to members. Each carries member reputation.', fallbackIcon: 'fa-solid fa-medal', heldHeader: 'Awarded',
    },
    {
        key: 'specialisations', label: 'Specialisations', permission: 'admin:config:specializations', awardPermission: null,
        importKind: 'specializations', one: 'specialisation', many: 'specialisations', title: 'Specialisation',
        explainer: 'What a member focuses on. A position or a course can ask for one.', fallbackIcon: 'fa-solid fa-tag', heldHeader: 'Members',
    },
];

export function visibleKinds(has: (permission: string) => boolean): CredentialKindDef[] {
    return CREDENTIAL_KINDS.filter((k) => has(k.permission));
}

/** The tab on screen: the addressed kind when the viewer manages it, else their first. */
export function kindOfItem(item: string | null, kinds: readonly CredentialKindDef[]): CredentialKindDef | null {
    return kinds.find((k) => k.key === item) ?? kinds[0] ?? null;
}

/** One row of the list, whichever the kind. */
export interface CredentialRow {
    id: number;
    name: string;
    description: string;
    icon?: string;
    imageUrl?: string;
    /** How many members hold it, from the roster this browser holds (v15's count); null while no roster has landed. */
    held: number | null;
    /** Certifications only: the refresh interval in months, null for none. */
    refreshMonths?: number | null;
    source: Certification | Commendation | SpecializationTag;
}

/** The roster this browser holds; null while none has landed, or the read came back without it. */
type Roster = readonly Pick<User, 'certifications' | 'commendations' | 'specializations'>[] | null;

/** How many members hold each, by its catalogue id: a roster row carries what a member holds as an id and no more. */
function heldBy(roster: Roster, kind: 'certifications' | 'commendations' | 'specializations'): (id: number) => number | null {
    if (roster === null) return () => null;
    const held = new Map<number, number>();
    for (const u of roster) for (const c of u[kind] ?? []) held.set(c.id, (held.get(c.id) ?? 0) + 1);
    return (id) => held.get(id) ?? 0;
}

export function certificationRows(certs: readonly Certification[], roster: Roster): CredentialRow[] {
    const held = heldBy(roster, 'certifications');
    return certs.map((c) => ({
        id: c.id, name: c.name, description: c.description ?? '', icon: c.icon, imageUrl: c.imageUrl,
        held: held(c.id), refreshMonths: c.refreshMonths ?? null, source: c,
    }));
}

/** A THIS OP ONLY award is not in the catalogue. */
export function commendationRows(commends: readonly Commendation[], roster: Roster): CredentialRow[] {
    const catalogue = commends.filter((c) => c.catalogued !== false);
    const held = heldBy(roster, 'commendations');
    return catalogue.map((c) => ({ id: c.id, name: c.name, description: c.description ?? '', icon: c.icon, imageUrl: c.imageUrl, held: held(c.id), source: c }));
}

export function specialisationRows(tags: readonly SpecializationTag[], roster: Roster): CredentialRow[] {
    const held = heldBy(roster, 'specializations');
    return tags.map((t) => ({ id: t.id, name: t.name, description: t.description ?? '', icon: t.icon, imageUrl: t.imageUrl, held: held(t.id), source: t }));
}

export function refreshWords(months: number | null | undefined): string {
    if (months === null || months === undefined) return 'No refresh';
    return months === 1 ? 'Every month' : `Every ${months} months`;
}
