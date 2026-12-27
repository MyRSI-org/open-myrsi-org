import type { ServiceRequest } from '../../../types';

/**
 * The request detail's one line on a completed job's fee (the server sends it to a finance:view holder only). A fee not booked
 * says what stops a booking, which is made only when the job completes.
 */
export const REQUEST_FEE_DESK_WORDS: Readonly<Record<NonNullable<ServiceRequest['feeOnDesk']>, string>> = Object.freeze({
    booked: 'Fee booked to the treasury.',
    written_off: 'Fee written off.',
    no_account: 'Fee not booked: no service fee account set in Accounts & rules.',
    account_unusable: 'Fee not booked: the service fee account in Accounts & rules is archived.',
    not_booked: 'Fee not booked: Finances was off, no usable service fee account was set, or the booking failed.',
    unknown: "Couldn't load the fee status",
});
