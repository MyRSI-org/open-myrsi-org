import React, { useEffect, useState } from 'react';
import StandingMark from '../../../shared/ui/surface/StandingMark';
import type { IntelIndexRow } from '../../../../lib/intelReads';
import IntelSubjectChip from '../../intel/IntelSubjectChip';
import { ActionButton, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';

/**
 * The case file's screening panel: the subject looked up in Intelligence by their handle, as this reader (the Index
 * answers only what they may see), drawn as the SubjectChip with its peek and link, and the threat assessment as the
 * StandingMark. Mounted only for an `intel:view` reader with Intelligence open to them (the caller's gate); a lookup
 * that failed says so, never "nothing on file". Replaces v15's dossier panel (retired).
 */
type Look = { status: 'loading' } | { status: 'error' } | { status: 'none' } | { status: 'found'; row: IntelIndexRow };

export interface CaseScreeningProps {
    handle: string;
    find: (handle: string) => Promise<IntelIndexRow | null>;
}

export default function CaseScreening({ handle, find }: CaseScreeningProps) {
    const [look, setLook] = useState<{ key: string; look: Look } | null>(null);
    const [nonce, setNonce] = useState(0);
    const key = `${handle}\u0000${nonce}`;
    useEffect(() => {
        if (handle.trim() === '') return undefined;
        let live = true;
        find(handle).then(
            (row) => { if (live) setLook({ key, look: row ? { status: 'found', row } : { status: 'none' } }); },
            () => { if (live) setLook({ key, look: { status: 'error' } }); },
        );
        return () => { live = false; };
    }, [handle, find, key]);
    if (handle.trim() === '') return null;
    const now: Look = look && look.key === key ? look.look : { status: 'loading' };
    return (
        <section aria-label="Screening" data-testid="case-screening" className="rounded-xl border border-line bg-panel p-4" data-capture="classified">
            <h2 className="mb-3 font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">Screening</h2>
            {now.status === 'loading' && <SkeletonRows rows={1} bar="h-9 rounded-[8px]" label="Checking Intelligence" delay={SKELETON_DELAY_MS} />}
            {now.status === 'error' && (
                <p className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-warn" data-testid="case-screening-failed">
                    <span>{"Couldn't check Intelligence."}</span>
                    <ActionButton variant="link" size="sm" onClick={() => setNonce((n) => n + 1)}>Try again</ActionButton>
                </p>
            )}
            {now.status === 'none' && <p className="text-[12.5px] text-mute" data-testid="case-screening-none">{`No Intelligence records for ${handle}.`}</p>}
            {now.status === 'found' && (
                <div className="flex flex-wrap items-center justify-between gap-3" data-testid="case-screening-found">
                    <IntelSubjectChip
                        density="row"
                        subject={{ id: now.row.id, handle: now.row.handle, kind: now.row.kind, standing: now.row.word, meta: now.row.records === 1 ? '1 record' : `${now.row.records} records` }}
                    />
                    <StandingMark standing={now.row.word} size="md" />
                </div>
            )}
        </section>
    );
}
