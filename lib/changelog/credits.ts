// The server's answer: per line key, the reader's own org's members who reported the fault that line fixed and ticked "Name me
// on the changelog" (credit_ok). Names only, never a count of anyone else. A Client reads none (by the system Client ROLE ID).
// Import-free.

export interface CreditPerson {
    readonly id: number;
    readonly name: string;
    readonly avatarUrl: string | null;
}

export interface ChangelogCredit {
    readonly key: string;
    readonly people: readonly CreditPerson[];
}

export interface ChangelogCreditsRead {
    readonly changelogCredits: readonly ChangelogCredit[];
}

const isPerson = (p: unknown): p is CreditPerson => {
    if (!p || typeof p !== 'object') return false;
    const o = p as Record<string, unknown>;
    return Number.isSafeInteger(o.id) && (o.id as number) > 0 && typeof o.name === 'string' && o.name.trim() !== ''
        && (o.avatarUrl === null || typeof o.avatarUrl === 'string');
};

/** The read as the browser takes it: every line a string key and every person whole, else null (the page says it could not load). */
export function landCredits(raw: unknown): Map<string, readonly CreditPerson[]> | null {
    if (!raw || typeof raw !== 'object') return null;
    const list = (raw as { changelogCredits?: unknown }).changelogCredits;
    if (!Array.isArray(list)) return null;
    const out = new Map<string, readonly CreditPerson[]>();
    for (const c of list) {
        if (!c || typeof c !== 'object') return null;
        const { key, people } = c as { key?: unknown; people?: unknown };
        if (typeof key !== 'string' || !Array.isArray(people) || !people.every(isPerson)) return null;
        out.set(key, people.map((p) => ({ id: p.id, name: p.name, avatarUrl: p.avatarUrl })));
    }
    return out;
}
