/**
 * What recording a departure does, in the words a screen states BEFORE the one confirm. The same list for the record's
 * "Record a departure" and Onboarding's Part ways, so the two never disagree with each other or with the act
 * (`lib/db/departure.ts recordDeparture`): the Client role, the unit, the seats and holdings, the duty shift, the
 * bookings ahead, the voice rooms and crafting offers, the cases they own released to nobody, the unit lead and People
 * Ops told, nothing anonymised, and what a return is: a client, with nothing the org granted given back.
 */
/** A departed member's return, in words (the record's departure, the roster's departed list). */
export const DEPARTED_RETURN_LINE = 'If they sign in again, they come back as a client. What the org gave them does not come back.';

export const DEPARTURE_CONSEQUENCES: readonly string[] = Object.freeze([
    'Their access ends now: they move to the Client role.',
    'They leave their unit, their positions, any Government seat and their duty shift.',
    'Hull bookings ahead, voice rooms and crafting offers of theirs are cancelled.',
    'Cases they own go back to Unclaimed.',
    'Their unit lead and People Ops are told.',
    'Their name, handle and record stay. Nothing is anonymised.',
    DEPARTED_RETURN_LINE,
]);

/** Part ways by someone who may not record a departure: the verdict now, the departure owed. */
export const DEPARTURE_OWED_LINE = 'The verdict is recorded now. Their departure waits for someone who may record departures, and their access ends when it is recorded.';
