import React, { useState } from 'react';
import { groundRootProps } from '../../../../../lib/orgTheme';
import { normalizeHexColor } from '../../../../../lib/color';
import { sanitizeImageUrl, sanitizeImageUrlOrLocalPath } from '../../../../../lib/imageUrl';
import { ActionButton, Chip, MonoLabel, Segmented, TextInput, type SegmentedOptions } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import DoorDraftPreview from '../../appearance/DoorDraftPreview';
import type { MetadataDraft, ThemeDraft } from './identityModel';

/**
 * 1k's LIVE PREVIEW: the page's draft as people will see it, before anything is saved. Each Public face page shows the
 * views its own fields reach, under a visible "Preview as", opening on the one that page changes most.
 *
 *   Sign-in       the front door in its off mode: the sign-in card every visitor gets first (Name and logo opens here).
 *   Member        the app wears the accent on the draft's ground (members and clients alike: the org's ground is the
 *                 dashboard's default, as the surface picker says): a primary action, a link, a focus ring, icons,
 *                 and the four status colours, which never take the accent. Colour opens here. Public page the real
 *                 front door; the sign-in card while the page is off. Link card how a shared link unfurls: the
 *                 picture, the title, the line under it (Link preview opens here). Browser tab the tab's icon and
 *                 name, the browser colour, the phone's home-screen icon.
 *
 * The draft accent is scoped to the preview's own root (groundRootProps), never <body>. Nothing in a preview is
 * focusable: it is a picture of the app, not a second app. Sounds has no preview.
 */
export type PreviewView = 'login' | 'member' | 'door' | 'card' | 'tab';

const VIEW_WORDS: Readonly<Record<PreviewView, string>> = Object.freeze({
    login: 'Sign-in', member: 'Member', door: 'Public page', card: 'Link card', tab: 'Browser tab',
});

export interface LivePreviewProps {
    /** The views this page offers, in order (one, two or three: the kit Segmented holds three); the first is where it opens. */
    views: readonly PreviewView[];
    theme: ThemeDraft;
    org: { name: string; iconUrl: string };
    publicPage: { motto: string; heroImageUrl: string; enabled: boolean };
    /** Link preview's draft, for the link card and the browser tab. */
    link?: MetadataDraft;
}

const RISE = 'transition-[opacity,translate] duration-200 starting:opacity-0 starting:translate-y-1';

/** The host a shared link names: this org's own address. */
const host = (): string => (typeof window === 'undefined' ? 'ops.example.org' : window.location.host || 'ops.example.org');

export default function LivePreview({ views, theme, org, publicPage, link }: LivePreviewProps) {
    const [view, setView] = useState<PreviewView>(views[0]);
    const shown: PreviewView = views.includes(view) ? view : views[0];
    return (
        <section aria-label="Live preview" className="flex min-w-0 flex-col gap-3" data-testid="live-preview" data-view={shown}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {views.length > 1 ? (
                    <>
                        <MonoLabel as="span" size="xs" tone="dim" className="tracking-[0.2em]">Preview as</MonoLabel>
                        <Segmented label="Preview as" options={views.map((v) => ({ value: v, label: VIEW_WORDS[v] })) as unknown as SegmentedOptions} value={shown} onChange={(v) => setView(v as PreviewView)} size="sm" className="max-w-full flex-wrap" />
                    </>
                ) : (
                    <>
                        <MonoLabel size="xs" tone="dim" className="tracking-[0.2em]">Live preview</MonoLabel>
                        <span aria-hidden="true" className="h-px flex-1 bg-line-2" />
                    </>
                )}
                <span className="sr-only" data-testid="preview-view">{VIEW_WORDS[shown]}</span>
            </div>

            {shown === 'member' && (
                <div {...groundRootProps({ accent: theme.accent, surface: theme.surface })} inert className={`rounded-[13px] border border-line bg-panel p-5 ${RISE}`} data-testid="preview-member">
                    <div className="flex items-center gap-3">
                        <span className="flex-1 truncate text-[15px] font-bold uppercase tracking-[0.06em] text-ink">{org.name || 'Your org'}</span>
                        <Chip tone="accent" size="sm">Selected</Chip>
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2.5">
                        <ActionButton variant="primary" size="sm">Accept request</ActionButton>
                        <ActionButton variant="ghost" size="sm">Later</ActionButton>
                    </div>
                    <p className="mt-4 text-[13px] leading-[1.55] text-ink-2">
                        Interactive things carry the accent: this <span className="font-semibold text-accent underline underline-offset-2">link</span>, the focus ring below, and icons.
                    </p>
                    <TextInput type="text" tabIndex={-1} readOnly value="" placeholder="Focused field" aria-label="Focused field" className="mt-3 border-accent-line ring-3 ring-accent-soft" />
                    <div className="mt-3 flex items-center gap-3 text-accent">
                        <i className="fa-solid fa-location-arrow text-[14px]" aria-hidden="true" />
                        <i className="fa-solid fa-shield-halved text-[14px]" aria-hidden="true" />
                        <i className="fa-solid fa-satellite-dish text-[14px]" aria-hidden="true" />
                        <MonoLabel size="xs" tone="faint" className="ml-auto">Icons & highlights</MonoLabel>
                    </div>
                    <div className="mt-4 border-t border-line-2 pt-3">
                        <MonoLabel as="p" size="xs" tone="faint">Status colours</MonoLabel>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                            <Chip tone="ok" size="sm">Success</Chip>
                            <Chip tone="warn" size="sm">Pending</Chip>
                            <Chip tone="risk" size="sm">Failed</Chip>
                            <Chip tone="info" size="sm">Info</Chip>
                        </div>
                        <p className="mt-2.5 text-[12px] leading-[1.5] text-mute">These stay the same whatever accent you pick.</p>
                    </div>
                </div>
            )}

            {(shown === 'door' || shown === 'login') && (
                <DoorDraftPreview
                    eyebrow={false}
                    className={RISE}
                    draft={{ name: org.name, iconUrl: org.iconUrl, motto: publicPage.motto, heroImageUrl: publicPage.heroImageUrl }}
                    theme={{ accent: theme.accent, surface: theme.surface }}
                    pageOn={shown === 'door' && publicPage.enabled}
                />
            )}
            {shown === 'door' && !publicPage.enabled && (
                <p className="text-[12px] leading-[1.5] text-mute" data-testid="preview-page-off">Your public page is off, so visitors get the sign-in card. It is switched on in Public page.</p>
            )}

            {shown === 'card' && link && <LinkCard link={link} orgName={org.name} />}
            {shown === 'tab' && link && <BrowserTab link={link} org={org} />}
        </section>
    );
}

