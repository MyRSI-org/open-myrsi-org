// What the import is doing in this process. A file of its own, so that opening and closing the site can ask.
import type { ImportStep } from './state.js';

let step: ImportStep | null = null;
export const importStep = (): ImportStep | null => step;
export const setImportStep = (s: ImportStep | null): void => { step = s; };
/** The site stays closed until the import is over. */
export const importHoldsTheSite = (): boolean => step !== null && step !== 'checking';
