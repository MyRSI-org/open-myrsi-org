import React, { useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useConfig } from '../../../../../contexts/ConfigContext';
import apiService from '../../../../../services/apiService';
import { refusalText } from '../../../../../lib/voiceDock';
import { TEXT_FLOOR } from '../../../../../lib/orgTheme';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { useGroundChoice } from '../../../../../hooks/useGroundChoice';
import { DASHBOARD_LIGHT_LIVE } from '../../../../../lib/themeGround';
import { aboutPlainOf, DEFAULT_BRAND_ICON, IDENTITY_BOUNDS, NAMED_LINKS, sharePreviewOf, type Audience, type BrandField, type BrandRecruiting } from '../../../../../lib/brandIdentity';
import { FACE_RECRUITMENT_WORDS } from '../../../../../lib/allianceFace';
import { ActionButton, Banner, Chip, Field, MonoLabel, Panel, ReadFailed, Select, Switch, TextInput } from '../../../../shared/ui';
import { IMAGE_ACCEPT, imageFileRefusal } from '../../../../shared/ui/surface/imageFile';
import { cx } from '../../../../shared/ui/surface/cx';
import AccentPicker from '../../appearance/AccentPicker';
import SurfacePicker from '../../appearance/SurfacePicker';
import { DEFAULT_ACCENT, IDENTITY_COPY } from '../../appearance/identityForm';
import BlurbEditor from '../../publicPage/BlurbEditor';
import { moveItem } from '../../publicPage/publicPageForm';
import { localHour, partOfDay } from '../../../home/bridgeModel';
import ConsolePage from '../shell/ConsolePage';
import { firstName } from '../shell/consoleNav';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import { OrgPicture, SeenByWall, type WallInput } from './BrandTiles';
import MoveNotice from './MoveNotice';
import PagePublicMark from './PagePublicMark';
import {
    AUDIENCE_PAGE, BRANDING_PERMISSION, SAVE_UNFINISHED_TITLE, THEME_PERMISSION, changedFields, identityDraftOf,
    identityPatch, identityProblems, linkCount, linksToSend, newMoreLink, partSavedCodeOf, reachWords, sameList, tagRefusal,
    unsavedCountWords, withTag, type IdentityDraft, type IdentityKey,
} from './brandModel';
import { gradeWords, measure, rampSwatches, ratioWords, themeOf, themeSwitchPayload } from './identityModel';
import { linkIconChoices, withAddress } from './linkIcons';
import { useBrandingFace } from './useBrandingFace';
import { useSectionDraft } from './useSectionDraft';
import { termsPublished } from '../../../help/termsModel';

/**
 * Branding › Identity. The one place the org's name, logo, banner, tagline, founded year, focus tags, recruiting, About and
 * links are set (admin:config:branding), edited as it looks: the banner across the plate's top, the logo on its edge, the
 * name and tagline beside it. The colour band is admin:config:theme's, on the same page (the old Colour page's parts,
 * unchanged: the switch, the accent, the ground, the ramp and the measure). Beside the About and the links, "Seen by" draws
 * every audience from the DRAFT, and marks the ones a change reaches.
 *
 * One save bar for the page: Save sends the identity (`admin:update_branding_identity`, only the changed keys) and then the
 * colour (`admin:update_theme_config`), in that order, and stops at the first refusal, saying what saved; a save the server
 * began and could not finish (its part-saved code) is never "nothing saved". Other orgs' copy left behind is brought up by
 * the copy line's own button (an empty identity save). Each part is drawn
 * only for its own holders: a colour-only viewer sees the identity as a picture, the colour band and the wall, and never asks
 * for `branding_face` (the roster's count, the move notice and the copy line are left out for them).
 */

const NOTE = 'text-[12px] leading-[1.5] text-mute';
// A more link's up and down: a small pair beside the row on a wide card, finger-sized on a phone.
const ORDER_BUTTON = 'inline-flex h-[19px] w-7 items-center justify-center rounded text-faint hover:bg-ghost hover:text-ink disabled:pointer-events-none disabled:opacity-30 max-md:size-11';
const RECRUITING: readonly BrandRecruiting[] = ['Open', 'Selective', 'Closed'];

/**
 * The hidden file picker behind a Replace button, and a file dropped on the picture (the kit's ImageField's two ways in): the
 * kit's checks, the org upload, the URL into the draft. A link pasted instead goes through the page's own address field.
 */
