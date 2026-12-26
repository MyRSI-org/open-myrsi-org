/** One organisation answers on every address this server is reached by: its domain, a LAN name, an IP address. */
export type PlatformHost = 'LANDING' | 'PORTAL';

/** Never one of the platform's own hosts: there are none here. */
export function platformHostOf(_host: string | string[] | undefined): PlatformHost | null {
    return null;
}

/** The same label for every host, so nothing downstream can tell two addresses of this server apart. Null only for no host at all. */
export function tenantLabelOf(host: string | string[] | undefined): string | null {
    return ((Array.isArray(host) ? host[0] : host) ?? '').trim() === '' ? null : 'org';
}