/** A shared link as a chat app unfurls it: the big picture, this org's address, the bold title, the line under it. */
function LinkCard({ link, orgName }: { link: MetadataDraft; orgName: string }) {
    const image = sanitizeImageUrl(link.imageUrl.trim());
    const title = link.title.trim() || orgName || 'Your org';
    // A picture that will not load is said, never drawn as a broken image.
    const [failed, setFailed] = useState<string | null>(null);
    const broken = !!image && failed === image;
    return (
        <div inert className={`overflow-hidden rounded-[13px] border border-line bg-panel ${RISE}`} data-testid="preview-card">
            <div className="aspect-[1.91/1] w-full bg-well">
                {image && !broken
                    ? <img src={image} alt="" referrerPolicy="no-referrer" onError={() => setFailed(image)} className="size-full object-cover" />
                    : (
                        <div className="flex size-full flex-col items-center justify-center gap-2 text-center text-dim" data-testid={broken ? 'preview-card-broken' : 'preview-card-noimage'}>
                            <i className={cx('fa-solid text-[22px]', broken ? 'fa-triangle-exclamation text-warn' : 'fa-image')} aria-hidden="true" />
                            <span className="px-6 text-[12px] leading-[1.45]">
                                {broken ? 'The picture did not load from its address. Choose it again, or remove it.' : 'No picture: a shared link shows the words alone.'}
                            </span>
                        </div>
                    )}
            </div>
            <div className="border-t border-line-2 px-4 py-3">
                <div className="truncate font-mono text-[11px] text-faint">{host()}</div>
                <div className="mt-1 line-clamp-2 text-[14px] font-semibold leading-[1.35] text-ink">{title}</div>
                {link.description.trim() && <p className="mt-1 line-clamp-2 text-[12.5px] leading-[1.45] text-mute">{link.description.trim()}</p>}
            </div>
        </div>
    );
}

/** The browser's tab and bar (the browser colour tints the bar on a phone), and the phone's home-screen icon. */
function BrowserTab({ link, org }: { link: MetadataDraft; org: { name: string; iconUrl: string } }) {
    const favicon = sanitizeImageUrl(link.faviconUrl.trim()) ?? sanitizeImageUrlOrLocalPath(org.iconUrl.trim());
    const pwa = sanitizeImageUrl(link.pwaIconUrl.trim()) ?? sanitizeImageUrlOrLocalPath(org.iconUrl.trim());
    const bar = normalizeHexColor(link.themeColor);
    const title = link.title.trim() || org.name || 'Your org';
    return (
        <div inert className={`flex flex-col gap-4 ${RISE}`} data-testid="preview-tab">
            <div className="overflow-hidden rounded-[13px] border border-line bg-panel">
                <div className="h-2.5 w-full bg-well" style={bar ? { backgroundColor: bar } : undefined} data-testid="preview-tab-bar" />
                <div className="flex items-end gap-1 bg-well px-3 pt-2">
                    <div className="flex min-w-0 max-w-[240px] items-center gap-2 rounded-t-[9px] bg-panel px-3 py-2">
                        {favicon
                            ? <img src={favicon} alt="" referrerPolicy="no-referrer" className="size-4 flex-none rounded-[3px] object-cover" />
                            : <i className="fa-solid fa-globe flex-none text-[12px] text-dim" aria-hidden="true" />}
                        <span className="truncate text-[12.5px] text-ink-2">{title}</span>
                    </div>
                </div>
                <div className="flex items-center gap-2 border-t border-line-2 px-3 py-2.5">
                    <i className="fa-solid fa-lock text-[10px] text-dim" aria-hidden="true" />
                    <span className="truncate font-mono text-[11.5px] text-mute">{host()}</span>
                </div>
            </div>
            <div className="flex items-center gap-4 rounded-[13px] border border-line bg-panel px-4 py-3.5">
                <span className="flex flex-col items-center gap-1.5">
                    {pwa
                        ? <img src={pwa} alt="" referrerPolicy="no-referrer" className="size-12 rounded-[12px] object-cover" />
                        : <span className="flex size-12 items-center justify-center rounded-[12px] bg-well text-dim"><i className="fa-solid fa-mobile-screen text-[16px]" aria-hidden="true" /></span>}
                    <span className="max-w-[72px] truncate text-[10.5px] text-ink-2">{org.name || 'Your org'}</span>
                </span>
                <p className="text-[12px] leading-[1.5] text-mute">On a phone&apos;s home screen.</p>
            </div>
        </div>
    );
}
