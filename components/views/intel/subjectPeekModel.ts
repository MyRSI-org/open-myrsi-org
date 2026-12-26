import type { SubjectPeek } from '../../shared/ui/surface/SubjectChip';
import type { IntelPeek } from '../../../lib/intelReads';
import { REVIEW_WORD, SEVERITY_WORD, recordKindOf } from './intelScreensModel';

/**
 * The Intelligence directions: the subject chip's peek drawn from the ONE peek read (`intel_peek`, the Index's listing rule),
 * nothing more. The advisory first in the caution hue ("What to do"), two figures (when last seen, how many records the reader
 * clears), the two latest records each with who it is from and, while it waits, "Waiting for an officer" (a rejected or
 * withdrawn one says so on its line), and the reader's marking as the band when the caller hands it. Pure: no React.
 *
 * Left out as new data (the board's NEW DATA): where it was last seen, the accepted and waiting split, the nights' strip,
 * the last move, and the known members (the Associates read is the file's, never the peek's).
 */

const DAY_MS = 86_400_000;

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

export function subjectPeekView(p: IntelPeek, rel: (iso: string) => string, marking?: string | null): SubjectPeek {
    const latest = p.latest.slice(0, 2);
    const more = p.records - latest.length;
    return {
        ...(typeof marking === 'string' && marking.trim() !== '' ? { marking } : {}),
        advisory: p.advisory
            ? { instruction: p.advisory.instruction ?? 'An advisory stands on this subject.', signed: `Advisory · ${SEVERITY_WORD[p.advisory.severity]}`, tone: 'caution' }
            : null,
        facts: [
            { label: 'Last seen', value: p.lastAt ? rel(p.lastAt) : 'Never' },
            { label: 'On file', value: plural(p.records, 'record', 'records') },
        ],
        recent: latest.map((r) => {
            const k = recordKindOf(r.kind, 'local');
            // A record that no longer counts says so quietly on its line (the rail's evidence words), so only an accepted
            // record reads as settled: a waiting one is marked, a rejected or withdrawn one named.
            const retracted = r.state === 'rejected' || r.state === 'withdrawn' ? REVIEW_WORD[r.state] : null;
            const meta = retracted ? `${k.word} · ${rel(r.at)} · ${retracted}` : `${k.word} · ${rel(r.at)}`;
            return { key: r.id, text: r.summary, icon: k.icon, meta, by: r.by, waiting: r.state === 'unverified' };
        }),
        more: more > 0 ? `${more.toLocaleString('en-GB')} more in the file` : null,
    };
}

/** The one pulse (1m): Hostile and seen within the day, by the peek's own last contact. */
export function peekIsLive(p: Pick<IntelPeek, 'word' | 'lastAt'>, now: number): boolean {
    if (p.word !== 'hostile' || !p.lastAt) return false;
    const at = Date.parse(p.lastAt);
    return Number.isFinite(at) && Number.isFinite(now) && now - at >= 0 && now - at < DAY_MS;
}
