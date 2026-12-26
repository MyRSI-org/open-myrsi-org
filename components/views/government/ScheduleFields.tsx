import React from 'react';
import { Field, TextInput } from '../../shared/ui';
import { WINDOW_LABELS, entryZoneLabel, type ScheduleDraft, type WindowKey, type WindowProblems } from './electionView';

interface ScheduleFieldsProps {
    /** The windows to show, in lifecycle order. */
    keys: readonly WindowKey[];
    values: ScheduleDraft;
    onChange: (key: WindowKey, value: string) => void;
    problems: WindowProblems;
    disabled?: boolean;
}

const CLEAR = 'flex-none size-[42px] rounded-lg border border-line bg-ghost text-dim hover:text-ink hover:border-line-strong transition-[color,border-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/**
 * The election windows as datetime inputs (browser-local wall time, stored as ISO). Shared by
 * "Call an election" and "Edit schedule" so both say the same thing and refuse the same things.
 * A window left empty is a step a person takes by hand; the clear button empties one. The zone
 * the times are typed in is named above them: the browser's, which can differ from the zone
 * preference the page shows times in.
 *
 * No `min` on the inputs: a stored window that has already passed (a flagged election) would
 * then stop the browser submitting an edit to a different window. "In the future" is judged by
 * scheduleProblems, and only for the windows a person changed.
 */
const ScheduleFields: React.FC<ScheduleFieldsProps> = ({ keys, values, onChange, problems, disabled = false }) => {
    const zone = entryZoneLabel();
    return (
        <div className="space-y-3">
            {zone && <p className="text-[12px] text-mute" data-testid="schedule-zone">Times in {zone}</p>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {keys.map((key) => (
                    <Field key={key} label={WINDOW_LABELS[key]} error={problems[key]}>
                        <div className="flex items-stretch gap-2">
                            <TextInput
                                type="datetime-local"
                                value={values[key]}
                                onChange={(e) => onChange(key, e.target.value)}
                                disabled={disabled}
                                className="min-w-0"
                                data-window={key}
                            />
                            {values[key] && !disabled && (
                                <button
                                    type="button"
                                    onClick={() => onChange(key, '')}
                                    aria-label={`Clear ${WINDOW_LABELS[key].toLowerCase()}`}
                                    className={CLEAR}
                                >
                                    <i className="fa-solid fa-xmark text-[12px]" aria-hidden="true" />
                                </button>
                            )}
                        </div>
                    </Field>
                ))}
            </div>
        </div>
    );
};

export default ScheduleFields;
