// The org media feature keys. Types only, with no imports, so a browser file can name them
// without pulling lib/storage (sharp, the service client) into its program. lib/storage.ts
// re-exports them.
export type OrgMediaVisibility = 'public' | 'private';

// Each feature is 1:1 with the permission that gates its write RPC (see
// FEATURE_UPLOAD_PERMS in api/orgUploadPerms.ts + orgUploadPermParity.test.ts). That
// is why the award/government families are split by sub-type — the sub-types have
// DIFFERENT write perms. (Avatar is intentionally absent: it is Discord-synced only,
// with no self-service update action to reach write-parity with.)
export type OrgMediaFeature =
    | 'branding'
    | 'site-metadata'
    | 'public-page'
    | 'hero-card'
    | 'rank'
    | 'unit'
    | 'specialization'
    | 'certification'
    | 'commendation'
    // 'alliance' retired: profile images are set in Admin console › Branding now (`branding`, `public-page`).
    | 'quartermaster'
    | 'wiki'
    | 'government'
    | 'legislation'
    | 'academy'
    // A bug report's redacted picture (private, its own cap, never in MAX_ORG_STORAGE_BYTES).
    | 'support';