function useImagePick(feature: 'branding' | 'public-page', onPicked: (url: string) => void) {
    const ref = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const upload = async (file: File) => {
        const refusal = imageFileRefusal(file);
        if (refusal) { setError(refusal); return; }
        setError(null);
        setBusy(true);
        try {
            const res = await apiService.uploadOrgMedia(file, feature);
            onPicked(res.url ?? res.key);
        } catch (err) {
            setError(refusalText(err, 'The upload did not finish. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void upload(file);
    };
    const input = <input ref={ref} type="file" accept={IMAGE_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={onFile} />;
    const dropProps = {
        onDragOver: (e: React.DragEvent<HTMLElement>) => { if (busy) return; e.preventDefault(); setDragging(true); },
        onDragLeave: () => setDragging(false),
        onDrop: (e: React.DragEvent<HTMLElement>) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer?.files?.[0];
            if (file && !busy) void upload(file);
        },
    };
    const clearError = () => setError(null);
    return { input, busy, error, dragging, dropProps, clearError, pick: () => ref.current?.click() };
}

const hostOfWindow = (): string => (typeof window === 'undefined' ? '' : window.location.host);

export default function IdentityPage({ page }: ConsolePageRenderProps) {
    const { currentUser, hasPermission } = useAuth();
    const {
        brandingConfig, publicPageConfig, themeConfig, openGraphConfig, updateBrandingIdentity, updateThemeConfig, updateSystemConfig,
    } = useConfig();
    const canBrand = hasPermission(BRANDING_PERMISSION);
    const canTheme = hasPermission(THEME_PERMISSION);
    const ctx = useViewGateContext();
    const { open } = useConsoleAddress();
    const face = useBrandingFace(brandingConfig);
    const ownGround = useGroundChoice();
    const faceData = face.read.status === 'ok' ? face.read.data : null;
    // The greeting's hour, read once on mount (a render is never the clock).
    const [now] = useState(() => Date.now());
    const [host] = useState(hostOfWindow);

    const server = useMemo(() => identityDraftOf(brandingConfig, publicPageConfig), [brandingConfig, publicPageConfig]);
    const id = useSectionDraft<IdentityDraft>(server, 'public.name');
    const th = useSectionDraft(useMemo(() => themeOf(themeConfig), [themeConfig]), 'public.name:colour');
    const themeOn = themeConfig?.enabled === true;
    const idChanged = canBrand ? id.changed : new Set<IdentityKey>();
    const thChanged = canTheme ? th.changed : new Set<'accent' | 'surface'>();
    const fields = changedFields(idChanged, thChanged);
    const problems = canBrand ? identityProblems(id.draft, id.changed) : {};
    const [lastField, setLastField] = useState<BrandField | null>(null);
    const focus: BrandField | null = lastField !== null && fields.includes(lastField) ? lastField : (fields[fields.length - 1] ?? null);

    const [saving, setSaving] = useState(false);
    const [switching, setSwitching] = useState(false);
    // `address`: the save landed and only the app's address is owed; the banner offers Try again for it alone.
    const [failed, setFailed] = useState<{ title: string; words: string; address?: true } | null>(null);
    const [switchFailed, setSwitchFailed] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);
    const [tagTyped, setTagTyped] = useState('');
    const [tagWords, setTagWords] = useState<string | null>(null);
    const [pasting, setPasting] = useState<'banner' | 'logo' | null>(null);
    const [addressBusy, setAddressBusy] = useState(false);

    // The About editor keeps its own state once mounted: a server value landing under an untouched About, or Discard, draws
    // it again (a new mount), never while the admin is typing.
    const [aboutEpoch, setAboutEpoch] = useState(0);
    const [seenBlurb, setSeenBlurb] = useState(server.blurb);
    if (server.blurb !== seenBlurb) {
        setSeenBlurb(server.blurb);
        if (!id.changed.has('blurb')) setAboutEpoch((n) => n + 1);
    }

    const edit = <K extends IdentityKey>(key: K, value: IdentityDraft[K], field: BrandField) => {
        id.set(key, value);
        setLastField(field);
        setSaved(false);
    };
    const editList = <K extends 'tags' | 'links'>(key: K, value: IdentityDraft[K], field: BrandField) =>
        edit(key, (sameList(value as readonly unknown[], server[key] as readonly unknown[]) ? server[key] : value) as IdentityDraft[K], field);
    // The editor can answer an empty About with an empty document of its own: an About still empty is the server's, never a change.
    const editAbout = (v: string) => edit('blurb', aboutPlainOf(v).trim() === '' && aboutPlainOf(server.blurb).trim() === '' ? server.blurb : v, 'about');
    const editAccent = (hex: string) => { th.set('accent', hex); setLastField('colour'); setSaved(false); };
    const editGround = (ground: 'dark' | 'light') => { th.set('surface', ground); setLastField('ground'); setSaved(false); };

    const banner = useImagePick('public-page', (url) => edit('heroImageUrl', url, 'banner'));
    const logo = useImagePick('branding', (url) => edit('iconUrl', url, 'logo'));

    // What is typed becomes tags on Enter, on a comma and on leaving the field (the old tag field's three), each part between
    // commas one tag; a part the server would refuse stays typed with its words, the parts before it added.
    const addTyped = (typed: string) => {
        let tags = id.draft.tags;
        const parts = typed.split(',');
        for (let i = 0; i < parts.length; i += 1) {
            const part = parts[i];
            if (part.trim() === '') continue;
            const refusal = tagRefusal(part);
            if (refusal) {
                if (!sameList(tags, id.draft.tags)) editList('tags', tags, 'tags');
                setTagTyped(parts.slice(i).join(',').trim());
                setTagWords(refusal);
                return;
            }
            tags = withTag(tags, part);
        }
        if (!sameList(tags, id.draft.tags)) editList('tags', tags, 'tags');
        setTagTyped('');
        setTagWords(null);
    };
    const onTagKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            addTyped(tagTyped);
        } else if (e.key === 'Backspace' && tagTyped === '' && id.draft.tags.length > 0) {
            e.preventDefault();
            editList('tags', id.draft.tags.slice(0, -1), 'tags');
        }
    };

    const discard = () => {
        id.discard();
        th.discard();
        setAboutEpoch((n) => n + 1);
        setFailed(null);
        setTagWords(null);
        setTagTyped('');
        setPasting(null);
        setLastField(null);
    };

    // The app's address follows a saved name or logo (Name and logo's second write, kept): where the org's links point. Owed
    // alone when it failed, so its Try again sends it and nothing else.
    const recordAddress = async (): Promise<boolean> => {
        if (typeof window === 'undefined') return true;
        try {
            await updateSystemConfig(window.location.origin);
            return true;
        } catch (e) {
            setFailed({ title: 'Saved, but the app’s address was not recorded.', words: refusalText(e, 'Try again to record it.'), address: true });
            return false;
        }
    };
    const retryAddress = async () => {
        setAddressBusy(true);
        setFailed(null);
        if (await recordAddress()) setSaved(true);
        setAddressBusy(false);
    };

    const save = async () => {
        setSaving(true);
        setFailed(null);
        setSaved(false);
        const sendIdentity = idChanged.size > 0;
        const sendTheme = thChanged.size > 0;
        let nameOrLogo = idChanged.has('name') || idChanged.has('iconUrl');
        // A save the server began and could not finish (WroteThenFailed): part of it landed, so never "nothing saved". Its own
        // words are said under a neutral title once the colour has had its turn.
        let unfinished: string | null = null;
        if (sendIdentity) {
            try {
                await updateBrandingIdentity(identityPatch(id.draft, id.changed));
                id.settle();
            } catch (e) {
                const part = partSavedCodeOf(e);
                if (part === null) {
                    setFailed({ title: sendTheme ? 'Nothing saved. The identity was refused, so the colour was not sent.' : 'The identity did not save.', words: refusalText(e, 'Nothing changed. Try again in a moment.') });
                    setSaving(false);
                    return;
                }
                // Branding saved whole and only other orgs' copy is behind: the draft is the server's. Otherwise what did not
                // land stays unsaved here, and Save sends it again.
                if (part === 'BRANDING_COPY_BEHIND') id.settle();
                else nameOrLogo = false;
                unfinished = refusalText(e, 'Part of it saved. Save again.');
            }
        }
        if (sendTheme) {
            try {
                await updateThemeConfig(themeSwitchPayload(themeOn, th.draft));
                th.settle();
            } catch (e) {
                setFailed({
                    title: !sendIdentity ? 'The colour did not save.' : unfinished !== null ? `${SAVE_UNFINISHED_TITLE} The colour did not save.` : 'The identity saved. The colour did not.',
                    words: [unfinished, refusalText(e, 'Nothing changed. Try again in a moment.')].filter(Boolean).join(' '),
                });
                setSaving(false);
                if (sendIdentity) void face.retry();
                return;
            }
        }
        if (sendIdentity) void face.retry();
        if (nameOrLogo && !(await recordAddress())) {
            setSaving(false);
            return;
        }
        if (unfinished !== null) {
            setFailed({ title: SAVE_UNFINISHED_TITLE, words: unfinished });
            setSaving(false);
            return;
        }
        setSaved(true);
        setSaving(false);
    };

    // The switch takes effect at once (the old Colour page's): on writes the colour in the picker, off keeps it for next time.
    const flipTheme = async (on: boolean) => {
        setSwitching(true);
        setSwitchFailed(null);
        try {
            await updateThemeConfig(themeSwitchPayload(on, th.draft));
            th.settle();
        } catch (e) {
            setSwitchFailed(`${on ? 'Your accent was not switched on.' : 'Your accent was not switched off.'} ${refusalText(e, 'Nothing changed. Try again in a moment.')}`);
        } finally {
            setSwitching(false);
        }
    };

    const d = id.draft;
    const aboutPlain = aboutPlainOf(d.blurb);
    const links = linkCount(d);
    const moreLinks = d.links.length;
    const greeting = `${partOfDay(localHour(now, currentUser?.timezone))}, ${firstName(currentUser?.name)}.`;
    // With "Use our own accent" off no audience sees the colour (lib/orgTheme paints it only when on): the wall draws the
    // default, and a colour or ground change marks nothing there.
    const wallChanged = themeOn ? fields : fields.filter((f) => f !== 'colour' && f !== 'ground');
    const wallFocus = focus !== null && wallChanged.includes(focus) ? focus : null;
    const wall: WallInput = {
        name: d.name.trim(), iconUrl: d.iconUrl, heroImageUrl: d.heroImageUrl, motto: d.motto.trim(), tags: d.tags, aboutPlain,
        recruiting: d.recruiting, accent: themeOn ? th.draft.accent : DEFAULT_ACCENT, memberCount: faceData?.memberCount ?? null, host,
        termsSaved: termsPublished(brandingConfig),
        greeting,
        share: sharePreviewOf({
            og: openGraphConfig,
            identity: { name: d.name.trim(), motto: d.motto.trim(), heroImageUrl: d.heroImageUrl, aboutPlain },
            published: publicPageConfig?.enabled === true,
            platformImage: '',
        }),
    };
    const openOf = (a: Audience) => (canOpenConsolePage(AUDIENCE_PAGE[a], ctx) ? () => open(AUDIENCE_PAGE[a]) : null);
    const canRecruiting = canOpenConsolePage('people.recruiting', ctx);
    const measured = measure(th.draft);
    const ramp = rampSwatches(th.draft.accent);
    const count = fields.length;
    const blocked = Object.keys(problems).length > 0;

    return (
        <ConsolePage page={page} explainer={`Who ${d.name.trim() || 'your org'} is, set once for everyone who meets it.`} actions={<PagePublicMark />}>
            <div className="@container flex flex-col gap-6" data-testid="identity-page">
                {canBrand && faceData?.move && <MoveNotice move={faceData.move} reread={face.retry} />}
                {/* The read that carries the move notice, the copy line and the roster's count: said when it fails, never an empty. */}
                {canBrand && face.read.status === 'error' && (
                    <ReadFailed what="the move notice and the listing" onRetry={face.retry} data-testid="identity-face-failed" />
                )}

                {/* The identity plate: edited as it looks. */}
                <Panel as="section" padding="none" aria-labelledby="identity-plate" data-testid="identity-plate">
                    <h2 id="identity-plate" className="sr-only">Identity</h2>
                    <div
                        className={cx('relative h-[220px] overflow-hidden bg-well', banner.dragging && 'ring-2 ring-inset ring-accent')}
                        data-testid="plate-banner"
                        {...(canBrand ? banner.dropProps : {})}
                    >
                        {d.heroImageUrl.trim() !== '' && <BannerImage src={d.heroImageUrl} />}
                        {d.heroImageUrl.trim() === '' && (
                            <span className="absolute bottom-4 left-5 inline-flex items-center gap-1.5 text-[12px] text-faint md:bottom-auto md:top-5">
                                <i className="fa-regular fa-image text-[12px]" aria-hidden="true" />Org banner image · 1600 × 420
                            </span>
                        )}
                        {canBrand && (
                            <span className="absolute right-4 top-4 flex flex-wrap justify-end gap-2">
                                {banner.input}
                                <ActionButton variant="ghost" size="sm" loading={banner.busy} onClick={banner.pick} icon={<i className="fa-solid fa-upload text-[11px]" aria-hidden="true" />} data-testid="replace-banner">Replace banner</ActionButton>
                                <ActionButton variant="ghost" size="sm" onClick={() => setPasting(pasting === 'banner' ? null : 'banner')} aria-expanded={pasting === 'banner'} data-testid="paste-banner">Paste a link</ActionButton>
                                {d.heroImageUrl.trim() !== '' && <ActionButton variant="ghost" size="sm" onClick={() => edit('heroImageUrl', '', 'banner')} data-testid="remove-banner">Remove</ActionButton>}
                            </span>
                        )}
                    </div>
                    <div className="flex flex-col gap-6 px-6 pb-6">
                        <div className="grid grid-cols-1 gap-6 @min-[46rem]:grid-cols-[136px_minmax(0,1fr)_240px]">
                            {/* Positioned, so the logo is drawn over the banner it overlaps (the banner is positioned too). */}
                            <div className="relative -mt-12 flex flex-col items-start gap-2.5">
                                <div className={cx('rounded-2xl', logo.dragging && 'ring-2 ring-accent')} data-testid="plate-logo" {...(canBrand ? logo.dropProps : {})}>
                                    <OrgPicture name={d.name} src={d.iconUrl} accent={th.draft.accent} className="size-[136px] rounded-2xl text-[34px] ring-4 ring-panel" />
                                </div>
                                {canBrand && (
                                    <div className="flex w-[136px] flex-col gap-1.5">
                                        {logo.input}
                                        <ActionButton variant="ghost" size="sm" loading={logo.busy} onClick={logo.pick} icon={<i className="fa-solid fa-upload text-[11px]" aria-hidden="true" />} className="w-full justify-center" data-testid="replace-logo">Replace logo</ActionButton>
                                        <span className="flex gap-1.5">
                                            <ActionButton variant="ghost" size="sm" onClick={() => setPasting(pasting === 'logo' ? null : 'logo')} aria-expanded={pasting === 'logo'} className="flex-1 justify-center" data-testid="paste-logo">Paste a link</ActionButton>
                                            {/* Remove puts the seeded mark back, as the server does for a cleared logo. */}
                                            {d.iconUrl.trim() !== '' && d.iconUrl.trim() !== DEFAULT_BRAND_ICON && (
                                                <ActionButton variant="ghost" size="sm" aria-label="Remove the logo" title="Remove the logo" onClick={() => edit('iconUrl', DEFAULT_BRAND_ICON, 'logo')} icon={<i className="fa-solid fa-trash-can text-[11px]" aria-hidden="true" />} data-testid="remove-logo" />
                                            )}
                                        </span>
                                    </div>
                                )}
                            </div>
                            <div className="flex min-w-0 flex-col gap-3.5 pt-4">
                                {canBrand ? (
                                    <>
                                        <Field label="Org name" required aside={`${d.name.length} / ${IDENTITY_BOUNDS.nameMax}`} error={problems.name}>
                                            <TextInput type="text" autoComplete="organization" value={d.name} onChange={(e) => edit('name', e.target.value, 'name')} className="h-[52px] text-[26px] font-bold" data-testid="identity-name" />
                                        </Field>
                                        <Field label="Tagline" aside={`${d.motto.length} / ${IDENTITY_BOUNDS.mottoMax}`}>
                                            <TextInput type="text" autoComplete="off" maxLength={IDENTITY_BOUNDS.mottoMax} value={d.motto} onChange={(e) => edit('motto', e.target.value, 'tagline')} className="text-[15px]" data-testid="identity-tagline" />
                                        </Field>
                                    </>
                                ) : (
                                    <div className="flex flex-col gap-1.5" data-testid="identity-picture">
                                        <span className="text-[26px] font-bold leading-[1.2] text-ink">{d.name || 'Your org'}</span>
                                        {d.motto && <MonoLabel size="sm" tone="accent">{d.motto}</MonoLabel>}
                                    </div>
                                )}
                            </div>
                            <div className="flex flex-col gap-3.5 pt-4">
                                {canBrand ? (
                                    <Field label="Founded" error={problems.founded}>
                                        <TextInput type="text" inputMode="numeric" autoComplete="off" maxLength={4} placeholder={String(IDENTITY_BOUNDS.foundedMin + 53)} value={d.founded} onChange={(e) => edit('founded', e.target.value, 'founded')} data-testid="identity-founded" />
                                    </Field>
                                ) : d.founded && (
                                    <Field label="Founded" control={false}><span className="text-[15px] text-ink">{d.founded}</span></Field>
                                )}
                                {faceData?.memberCount != null && (
                                    <Field label="Members" control={false} data-testid="identity-members">
                                        <span className="flex items-baseline gap-2">
                                            <span className="text-[17px] font-semibold tabular-nums text-ink">{faceData.memberCount.toLocaleString('en-GB')}</span>
                                            <span className="inline-flex items-center gap-1 text-[12px] text-ok"><i className="fa-solid fa-circle-check text-[10px]" aria-hidden="true" />From the roster</span>
                                        </span>
                                    </Field>
                                )}
                            </div>
                        </div>
                        {(banner.error || logo.error) && <p role="alert" className="text-[12px] text-risk" data-testid="upload-refused">{banner.error ?? logo.error}</p>}
                        {canBrand && pasting !== null ? (
                            // A picture already hosted elsewhere: its address pasted (the kit's Paste URL), checked as the save checks it.
                            <Field
                                label={pasting === 'banner' ? 'Banner address' : 'Logo address'}
                                hint="A public https address of the picture."
                                error={pasting === 'banner' ? problems.heroImageUrl : problems.iconUrl}
                                data-testid="paste-field"
                            >
                                <div className="flex gap-2">
                                    <TextInput
                                        type="url"
                                        inputMode="url"
                                        autoComplete="off"
                                        spellCheck={false}
                                        placeholder="https://…"
                                        value={pasting === 'banner' ? d.heroImageUrl : d.iconUrl}
                                        onChange={(e) => {
                                            banner.clearError();
                                            logo.clearError();
                                            if (pasting === 'banner') edit('heroImageUrl', e.target.value, 'banner');
                                            else edit('iconUrl', e.target.value, 'logo');
                                        }}
                                        className="font-mono text-[12px]"
                                        data-testid="paste-input"
                                    />
                                    <ActionButton variant="ghost" size="sm" onClick={() => setPasting(null)} className="max-md:min-h-11">Done</ActionButton>
                                </div>
                            </Field>
                        ) : (problems.iconUrl || problems.heroImageUrl) && <p role="alert" className="text-[12px] text-risk">{problems.iconUrl ?? problems.heroImageUrl}</p>}

                        <div className="grid grid-cols-1 gap-6 @min-[46rem]:grid-cols-[minmax(0,1fr)_auto]">
                            <Field label="Focus tags" control={false} aside={`${d.tags.length} of ${IDENTITY_BOUNDS.tagsMax}`} error={tagWords ?? problems.tags} data-testid="identity-tags">
                                {/* One box, as a field: the tags and, while there is room, the typing after them. */}
                                <ul
                                    className={cx(
                                        'flex min-h-[46px] flex-wrap items-center gap-1.5 rounded-lg border border-line bg-well px-2 py-1.5',
                                        canBrand && 'transition-[border-color,box-shadow] duration-150 focus-within:border-accent-line focus-within:ring-3 focus-within:ring-accent-soft',
                                    )}
                                    aria-label="Focus tags"
                                >
                                    {!canBrand && d.tags.length === 0 && <li className="px-1.5 text-[13px] text-mute">None yet</li>}
                                    {d.tags.map((t) => (
                                        <li key={t.toUpperCase()} className="inline-flex min-h-[30px] items-center gap-0.5 rounded-full bg-panel-2 pl-3 pr-1 text-[12px] font-medium text-ink-2 ring-1 ring-line-2">
                                            {t}
                                            {canBrand && (
                                                <button type="button" aria-label={`Remove ${t}`} onClick={() => editList('tags', d.tags.filter((x) => x !== t), 'tags')} className="inline-flex size-[26px] items-center justify-center rounded-full text-faint hover:bg-ghost hover:text-ink max-md:size-11">
                                                    <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                                                </button>
                                            )}
                                        </li>
                                    ))}
                                    {canBrand && d.tags.length < IDENTITY_BOUNDS.tagsMax && (
                                        <li className="min-w-[160px] flex-1">
                                            {/* Bare: the box around the tags is the field's frame. */}
                                            <TextInput
                                                bare
                                                type="text"
                                                aria-label="Add a tag"
                                                placeholder={d.tags.length === 0 ? 'Add a tag, then Enter' : 'Add a tag'}
                                                autoComplete="off"
                                                value={tagTyped}
                                                // Several tags pasted between commas fit; each is still held to its own 40.
                                                maxLength={(IDENTITY_BOUNDS.tagLengthMax + 2) * IDENTITY_BOUNDS.tagsMax}
                                                onChange={(e) => { setTagTyped(e.target.value); setTagWords(null); }}
                                                onKeyDown={onTagKey}
                                                onBlur={() => addTyped(tagTyped)}
                                                className="h-[30px] px-1.5"
                                                data-testid="identity-tag-add"
                                            />
                                        </li>
                                    )}
                                </ul>
                            </Field>
                            <Field label="Recruiting" control={false} data-testid="identity-recruiting">
                                {canBrand ? (
                                    <div role="radiogroup" aria-label="Recruiting" className="flex w-fit flex-wrap gap-1 rounded-lg border border-line bg-well p-1">
                                        {RECRUITING.map((r) => {
                                            const on = d.recruiting === r;
                                            return (
                                                <button
                                                    key={r}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={on}
                                                    // Pressing the chosen one again takes the chip off: not said (spec 6.2).
                                                    onClick={() => edit('recruiting', on ? null : r, 'recruiting')}
                                                    className={cx('h-9 rounded-md px-3.5 text-[13px] max-md:min-h-11', on ? 'bg-accent-soft font-semibold text-accent ring-1 ring-accent-line' : 'font-medium text-ink-2 hover:bg-ghost hover:text-ink')}
                                                >
                                                    {FACE_RECRUITMENT_WORDS[r]}
                                                </button>
                                            );
                                        })}
                                    </div>
                                ) : d.recruiting && <Chip tone="neutral" size="sm">{FACE_RECRUITMENT_WORDS[d.recruiting]}</Chip>}
                                {canRecruiting && (
                                    <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" onClick={() => open('people.recruiting')} data-testid="recruiting-link">People › Recruiting</ActionButton>
                                )}
                            </Field>
                        </div>
                    </div>
                </Panel>

                {/* Beside each other from 66rem of column: the console's at 1440 (1440 less the rail and the page's padding). */}
                <div className="grid grid-cols-1 items-start gap-6 @min-[66rem]:grid-cols-[minmax(0,1fr)_600px]">
                    <div className="flex min-w-0 flex-col gap-4">
                        {canBrand && (
                            <Panel
                                as="section"
                                aria-labelledby="identity-about"
                                data-testid="identity-about"
                                header={(
                                    <div className="flex flex-wrap items-center gap-3">
                                        <MonoLabel as="h2" id="identity-about" size="sm" tone="accent" weight="bold">About</MonoLabel>
                                        {id.changed.has('blurb') && (
                                            <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-warn"><span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />Unsaved</span>
                                        )}
                                        <span className={cx('ml-auto font-mono text-[11px]', aboutPlain.length > IDENTITY_BOUNDS.aboutMax ? 'text-risk' : 'text-faint')} data-testid="about-count">
                                            {`${aboutPlain.length.toLocaleString('en-GB')} / ${IDENTITY_BOUNDS.aboutMax.toLocaleString('en-GB')}`}
                                        </span>
                                    </div>
                                )}
                            >
                                <BlurbEditor key={aboutEpoch} value={d.blurb} onChange={editAbout} />
                                {problems.blurb && <p role="alert" className="mt-2 text-[12px] text-risk">{problems.blurb}</p>}
                            </Panel>
                        )}

                        <Panel
                            as="section"
                            aria-labelledby="identity-links"
                            data-testid="identity-links"
                            header={(
                                <div className="flex items-center gap-3">
                                    <MonoLabel as="h2" id="identity-links" size="sm" tone="accent" weight="bold">Links</MonoLabel>
                                    <span className="ml-auto font-mono text-[11px] text-faint">{`${links} of ${IDENTITY_BOUNDS.pageLinksMax}`}</span>
                                </div>
                            )}
                        >
                            {canBrand ? (
                                <div className="flex flex-col gap-3">
                                    <NamedLink label="Discord invite" value={d.discordUrl} error={problems.discordUrl} placeholder="https://discord.gg/…" onChange={(v) => edit('discordUrl', v, 'discord')} testId="link-discord" />
                                    <NamedLink label={NAMED_LINKS.rsi.label} value={d.rsiUrl} error={problems.rsiUrl} placeholder="https://robertsspaceindustries.com/orgs/…" onChange={(v) => edit('rsiUrl', v, 'rsi')} testId="link-rsi" />
                                    <NamedLink label={NAMED_LINKS.website.label} value={d.websiteUrl} error={problems.websiteUrl} placeholder="https://…" onChange={(v) => edit('websiteUrl', v, 'website')} testId="link-website" />
                                    {d.links.map((l, i) => {
                                        const setLink = (patch: Partial<typeof l>) => editList('links', d.links.map((x, j) => (j === i ? { ...x, ...patch } : x)), 'links');
                                        const name = l.label || 'this link';
                                        return (
                                            // The page's Elsewhere draws them in this order: each can move up or down, and carry an icon.
                                            // One line each where there is room: the order, the icon, the label, the address, Remove.
                                            <div key={l.id} className="flex flex-col gap-2 @min-[36rem]:grid @min-[36rem]:grid-cols-[auto_58px_minmax(0,1fr)_minmax(0,1.5fr)_auto] @min-[36rem]:items-center" data-testid="more-link">
                                                <span className="flex gap-1 self-start @min-[36rem]:flex-col @min-[36rem]:gap-0.5 @min-[36rem]:self-center">
                                                    <button type="button" aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => editList('links', moveItem(d.links, i, -1), 'links')} className={ORDER_BUTTON} data-testid="link-up">
                                                        <i className="fa-solid fa-chevron-up text-[9px]" aria-hidden="true" />
                                                    </button>
                                                    <button type="button" aria-label={`Move ${name} down`} disabled={i === d.links.length - 1} onClick={() => editList('links', moveItem(d.links, i, 1), 'links')} className={ORDER_BUTTON} data-testid="link-down">
                                                        <i className="fa-solid fa-chevron-down text-[9px]" aria-hidden="true" />
                                                    </button>
                                                </span>
                                                {/* The icon alone in a small box; the list itself is the native one, laid over it (keyboard and screen reader intact). */}
                                                <span
                                                    className="relative inline-flex h-[42px] w-[58px] items-center justify-center gap-1.5 rounded-lg border border-line bg-well transition-[border-color,box-shadow] duration-150 focus-within:border-accent-line focus-within:ring-3 focus-within:ring-accent-soft hover:border-line-2"
                                                    title={linkIconChoices(l.icon ?? '').find((c) => c.value === (l.icon ?? '').trim())?.label ?? 'No icon'}
                                                >
                                                    <i className={cx(l.icon || 'fa-solid fa-ban', 'w-4 text-center text-[13px]', l.icon ? 'text-accent' : 'text-faint')} aria-hidden="true" />
                                                    <i className="fa-solid fa-chevron-down text-[8px] text-faint" aria-hidden="true" />
                                                    <Select aria-label="Link icon" value={l.icon ?? ''} onChange={(e) => setLink({ icon: e.target.value })} className="absolute inset-0 cursor-pointer opacity-0">
                                                        {linkIconChoices(l.icon ?? '').map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                                                    </Select>
                                                </span>
                                                <TextInput aria-label="Link label" placeholder="Label" maxLength={IDENTITY_BOUNDS.linkLabelMax} value={l.label} onChange={(e) => setLink({ label: e.target.value })} />
                                                <TextInput type="url" aria-label="Link address" placeholder="https://…" value={l.url} onChange={(e) => setLink(withAddress(l, e.target.value))} className="font-mono text-[12px]" />
                                                <ActionButton variant="ghost" size="sm" aria-label={`Remove ${name}`} onClick={() => editList('links', d.links.filter((_, j) => j !== i), 'links')} icon={<i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />} className="self-start max-md:min-h-11 @min-[36rem]:self-center" />
                                            </div>
                                        );
                                    })}
                                    {problems.links && <p role="alert" className="text-[12px] text-risk">{problems.links}</p>}
                                    {moreLinks < IDENTITY_BOUNDS.moreLinksMax && links < IDENTITY_BOUNDS.pageLinksMax && (
                                        <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" icon={<i className="fa-solid fa-plus text-[11px]" aria-hidden="true" />} onClick={() => edit('links', [...d.links, newMoreLink()], 'links')} data-testid="add-link">
                                            Add a link
                                        </ActionButton>
                                    )}
                                </div>
                            ) : (
                                <ul className="flex flex-col gap-1.5" data-testid="links-picture">
                                    {[['Discord invite', d.discordUrl], [NAMED_LINKS.rsi.label, d.rsiUrl], [NAMED_LINKS.website.label, d.websiteUrl], ...linksToSend(d.links).map((l) => [l.label, l.url])]
                                        .filter(([, url]) => url.trim() !== '')
                                        .map(([label, url]) => (
                                            <li key={`${label}${url}`} className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 text-[13px]">
                                                <span className="text-mute">{label}</span><span className="truncate font-mono text-[12px] text-ink-2">{url}</span>
                                            </li>
                                        ))}
                                </ul>
                            )}
                        </Panel>
                        {canTheme && (
                            <Panel
                                as="section"
                                aria-labelledby="identity-colour-title"
                                data-testid="identity-colour"
                                header={<MonoLabel as="h2" id="identity-colour-title" size="sm" tone="accent" weight="bold">Colour</MonoLabel>}
                            >
                                <div className="@container flex flex-col gap-4">
                                    <Switch
                                        label="Use our own accent"
                                        checked={themeOn}
                                        onChange={(next) => { void flipTheme(next); }}
                                        disabled={switching || saving}
                                        hint={themeOn ? 'Everyone in this org sees your accent now.' : 'Off: everyone sees the standard colour. Turning it on uses the colour below.'}
                                        data-testid="theme-switch"
                                    />
                                    {switchFailed && <p role="alert" className="text-[12px] leading-[1.45] text-risk" data-testid="theme-switch-failed">{switchFailed}</p>}
                                    <div className="grid grid-cols-1 gap-5 @min-[34rem]:grid-cols-2">
                                        <Field label={IDENTITY_COPY.accent} control={false}>
                                            <AccentPicker label={IDENTITY_COPY.accent} value={th.draft.accent} onChange={editAccent} />
                                            {th.draft.accent !== DEFAULT_ACCENT && (
                                                <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" onClick={() => editAccent(DEFAULT_ACCENT)} data-testid="accent-reset">Reset to the default</ActionButton>
                                            )}
                                        </Field>
                                        <Field label={IDENTITY_COPY.surface} control={false}>
                                            <SurfacePicker label={IDENTITY_COPY.surface} value={th.draft.surface} accent={th.draft.accent} report={false} onChange={editGround} />
                                            {DASHBOARD_LIGHT_LIVE && ownGround !== 'org' && (
                                                <p className="text-[12px] leading-[1.5] text-dim text-pretty" data-testid="surface-own-choice">{IDENTITY_COPY.surfaceOwnChoice(ownGround)}</p>
                                            )}
                                        </Field>
                                    </div>
                                    {ramp.length > 0 && (
                                        <div className="grid grid-cols-7 gap-1" role="img" aria-label="The shades generated from your accent" data-testid="theme-ramp">
                                            {/* Each stop's own colour, computed from the accent (lib/orgTheme accentRampHexes), never a literal. */}
                                            {ramp.map((s) => <span key={s.stop} className="h-4 rounded-[3px]" style={{ background: s.hex }} />)}
                                        </div>
                                    )}
                                    {measured && (
                                        <dl className="flex flex-col gap-1.5" data-testid="theme-measured">
                                            <MeasureRow name={`Accent text on the ${th.draft.surface} ground`} ratio={measured.text.ratio} testId="measure-text" />
                                            <MeasureRow name="Button label on the accent" ratio={measured.label.ratio} testId="measure-label" />
                                        </dl>
                                    )}
                                    {measured && (
                                        <p className={NOTE} data-testid="theme-fit-note">
                                            {measured.text.moved === 'none'
                                                ? `Your colour carries text as it is: it clears the ${TEXT_FLOOR}:1 floor on this ground unchanged.`
                                                : `Where your colour carries text on this ground it is ${measured.text.moved} until it clears ${TEXT_FLOOR}:1; the plate, the buttons and the banner keep it exactly. No colour is refused.`}
                                        </p>
                                    )}
                                </div>
                            </Panel>
                        )}
                    </div>

                    <div className="@container min-w-0">
                        <SeenByWall w={wall} changed={wallChanged} focus={wallFocus} openOf={openOf} />
                    </div>
                </div>

                {(canBrand || canTheme) && (
                    // A floating bar inside the page column from md up (the column stops at 1480px, so a bar run to the edges
                    // stopped short of them); edge to edge on a phone.
                    <div className="sticky bottom-0 z-10 -mx-4 flex flex-col gap-2 border-t border-line-2 bg-panel/95 px-4 py-3 pb-[max(0.75rem,var(--bar-inset-bottom))] backdrop-blur-sm md:bottom-4 md:mx-0 md:rounded-xl md:border md:pb-3 md:shadow-lift" data-testid="identity-save-bar">
                        {failed && (
                            <Banner
                                tone="risk"
                                title={failed.title}
                                data-testid="identity-save-failed"
                                action={failed.address ? (
                                    <ActionButton variant="link" size="sm" loading={addressBusy} onClick={() => { void retryAddress(); }} className="max-md:min-h-11" data-testid="address-retry">Try again</ActionButton>
                                ) : undefined}
                            >
                                {failed.words}
                            </Banner>
                        )}
                        <div className="flex flex-wrap items-center gap-3">
                            <span role="status" className={cx('inline-flex items-center gap-2 text-[12.5px] font-medium', count > 0 ? 'text-warn' : 'text-mute')} data-testid="identity-unsaved">
                                {count > 0 && <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />}
                                {count > 0 ? unsavedCountWords(count) : saved ? 'Saved.' : 'Nothing unsaved.'}
                            </span>
                            {count > 0 && <span className="min-w-0 flex-1 truncate text-[12.5px] text-mute" data-testid="identity-reach">{reachWords(focus !== null && count === 1 ? [focus] : fields)}</span>}
                            <span className="ml-auto flex gap-2">
                                {count > 0 && <ActionButton variant="ghost" size="sm" onClick={discard} disabled={saving} className="max-md:min-h-11">Discard</ActionButton>}
                                <ActionButton variant="primary" size="sm" onClick={() => { void save(); }} loading={saving} disabled={count === 0 || blocked || saving || switching} className="max-md:min-h-11" data-testid="identity-save">Save</ActionButton>
                            </span>
                        </div>
                    </div>
                )}
            </div>
        </ConsolePage>
    );
}

