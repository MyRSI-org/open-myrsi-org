// What offices carry: the read contracts the console, the member record and the server share.
//
// Pure (types only): the server builds these (lib/db/officeGrantPolicy.ts for the policy and its preview,
// lib/db/officeGrantReads.ts for the office editor's list, one office's preview and one member's office grants) and the
// client lands them. Nothing here decides anything: every rule is the server's, and the client only mirrors what it
// OFFERS (components/views/admin/console/structure/officeGrants/officeGrantsModel.ts).

/** A permission in the catalogue's words: its description (null when it has none) and its group. */
export interface CataloguedPermission {
    name: string;
    label: string | null;
    category: string | null;
}

/** The subset `office_grant_policy` (admin:config:roles): the switch, the released list and the version a save sends back. */
export interface OfficePolicyRead {
    grantsEnabled: boolean;
    released: string[];
    baseVersion: string;
    /** Offices grant nothing while Government is off, whatever the switch says. */
    governmentOn: boolean;
}

/** One permission a member would hold through one or more offices. */
export interface OfficeGrantThroughRead {
    permission: string;
    offices: Array<{ id: number; name: string }>;
}

/** `admin:preview_office_grant_policy`: who would gain or lose which permission through which office, now. */
export interface OfficePolicyPreviewRead {
    grantsEnabled: boolean;
    released: string[];
    baseVersion: string;
    governmentOn: boolean;
    members: Array<{
        userId: number;
        name: string;
        /** Everything offices would give them beyond their role; `isNew` = not held so now. */
        gains: Array<OfficeGrantThroughRead & { isNew: boolean }>;
        loses: OfficeGrantThroughRead[];
    }>;
    saturated: boolean;
}

/** One live office, as the editor lists it. */
export interface OfficeGrantsEditorOffice {
    id: number;
    name: string;
    icon: string | null;
    /** The names it carries now (retired names left out: they give nothing and a save strips them). */
    named: string[];
    /** A seat that carries power: only gov:admin seats or unseats it by hand. */
    apex: boolean;
    /** It would carry power with no named permission at all (Elected, or a seat power). */
    apexByPowers: boolean;
    /** The seat's own powers (filled by election; proposes, votes on and vetoes bills; calls elections; issues orders). */
    powers: { elected: boolean; propose: boolean; vote: boolean; veto: boolean; call: boolean; issue: boolean };
}

/** The subset `gov_office_grants` (gov:admin): every live office by branch, and what an office may be given. */
export interface OfficeGrantsEditorRead {
    grantsEnabled: boolean;
    governmentOn: boolean;
    /** The org's released list, in the catalogue's words and groups: the only names an office may be given. */
    released: CataloguedPermission[];
    branches: Array<{ id: number; name: string; offices: OfficeGrantsEditorOffice[] }>;
    unbranched: OfficeGrantsEditorOffice[];
    /** The catalogue's words for every name an office carries, by name. */
    labels: Record<string, string>;
    saturated: boolean;
}

/** `gov:preview_office_grants`: one office's proposed list, in named people. */
export interface OfficeGrantChangePreviewRead {
    officeId: number;
    /** Offices give permissions in this org right now. False: nobody gains or loses anything now. */
    live: boolean;
    /** Live, non-Client members seated in the office now; null when who is a Client could not be told. */
    seated: number | null;
    members: Array<{ userId: number; name: string; gains: string[]; loses: string[] }>;
    saturated: boolean;
}

/** The subset `member_office_grants?id=` (admin:config:roles): what reaches one member only through an office, now. */
export interface MemberOfficeGrantsRead {
    userId: number;
    grantsEnabled: boolean;
    governmentOn: boolean;
    grants: Array<{ permission: string; label: string | null; offices: Array<{ id: number; name: string; until: string | null }> }>;
}
