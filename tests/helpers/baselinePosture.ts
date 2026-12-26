// The file lands one of two postures and the database says which (its header). A block that asks the setting without the mark
// is no posture block here: its statements land in both end states, where the guards that read the closed one refuse them.
// `baselineEndState` keeps the blocks of one posture and drops the other's, so a guard can hold BOTH end states: what "060
// applied here" lands and what v15 and 001 to 059 run on. Comments go first, so prose about a posture can never stand in for
// its block. What each end state DOES to a database is proved on PGlite.

export type BaselinePosture = 'open' | 'closed';

/** 060's mark as a block of the baseline reads it, in one line. */
export const BASELINE_MARK_READ = "EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = to_regclass('public.organizations') AND p.polname = 'deny_all' "
    + "AND obj_description(p.oid, 'pg_policy') = 'v16 keyless (060): no browser reads this table')";
/** The condition of a block that opens: the top said open, and the mark does not stand now. */
export const BASELINE_OPEN_IF = `IF current_setting('myrsi.baseline_posture', true) = 'open' AND NOT ${BASELINE_MARK_READ} THEN`;

/** The indent and the posture of a posture block's first line, else null. */
function head(line: string): { indent: string; posture: BaselinePosture } | null {
    const m = /^( *)(IF .* THEN)$/.exec(line);
    if (!m) return null;
    if (m[2] === BASELINE_OPEN_IF || m[2] === 'IF v_open THEN') return { indent: m[1], posture: 'open' };
    return m[2] === 'IF v_closed THEN' ? { indent: m[1], posture: 'closed' } : null;
}

/**
 * The file without its `--` comments, string literals kept whole (one of its NOTICEs opens with dashes, and a literal cut
 * there would leave the rest of its block unread). A dollar-quoted body is read as code: its own comments go too.
 */
export function baselineCode(sql: string): string {
    const src = sql.replace(/\r\n/g, '\n');
    let out = '';
    for (let i = 0; i < src.length;) {
        const c = src[i];
        if (c === '-' && src[i + 1] === '-') {
            const nl = src.indexOf('\n', i);
            i = nl < 0 ? src.length : nl;
        } else if (c === "'" || c === '"') {
            let j = i + 1;
            while (j < src.length && !(src[j] === c && src[j + 1] !== c)) j += src[j] === c ? 2 : 1;
            out += src.slice(i, j + 1);
            i = j + 1;
        } else {
            out += c;
            i++;
        }
    }
    return out.split('\n').map(l => l.trimEnd()).join('\n');
}

/** The code of `sql` with the blocks of `posture` kept and the other posture's dropped, and how many of each it holds. */
export function readBaselinePosture(sql: string, posture: BaselinePosture): { text: string; kept: number; dropped: number } {
    const lines = baselineCode(sql).split('\n');
    const out: string[] = [];
    let kept = 0;
    let dropped = 0;
    for (let i = 0; i < lines.length; i++) {
        const block = head(lines[i]);
        if (!block) { out.push(lines[i]); continue; }
        const close = lines.findIndex((l, j) => j > i && l === `${block.indent}END IF;`);
        if (close < 0) throw new Error(`rls-baseline.sql: a posture block never closes: ${lines[i].trim()}`);
        // An ELSE at the same depth would hold the other posture's statements unread.
        if (lines.slice(i, close).some(l => l.startsWith(`${block.indent}ELS`))) throw new Error(`rls-baseline.sql: a posture block has an ELSE: ${lines[i].trim()}`);
        if (block.posture === posture) {
            kept++;
            out.push(...lines.slice(i + 1, close));
        } else dropped++;
        i = close;
    }
    return { text: out.join('\n'), kept, dropped };
}

/** The code `posture` runs. */
export const baselineEndState = (sql: string, posture: BaselinePosture): string => readBaselinePosture(sql, posture).text;
