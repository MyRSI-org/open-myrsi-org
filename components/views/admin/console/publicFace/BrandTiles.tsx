import React, { useState } from 'react';
import { AUDIENCES, AUDIENCE_WORDS, FIELD_AUDIENCES, type Audience, type BrandField, type BrandRecruiting } from '../../../../../lib/brandIdentity';
import { FACE_RECRUITMENT_WORDS } from '../../../../../lib/allianceFace';
import { sanitizeImageUrl, sanitizeImageUrlOrLocalPath } from '../../../../../lib/imageUrl';
import { brandInk } from '../../../../../lib/orgTheme';
import { ActionButton, Chip, MonoLabel, Panel } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { DEFAULT_ACCENT } from '../../appearance/identityForm';
import { FIELD_WORDS } from './brandModel';


// =============================================================================
// Branding's audience tiles: each audience drawn small, in the browser, from the DRAFT, so a change shows everywhere it
// reaches before it is saved. The same tiles, larger, are the Clients and Members tabs' previews. Pictures pass the same
// checks their readers apply; no member is named but the viewer.
// =============================================================================

/** What every tile draws from: the draft as each audience would read it. */
export interface WallInput {
    name: string;
    iconUrl: string;
    heroImageUrl: string;
    motto: string;
    tags: readonly string[];
    aboutPlain: string;
    recruiting: BrandRecruiting | null;
    accent: string;
    /** The roster's count; null: not known here, and no figure is drawn. */
    memberCount: number | null;
    /** The org's own address (`lyra.myrsi.org`). */
    host: string;
    termsSaved: boolean;
    /** "Evening, Jim." */
    greeting: string;
    share: { title: string; description: string; image: string };
}

export type TileSize = 'tile' | 'large';

const initialsOf = (name: string): string =>
    name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';

/** The org's logo (a local seeded mark included), else its initials on the accent. */
export function OrgPicture({ name, src, accent, className }: { name: string; src: string; accent: string; className?: string }) {
    const safe = sanitizeImageUrlOrLocalPath(src.trim());
    const [failed, setFailed] = useState<string | null>(null);
    const ink = brandInk(accent)?.ink;
    if (safe && failed !== safe) {
        return <img src={safe} alt="" onError={() => setFailed(safe)} className={cx('flex-none object-cover', className)} />;
    }
    return (
        <span aria-hidden="true" className={cx('inline-flex flex-none items-center justify-center font-bold', className)} style={{ background: accent, color: ink }}>
            {initialsOf(name)}
        </span>
    );
}

/** The banner, else the accent's wash, at the box's height. */
function BannerBox({ src, accent, className, children }: { src: string; accent: string; className?: string; children?: React.ReactNode }) {
    const safe = sanitizeImageUrl(src.trim());
    return (
        <div className={cx('relative overflow-hidden bg-well', className)} style={safe ? undefined : { background: `linear-gradient(135deg, ${accent}55, transparent 75%)` }}>
            {safe && <img src={safe} alt="" className="absolute inset-0 size-full object-cover" />}
            {children}
        </div>
    );
}

function RecruitingChip({ recruiting }: { recruiting: BrandRecruiting | null }) {
    if (recruiting === null) return null;
    return <Chip tone={recruiting === 'Open' ? 'ok' : 'neutral'} size="sm">{recruiting === 'Open' ? 'Recruiting' : FACE_RECRUITMENT_WORDS[recruiting]}</Chip>;
}

const H: Record<TileSize, string> = { tile: 'h-[214px]', large: 'min-h-[320px]' };

