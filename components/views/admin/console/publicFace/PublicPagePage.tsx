import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import type { TestimonialCandidate } from '../../../../../types';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { ActionButton, Chip, Modal, MonoLabel, Panel, Setting } from '../../../../shared/ui';
import DoorPreview from '../../publicPage/DoorPreview';
import { useDoorProjection } from '../../publicPage/useDoorProjection';
import { useMediaQuery } from '../structure/useMedia';
import PurposePicker from '../../publicPage/PurposePicker';
import CardSave, { type CardSaveState } from '../../publicPage/CardSave';
import TestimonialPicker, { Stars } from '../../publicPage/TestimonialPicker';
import ConsolePage from '../shell/ConsolePage';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import IdentityTag from './IdentityTag';
import PagePublicMark from './PagePublicMark';
import {
    CARD_FIELDS,
    CardKey,
    cardPayload,
    MAX_TESTIMONIALS,
    mergeServerConfig,
    moveItem,
    normaliseConfig,
    PUBLISH_AUDIENCE,
    PublicPageDraft,
    SavedField,
    switchPayload,
    truncate,
    unsavedInCard,
    validateDraft,
} from '../../publicPage/publicPageForm';

// =============================================================================
// Branding › Public page. What anyone with the address sees before they sign in: the page's OWN settings only. The
// banner, the name, the logo, the tagline, the About, the tags and the links are Branding › Identity's, set once for
// every audience; the preview carries an "Identity" tag that opens Identity.
// =============================================================================
// BARE: labels, counts, errors, empty states and the Identity tag; no explainer line, no note under a switch or a card, no
// sentence under a choice. Each switch says its consequence once, in one sentence, in its confirm. The CONTROLS come first:
// "On the web" holds the two switches as the kit's compact index rows (the switch, the name, the state chip), Page is public
// and Listed on the open web: two decisions, neither moving the other, Listed offered whether or not the page is on; while
// Alliances is on the Listed line says when the card still needs listing to other orgs (`branding_face`). Then the cards.
// The PREVIEW (the server's own visitor projection, never the form, read once by the page, `useDoorProjection`) sits in a
// side column from the console's xl width, and below it waits behind the header's Preview, in a kit Modal. The switches and
// the referral switch write on their own through their consequence confirm, sending ONLY the flipped switch (the server
// merges the page's own keys). The purpose, the cards on the page and the quotes are a draft split across cards, and EACH
// CARD SAVES ITSELF through `admin:update_public_page_config` with only its own keys — there is no page save bar. A card's
// footer counts only what that card holds unsaved.

const TOAST_WARN = 'bg-warn/10 text-warn border-warn/50';
const TOAST_FAIL = 'bg-risk/10 text-risk border-risk/50';

const NOTE = 'text-[12px] leading-[1.5] text-mute';
/** A compact Setting's line under its name: the row's padding, then the kit's indent past the switch. */
const ROW_LINE = 'pl-[70px] pr-[18px] pb-3 -mt-1';

/** Below the console's xl width the preview has no room beside the controls: it waits behind Preview, in a kit Modal. */
export const PREVIEW_BEHIND_BUTTON = '(max-width: 1279.98px)';

