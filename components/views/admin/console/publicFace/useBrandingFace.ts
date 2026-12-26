import { useAuth } from '../../../../../contexts/AuthContext';
import { useConsoleRead, type ConsoleRead } from '../shell/useConsoleRead';
import { BRANDING_FACE_SUBSET, BRANDING_PERMISSION, landBrandingFace, type BrandingFaceRead } from './brandModel';

/**
 * `branding_face`: the listing state Branding shows beside its own switches, the roster's count, whether other orgs' copy is
 * behind, and the move notice while it is open. Read only by the Branding pages that draw it (Identity, Public page, Other
 * orgs), and only for admin:config:branding: a viewer without it (Identity's colour holder) never requests it, because the
 * server would answer 403 (null reads nothing). Out of the read memory (lib/readMemory.ts): a console read seeded into a
 * form. `refreshKey` re-reads it when the settings move (the console's own key).
 */
export function useBrandingFace(refreshKey?: unknown): ConsoleRead<BrandingFaceRead> & { allowed: boolean } {
    const { hasPermission } = useAuth();
    const allowed = hasPermission(BRANDING_PERMISSION);
    const read = useConsoleRead<BrandingFaceRead>(allowed ? BRANDING_FACE_SUBSET : null, landBrandingFace, refreshKey);
    return { ...read, allowed };
}
