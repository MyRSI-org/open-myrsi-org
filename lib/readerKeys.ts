/**
 * The reader's own keys: a hint names the key the reader actually has. On a Mac the move keys are Option with an arrow
 * (⌥↑ / ⌥↓); everywhere else they are Alt (Alt+↑ / Alt+↓). One helper so every page says it the same way. The handler
 * is the same on both (`altKey` is Option on a Mac); only the words differ.
 */

interface NavigatorLike { platform?: string; userAgent?: string; userAgentData?: { platform?: string } }

/** Is the reader on a Mac (or an iPad with a keyboard)? Read from the browser; false where there is none. */
export function readerOnMac(nav: NavigatorLike | undefined = typeof navigator === 'undefined' ? undefined : navigator as NavigatorLike): boolean {
    if (!nav) return false;
    const platform = nav.userAgentData?.platform || nav.platform || '';
    if (platform) return /mac|iphone|ipad|ipod/i.test(platform);
    return /Macintosh|Mac OS X/i.test(nav.userAgent ?? '');
}

/** "⌥↑ and ⌥↓" on a Mac, "Alt+↑ and Alt+↓" elsewhere: the move-up / move-down keys, as a hint names them. */
export function moveKeysWords(onMac: boolean = readerOnMac()): string {
    return onMac ? '⌥↑ and ⌥↓' : 'Alt+↑ and Alt+↓';
}

/** How a Mac names a key its glyph stands for; any other key is its own name (K, Z, C/V). */
const MAC_KEY_GLYPHS: Readonly<Record<string, string>> = { Enter: '↵' };

/**
 * A Command or Control chord as a hint names it: "⌘K" on a Mac, "Ctrl+K" elsewhere; Enter reads ↵ on a Mac. Every
 * handler behind one takes `metaKey || ctrlKey`, so only the words differ.
 */
export function commandKeyWords(key: string, onMac: boolean = readerOnMac()): string {
    return onMac ? `⌘${MAC_KEY_GLYPHS[key] ?? key}` : `Ctrl+${key}`;
}

/** The key that deletes a selection, as a hint names it: ⌫ on a Mac, Del elsewhere (the handler takes either key). */
export function deleteKeyWords(onMac: boolean = readerOnMac()): string {
    return onMac ? '⌫' : 'Del';
}

/** The key that moves a focused row, read from a keydown: -1 up, 1 down, null for any other key. */
export function moveKeyStep(e: { altKey: boolean; key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): -1 | 1 | null {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
    if (e.key === 'ArrowUp') return -1;
    if (e.key === 'ArrowDown') return 1;
    return null;
}
