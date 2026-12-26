import React, { useId } from 'react';
import { TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { roleKeyOf, weightWords, type SeatRoleWeight } from '../../../../lib/operations/splitBasis';
import { unlistedRoleMark } from './seatRoleMark';

export interface SeatRoleFieldProps {
    value: string;
    onChange: (next: string) => void;
    /** The org's seat-role list (`operationsConfig.seatRoles`); null or absent while it is unread. */
    roles: readonly SeatRoleWeight[] | null | undefined;
    /** The operation has closed: a seat's role is fixed then (the phase rules), so the field is not drawn. */
    closed?: boolean;
    placeholder?: string;
    'aria-label': string;
    className?: string;
    inputClassName?: string;
}

/**
 * A seat's role: the org's roles offered first, each with its weight, and any other words kept as typed. A role the
 * list does not hold is marked, since it weighs ×1 under By role weight. Used by the seat board's Add seat and the
 * create page's Elements and seats.
 */
export default function SeatRoleField({ value, onChange, roles, closed = false, placeholder, className, inputClassName, ...rest }: SeatRoleFieldProps) {
    const listId = useId();
    const markId = useId();
    if (closed) return null;
    const offered = roles && roles.length > 0 ? roles : null;
    const mark = unlistedRoleMark(value, roles);
    return (
        <div className={cx('flex flex-col gap-1 min-w-0', className)}>
            <TextInput
                value={value}
                onChange={(e) => onChange(e.target.value)}
                list={offered ? listId : undefined}
                placeholder={placeholder}
                aria-label={rest['aria-label']}
                aria-describedby={mark ? markId : undefined}
                autoComplete="off"
                className={inputClassName}
            />
            {offered && (
                <datalist id={listId} data-testid="seat-role-options">
                    {offered.map((r) => <option key={roleKeyOf(r.label)} value={r.label} label={weightWords(r.tenths)} />)}
                </datalist>
            )}
            {mark && <span id={markId} className="text-[11.5px] leading-[1.4] text-mute" data-testid="seat-role-unlisted">{mark}</span>}
        </div>
    );
}
