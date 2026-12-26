/** A ship's crew in words ("2 of 4 crew", or "2 crew" where the model's crew is not known): CrewRing's label. */
export const crewWords = (have: number, of: number | null): string =>
    of === null ? `${have.toLocaleString('en-GB')} crew` : `${have.toLocaleString('en-GB')} of ${of.toLocaleString('en-GB')} crew`;
