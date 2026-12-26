// A test's stand-in for lib/secrets.ts, from its own getOrgSecret: getOrgSecrets answers each key exactly as that getOrgSecret
// answers it alone, so a suite that fakes one secret at a time fakes the paired reads too.

// Whatever org parameter a suite's own fake declares (`never` accepts each).
type GetOrgSecret = (organizationId: never, key: string) => unknown;
type GetOrgSecrets = <K extends string>(organizationId: string | undefined, keys: readonly K[]) => Promise<Record<K, string | null>>;

export function withOrgSecrets<T extends { getOrgSecret: GetOrgSecret }>(mock: T): T & { getOrgSecrets: GetOrgSecrets } {
    const one = mock.getOrgSecret as unknown as (organizationId: string | undefined, key: string) => Promise<string | null> | string | null;
    return {
        ...mock,
        getOrgSecrets: async <K extends string>(organizationId: string | undefined, keys: readonly K[]) => {
            const out = {} as Record<K, string | null>;
            for (const key of keys) out[key] = await one(organizationId, key);
            return out;
        },
    };
}