/** The banner across the plate's top, as visitors see it (a picture that will not load is not drawn). */
function BannerImage({ src }: { src: string }) {
    const [failed, setFailed] = useState(false);
    if (failed) return null;
    return <img src={src} alt="" onError={() => setFailed(true)} className="absolute inset-0 size-full object-cover" />;
}

function NamedLink({ label, value, error, placeholder, onChange, testId }: { label: string; value: string; error?: string; placeholder: string; onChange: (v: string) => void; testId: string }) {
    return (
        <Field label={label} error={error} className="@min-[30rem]:grid @min-[30rem]:grid-cols-[120px_minmax(0,1fr)] @min-[30rem]:items-center @min-[30rem]:gap-x-3">
            <TextInput type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} className="font-mono text-[12px]" data-testid={testId} />
        </Field>
    );
}

function MeasureRow({ name, ratio, testId }: { name: string; ratio: number; testId: string }) {
    const grade = gradeWords(ratio);
    return (
        <div className="flex items-baseline gap-2" data-testid={testId}>
            <dt className="flex-1 text-[12px] text-ink-2">{name}</dt>
            <dd className={cx('flex flex-none items-center gap-1 font-mono text-[11.5px] font-semibold', grade.ok ? 'text-ok' : 'text-warn')}>
                <i className={cx('fa-solid text-[10px]', grade.ok ? 'fa-check' : 'fa-triangle-exclamation')} aria-hidden="true" />
                {`${ratioWords(ratio)} ${grade.word}`}
            </dd>
        </div>
    );
}
