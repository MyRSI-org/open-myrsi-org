import React, { useMemo } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { Field, Segmented } from '../../../shared/ui';
import { MemberPick } from '../../government/justice/justicePickers';
import { BEHALF_ME, type Behalf } from './behalf';

const NONE: readonly number[] = Object.freeze([]);

/**
 * On whose behalf, for Request a withdrawal and Record a deposit. Me by default; Someone else opens the searchable member
 * pick (a name or a handle) over the org's directory less the viewer, a Client (by the system Client ROLE ID) and a member
 * who has left. With the Client role unplaced nobody else is offered. The list says when it may not hold every member. The
 * server checks the id again (assertCounterpartyInOrg).
 */
export default function BehalfPick({ selfId, selfName, value, onChange, name, error }: {
    selfId: number | null;
    selfName: string;
    value: Behalf;
    onChange: (next: Behalf) => void;
    name: string;
    /** The dialog's problem with the choice (Someone else, nobody picked), shown once it has tried to send. */
    error?: string | null;
}) {
    const { members, usersMeta } = useMembers();
    const { orgMeta } = useData();
    const clientRoleId = orgMeta?.clientRoleId;
    const placed = typeof clientRoleId === 'number';
    const pool = useMemo(
        () => (placed ? members.filter((m) => m.id !== selfId && !m.departedAt && m.roleId !== clientRoleId) : []),
        [members, selfId, clientRoleId, placed],
    );
    return (
        <div className="flex flex-col gap-2.5" data-testid={`${name}-behalf`}>
            <Field label="On whose behalf" control={false}>
                <Segmented
                    label="On whose behalf"
                    options={[{ value: 'me', label: `Me · ${selfName}` }, { value: 'other', label: 'Someone else' }]}
                    value={value.other ? 'other' : 'me'}
                    onChange={(v) => onChange(v === 'other' ? { other: true, id: value.id } : BEHALF_ME)}
                />
            </Field>
            {value.other && (
                <MemberPick
                    members={pool}
                    mayBeCut={!usersMeta || usersMeta.saturated}
                    exclude={NONE}
                    value={value.id}
                    onPick={(id) => onChange({ other: true, id })}
                    label="Who"
                    name={`${name}-member`}
                    testId={`${name}-member`}
                />
            )}
            {value.other && error && <p className="text-[12px] text-risk" role="alert" data-testid={`${name}-behalf-problem`}>{error}</p>}
        </div>
    );
}
