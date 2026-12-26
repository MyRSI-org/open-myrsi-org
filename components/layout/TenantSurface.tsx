import React, { useEffect, useLayoutEffect, useMemo } from 'react';
import { THEME_CONFIG_SEED, useConfig } from '../../contexts/ConfigContext';
import { useSession } from '../../contexts/SessionContext';
import { useGroundChoice } from '../../hooks/useGroundChoice';
import { normalizeHexColor } from '../../lib/color';
import { applyDocumentGround, documentGround, documentOrgGround, effectiveGround, GROUND_ATTR, mirrorGroundForWorker, type Ground } from '../../lib/ground';
import { accentSurfaceVars, SURFACE_VAR_NAMES } from '../../lib/orgTheme';
import { DASHBOARD_LIGHT_LIVE, orgGroundOf } from '../../lib/themeGround';

/**
 * The ONE surface root of the tenant dashboard.
 *
 * WHY THE ROOT IS <body> AND NOT A WRAPPER <div>
 * ----------------------------------------------
 * The kit's `<Surface>` renders a div, which is right for the portal and the operator. The
 * tenant dashboard cannot use it: layers portal to `document.body` (the update banner, the
 * operations board host, the Wiki editor's popups), and a wrapper div would leave that whole
 * layer OUTSIDE the token scope — system font over a Space Grotesk page today, and `bg-panel`
 * / `text-ink` resolving to nothing the day a modal is re-tokened.
 *
 * The per-org accent is applied HERE too, as the thirteen inline `--sf-brand*` / `--sf-accent*`
 * tokens on the same element, because styles/surfaces.css declares those tokens on
 * `[data-surface='console']` and an override on <html> would lose the cascade. Values come from
 * lib/orgTheme.ts (computed OKLCH numbers and two fixed ink literals from a re-validated hex —
 * never a caller string). The legacy `--color-sky-*` overrides stay on <html> (DashboardApp).
 *
 * THE GROUND (light mode in the member dashboard). The body wears the effective ground
 * (lib/ground.ts): a signed-in member's own choice (Settings › Theme), else the org's (Branding
 * › Colour, `themeConfig.surface`), else dark; a visitor (the door, the wizard before a session)
 * wears the org's. Light is `data-ground="light"` on this one root, which the light block in
 * styles/surfaces.css matches there, with the accent FITTED for that ground
 * (`accentSurfaceVars(accent, ground)`); dark is no attribute, so the dark console is exactly
 * what it always was. The status bar and the browser's own parts follow (lib/ground.ts
 * applyDocumentGround). Before the first paint the server and the body script have already put
 * the same ground here (api/index.ts), so nothing is acted on until the boot's real config is in
 * (`THEME_CONFIG_SEED`). The door, the sign-in pages and the setup still declare the org's
 * ground on their OWN root (lib/orgTheme.ts groundRootProps), never a second data-surface root
 * (tests/tenantSurfaceRoot pins the one body root).
 *
 * Were lib/themeGround.ts DASHBOARD_LIGHT_LIVE set false (it is true), the body would be the dark console whatever the org's ground
 * or the member's stored choice, with the accent's dark fit, and the offline page's copy left alone.
 *
 * Theme disabled ⇒ no inline vars ⇒ the console defaults from surfaces.css (sky) for the ground.
 * Unmount (never in practice — the dashboard is the document) removes everything it set.
 */
export const TENANT_SURFACE_KIND = 'console';

const TenantSurface: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { themeConfig } = useConfig();
    const { currentUser } = useSession();
    const choice = useGroundChoice();
    // Null until the boot has answered: the document's own ground stands meanwhile. A member's boot that carries no theme (an org
    // that never saved one, or a degraded boot whose full read failed) leaves the seed in place, and is still an answer: the org's
    // ground is then the one the server marked on the body (`data-org-ground`), never the seed's dark over a light org.
    const seeded = themeConfig === THEME_CONFIG_SEED;
    const ground: Ground | null = !DASHBOARD_LIGHT_LIVE
        ? 'dark'
        : seeded && !currentUser
            ? null
            : effectiveGround(currentUser ? choice : 'org', seeded ? documentOrgGround() : orgGroundOf(themeConfig));
    const accent = themeConfig?.enabled ? normalizeHexColor(themeConfig?.accent) : null;
    const vars = useMemo(() => (accent ? accentSurfaceVars(accent, ground ?? documentGround()) : null), [accent, ground]);

    // Layout effect: the attribute and the vars must be on <body> before the first paint of the children, or the first frame
    // renders unscoped (system font, unresolved tokens). Idempotent: a tenant's document arrives with <body> already marked, and
    // that root is taken as it is; a theme change never touches the surface attributes, only the ground and the vars.
    useLayoutEffect(() => {
        const body = document.body;
        if (body.getAttribute('data-surface') !== TENANT_SURFACE_KIND) body.setAttribute('data-surface', TENANT_SURFACE_KIND);
        if (!body.hasAttribute('data-tenant-surface')) body.setAttribute('data-tenant-surface', '');
        return () => {
            body.removeAttribute('data-surface');
            body.removeAttribute('data-tenant-surface');
            body.removeAttribute(GROUND_ATTR);
        };
    }, []);
    // The ground first, then the vars fitted for it, in the same commit: a change of ground (the member's switch runs it inside a
    // View Transition, lib/motion.ts) is drawn once, never as the new ground under the old fit.
    useLayoutEffect(() => {
        if (ground) applyDocumentGround(ground);
    }, [ground]);
    // The offline page's copy of the member's choice (api/sw.ts), in step from the first mount (a Reload from the crash page
    // clears every cache).
    useEffect(() => { if (DASHBOARD_LIGHT_LIVE) mirrorGroundForWorker(); }, []);
    useLayoutEffect(() => {
        const body = document.body;
        for (const k of SURFACE_VAR_NAMES) {
            const v = vars?.[k];
            if (v) body.style.setProperty(k, v);
            else body.style.removeProperty(k);
        }
        return () => {
            for (const k of SURFACE_VAR_NAMES) body.style.removeProperty(k);
        };
    }, [vars]);

    return <>{children}</>;
};

export default TenantSurface;
