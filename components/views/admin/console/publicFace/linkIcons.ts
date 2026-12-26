// =============================================================================
// The icons a link on the page's Elsewhere list can carry (Font Awesome 6 free, the app's own), chosen from a list rather than
// typed as class names, and the one a link's address suggests. The server still keeps any short class text (stripTagsTo 40): a
// link saved with a class outside the list keeps it, offered as "Your own".
// =============================================================================

export interface LinkIconChoice {
    value: string;
    label: string;
}

export const NO_ICON: LinkIconChoice = Object.freeze({ value: '', label: 'No icon' });

export const LINK_ICONS: readonly LinkIconChoice[] = Object.freeze([
    { value: 'fa-solid fa-link', label: 'Link' },
    { value: 'fa-solid fa-globe', label: 'Website' },
    { value: 'fa-brands fa-discord', label: 'Discord' },
    { value: 'fa-brands fa-youtube', label: 'YouTube' },
    { value: 'fa-brands fa-twitch', label: 'Twitch' },
    { value: 'fa-brands fa-x-twitter', label: 'X' },
    { value: 'fa-brands fa-instagram', label: 'Instagram' },
    { value: 'fa-brands fa-tiktok', label: 'TikTok' },
    { value: 'fa-brands fa-reddit', label: 'Reddit' },
    { value: 'fa-brands fa-facebook', label: 'Facebook' },
    { value: 'fa-brands fa-patreon', label: 'Patreon' },
    { value: 'fa-brands fa-github', label: 'GitHub' },
    { value: 'fa-brands fa-steam', label: 'Steam' },
    { value: 'fa-brands fa-spotify', label: 'Spotify' },
].map((c) => Object.freeze(c)));

const HOSTS: ReadonlyArray<readonly [RegExp, string]> = [
    [/(^|\.)(discord\.gg|discord\.com|discordapp\.com)$/, 'fa-brands fa-discord'],
    [/(^|\.)(youtube\.com|youtu\.be)$/, 'fa-brands fa-youtube'],
    [/(^|\.)twitch\.tv$/, 'fa-brands fa-twitch'],
    [/(^|\.)(x\.com|twitter\.com)$/, 'fa-brands fa-x-twitter'],
    [/(^|\.)instagram\.com$/, 'fa-brands fa-instagram'],
    [/(^|\.)tiktok\.com$/, 'fa-brands fa-tiktok'],
    [/(^|\.)reddit\.com$/, 'fa-brands fa-reddit'],
    [/(^|\.)(facebook\.com|fb\.com)$/, 'fa-brands fa-facebook'],
    [/(^|\.)patreon\.com$/, 'fa-brands fa-patreon'],
    [/(^|\.)github\.com$/, 'fa-brands fa-github'],
    [/(^|\.)(steamcommunity\.com|steampowered\.com)$/, 'fa-brands fa-steam'],
    [/(^|\.)spotify\.com$/, 'fa-brands fa-spotify'],
];

/** The icon a link's address suggests (its host), else none. */
export function iconForAddress(url: string): string {
    let host: string;
    try {
        host = new URL(url.trim()).hostname.toLowerCase();
    } catch {
        return '';
    }
    for (const [re, icon] of HOSTS) if (re.test(host)) return icon;
    return '';
}

/** The picker's choices: none, the list, and a saved class outside the list as "Your own" (never dropped by a redraw). */
export function linkIconChoices(current: string): readonly LinkIconChoice[] {
    const c = current.trim();
    const listed = c === '' || LINK_ICONS.some((i) => i.value === c);
    return listed ? [NO_ICON, ...LINK_ICONS] : [NO_ICON, ...LINK_ICONS, { value: c, label: 'Your own' }];
}

/**
 * A link's new address, and its icon when the icon was the one the old address suggested (or none): a YouTube address brings
 * the YouTube icon unless the admin chose another. The icon key is set only when it changes, so an untouched link stays equal
 * to the saved one.
 */
export function withAddress<L extends { url: string; icon?: string }>(link: L, url: string): Partial<L> {
    const current = (link.icon ?? '').trim();
    const following = current === '' || current === iconForAddress(link.url);
    const next = following ? iconForAddress(url) : current;
    return (next === current ? { url } : { url, icon: next }) as Partial<L>;
}
