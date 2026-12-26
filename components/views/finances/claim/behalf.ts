// The On whose behalf choice of Request a withdrawal and Record a deposit, held by the dialog (BehalfPick draws it).

/** On whose behalf: Me, or Someone else with the member picked (null until one is). The dialog holds it, so it can refuse. */
export type Behalf = { readonly other: boolean; readonly id: number | null };
export const BEHALF_ME: Behalf = Object.freeze({ other: false, id: null });
/** Someone else with nobody picked is never sent as the viewer's own: the dialog refuses it in these words. */
export const behalfProblem = (b: Behalf): string | null => (b.other && b.id === null ? 'Pick who it is for.' : null);
/** The counterparty to send: the member picked under Someone else, else nobody (the viewer's own). */
export const behalfIdOf = (b: Behalf): number | undefined => (b.other && b.id !== null ? b.id : undefined);
