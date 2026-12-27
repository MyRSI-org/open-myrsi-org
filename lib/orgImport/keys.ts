// The public halves of the key myrsi.org seals its exports with: base64 of the SPKI DER, as hosted's DEPLOYMENT_GUIDE ("The export
// seal") prints it. A file sealed with any of them is taken. Nothing else is read here: no setting and no variable can add one, so a
// file nobody at myrsi.org sealed cannot be let in by a line somebody was told to paste.
// Empty means this release takes no file at all, and the page says so (tool/export.mjs warns).
export const SEAL_KEYS: readonly string[] = Object.freeze([
    'MCowBQYDK2VwAyEAbtdtGaMn9BuV0uY5Sv9hnMB24GF62DjauXj28UzjfbQ=', // 27 December 2026
]);
