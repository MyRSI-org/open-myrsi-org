import React from 'react';
import type { UnitPage as UnitPageData } from '../../../../types';
import { useMembers } from '../../../../contexts/MembersContext';
import { sanitizeImageUrl } from '../../../../lib/imageUrl';
import CheckedTextField, { type TextCheck } from '../../../shared/CheckedTextField';
import { ActionButton } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { ENTER_CLASS } from '../record/recordFormat';

/**
 * A unit's four cosmetic fields, edited in place on its page. It stands where the unit's head stands while it is open. Each
 * field saves itself (a pause, Enter or leaving it; the logo link only on Enter or leaving it, once it is a whole https
 * image link) through `unit:update_details`, sending its own key and nothing else; the server decides who may and bounds
 * every field, and its words are the line's. The bounds are checked here first, so a blank name or an over-long motto is
 * said under the field and never sent. Structure (parent, lead, access, radio, order) stays with the admin's unit form.
 */
export const UNIT_NAME_MAX = 80;
export const UNIT_MOTTO_MAX = 120;
export const UNIT_DESCRIPTION_MAX = 2000;

const chars = (s: string) => Array.from(s).length;

const nameCheck: TextCheck = (t) => {
    const value = t.trim();
    if (value === '') return { value, problem: 'A unit needs a name.' };
    if (chars(value) > UNIT_NAME_MAX) return { value, problem: `A unit name is at most ${UNIT_NAME_MAX} characters.` };
    return { value, problem: null };
};
const mottoCheck: TextCheck = (t) => {
    const value = t.trim();
    return { value, problem: chars(value) > UNIT_MOTTO_MAX ? `A motto is at most ${UNIT_MOTTO_MAX} characters.` : null };
};
const descriptionCheck: TextCheck = (t) => {
    const value = t.trim();
    return { value, problem: chars(value) > UNIT_DESCRIPTION_MAX ? `A description is at most ${UNIT_DESCRIPTION_MAX.toLocaleString('en-GB')} characters.` : null };
};
const logoCheck: TextCheck = (t) => {
    const value = t.trim();
    if (value === '') return { value, problem: null };
    return { value, problem: sanitizeImageUrl(value) === null ? 'An https link to a png, jpg, gif, webp or avif image.' : null };
};

const orNull = (v: string): string | null => (v === '' ? null : v);

export default function UnitDetailsEditor({ unit, onSaved, onDone }: {
    unit: UnitPageData['unit'];
    /** After each save: the page reads itself again when nothing else will. */
    onSaved: () => void;
    onDone: () => void;
}) {
    const { updateUnitDetails } = useMembers();
    const save = (updates: Parameters<typeof updateUnitDetails>[1]) => updateUnitDetails(unit.id, updates).then(onSaved);
    const logo = unit.logoUrl && sanitizeImageUrl(unit.logoUrl) ? unit.logoUrl : null;
    return (
        <section
            aria-labelledby="unit-details-title"
            className={cx('flex flex-col gap-4 rounded-[13px] border border-accent-line bg-panel p-4 sm:p-5', ENTER_CLASS)}
            data-testid="unit-details-editor"
        >
            <div className="flex items-center justify-between gap-3">
                <h2 id="unit-details-title" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-accent">Unit details</h2>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onDone}>Done</ActionButton>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <CheckedTextField
                    id={`unit-${unit.id}-name`} label="Name" required record={unit.id} value={unit.name ?? ''} check={nameCheck}
                    maxLength={UNIT_NAME_MAX} send={(v) => save({ name: v })}
                />
                <CheckedTextField
                    id={`unit-${unit.id}-motto`} label="Motto" record={unit.id} value={unit.motto ?? ''} check={mottoCheck}
                    maxLength={UNIT_MOTTO_MAX} send={(v) => save({ motto: orNull(v) })}
                />
                <div className="md:col-span-2">
                    <CheckedTextField
                        id={`unit-${unit.id}-description`} label="Description" area record={unit.id} value={unit.description ?? ''} check={descriptionCheck}
                        maxLength={UNIT_DESCRIPTION_MAX} send={(v) => save({ description: orNull(v) })}
                    />
                </div>
                <div className="flex items-start gap-3 md:col-span-2">
                    <div className="mt-6 flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-accent-line bg-accent-soft">
                        {logo
                            ? <img src={logo} className="size-full object-cover" alt="" referrerPolicy="no-referrer" />
                            : <i aria-hidden="true" className="fa-solid fa-shield-halved text-accent" />}
                    </div>
                    <div className="min-w-0 flex-1">
                        <CheckedTextField
                            id={`unit-${unit.id}-logo`} label="Logo link" sendOn="leave" record={unit.id} value={unit.logoUrl ?? ''} check={logoCheck}
                            placeholder="https://" send={(v) => save({ logoUrl: orNull(v) })}
                        />
                    </div>
                </div>
            </div>
        </section>
    );
}
