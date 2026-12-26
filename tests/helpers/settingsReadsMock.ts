// A test's stand-in for the narrow settings reads of lib/db/system.ts: getMemberSettings and getBootSettings answer whatever
// the suite's own getAllSettings answers, every key of it. The real readers fetch fewer rows; handing a suite's whole blob to
// the answer builders keeps each suite proving that api/query.ts' own cuts (memberSettingsOf, the boot pickers, stripSecrets)
// hold even when the read returns more than it should.

type SettingsRead = (organizationId?: string, opts?: { decryptSecrets?: boolean }) => unknown;

export function withSettingsReads<T extends { getAllSettings: SettingsRead }>(mock: T): T & { getMemberSettings: (organizationId?: string) => Promise<unknown>; getBootSettings: (organizationId?: string) => Promise<unknown> } {
    return {
        ...mock,
        getMemberSettings: async (organizationId?: string) => mock.getAllSettings(organizationId, { decryptSecrets: false }),
        getBootSettings: async (organizationId?: string) => mock.getAllSettings(organizationId, { decryptSecrets: false }),
    };
}
