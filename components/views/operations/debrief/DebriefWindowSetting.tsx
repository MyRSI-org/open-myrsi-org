import React, { useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useOperationsConfig } from '../../../../contexts/OperationsContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Field, { TextInput } from '../../../shared/ui/surface/Field';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import { DEBRIEF_LOCK_DAYS } from '../../../../lib/operations/phase';
import { DEBRIEF_WINDOW_WORDS, debriefWindowOf } from './debriefModel';
import { refusalWords } from './debriefClient';

/**
 * Admin Console › Modules › Operations — "Debrief window": how many days a closed operation's debrief stays
 * open, 7 to 60, 14 by default. It writes `admin:update_operations_config` (admin:config:features — the
 * Modules page's own gate) and then refreshes `main`, which carries the org's `operationsConfig` back. A
 * number someone knows exactly is typed, never slid. It applies to operations that close from then on: a
 * debrief already open keeps the lock it was given at close. It sits nested under the Operations row
 * (console/modules/moduleSettings.tsx).
 *
 * What it says the window is NOW is only what it knows. The window rides the bundle for
 * operations:view holders only (api/query.ts GATED_BUNDLE_SLICES): for them a bundle without one means
 * the org never set it, so the default holds; an admin without operations:view is never sent it, and
 * is told nothing about it — until they save one, when the server's answer is the window.
 */
export default function DebriefWindowSetting() {
    const { hasPermission } = useAuth();
    const { rpcAction, refreshMainState } = useData();
    const operationsConfig = useOperationsConfig();
    const { addToast } = useNotification();
    const sentTheWindow = typeof hasPermission === 'function' && hasPermission('operations:view');
    const [saved, setSaved] = useState<number | null>(null);
    const current: number | null = operationsConfig?.debriefLockDays ?? saved ?? (sentTheWindow ? DEBRIEF_LOCK_DAYS.default : null);
    const [draft, setDraft] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const value = draft ?? (current === null ? '' : String(current));
    const days = debriefWindowOf(value);
    const invalid = draft !== null && days === null;
    const changed = days !== null && days !== current;

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if (saving || days === null || !changed) return;
        setSaving(true);
        setError(null);
        try {
            const res = await rpcAction('admin:update_operations_config', { debriefLockDays: days }) as { debriefLockDays?: unknown } | null | undefined;
            setSaved(typeof res?.debriefLockDays === 'number' ? res.debriefLockDays : days);
            await refreshMainState();
            setDraft(null);
            addToast('Debrief window saved', null, '', { variant: 'success', description: `Debriefs now lock ${days} days after an operation closes.` });
        } catch (err) {
            setError(refusalWords(err));
        } finally {
            setSaving(false);
        }
    };

    // Nested under the Operations row on Admin Console › Modules, drawn like the row's sibling field there (Duty shifts'
    // Quiet after): the nesting draws the rule, the number sits in a 96px box with Save beside it. The kit input is full
    // width, so its box sets the width (a className width loses to the input's own).
    return (
        <form onSubmit={save} data-testid="debrief-window" aria-label="Debrief window">
            <MonoLabel as="h4" size="xs" weight="bold" tone="dim" className="tracking-[0.16em]">Debrief window</MonoLabel>
            <p className="mt-1.5 text-[12px] leading-[1.5] text-mute">
                How long a closed operation&apos;s debrief stays open. After it, nothing in the debrief can be edited.
            </p>
            {current !== null && (
                <p className="mt-1 text-[12px] leading-[1.5] text-ink-2" data-testid="debrief-window-now">
                    Now: debriefs lock {current} days after an operation closes.
                </p>
            )}
            <Field
                label="Days"
                hint={`${DEBRIEF_LOCK_DAYS.min} to ${DEBRIEF_LOCK_DAYS.max}. Applies to operations that close after you save.`}
                error={error ?? (invalid ? DEBRIEF_WINDOW_WORDS : undefined)}
                className="mt-3 max-w-[460px]"
            >
                <div className="flex items-center gap-3">
                    <div className="w-24">
                        <TextInput
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            value={value}
                            onChange={(ev) => { setDraft(ev.target.value); setError(null); }}
                            className="tabular-nums"
                        />
                    </div>
                    <ActionButton type="submit" size="sm" className="max-md:min-h-11" loading={saving} disabled={!changed}>Save</ActionButton>
                </div>
            </Field>
        </form>
    );
}
