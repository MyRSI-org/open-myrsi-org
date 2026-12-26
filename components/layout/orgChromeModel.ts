import { useConfig } from '../../contexts/ConfigContext';

/**
 * Signature touch 02 — the org in the chrome: what the sidebar's brand row (and the phone drawer's head, the same row) and
 * the phone top bar show of the org: its banner when one is set (Console › Public face's `publicPageConfig.heroImageUrl`),
 * its name as the org wrote it (never set in capitals), its mark and its motto (`publicPageConfig.motto`). All of it is
 * what ConfigContext already holds for the shell: no new read. The same for every member, so a report's picture keeps it
 * (the rows carry CHROME_WORDS_MARK). The parts are orgChrome.tsx.
 */
export interface OrgChrome {
    name: string;
    iconUrl: string;
    banner: string;
    motto: string;
}

export function useOrgChrome(fallbackName: string): OrgChrome {
    const { brandingConfig, publicPageConfig } = useConfig();
    return {
        name: brandingConfig?.name?.trim() || fallbackName,
        iconUrl: brandingConfig?.iconUrl?.trim() || '',
        banner: publicPageConfig?.heroImageUrl?.trim() || '',
        motto: publicPageConfig?.motto?.trim() || '',
    };
}

/** The org's initials for its mark when it has no icon: the first letters of its first two words. */
export const orgInitials = (name: string): string => {
    const words = name.trim().split(/\s+/).filter(Boolean);
    return (words.slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
};
