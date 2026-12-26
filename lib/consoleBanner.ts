// A small console calling-card, printed once when the app loads. A friendly note
// for the curious, a pointer to the open-source repo, and a genuine
// responsible-disclosure invite. Purely cosmetic: wrapped so a vanity banner can
// never break boot.

// Security / responsible-disclosure contact.
const SECURITY_CONTACT = 'hello@myrsi.org';
// Public open-source fork repo.
const REPO_URL = 'https://github.com/MyRSI-org/open-myrsi-org';

// Brand wordmark. Stored as one quoted string per row (joined with newlines) so
// each source line ends in `,` not whitespace — the rows carry trailing padding
// spaces that would otherwise trip ESLint's no-trailing-spaces under --max-warnings 0.
const BRAND_ART = [
    ' ██████   ██████ █████ █████ ███████████    █████████  █████       ███████    ███████████     █████████ ',
    '░░██████ ██████ ░░███ ░░███ ░░███░░░░░███  ███░░░░░███░░███      ███░░░░░███ ░░███░░░░░███   ███░░░░░███',
    ' ░███░█████░███  ░░███ ███   ░███    ░███ ░███    ░░░  ░███     ███     ░░███ ░███    ░███  ███     ░░░ ',
    ' ░███░░███ ░███   ░░█████    ░██████████  ░░█████████  ░███    ░███      ░███ ░██████████  ░███         ',
    ' ░███ ░░░  ░███    ░░███     ░███░░░░░███  ░░░░░░░░███ ░███    ░███      ░███ ░███░░░░░███ ░███    █████',
    ' ░███      ░███     ░███     ░███    ░███  ███    ░███ ░███    ░░███     ███  ░███    ░███ ░░███  ░░███ ',
    ' █████     █████    █████    █████   █████░░█████████  █████ ██ ░░░███████░   █████   █████ ░░█████████ ',
    '░░░░░     ░░░░░    ░░░░░    ░░░░░   ░░░░░  ░░░░░░░░░  ░░░░░ ░░    ░░░░░░░    ░░░░░   ░░░░░   ░░░░░░░░░',
].join('\n');

export function printConsoleBanner(): void {
    try {
        if (typeof console === 'undefined' || typeof console.log !== 'function') return;

        const art = 'color:#38bdf8;font-family:monospace;line-height:1.1';
        const heading = 'font-size:16px;font-weight:700;color:#38bdf8';
        const body = 'font-size:13px;line-height:1.6;color:#93c5fd';
        const link = 'font-size:13px;font-weight:700;color:#38bdf8';
        const sign = 'font-size:12px;font-style:italic;color:#9ca3af';

        console.log(`%c${BRAND_ART}`, art);
        console.log('%c👋 Poking around the internals?', heading);
        console.log(
            '%cNice — we like the curious type. MyRSI is open-source: explore the full\n' +
            'source, self-host it, or build on it. The code is right here —',
            body,
        );
        console.log(`%c→ ${REPO_URL}`, link);
        console.log(
            `%cFound a security flaw or something that looks off? We genuinely want to hear about it —\n` +
            `please report it responsibly to ${SECURITY_CONTACT} and give us a chance to fix it. Thanks for looking out.\n— The MyRSI Team 🫡`,
            sign,
        );
    } catch {
        /* a calling-card is never worth a crash */
    }
}