/** The public page: the banner, the plate, the name, the tagline, the recruiting chip. */
export function PageTile({ w, size = 'tile' }: { w: WallInput; size?: TileSize }) {
    return (
        <div className={cx('flex flex-col overflow-hidden rounded-lg bg-well', H[size])} data-tile-body="page">
            <div className="flex h-6 flex-none items-center gap-2 border-b border-line-2 px-2.5 text-[10px] text-faint">
                <i className="fa-solid fa-lock text-[9.5px]" aria-hidden="true" /><span className="truncate">{w.host}</span>
            </div>
            <BannerBox src={w.heroImageUrl} accent={w.accent} className="h-14 flex-none" />
            <div className="relative -mt-4 flex items-end gap-2.5 px-3">
                <OrgPicture name={w.name} src={w.iconUrl} accent={w.accent} className="size-9 rounded-lg text-[11px] ring-2 ring-well" />
                <span className="min-w-0 truncate text-[13px] font-semibold leading-[1.25] text-ink">{w.name || 'Your org'}</span>
            </div>
            <div className="flex min-h-0 flex-col gap-1.5 px-3 pt-2">
                {w.motto && <MonoLabel size="xs" tone="accent" className="truncate">{w.motto}</MonoLabel>}
                <RecruitingChip recruiting={w.recruiting} />
                {w.aboutPlain && <p className="line-clamp-3 text-[11px] leading-[1.45] text-mute">{w.aboutPlain}</p>}
            </div>
        </div>
    );
}

/**
 * Clients: the client's home as it draws the org (the top bar's name and logo, the banner behind the welcome, "Request help" in
 * the accent, the tagline in the footer, the terms only when saved), whether or not the public page is on. Never the About.
 */
export function ClientsTile({ w, size = 'tile' }: { w: WallInput; size?: TileSize }) {
    const ink = brandInk(w.accent)?.ink;
    return (
        <div className={cx('flex flex-col overflow-hidden rounded-lg bg-well', H[size])} data-tile-body="clients">
            <div className="flex h-10 flex-none items-center gap-2 border-b border-line-2 px-3">
                <OrgPicture name={w.name} src={w.iconUrl} accent={w.accent} className="size-6 rounded-md text-[9.5px]" />
                <span className="min-w-0 truncate text-[12px] font-semibold text-ink">{w.name || 'Your org'}</span>
                <span className="ml-auto text-[10.5px] text-faint">My requests</span>
            </div>
            <BannerBox src={w.heroImageUrl} accent={w.accent} className={cx('flex-none', size === 'large' ? 'h-28' : 'h-[64px]')}>
                <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-3/4 bg-linear-to-t from-well via-well/70 to-transparent" />
                <span className={cx('absolute inset-x-3 bottom-2 truncate font-semibold text-ink', size === 'large' ? 'text-[15px]' : 'text-[12px]')}>Welcome, pilot</span>
            </BannerBox>
            <div className="flex flex-1 flex-col gap-2 px-3 pt-2.5">
                <span className="inline-flex h-[28px] w-fit flex-none items-center rounded-md px-3 text-[12px] font-semibold" style={{ background: w.accent, color: ink }}>Request help</span>
            </div>
            {(w.motto || w.termsSaved) && (
                <div className="flex flex-none items-center gap-2 border-t border-line-2 px-3 py-2 text-[10.5px] text-faint">
                    {w.motto && <span className="min-w-0 truncate" data-testid="tile-client-tagline">{w.motto}</span>}
                    {w.termsSaved && <span className="ml-auto flex-none" data-testid="tile-terms">Terms for clients</span>}
                </div>
            )}
        </div>
    );
}

