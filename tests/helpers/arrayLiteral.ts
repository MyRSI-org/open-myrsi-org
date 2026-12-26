// What Postgres reads of a `.contains()` argument: the client joins an array of text unquoted (`{a,b}`) and sends a string as it is,
// and Postgres parses the literal. A fake that hands the array straight to its predicate passes what a real read would split.

/** A text[] literal's elements as Postgres reads them (one dimension): null for the bare word NULL; throws where Postgres would. */
export function parseArrayLiteral(literal: string): (string | null)[] {
    if (!literal.startsWith('{') || !literal.endsWith('}')) throw new Error(`malformed array literal: ${literal}`);
    const s = literal.slice(1, -1);
    if (s.trim() === '') return [];
    const out: (string | null)[] = [];
    let i = 0;
    for (;;) {
        while (s[i] === ' ') i += 1;
        if (s[i] === '"') {
            let v = '';
            for (i += 1; s[i] !== '"'; i += 1) {
                if (i >= s.length) throw new Error(`malformed array literal: ${literal}`);
                if (s[i] === '\\') i += 1;
                v += s[i];
            }
            i += 1;
            while (s[i] === ' ') i += 1;
            out.push(v);
        } else {
            let v = '';
            for (; i < s.length && s[i] !== ','; i += 1) {
                if (s[i] === '{' || s[i] === '}' || s[i] === '"') throw new Error(`malformed array literal: ${literal}`);
                if (s[i] === '\\') i += 1;
                v += s[i] ?? '';
            }
            v = v.trimEnd();
            if (v === '') throw new Error(`malformed array literal: ${literal}`);
            out.push(v.toUpperCase() === 'NULL' ? null : v);
        }
        if (i >= s.length) return out;
        if (s[i] !== ',') throw new Error(`malformed array literal: ${literal}`);
        i += 1;
    }
}

/** A `.contains()` argument's elements: the client's unquoted join for an array of text, the string itself, anything else as it is. */
export function containsElements(arg: unknown): unknown[] {
    if (typeof arg === 'string') return parseArrayLiteral(arg);
    if (Array.isArray(arg) && arg.some((x) => typeof x === 'string')) return parseArrayLiteral(`{${arg.join(',')}}`);
    return Array.isArray(arg) ? arg : [];
}
