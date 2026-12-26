import apiService from '../../../services/apiService';
import type { BrandingConfig } from '../../../types';
import { useRead, type Read } from '../logistics/useRead';

/**
 * The org's Terms of Service, read on their own: one read when Help's Terms for clients opens for a viewer whose settings read left
 * them behind (074). A Client's and a branding editor's settings carry the text, so the send form's "Read them" and Branding ›
 * Clients draw it from there and read nothing. Loading until it lands, unavailable if it fails (the page says it could not read
 * them, never that there are none); '' is the org's true answer that it wrote none.
 */
export const fetchTermsOfService = async (): Promise<string> => {
    const answer: unknown = await apiService.getStateSubset('terms_of_service');
    const terms = typeof answer === 'object' && answer !== null ? (answer as { terms?: unknown }).terms : undefined;
    if (typeof terms !== 'string') throw new Error('The terms answer was not text.');
    return terms;
};

/** Read when `enabled` turns on (a page opening, a dialog opening), and again on each `reload`. */
export function useTermsOfService(enabled = true): Read<string> {
    return useRead(fetchTermsOfService, enabled);
}

/**
 * Whether the org has published terms, from the settings bundle: the text when a save of this tab put it there, else the mark the
 * server sends in its place (`termsOfServiceSet`).
 */
export function termsPublished(b: Pick<BrandingConfig, 'termsOfService' | 'termsOfServiceSet'> | null | undefined): boolean {
    if (typeof b?.termsOfService === 'string') return b.termsOfService.trim() !== '';
    return b?.termsOfServiceSet === true;
}
