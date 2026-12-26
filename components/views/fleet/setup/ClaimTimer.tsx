import React, { useState } from 'react';
import { ActionButton, Field, Modal, MonoLabel, Segmented, TextInput } from '../../../shared/ui';
import { useConfig } from '../../../../contexts/ConfigContext';
import { CLAIM_DAYS_MAX, CLAIM_DAYS_MIN } from '../../../../lib/fleet/loans';
import { useFleetAct } from '../useFleetAct';
import { claimTimerWords } from '../maintenance/maintenanceModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * Setup's claim timer: "Insurance claims take N days", or settled by hand. The value is the org's `settings`
 * `fleetConfig` (ConfigContext; stripSecrets keeps `{ claimDays }` alone); the write is `fleet:set_claim_timer { days |
 * null }` (fleet:manage, the caller's gate: Setup is fleet:manage's and this is drawn only with it). 1 to 90 days;
 * anything else is the server's CLAIM_DAYS, in its words. A claim already open keeps the date it opened with.
 */
export default function ClaimTimer() {
    const { fleetConfig } = useConfig();
    const { act, busy } = useFleetAct();
    // The value this page just wrote, until `main` carries the row back (settings_update re-reads it).
    const [saved, setSaved] = useState<{ days: number | null } | null>(null);
    const [open, setOpen] = useState(false);
    const days = saved ? saved.days : (fleetConfig?.claimDays ?? null);
    const save = (next: number | null) => {
        void act('claim-timer', 'fleet:set_claim_timer', { days: next }, 'Saved.').then((res) => {
            if (res === null) return;
            setSaved({ days: next });
            setOpen(false);
        });
    };
    return (
        <section aria-labelledby="claim-timer-head" className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-line bg-panel px-5 py-4" data-testid="claim-timer">
            <MonoLabel as="h2" id="claim-timer-head" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Insurance claims</MonoLabel>
            <p className="min-w-0 flex-1 text-[14px] text-ink" data-claim-days={days ?? 'none'}>{claimTimerWords(days)}</p>
            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setOpen(true)} data-action="claim-timer">Change</ActionButton>
            {open && <ClaimTimerDialog days={days} busy={busy === 'claim-timer'} onClose={() => setOpen(false)} onSave={save} />}
        </section>
    );
}

export function ClaimTimerDialog({ days, busy, onClose, onSave }: { days: number | null; busy: boolean; onClose: () => void; onSave: (days: number | null) => void }) {
    const discardQuestion = useDiscardQuestion();
    const [mode, setMode] = useState<'timer' | 'hand'>(days === null ? 'hand' : 'timer');
    const [text, setText] = useState(String(days ?? 7));
    const dirty = mode !== (days === null ? 'hand' : 'timer') || text !== String(days ?? 7);
    const n = Number(text);
    const valid = Number.isInteger(n) && n >= CLAIM_DAYS_MIN && n <= CLAIM_DAYS_MAX;
    const ready = mode === 'hand' || valid;
    return (
        <Modal open onClose={onClose} title="Insurance claims" size="confirm" dirty={dirty} confirmDiscard={discardQuestion}
            onSubmit={() => { if (ready) onSave(mode === 'hand' ? null : n); }}
            footer={(
                <>
                    <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="primary" loading={busy} disabled={!ready} data-testid="claim-timer-save">Save</ActionButton>
                </>
            )}>
            <div className="flex flex-col gap-4">
                <Field label="How a claim settles" control={false}>
                    <Segmented label="How a claim settles" value={mode} onChange={(v) => setMode(v as 'timer' | 'hand')} data-testid="claim-timer-mode"
                        options={[{ value: 'timer', label: 'On a timer' }, { value: 'hand', label: 'By hand' }]} />
                </Field>
                {mode === 'timer' && (
                    <Field label="Days a claim takes" required hint={`${CLAIM_DAYS_MIN} to ${CLAIM_DAYS_MAX} days.`}>
                        <TextInput type="number" inputMode="numeric" min={CLAIM_DAYS_MIN} max={CLAIM_DAYS_MAX} value={text} onChange={(e) => setText(e.target.value)} data-testid="claim-timer-days" />
                    </Field>
                )}
                <p className="text-[12.5px] text-mute">A claim already open keeps its date.</p>
            </div>
        </Modal>
    );
}
