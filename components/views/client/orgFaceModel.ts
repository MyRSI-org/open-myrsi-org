import { useConfig } from '../../../contexts/ConfigContext';
import apiService from '../../../services/apiService';
import { useRead } from '../logistics/useRead';

/**
 * The org's face as the client's pages draw it (OrgFace.tsx): the face its public page draws, read from the server
 * (`subset=org_face`, lib/db/public.ts readOrgFace), never rebuilt here. Branding's name and logo and the page's tagline and
 * banner (no profile row is read), whether or not the page is switched on (that switch is about strangers). Read as each
 * page opens; the shell's foot and the page read it together, so one read in flight is shared (never a cache: the next page
 * reads afresh).
 *
 * Until it answers, and if it fails, the face is what the boot already knows of the org (its name and icon) and nothing it
 * could have replaced: no banner or tagline (never a face the org changed).
 */
export interface OrgFaceModel {
    name: string;
    /** The org's plate: its logo; empty draws the initials. */
    plate: string;
    banner: string;
    tagline: string;
}

let inFlight: Promise<unknown> | null = null;
const fetchOrgFace = (): Promise<unknown> => {
    inFlight ??= apiService.getStateSubset('org_face').finally(() => { inFlight = null; });
    return inFlight;
};

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The server's answer, read defensively: a string is a string; anything else is empty. */
export function orgFaceOf(answer: unknown, brandingName: string, brandingIcon: string): OrgFaceModel {
    const raw = typeof answer === 'object' && answer !== null ? (answer as { face?: unknown }).face : null;
    const f = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : null;
    const fallbackName = brandingName.trim() || 'This org';
    if (!f) return { name: fallbackName, plate: brandingIcon.trim(), banner: '', tagline: '' };
    return {
        name: text(f.name) || fallbackName,
        // The page's own plate picture is retired: the logo is the plate.
        plate: text(f.iconUrl) || brandingIcon.trim(),
        banner: text(f.heroImageUrl),
        tagline: text(f.motto),
    };
}

/** `refreshKey`: a change reads the face again, the last answer shown meanwhile (the shell's foot passes the page). */
export function useOrgFace(refreshKey = ''): OrgFaceModel {
    const { brandingConfig } = useConfig();
    const { state } = useRead(fetchOrgFace, true, refreshKey);
    return orgFaceOf(state.status === 'ok' ? state.data : null, brandingConfig?.name ?? '', brandingConfig?.iconUrl ?? '');
}
