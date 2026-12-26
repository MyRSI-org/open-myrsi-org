import type { IntelIndexRow, IntelPlace, IntelSubjectRef } from '../../../../lib/intelReads';
import { INTEL_PLACE_TEXT_MAX } from '../../../../lib/intelVocab';

/** Who a filing, a bulletin, an advisory or a task is about (SubjectPicker's value). */
export interface SubjectPick {
    /** A subject on file this member can read, picked from the Index's own search. */
    picked: IntelIndexRow | null;
    /** What they typed (a handle the server finds or makes on its own key). */
    handle: string;
    kind: 'person' | 'org';
}

export const NO_SUBJECT: SubjectPick = Object.freeze({ picked: null, handle: '', kind: 'person' }) as SubjectPick;

/** A subject a form was opened on (an acceptance's, or the file it was opened from), as the picker holds one. */
export const pickOfSubject = (s: IntelSubjectRef): SubjectPick => ({
    picked: { id: s.id, kind: s.kind, handle: s.handle, word: null, confidence: null, clearsAll: false, records: 0, lastAt: null, openAdvisory: false, nextStepAt: null },
    handle: s.handle,
    kind: s.kind,
});

/**
 * A task's subject, as a form holds it: by its handle and kind, never its id. A task names it to every reader of the task, and
 * one who can open nothing on it still files onto it (an id they cannot read is refused as gone).
 */
export const typedPickOf = (s: IntelSubjectRef): SubjectPick => ({ picked: null, handle: s.handle, kind: s.kind });

/** The payload a pick sends: the subject's id, or the typed handle and its kind; nothing when it is empty. */
export function subjectPayload(p: SubjectPick, typedAllowed = true): Record<string, unknown> {
    if (p.picked) return { subjectId: p.picked.id };
    const h = p.handle.trim();
    return typedAllowed && h !== '' ? { handle: h, subjectKind: p.kind } : {};
}

/** Who a pick is: the picked file's kind, or the kind chosen for a handle typed. */
export const pickKind = (p: SubjectPick): 'person' | 'org' => (p.picked ? p.picked.kind : p.kind);

/** What a door hands File a report: the file it was opened from, or the org whose member is being reported. */
export interface FileAbout { subject?: IntelSubjectRef; affiliatedOrg?: string; /** Opened to name the person's org: the form opens there. */ onAffiliation?: boolean }

export const subjectChosen = (p: SubjectPick, typedAllowed = true): boolean => p.picked !== null || (typedAllowed && p.handle.trim() !== '');

/** Where it happened: a catalogue key, or the words typed when the place is not in the catalogue. */
export type FilePlace = { key: number; name: string } | { text: string } | null;

/** A place as a read names it, as a form holds it. */
export const filePlaceOf = (p: IntelPlace | null | undefined): FilePlace =>
    (p && p.key !== null ? { key: p.key, name: p.path ?? p.name ?? '' } : p?.text ? { text: p.text } : null);

const placeSig = (p: FilePlace): string => (p === null ? '' : 'key' in p ? `k:${p.key}` : `t:${p.text}`);
/** The same place, however it is held or its name is spelled. */
export const samePlace = (a: FilePlace, b: FilePlace): boolean => placeSig(a) === placeSig(b);

/** Where it happened, as the server takes it: a catalogue key, else the words typed (never both). */
export const placePayload = (place: FilePlace): Record<string, unknown> =>
    (place && 'key' in place ? { placeKey: place.key } : place && 'text' in place ? { placeText: place.text } : {});

/** A place handed in by a door, held to the writer's bound (a request's location is free text). */
export const boundedPlace = (p: FilePlace | undefined): FilePlace =>
    (p && 'text' in p ? (p.text.trim() ? { text: p.text.trim().slice(0, INTEL_PLACE_TEXT_MAX) } : null) : p ?? null);