export default function PublicPagePage({ page }: ConsolePageRenderProps) {
    const { brandingConfig, publicPageConfig, updatePublicPageConfig, listTestimonialCandidates } = useConfig();
    const { hasPermission } = useAuth();
    const { addToast } = useNotification();
    const { open } = useConsoleAddress();
    const ctx = useViewGateContext();
    const canIdentity = canOpenConsolePage('public.name', ctx);

    // The server's config, read the one way (defaults for the fields an older save lacks).
    const saved = useMemo(() => normaliseConfig(publicPageConfig), [publicPageConfig]);

    const [draft, setDraft] = useState<PublicPageDraft>(saved);
    // The saved fields the admin has touched and not yet saved. When the server config changes
    // under the tab (a switch's own write, another card's save, another admin's settings_update),
    // those survive the re-sync and everything else takes the server's value. A card's save
    // clears its own fields.
    const [dirty, setDirty] = useState<ReadonlySet<SavedField>>(() => new Set<SavedField>());
    // Bumped whenever the server config lands, so the preview re-reads the projection: after
    // this tab's own writes (the refresh that follows every save) and after another admin's.
    const [previewVersion, setPreviewVersion] = useState(0);
    const [prevSaved, setPrevSaved] = useState(saved);
    if (saved !== prevSaved) {
        // React's "adjust state on a prop change" form: a conditional set during render.
        setPrevSaved(saved);
        setDraft((prev) => mergeServerConfig(prev, saved, dirty));
        setPreviewVersion((v) => v + 1);
    }
    // The projection, read once by the page whichever way the preview is drawn (and re-read as the saved config lands).
    const projection = useDoorProjection(previewVersion);
    const narrow = useMediaQuery(PREVIEW_BEHIND_BUTTON);
    const [previewOpen, setPreviewOpen] = useState(false);
    // Widened past xl with the dialog open: the preview is beside the controls now, so the dialog is done with (and a later
    // narrowing does not open it by itself).
    if (!narrow && previewOpen) setPreviewOpen(false);

    // Each card's own save state; a card absent from the map is idle.
    const [cardState, setCardState] = useState<Partial<Record<CardKey, CardSaveState>>>({});
    const [pickerOpen, setPickerOpen] = useState(false);
    // Cache: internal id → candidate preview, so the featured list can show previews without
    // re-fetching per row.
    const [previewById, setPreviewById] = useState<Record<string, TestimonialCandidate>>({});
    // The ids a read has already answered for. One that is not among the candidates it reads (the newest 100) stays
    // "Preview unavailable" and is never asked for again while the page is open: the read would only answer the same.
    const answeredRef = useRef(new Set<string>());

    // Hydrate previews for any featured ids not yet cached.
    useEffect(() => {
        const missing = draft.featuredTestimonialIds.filter((id) => !previewById[id] && !answeredRef.current.has(id));
        if (missing.length === 0) return;
        let cancelled = false;
        void (async () => {
            try {
                const res = await listTestimonialCandidates({ limit: 100 });
                if (cancelled) return;
                for (const id of missing) answeredRef.current.add(id);
                const map: Record<string, TestimonialCandidate> = {};
                for (const t of res.items) map[t.id] = t;
                setPreviewById((prev) => ({ ...map, ...prev }));
            } catch {
                // Non-fatal: the row says the preview is unavailable.
            }
        })();
        return () => { cancelled = true; };
    }, [draft.featuredTestimonialIds, listTestimonialCandidates, previewById]);

    const edit = useCallback(<K extends SavedField>(field: K, value: PublicPageDraft[K]) => {
        setDirty((prev) => (prev.has(field) ? prev : new Set<SavedField>(prev).add(field)));
        setDraft((prev) => ({ ...prev, [field]: value }));
    }, []);

    const editModule = (key: keyof PublicPageDraft['modules'], value: boolean) =>
        edit('modules', { ...draft.modules, [key]: value });

    /**
     * A switch's write: ONLY the flipped switch (the server merges the page's own keys and keeps the rest) — never the draft.
     * Neither switch moves the other. The admin's pending edits survive the refresh through the dirty merge above. A failure
     * is reported here; the kit Setting only ends its pending state.
     */
    const writeSwitch = useCallback(async (patch: Partial<Pick<PublicPageDraft, 'enabled' | 'listed' | 'referral'>>) => {
        try {
            await updatePublicPageConfig(switchPayload(patch));
        } catch (e) {
            addToast('Save failed', <i className="fa-solid fa-xmark" />, TOAST_FAIL, { description: e instanceof Error && e.message ? e.message : 'The switch did not save.' });
        }
    }, [updatePublicPageConfig, addToast]);

    const setCard = useCallback((card: CardKey, state: CardSaveState) => {
        setCardState((prev) => ({ ...prev, [card]: state }));
    }, []);

    /**
     * A card's save: ONLY this card's draft fields, validated as the payload they are — another card's invalid edit cannot
     * block it, and cannot ride along. On success the card's fields stop being dirty, so the next server config is taken
     * whole for them; the other cards' pending edits survive.
     */
    const saveCard = useCallback(async (card: CardKey) => {
        const payload = cardPayload(card, draft);
        const err = validateDraft(payload);
        if (err) {
            addToast('Not saved', <i className="fa-solid fa-triangle-exclamation" />, TOAST_WARN, { description: err });
            return;
        }
        setCard(card, 'saving');
        try {
            await updatePublicPageConfig(payload);
            setDirty((prev) => {
                const next = new Set<SavedField>(prev);
                for (const field of CARD_FIELDS[card]) next.delete(field);
                return next;
            });
            setCard(card, 'saved');
            setTimeout(() => setCardState((prev) => (prev[card] === 'saved' ? { ...prev, [card]: 'idle' } : prev)), 2000);
        } catch (e) {
            setCard(card, 'idle');
            addToast('Save failed', <i className="fa-solid fa-xmark" />, TOAST_FAIL, { description: e instanceof Error && e.message ? e.message : 'The card did not save.' });
        }
    }, [draft, updatePublicPageConfig, addToast, setCard]);

    /** The card's footer: its own count and its own Save. */
    const cardFoot = (card: CardKey) => (
        <CardSave
            unsaved={unsavedInCard(card, draft, saved).length}
            state={cardState[card] ?? 'idle'}
            onSave={() => { void saveCard(card); }}
        />
    );

    // Where the page stands, on the console's explainer row (its only content: the bare tab has no explainer line).
    const standing = (
        <span data-testid="public-page-standing">
            {saved.enabled
                ? <Chip tone="ok" size="sm">Published</Chip>
                : <Chip tone="warn" size="sm">Draft · nobody can see this</Chip>}
        </span>
    );

    // What comes from Identity, marked over the preview: its tag opens Identity (drawn only for a viewer who may open it).
    const fromIdentity = canIdentity ? (
        <div className="flex" data-testid="public-page-from-identity">
            <IdentityTag onOpen={() => open('public.name')} />
        </div>
    ) : null;
    const preview = (
        <div className="flex flex-col gap-3">
            {fromIdentity}
            <DoorPreview projection={projection} enabled={saved.enabled} />
        </div>
    );
    const openPreview = narrow ? (
        <ActionButton variant="ghost" icon={<i className="fa-solid fa-eye" aria-hidden="true" />} onClick={() => setPreviewOpen(true)}>
            Preview
        </ActionButton>
    ) : undefined;

    return (
        <ConsolePage page={page} meta={standing} actions={<><PagePublicMark />{openPreview}</>}>
            <>
            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)] gap-6 items-start">
                <div className="space-y-6 min-w-0" data-testid="public-page-controls">

                    {/* On the web: the two switches first, what the admin came for; two decisions, neither moving the other. */}
                    <section aria-labelledby="public-page-web" className="flex flex-col gap-3">
                    <MonoLabel as="h3" id="public-page-web" size="md" tone="accent">On the web</MonoLabel>
                    <Panel padding="rows">
                        <Setting
                            density="compact"
                            summary=""
                            name="Page is public"
                            explainer=""
                            now=""
                            // Strangers are uncountable: the one sentence names them, in words.
                            consequence={PUBLISH_AUDIENCE}
                            lands={[]}
                            checked={saved.enabled}
                            onChange={(next) => writeSwitch({ enabled: next })}
                        />
                    </Panel>
                    </section>

                    {/* The purpose. Its own card, its own Save. */}
                    <Panel
                        as="section"
                        aria-labelledby="public-page-purpose"
                        header={<MonoLabel as="h3" id="public-page-purpose" size="md" tone="accent">What the page is for</MonoLabel>}
                        footer={cardFoot('purpose')}
                    >
                        <PurposePicker label="What is the page for?" value={draft.purpose} onChange={(p) => edit('purpose', p)} />
                    </Panel>

                    {/* Modules — which optional cards the page carries. Form fields; the card saves them. */}
                    <Panel
                        as="section"
                        aria-labelledby="public-page-modules"
                        header={<MonoLabel as="h3" id="public-page-modules" size="md" tone="accent">Cards on the page</MonoLabel>}
                        footer={cardFoot('modules')}
                    >
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {([
                                ['stats', 'At a glance'],
                                ['testimonials', 'What clients say'],
                                ['services', 'Services'],
                                ['links', 'Elsewhere'],
                            ] as const).map(([key, label]) => (
                                <label key={key} className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3 cursor-pointer select-none">
                                    <input
                                        type="checkbox"
                                        className="size-4 accent-accent"
                                        checked={draft.modules[key]}
                                        onChange={(e) => editModule(key, e.target.checked)}
                                    />
                                    <span className="min-w-0 text-[13px] leading-[1.2] text-ink">{label}</span>
                                </label>
                            ))}
                        </div>
                    </Panel>

                    {draft.modules.testimonials && (
                        <Panel
                            as="section"
                            aria-labelledby="public-page-testimonials"
                            header={(
                                <div className="flex items-start justify-between gap-3 flex-wrap">
                                    <div>
                                        <MonoLabel as="h3" id="public-page-testimonials" size="md" tone="accent">What clients say</MonoLabel>
                                        <p className={`mt-1 ${NOTE} tabular-nums`} data-testid="public-page-featured-count">{draft.featuredTestimonialIds.length} of {MAX_TESTIMONIALS} featured</p>
                                    </div>
                                    <ActionButton
                                        variant="ghost"
                                        size="sm"
                                        icon={<i className="fa-solid fa-plus" aria-hidden="true" />}
                                        disabled={draft.featuredTestimonialIds.length >= MAX_TESTIMONIALS}
                                        onClick={() => setPickerOpen(true)}
                                    >
                                        Add a testimonial
                                    </ActionButton>
                                </div>
                            )}
                            footer={cardFoot('testimonials')}
                        >
                            {draft.featuredTestimonialIds.length === 0 && (
                                <p className={NOTE} data-testid="public-page-featured-none">None picked yet.</p>
                            )}
                            <ul className="flex flex-col gap-2">
                                {draft.featuredTestimonialIds.map((id, idx) => {
                                    const preview = previewById[id];
                                    return (
                                        <li key={id} className="p-3 rounded-lg border border-line bg-well flex items-start gap-3">
                                            <div className="flex flex-col gap-1 pt-1">
                                                <button type="button" onClick={() => edit('featuredTestimonialIds', moveItem(draft.featuredTestimonialIds, idx, -1))} disabled={idx === 0} className="text-mute hover:text-ink disabled:opacity-30" aria-label="Move up"><i className="fa-solid fa-chevron-up text-xs" aria-hidden="true" /></button>
                                                <button type="button" onClick={() => edit('featuredTestimonialIds', moveItem(draft.featuredTestimonialIds, idx, 1))} disabled={idx === draft.featuredTestimonialIds.length - 1} className="text-mute hover:text-ink disabled:opacity-30" aria-label="Move down"><i className="fa-solid fa-chevron-down text-xs" aria-hidden="true" /></button>
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                {preview ? (
                                                    <>
                                                        <div className="flex items-center gap-2 mb-1">
                                                            <Stars n={preview.rating} />
                                                            <MonoLabel size="xs" tone="mute">{preview.serviceType}</MonoLabel>
                                                            <MonoLabel size="xs" tone="faint">{preview.ratedAt}</MonoLabel>
                                                        </div>
                                                        <p className="text-[13px] text-ink-2 leading-relaxed wrap-break-word">{truncate(preview.quote, 240)}</p>
                                                    </>
                                                ) : (
                                                    <p className={NOTE} data-testid="public-page-featured-unavailable">Preview unavailable</p>
                                                )}
                                            </div>
                                            <ActionButton variant="danger" size="sm" onClick={() => edit('featuredTestimonialIds', draft.featuredTestimonialIds.filter((x) => x !== id))}>Remove</ActionButton>
                                        </li>
                                    );
                                })}
                            </ul>
                        </Panel>
                    )}

                    {/* The permission footnote is the console page's own, under this body. */}
                </div>

                {/* From the console's xl width the preview sits beside the controls; below it, behind Preview. */}
                {!narrow && (
                    <aside aria-label="What a visitor sees" className="min-w-0" data-testid="public-page-preview-aside">
                        <Panel padding="md">{preview}</Panel>
                    </aside>
                )}
            </div>
            {narrow && previewOpen && (
                <Modal open onClose={() => setPreviewOpen(false)} title="Preview" size="page">
                    {preview}
                </Modal>
            )}

            {pickerOpen && (
                <TestimonialPicker
                    currentIds={draft.featuredTestimonialIds}
                    onAdd={(picked) => {
                        if (draft.featuredTestimonialIds.includes(picked.id) || draft.featuredTestimonialIds.length >= MAX_TESTIMONIALS) return;
                        // The picker holds the quote already, however old it is.
                        setPreviewById((prev) => ({ ...prev, [picked.id]: picked }));
                        edit('featuredTestimonialIds', [...draft.featuredTestimonialIds, picked.id]);
                    }}
                    onClose={() => setPickerOpen(false)}
                />
            )}
            </>
        </ConsolePage>
    );
}
