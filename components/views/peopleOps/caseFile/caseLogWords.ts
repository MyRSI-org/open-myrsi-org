import { ENTRY_LOCK_MINUTES } from '../../../../lib/peopleOps';
import type { TimelineTone } from '../../../shared/ui/surface/Timeline';
import { LINK_SOURCE_WORDS, shortDate, type CaseEntryView } from './caseFileModel';

/** The case log's words and marks (what each entry is called, its icon, its time): pure, shared by the procedure and the subject's own view. */

/** The minute an entry is fixed (UTC, as the log's times): "21:13". */
export const editUntil = (createdIso: string): string => {
    const d = new Date(Date.parse(createdIso) + ENTRY_LOCK_MINUTES * 60_000);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
export const shortWhen = (iso: string) => {
    const d = new Date(iso);
    return Number.isFinite(d.getTime()) ? `${shortDate(iso)} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` : '';
};

export const ENTRY_ICON: Readonly<Record<string, { icon: string; tone: TimelineTone }>> = Object.freeze({
    note: { icon: 'fa-solid fa-note-sticky', tone: 'neutral' },
    statement: { icon: 'fa-solid fa-comment-dots', tone: 'info' },
    response: { icon: 'fa-solid fa-reply', tone: 'accent' },
    link: { icon: 'fa-solid fa-link', tone: 'info' },
    stage: { icon: 'fa-solid fa-circle-half-stroke', tone: 'warn' },
    decision: { icon: 'fa-solid fa-gavel', tone: 'ok' },
    system: { icon: 'fa-solid fa-gear', tone: 'neutral' },
    break_glass: { icon: 'fa-solid fa-hammer', tone: 'risk' },
});

export function entryTitle(e: CaseEntryView, file: { complainantUserId: number | null }): string {
    switch (e.kind) {
        case 'note': return e.internal ? 'Internal note' : 'Note';
        case 'statement': return e.statementBy !== null && e.statementBy === file.complainantUserId ? 'Statement · complainant' : 'Statement';
        case 'response': return "The subject's response";
        case 'link': return `Linked evidence · ${LINK_SOURCE_WORDS[e.link?.source ?? ''] ?? 'Record'}`;
        case 'stage': return 'Stage';
        case 'decision': return 'Decision';
        case 'break_glass': return 'Break glass';
        default: return e.action === 'opened' ? 'Case opened' : 'On the file';
    }
}

