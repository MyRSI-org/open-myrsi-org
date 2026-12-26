import React from 'react';
import { cx } from '../../shared/ui/surface/cx';
import type { TokenChip } from './queryWords';

// =============================================================================
// The query's tokens as chips: TYPE · SHIPS, PHRASE · “aaron halo”, HANDLE · Okonkwo, SINCE · 1 Mar. A token the search does
// not read is drawn marked, AS WORDS, never dropped. Drawn under the field only while the query holds a token; plain words are
// the field's own.
// =============================================================================

const TONE: Readonly<Record<TokenChip['tone'], string>> = {
    info: 'border-info/35 bg-info/10 text-info',
    accent: 'border-accent-line bg-accent-soft text-accent',
    ok: 'border-ok/35 bg-ok/10 text-ok',
    warn: 'border-warn/35 bg-warn/10 text-warn',
    unknown: 'border-dashed border-line text-mute',
};

export default function QueryField({ chips }: { chips: readonly TokenChip[] }) {
    if (chips.length === 0) return null;
    return (
        <ul aria-label="How the search reads" className="flex flex-wrap items-center gap-[7px]" data-testid="search-tokens">
            {chips.map((c) => (
                <li
                    key={c.key}
                    data-token={c.tone === 'unknown' ? 'unknown' : c.label.toLowerCase()}
                    className={cx('rounded-[6px] border px-[9px] py-[7px] font-mono text-[9.5px] font-semibold uppercase leading-none tracking-[0.06em]', TONE[c.tone])}
                >
                    {c.label} · <span className={c.tone === 'info' ? undefined : 'normal-case'}>{c.value}</span>
                </li>
            ))}
        </ul>
    );
}
