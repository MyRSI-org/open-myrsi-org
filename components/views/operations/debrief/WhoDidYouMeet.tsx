import React, { useId } from 'react';
import type { HydratedOperation } from '../../../../types';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Panel from '../../../shared/ui/surface/Panel';
import { useEncounterSheet } from '../../intel/collection/useEncounterSheet';
import { opEncounterContext, opEncounterLine } from '../run/opEncounter';

/**
 * The debrief's "Who did you meet?": the one encounter gesture with the op's place and its end filled in, for a member
 * of the host org (an ally's member files at home) who may log one. Drawn on the debrief, not its dimmed preview. The
 * Intelligence directions, quieter: the head in plain words and, under it, the op it files from (its name, place and
 * times, what the sheet fills in), never an explainer.
 */
export default function WhoDidYouMeet({ operation, readOnly }: { operation: HydratedOperation; readOnly: boolean }) {
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const encounter = useEncounterSheet();
    const headId = useId();
    const host = !!currentUser?.organizationId && operation.organizationId === currentUser.organizationId;
    if (readOnly || !host || !encounter.may) return null;
    const line = opEncounterLine(operation, (iso) => fmt.time(iso));
    return (
        <Panel as="section" padding="none" aria-labelledby={headId} data-testid="debrief-who-met">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
                <span className="grid size-8 flex-none place-items-center rounded-[9px] border border-line bg-well" aria-hidden="true">
                    <i className="fa-solid fa-fingerprint text-[12px] text-accent" />
                </span>
                <div className="min-w-0 flex-[1_1_14rem]">
                    <h3 id={headId} className="text-[15px] font-semibold leading-snug text-accent">Who did you meet?</h3>
                    {line && <p className="mt-1 font-mono text-[12px] leading-[1.5] text-mute" data-testid="debrief-who-met-op">{line}</p>}
                </div>
                <ActionButton
                    variant="ghost"
                    size="sm"
                    icon={<i className="fa-solid fa-fingerprint" />}
                    onClick={() => encounter.open(opEncounterContext(operation, operation.activeEndTime ?? null))}
                    data-testid="debrief-log-encounter"
                >
                    Log an encounter
                </ActionButton>
            </div>
            {encounter.sheet}
        </Panel>
    );
}
