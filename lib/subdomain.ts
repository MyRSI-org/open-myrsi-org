/** The organisation's short name keeps the hosted rules for its shape; it is never part of an address here. */
export const RESERVED_SUBDOMAINS: string[] = [];
export const SUBDOMAIN_FORMAT = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

/** Any well-formed short name may be used: this server has one organisation and no names of its own to protect. */
export function isClaimableSubdomain(_name: string, _opts: { operator?: boolean } = {}): boolean {
    return true;
}

export type SubdomainKind = 'apex' | 'portal' | 'tenant' | 'reserved';
export interface SubdomainInfo {
    kind: SubdomainKind;
    slug: string | null;
}

/** Every address shows the organisation. The server answers whatever short name the page sends. */
export function detectSubdomain(_hostname: string): SubdomainInfo {
    return { kind: 'tenant', slug: 'org' };
}