/** Members: the sidebar's logo and name, the home band (banner, tagline) and the viewer's own greeting. */
export function MembersTile({ w, size = 'tile' }: { w: WallInput; size?: TileSize }) {
    return (
        <div className={cx('flex overflow-hidden rounded-lg bg-well', H[size])} data-tile-body="members">
            <div className={cx('flex flex-none flex-col gap-2.5 border-r border-line-2 py-3', size === 'large' ? 'w-36 items-start px-3' : 'w-14 items-center')}>
                <span className="flex min-w-0 max-w-full items-center gap-2">
                    <OrgPicture name={w.name} src={w.iconUrl} accent={w.accent} className="size-7 flex-none rounded-md text-[9.5px]" />
                    {size === 'large' && <span className="truncate text-[12px] font-semibold text-ink" data-testid="tile-sidebar-name">{w.name || 'Your org'}</span>}
                </span>
                {[0, 1, 2, 3].map((i) => <span key={i} aria-hidden="true" className={cx('h-1.5 rounded-full', size === 'large' ? 'w-20' : 'w-7', i === 0 ? '' : 'bg-line-2')} style={i === 0 ? { background: w.accent } : undefined} />)}
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
                <BannerBox src={w.heroImageUrl} accent={w.accent} className={cx('flex-none', size === 'large' ? 'h-32' : 'h-[84px]')}>
                    <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-3/4 bg-linear-to-t from-well via-well/70 to-transparent" />
                    <div className="absolute inset-x-3 bottom-2 flex min-w-0 flex-col gap-0.5">
                        <span className="truncate text-[13px] font-semibold text-ink" data-testid="tile-greeting">{w.greeting}</span>
                        {w.motto && <MonoLabel size="xs" tone="accent" className="truncate">{w.motto}</MonoLabel>}
                    </div>
                </BannerBox>
                <div className="flex flex-col gap-1 px-3 pt-3">
                    <MonoLabel size="xs" tone="faint">Needs you</MonoLabel>
                    <span className="h-2 w-3/4 rounded-full bg-line-2" aria-hidden="true" />
                    <span className="h-2 w-1/2 rounded-full bg-line-2" aria-hidden="true" />
                </div>
            </div>
        </div>
    );
}

/**
 * Discord: a sample post in the org's name and logo. Its colour is fixed, never ours (our colour never reaches Discord,
 * FIELD_AUDIENCES). Its words name nobody.
 */
export function DiscordTile({ w }: { w: WallInput }) {
    return (
        <div className="flex h-[214px] gap-2.5 overflow-hidden rounded-lg bg-well p-3" data-tile-body="discord">
            <OrgPicture name={w.name} src={w.iconUrl} accent={DEFAULT_ACCENT} className="size-8 rounded-full text-[10px]" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="flex items-center gap-1.5">
                    <span className="truncate text-[12px] font-semibold text-ink">{`${w.name || 'Your org'} Operations`}</span>
                    <MonoLabel size="xs" tone="mute">Bot</MonoLabel>
                    <span className="text-[10.5px] text-faint">Today</span>
                </span>
                {/* The bot's post keeps its own colour, MyRSI's voice (the platform token), whatever the org's accent. */}
                <div className="flex flex-col gap-1.5 rounded-md border-l-4 border-l-platform ground-light:border-l-platform-deep bg-panel-2 px-2.5 py-2" data-testid="tile-discord-embed">
                    <span className="text-[11.5px] font-semibold text-ink">A new request</span>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                        <div><dt className="text-[10px] font-semibold text-ink-2">Service</dt><dd className="text-[11px] text-mute">Medevac</dd></div>
                        <div><dt className="text-[10px] font-semibold text-ink-2">Status</dt><dd className="text-[11px] text-mute">Waiting for a crew</dd></div>
                    </dl>
                    <span className="flex items-center gap-1.5 pt-0.5 text-[10.5px] text-faint">
                        <OrgPicture name={w.name} src={w.iconUrl} accent={DEFAULT_ACCENT} className="size-3.5 rounded-sm text-[9.5px]" />
                        {w.name || 'Your org'}
                    </span>
                </div>
                <span className="inline-flex h-6 w-fit items-center rounded bg-panel-2 px-2.5 text-[10.5px] font-medium text-ink-2" aria-hidden="true">Open the request</span>
            </div>
        </div>
    );
}

