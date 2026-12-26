import type { ServiceRequest } from '../../../types';

/**
 * The request detail's one line on a completed job's fee (the server sends it to a finance:view holder only). A fee not booked
 * says what stops a booking, which is made only when the job completes.
 */
export const REQUEST_FEE_DESK_WORDS: Readonly<Record<NonNullable<ServiceRequest['feeOnDesk']>, string>> = Object.freeze({
    booked: 'The fee is on the treasury desk.',
    written_off: 'Written off on the treasury desk.',
    no_account: 'Not booked: no account for service fees is chosen in Accounts & rules.',
    account_unusable: 'Not booked: the account chosen for service fees in Accounts & rules is archived.',
    not_booked: 'Not booked when the job completed: Finances was off, no usable account for service fees was chosen, or the booking failed.',
    unknown: "Couldn't tell whether the fee is on the treasury desk.",
});
