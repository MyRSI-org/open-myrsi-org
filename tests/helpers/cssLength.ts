/**
 * A layer's offset as the browser works it out: a CSS length of px and rem, `calc()`, `max()` and `min()` over custom
 * properties, evaluated to px (1rem = 16px) with the values given for the properties (a property not given takes its
 * `var()` fallback, and one with neither throws). A test reads a class's arbitrary value off the rendered element and asks
 * where the layer sits for a phone's inset and the bottom bar's height, rather than pinning the class's spelling.
 */
export function cssPx(expr: string, vars: Readonly<Record<string, number>>): number {
    const src = expr.replace(/\s+/g, '');
    let i = 0;
    const fail = (why: string): never => { throw new Error(`${why} at ${i} in ${expr}`); };
    const eat = (s: string) => { if (src.startsWith(s, i)) { i += s.length; return true; } return false; };

    const args = (): number[] => {
        const out = [sum()];
        while (eat(',')) out.push(sum());
        if (!eat(')')) fail('expected )');
        return out;
    };
    const term = (): number => {
        if (eat('calc(')) { const [v] = args(); return v; }
        if (eat('max(')) return Math.max(...args());
        if (eat('min(')) return Math.min(...args());
        if (eat('(')) { const [v] = args(); return v; }
        if (eat('var(')) {
            const name = /^--[\w-]+/.exec(src.slice(i))?.[0] ?? fail('expected a property name');
            i += name.length;
            if (name in vars) {
                if (eat(',')) { let depth = 0; while (i < src.length && !(depth === 0 && src[i] === ')')) { if (src[i] === '(') depth++; if (src[i] === ')') depth--; i++; } }
                if (!eat(')')) fail('expected )');
                return vars[name];
            }
            if (!eat(',')) fail(`no value for ${name}`);
            const [v] = args();
            return v;
        }
        const m = /^(-?\d+(?:\.\d+)?)(px|rem)?/.exec(src.slice(i)) ?? fail('expected a length');
        i += m[0].length;
        return Number(m[1]) * (m[2] === 'rem' ? 16 : 1);
    };
    function sum(): number {
        let v = term();
        for (;;) {
            if (eat('+')) v += term();
            else if (eat('-')) v -= term();
            else return v;
        }
    }
    const v = sum();
    if (i !== src.length) fail('trailing text');
    return v;
}

/** The arbitrary value of the element's first class `<prefix>[...]` (e.g. `bottom-` → `max(...)`), or null. */
export function arbitraryValue(el: Element, prefix: string): string | null {
    for (const c of el.classList) {
        if (c.startsWith(`${prefix}[`) && c.endsWith(']')) return c.slice(prefix.length + 1, -1);
    }
    return null;
}
