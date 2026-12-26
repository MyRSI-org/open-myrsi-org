import React from 'react';
import { MonoLabel, Segmented } from '../../../shared/ui';
import type { OrderScope } from '../plan/orderWrite';
import { SERIES_SCOPE_WORDS, type SeriesSaveLine } from './shellModel';

/**
 * "This one | The series" (canvas 1j's EDIT; no new dialog): on the order's tabs that hold the brief, for whoever may edit the series.
 * It decides what the order's own editors reach (plan/orderWrite.ts), and says so before the press. A series edit's answer stays here,
 * each instance it could not save named.
 */
export default function SeriesScopeBar({ scope, onScope, saved }: { scope: OrderScope; onScope: (next: OrderScope) => void; saved: SeriesSaveLine | null }) {
    return (
        <div className="rounded-[13px] border border-line bg-panel px-[18px] py-3" data-testid="series-scope" data-scope={scope}>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
                <MonoLabel size="xs" tone="accent" weight="bold" className="tracking-[0.16em]">Editing</MonoLabel>
                <Segmented
                    label="What an edit reaches"
                    size="sm"
                    value={scope}
                    onChange={(v) => onScope(v === 'series' ? 'series' : 'one')}
                    options={[{ value: 'one', label: 'This one' }, { value: 'series', label: 'The series' }]}
                />
                <p className="min-w-0 flex-1 basis-[220px] text-[12.5px] leading-snug text-mute" data-testid="series-scope-words">{SERIES_SCOPE_WORDS[scope]}</p>
            </div>
            {saved && <p role="status" className="mt-2 text-[12px] text-ok" data-testid="series-saved">{saved.said}</p>}
            {saved && saved.failed.length > 0 && (
                <ul role="alert" className="mt-1.5 flex flex-col gap-1 text-[12px] leading-snug text-risk" data-testid="series-failed">
                    {saved.failed.map((line) => <li key={line}>{line}</li>)}
                </ul>
            )}
        </div>
    );
}
