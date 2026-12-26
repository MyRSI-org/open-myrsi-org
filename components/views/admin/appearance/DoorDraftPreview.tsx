import React, { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';
import { MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import DoorShell from '../../../public/DoorShell';
import SignInDoor from '../../../public/SignInDoor';
import { normalizeDoorPayload, offProjection, type DoorPayload } from '../../../public/doorCopy';
import type { DoorTheme } from '../../../../lib/orgTheme';
import { IDENTITY_COPY } from './identityForm';

/**
 * 17c — the LIVE PREVIEW beside the identity form is the actual front door: the same DoorShell
 * the visitor gets, wearing the DRAFT identity and the DRAFT theme, so the colour is chosen
 * against the thing it affects rather than a swatch grid.
 *
 * Two things are the server's and stay the server's. The BASE is `GET /api/query?target=
 * public-preview` — the visitor projection, fetched once, whose withholding (what the page carries,
 * what it does not) is the app's own. And the page's SWITCH: `pageOn` is the server's saved
 * `publicPageConfig.enabled`, so a fresh org sees the sign-in door a visitor gets while the page is
 * off and an org re-entering from Admin with a published page sees the full page — the preview
 * projection always reads as published, so the switch is forced here.
 *
 * Over that base the step lays ONLY the four identity fields it edits — name, icon, motto,
 * banner — and the DoorShell re-scopes the tokens on its own root from `theme`
 * (`data-ground="light"` + the ground's fitted set), never on <body>. When the fetch fails or
 * answers nothing the base is `offProjection` and the door still draws: an admin with no page
 * yet is exactly who this step is for.
 */

export interface DoorDraft {
    name: string;
    iconUrl: string;
    motto: string;
    heroImageUrl: string;
}

export interface DoorDraftPreviewProps {
    draft: DoorDraft;
    /** The DRAFT theme — accent + ground — re-scoped on the shell's root. */
    theme: DoorTheme;
    /** The SERVER's page switch. Off ⇒ the door is forced off whatever the preview projection says. */
    pageOn: boolean;
    /**
     * Its own LIVE PREVIEW eyebrow (default on). The console's Public face pages frame several previews under one
     * eyebrow of its own, so it draws the door bare.
     */
    eyebrow?: boolean;
    className?: string;
}

type Source = 'loading' | 'server' | 'local';

/** The tenant's slug, the way the door itself reads it: the first label of the host. */
const slugFromHost = (): string => {
    if (typeof window === 'undefined') return '';
    return window.location.hostname.split('.')[0] || '';
};

/**
 * The base with the draft's four fields on top. The page reads Branding alone: the plate is the draft's logo, the name
 * and banner the draft's, published or not.
 */
function layDraft(base: DoorPayload, draft: DoorDraft): DoorPayload {
    return {
        ...base,
        org: { name: draft.name, iconUrl: draft.iconUrl },
        motto: draft.motto,
        heroImageUrl: draft.heroImageUrl,
    };
}

export default function DoorDraftPreview({ draft, theme, pageOn, eyebrow = true, className = '' }: DoorDraftPreviewProps) {
    const [base, setBase] = useState<DoorPayload | null>(null);
    const [source, setSource] = useState<Source>('loading');
    const [slug] = useState(slugFromHost);

    useEffect(() => {
        let cancelled = false;
        // IIFE so the setStates land after the fetch, never synchronously in the effect body.
        void (async () => {
            try {
                const raw: unknown = await apiService.getPublicPreview();
                if (cancelled) return;
                const next = raw !== null && typeof raw === 'object' ? normalizeDoorPayload(raw) : null;
                setBase(next);
                setSource(next ? 'server' : 'local');
            } catch {
                if (cancelled) return;
                setBase(null);
                setSource('local');
            }
        })();
        return () => { cancelled = true; };
    }, []);

    const payload = layDraft(base ?? offProjection({ name: draft.name, iconUrl: draft.iconUrl }), draft);

    return (
        <section aria-label={eyebrow ? IDENTITY_COPY.previewEyebrow : IDENTITY_COPY.previewWhat} className={cx('flex min-w-0 flex-col gap-3', className)}>
            {eyebrow && (
                <div className="flex items-center gap-[11px]">
                    <MonoLabel size="xs" tone="dim" className="tracking-[0.2em]">{IDENTITY_COPY.previewEyebrow}</MonoLabel>
                    <div className="h-px flex-1 bg-line-2" aria-hidden="true" />
                    <MonoLabel size="xs" tone="faint">{IDENTITY_COPY.previewWhat}</MonoLabel>
                </div>
            )}
            <div
                data-testid="door-draft-frame"
                data-projection={source}
                className="w-full overflow-hidden rounded-[13px] border border-line bg-ground"
            >
                {pageOn
                    ? <DoorShell payload={payload} slug={slug} preview theme={theme} />
                    // The page is off: the sign-in door a visitor gets, speaking the private page's words.
                    : <SignInDoor payload={{ ...payload, enabled: false }} preview theme={theme} />}
            </div>
        </section>
    );
}
