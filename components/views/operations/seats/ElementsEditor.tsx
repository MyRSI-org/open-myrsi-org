import React from 'react';
import { ActionButton, MonoLabel, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { blankElement, newKey, seatCountOf, type ElementDraft } from '../create/createModel';
import type { SeatRoleWeight } from '../../../../lib/operations/splitBasis';
import SeatRoleField from './SeatRoleField';
import SeatCertificateField from './SeatCertificateField';
import type { SeatCertificateOption } from './useSeatCertificates';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

export interface ElementsEditorProps {
    elements: ElementDraft[];
    onChange: (next: ElementDraft[]) => void;
    /** The org's seat-role list, offered first in each seat's role field; null or absent while unread. */
    seatRoles?: readonly SeatRoleWeight[] | null;
    /** What a seat may ask for; null or absent (the Academy off, no certificates): the picker is not drawn. */
    certificates?: readonly SeatCertificateOption[] | null;
}

/**
 * The create page's "What you need" (canvas 1i, step 3): the order's elements and their seats — "positions
 * are roles, seats are chairs". An element with no named seats is a seat of its own. Members claim the
 * seats once the operation is published; the caps are operation:create's (30 × 30).
 */
export default function ElementsEditor({ elements, onChange, seatRoles = null, certificates = null }: ElementsEditorProps) {
    const seats = seatCountOf(elements);
    const set = (key: string, patch: Partial<ElementDraft>) => onChange(elements.map((e) => (e.key === key ? { ...e, ...patch } : e)));
    const remove = (key: string) => onChange(elements.filter((e) => e.key !== key));
    const canAddElement = elements.length < OPERATION_TEXT_LIMITS.elements;

    return (
        <div className="flex flex-col gap-3" data-testid="elements-editor">
            <div className="flex items-center gap-3">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Elements and seats</MonoLabel>
                <MonoLabel size="xs" tone={seats > 0 ? 'mute' : 'faint'}>{elements.length ? `${seats} seat${seats === 1 ? '' : 's'}` : 'None yet'}</MonoLabel>
            </div>
            {elements.length === 0 && (
                <p className="text-[12.5px] text-dim">Add an element, a ship, a wing, a medical team, and the seats members will claim.</p>
            )}
            <ul className="flex flex-col gap-2.5">
                {elements.map((el, i) => (
                    <li key={el.key} className="rounded-[11px] border border-line bg-panel" data-testid="element-draft">
                        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-line-2">
                            <i className={cx('fa-solid', el.seats.length ? 'fa-rocket' : 'fa-users', 'text-[12px] text-mute')} aria-hidden="true" />
                            <TextInput
                                value={el.label}
                                onChange={(e) => set(el.key, { label: e.target.value })}
                                maxLength={60}
                                aria-label={`Element ${i + 1} name`}
                                autoComplete="off"
                                className="py-2 font-semibold uppercase"
                            />
                            <button
                                type="button"
                                onClick={() => remove(el.key)}
                                aria-label={`Remove ${el.label || `element ${i + 1}`}`}
                                className={cx('shrink-0 size-8 rounded-lg text-dim hover:text-risk hover:bg-ghost', FOCUS)}
                            >
                                <i className="fa-solid fa-xmark" aria-hidden="true" />
                            </button>
                        </div>
                        <div className="px-3.5 py-2.5 flex flex-col gap-2">
                            {el.seats.length === 0 && (
                                <p className="text-[12px] text-dim">No named seats: the element is one seat.</p>
                            )}
                            {el.seats.length === 0 && certificates && (
                                <SeatCertificateField
                                    value={el.requiredCertificationId}
                                    onChange={(id) => set(el.key, { requiredCertificationId: id ?? undefined })}
                                    options={certificates}
                                    seat={el.label || `element ${i + 1}`}
                                />
                            )}
                            {el.seats.map((seat, j) => (
                                // Top-aligned so the role's "not in your list" line sits under its box; the chair and the cross
                                // keep to the boxes' middle.
                                <React.Fragment key={seat.key}>
                                <div className="flex items-start gap-2">
                                    <i className="fa-solid fa-chair mt-[11px] text-[10px] text-faint w-3.5 text-center" aria-hidden="true" />
                                    <TextInput
                                        value={seat.label}
                                        onChange={(e) => set(el.key, { seats: el.seats.map((s) => (s.key === seat.key ? { ...s, label: e.target.value } : s)) })}
                                        maxLength={60}
                                        aria-label={`Seat ${j + 1} of ${el.label || `element ${i + 1}`}`}
                                        autoComplete="off"
                                        className="py-1.5"
                                    />
                                    <SeatRoleField
                                        value={seat.role}
                                        onChange={(role) => set(el.key, { seats: el.seats.map((s) => (s.key === seat.key ? { ...s, role } : s)) })}
                                        roles={seatRoles}
                                        placeholder="Role"
                                        aria-label={`Role of seat ${j + 1}`}
                                        className="w-[40%] shrink-0"
                                        inputClassName="py-1.5"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => set(el.key, { seats: el.seats.filter((s) => s.key !== seat.key) })}
                                        aria-label={`Remove seat ${seat.label || j + 1}`}
                                        className={cx('shrink-0 mt-0.5 size-7 rounded-md text-dim hover:text-risk hover:bg-ghost', FOCUS)}
                                    >
                                        <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                    </button>
                                </div>
                                {certificates && (
                                    <SeatCertificateField
                                        value={seat.requiredCertificationId}
                                        onChange={(id) => set(el.key, { seats: el.seats.map((s) => (s.key === seat.key ? { ...s, requiredCertificationId: id ?? undefined } : s)) })}
                                        options={certificates}
                                        seat={seat.label || `seat ${j + 1}`}
                                        className="pl-[22px] pr-9"
                                    />
                                )}
                                </React.Fragment>
                            ))}
                            {el.seats.length < OPERATION_TEXT_LIMITS.seatsPerElement && (
                                <ActionButton
                                    variant="link"
                                    size="sm"
                                    className="self-start"
                                    icon={<i className="fa-solid fa-plus" />}
                                    onClick={() => set(el.key, { seats: [...el.seats, { key: newKey(), label: `Seat ${el.seats.length + 1}`, role: '' }] })}
                                >
                                    Add a seat
                                </ActionButton>
                            )}
                        </div>
                    </li>
                ))}
            </ul>
            {canAddElement && (
                <button
                    type="button"
                    onClick={() => onChange([...elements, blankElement(elements.length)])}
                    className={cx('flex items-center justify-center gap-2 rounded-[11px] border border-dashed border-line-strong px-3 py-3 text-[12px] font-semibold text-mute hover:border-accent-line hover:text-ink transition-colors', FOCUS)}
                >
                    <i className="fa-solid fa-plus text-[11px]" aria-hidden="true" /> Add an element
                </button>
            )}
        </div>
    );
}
