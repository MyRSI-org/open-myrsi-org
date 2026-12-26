import type { IntelPerson, IntelRecordQuestion } from '../../../lib/intelReads';

const personOf = (v: unknown): IntelPerson | null => {
    const p = v as { id?: unknown; name?: unknown; avatarUrl?: unknown } | null;
    return p && typeof p.id === 'number' && typeof p.name === 'string'
        ? { id: p.id, name: p.name, avatarUrl: typeof p.avatarUrl === 'string' ? p.avatarUrl : null }
        : null;
};

/** One question as the reads give it, or null when it is not that shape. */
export function questionOf(raw: unknown): IntelRecordQuestion | null {
    const q = raw as Record<string, unknown> | null;
    if (!q || typeof q.id !== 'number' || !Number.isSafeInteger(q.id) || typeof q.question !== 'string' || typeof q.askedAt !== 'string') return null;
    return {
        id: q.id, question: q.question, askedAt: q.askedAt, askedBy: personOf(q.askedBy),
        answer: typeof q.answer === 'string' ? q.answer : null, answeredAt: typeof q.answeredAt === 'string' ? q.answeredAt : null,
    };
}

/** `intel_record`'s questions, or null when the answer is not that read (the record's questions are null to anyone else). */
export function landRecordQuestions(data: unknown): IntelRecordQuestion[] | null {
    const qs = (data as { intelRecord?: { questions?: unknown } } | null)?.intelRecord?.questions;
    if (!Array.isArray(qs)) return null;
    const out: IntelRecordQuestion[] = [];
    for (const raw of qs) {
        const q = questionOf(raw);
        if (!q) return null;
        out.push(q);
    }
    return out;
}
