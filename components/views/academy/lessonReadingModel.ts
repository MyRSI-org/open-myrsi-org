// A lesson's required reading in its editor (Wiki Redesign 1q, "One validation worth enforcing"). Pure: no I/O, no
// React. When an author makes a page required reading, the server counts the course's enrolled students who cannot read
// it (`wiki_reading_check`, lib/db/wikiReading.ts): "28 of 34 enrolled students cannot read this page". A warning,
// never a block. A count it could not make (a cut roster window, a failed read) is said in words, never a 0.
import type { WikiReadingCheck } from '../../../types';

/** One page's check, as the editor holds it. `gone` is the server's one 404: nothing is said. */
export type ReadingCheckState =
    | { kind: 'loading' }
    | { kind: 'gone' }
    | { kind: 'ok'; check: WikiReadingCheck }
    | { kind: 'unavailable' };

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** The server's answer, or a throw: a line is never drawn from an answer it could not read. */
export function landReadingCheck(body: unknown): WikiReadingCheck {
    const v = body && typeof body === 'object' ? (body as { wikiReadingCheck?: unknown }).wikiReadingCheck : undefined;
    if (!v || typeof v !== 'object') throw new Error('the reading check answered nothing it could use');
    const c = v as { enrolled?: unknown; cannotRead?: unknown; reason?: unknown };
    if (count(c.enrolled) && count(c.cannotRead) && c.cannotRead <= c.enrolled) return { enrolled: c.enrolled, cannotRead: c.cannotRead };
    if (c.enrolled === null && c.cannotRead === null && (c.reason === 'cut' || c.reason === 'unavailable')) {
        return { enrolled: null, cannotRead: null, reason: c.reason };
    }
    throw new Error('the reading check answered nothing it could use');
}

/** What the line says, or null for nothing (the one 404). */
export function readingCheckWords(state: ReadingCheckState): { words: string; tone: 'warn' | 'neutral' | 'unavailable' } | null {
    if (state.kind === 'gone') return null;
    if (state.kind === 'loading') return { words: 'Checking who on the course can read it…', tone: 'neutral' };
    if (state.kind === 'unavailable') return { words: 'Who on the course can read it is unavailable.', tone: 'unavailable' };
    const c = state.check;
    if (c.enrolled === null) {
        return c.reason === 'cut'
            ? { words: "Couldn't count every enrolled student.", tone: 'unavailable' }
            : { words: 'Who on the course can read it is unavailable.', tone: 'unavailable' };
    }
    // The count leaves out Clients and members who have left, so a course of only those still has enrolments: say what was counted.
    if (c.enrolled === 0) return { words: 'No current member is enrolled on this course.', tone: 'neutral' };
    if (c.cannotRead === 0) return { words: c.enrolled === 1 ? 'The enrolled student can read this page.' : `All ${c.enrolled} enrolled students can read this page.`, tone: 'neutral' };
    return { words: `${c.cannotRead} of ${c.enrolled} enrolled ${c.enrolled === 1 ? 'student' : 'students'} cannot read this page.`, tone: 'warn' };
}

type Doc = { type?: unknown; attrs?: Record<string, unknown>; content?: unknown };

/** The pages a body's reading cards name (each card is a block at the top), so a line goes when its card does. */
export function cardPageIds(doc: unknown): Set<string> {
    const out = new Set<string>();
    const blocks = doc && typeof doc === 'object' && Array.isArray((doc as Doc).content) ? (doc as { content: Doc[] }).content : [];
    for (const b of blocks) {
        if (b && b.type === 'wikireading' && typeof b.attrs?.id === 'string') out.add(b.attrs.id);
    }
    return out;
}

/** Whether a body holds a link node or a reading card anywhere (a lesson of a card alone is not empty). */
export function holdsLinkNode(doc: unknown): boolean {
    if (!doc || typeof doc !== 'object') return false;
    const d = doc as Doc;
    if (d.type === 'wikilink' || d.type === 'wikireading') return true;
    return Array.isArray(d.content) && d.content.some(holdsLinkNode);
}