/** A shared link: the browser tab and the share card (sharePreviewOf on the draft). */
export function PreviewTile({ w }: { w: WallInput }) {
    const image = sanitizeImageUrl(w.share.image);
    return (
        <div className="flex h-[214px] flex-col gap-2.5 overflow-hidden rounded-lg bg-well p-3" data-tile-body="preview">
            <span className="inline-flex h-7 w-fit max-w-full items-center gap-2 rounded-t-md bg-panel-2 px-2.5">
                <OrgPicture name={w.name} src={w.iconUrl} accent={w.accent} className="size-3.5 rounded-sm text-[9.5px]" />
                <span className="truncate text-[11px] text-ink-2">{w.share.title || w.name}</span>
            </span>
            <div className="flex min-h-0 gap-2.5 rounded-md border-l-4 bg-panel-2 p-2.5" style={{ borderLeftColor: w.accent }}>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="truncate text-[10.5px] text-faint">{w.host}</span>
                    <span className="truncate text-[12px] font-semibold text-ink" data-testid="tile-share-title">{w.share.title}</span>
                    <p className="line-clamp-3 text-[11px] leading-[1.45] text-mute" data-testid="tile-share-description">{w.share.description}</p>
                </div>
                {image && <img src={image} alt="" className="w-[76px] flex-none rounded object-cover" />}
            </div>
        </div>
    );
}

const AUDIENCE_ICON: Readonly<Record<Audience, string>> = Object.freeze({
    page: 'fa-globe', clients: 'fa-user-shield', members: 'fa-users', discord: 'fa-brands fa-discord', preview: 'fa-link',
});

const TILE: Readonly<Record<Audience, (p: { w: WallInput }) => React.ReactElement>> = Object.freeze({
    page: PageTile, clients: ClientsTile, members: MembersTile, discord: DiscordTile, preview: PreviewTile,
});

/**
 * "Seen by": every audience at once, from the draft. A tile says "Changes" when a changed field reaches it (FIELD_AUDIENCES);
 * the line above counts the focused field's audiences ("About changes 3 of 6"). Each tile's Open goes to that audience's tab,
 * drawn only when the viewer may open it; Discord's goes to Connections › Discord, in its own words.
 */
export function SeenByWall({ w, changed, focus, openOf }: {
    w: WallInput;
    changed: readonly BrandField[];
    /** The field the save bar names (the last one changed). */
    focus: BrandField | null;
    openOf: (audience: Audience) => (() => void) | null;
}) {
    const reached = new Set<Audience>(changed.flatMap((f) => FIELD_AUDIENCES[f]));
    return (
        <section aria-labelledby="seen-by" className="flex min-w-0 flex-col gap-3" data-testid="seen-by">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <MonoLabel as="h2" id="seen-by" size="sm" tone="accent" weight="bold">Seen by</MonoLabel>
                {focus !== null && (
                    <span className="text-[12px] text-mute" data-testid="seen-by-focus">
                        {'With your unsaved change, '}
                        <span className="font-semibold text-ink-2">{FIELD_WORDS[focus]}</span>
                        {` changes ${FIELD_AUDIENCES[focus].length} of ${AUDIENCES.length}`}
                    </span>
                )}
            </div>
            <div className="grid grid-cols-1 gap-3 @min-[34rem]:grid-cols-2">
                {AUDIENCES.map((a) => {
                    const Tile = TILE[a];
                    const open = openOf(a);
                    return (
                        <Panel key={a} as="article" padding="sm" aria-label={AUDIENCE_WORDS[a]} data-audience={a} data-changes={reached.has(a) ? 'true' : 'false'}>
                            <header className="mb-2 flex items-center gap-2">
                                <i className={cx(AUDIENCE_ICON[a].startsWith('fa-brands') ? AUDIENCE_ICON[a] : `fa-solid ${AUDIENCE_ICON[a]}`, 'text-[11px] text-dim')} aria-hidden="true" />
                                <h3 className="text-[13px] font-semibold text-ink">{AUDIENCE_WORDS[a]}</h3>
                                {reached.has(a) && (
                                    <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-warn" data-testid="tile-changes">
                                        <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />Changes
                                    </span>
                                )}
                                {open && (
                                    <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" onClick={open} aria-label={a === 'discord' ? 'Open Connections › Discord' : `Open the ${AUDIENCE_WORDS[a]} tab`}>
                                        {a === 'discord' ? 'Connections › Discord' : 'Open'}
                                    </ActionButton>
                                )}
                            </header>
                            <Tile w={w} />
                        </Panel>
                    );
                })}
            </div>
        </section>
    );
}
