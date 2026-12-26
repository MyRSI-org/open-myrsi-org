import { SUPPORT_ENVELOPE_LINES, type SupportEnvelopeLine } from '../../../lib/support/envelope';
import type { EnvelopeDraft } from '../../../lib/capture/envelope';
import type { FilingPayload } from './supportClient';

/**
 * The envelope's lines in the sheet's words (EnvelopeLines), and the envelope as it is sent: a struck line empty and named in
 * `struck`, every other line as drawn.
 */
export const ENVELOPE_LINE_LABEL: Record<SupportEnvelopeLine, string> = {
    screen: 'Screen', build: 'Build', when: 'When', running: 'Running', viewport: 'Viewport', role: 'Role',
    network: 'Network', clicks: 'Last 3', console: 'Console · last 5 errors',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

function localClock(at: Date, timeZone: string | null): string | null {
    try {
        return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timeZone ?? undefined }).format(at);
    } catch {
        return null;
    }
}

/** One line's words as the sheet shows them; null for a line that holds nothing. */
export function envelopeLineWords(line: Exclude<SupportEnvelopeLine, 'clicks' | 'console'>, d: EnvelopeDraft, screenLabel: (view: string) => string): string | null {
    switch (line) {
        case 'screen':
            return d.screen ? [screenLabel(d.screen.view), d.screen.record].filter(Boolean).join(' · ') : null;
        case 'build':
            return d.build ? [d.build.version, d.build.deploy?.slice(0, 7)].filter(Boolean).join(' · ') : null;
        case 'when': {
            if (!d.when) return null;
            const at = new Date(d.when.at);
            if (!Number.isFinite(at.getTime())) return null;
            const utc = `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC`;
            const local = localClock(at, d.when.timeZone);
            return local ? `${utc} · ${local} local` : utc;
        }
        case 'running':
            return d.running ? [d.running.app === 'installed' ? 'Installed app' : 'Browser', d.running.browser, d.running.os].filter(Boolean).join(' · ') : null;
        case 'viewport':
            return d.viewport ? `${d.viewport.width} × ${d.viewport.height} · ${d.viewport.zoom}% zoom` : null;
        case 'role':
            return d.role ? [d.role.name, d.role.clearance?.name, d.role.onDuty ? 'on duty' : 'off duty'].filter(Boolean).join(' · ') : null;
        case 'network':
            return d.network ? [d.network.online ? 'Online' : 'Offline', d.network.realtime ? `realtime ${d.network.realtime}` : null].filter(Boolean).join(' · ') : null;
    }
}

/** The envelope as sent: every struck line empty and named, the rest as drawn. */
export function envelopeToSend(draft: EnvelopeDraft, struck: ReadonlySet<SupportEnvelopeLine>, lines: readonly SupportEnvelopeLine[] = SUPPORT_ENVELOPE_LINES): FilingPayload['envelope'] {
    const out: Record<string, unknown> = {};
    for (const line of lines) out[line] = struck.has(line) ? null : draft[line];
    return { ...out, struck: lines.filter((l) => struck.has(l)) } as FilingPayload['envelope'];
}
