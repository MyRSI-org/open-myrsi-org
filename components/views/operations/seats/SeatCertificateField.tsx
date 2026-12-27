import React from 'react';
import { MonoLabel, Select } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { SeatCertificateOption } from './useSeatCertificates';

/**
 * Needs a certificate: none, or one of the org's. It warns and ranks and refuses nobody, so it is a plain pick with no bar to
 * explain. The caller draws it only while the Academy is on and the org has a certificate.
 */
export default function SeatCertificateField({ value, onChange, options, seat, className }: {
    value: number | null | undefined;
    onChange: (certificationId: number | null) => void;
    options: readonly SeatCertificateOption[];
    /** The seat it is for, for the control's name. */
    seat: string;
    className?: string;
}) {
    return (
        <label className={cx('flex flex-wrap items-center gap-x-2.5 gap-y-1.5 min-w-0', className)}>
            <MonoLabel size="xs" tone="faint" className="shrink-0 tracking-[0.12em]">Certificate required</MonoLabel>
            <Select
                value={value ?? ''}
                onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
                aria-label={`Certificate required: ${seat}`}
                data-testid="seat-certificate-field"
                className="min-w-0 flex-1 basis-[150px] py-1.5"
            >
                <option value="">None</option>
                {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
        </label>
    );
}
