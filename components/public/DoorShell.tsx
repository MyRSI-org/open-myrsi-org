import React, { ReactNode, useEffect, useState } from 'react';
import parse from 'html-react-parser';
import type { Announcement } from '../../types';
import { Chip, MonoLabel, OrgNoticeGroup, Panel, StatusChip } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import { safeExternalHref } from '../../lib/linkUrl';
import { DoorTheme, groundRootProps } from '../../lib/orgTheme';
import { FACE_RECRUITMENT_CHIP } from '../../lib/allianceFace';
import SignInCard, { DiscordButton } from './SignInCard';
import {
    DoorMode, DoorPayload, DoorService, DoorStats, DoorTestimonial,
    answeringChip, doorNotices, formatPickup, formatRatedAt, formatRating,
    POWERED_BY, PREVIEW_STRIP, purposeAnswersWork, purposeRecruits,
} from './doorCopy';
import { CLOCK_STRIP } from './clockStrip';

// =============================================================================
// DoorShell — the published page, the shell the front door wears while the org's page is ON.
// =============================================================================
// With the page off, and for a failed sign-in or a refusal on either switch, the door is
// SignInDoor.tsx, which borrows the plate, the footer and the notices card from here. The OFF shape
// below remains a published page collapsed to its card (`/login`) and the console's previews of a door
// that is off. Regions, in order: the header band (plate · name · the anchors when on · the answering
// chip · SIGN IN), the hero (the org's banner or the accent wash), the plate + name + motto + the two
// stats, the body grid, the footer. ON: the left column (ABOUT · NOTICES · SERVICES · OPENINGS · WHAT
// CLIENTS SAY) and the rail (the card · AT A GLANCE · ELSEWHERE). OFF: the card centred at 420px with
// the notices under it.
//
// Colour: the org's colour through the surface tokens — the BRAND family exact on the filled
// shapes and the fitted ACCENT family on every thin mark (the motto, hairlines, links); set on
// <body> by TenantSurface / the SSR injector, and re-scoped on THIS root by `theme` (the org's
// `data-ground` + the ground's fit — lib/orgTheme.ts groundRootProps), never the member's own
// ground, which the body may wear (lib/ground.ts). The semantic four are fixed, and the one
// brand literal (Discord) is `bg-discord`. Nothing here is a hex.
//
// Layout is CONTAINER-driven: the root is an `@container`, and every responsive utility below
// is a container variant at the SAME widths the viewport scale uses — `@min-[40rem]:` = the
// viewport `sm:` (640px) · `@min-[48rem]:` = `md:` (768px) · `@min-[64rem]:` = `lg:` (1024px)
// (Tailwind's named `@sm` / `@md` / `@lg` are 24 / 28 / 32rem, which would flip the door's
// phone layout at 384px). On the real page the shell is viewport-wide, so nothing moves; in
// the admin tab's 390px frame the same markup reflows to the phone layout.
//
// The ground, the band's bar and the footer's bar run the full width; everything ON them (the
// band's row, the hero, the plate row, the body, the footer's row) sits in ONE centred column
// capped at 1,180px, gutters included. The banner (an org supplies 1600x420) is drawn at that
// aspect, cover and centred, so a banner of that shape shows whole at every width and any other
// crops evenly; framed with rounded corners once the window is wider than the column. On the page
// the root is a min-height column on dvh with the footer last, so a short page keeps it at the
// foot of the window.
//
// Rendered BEFORE anything is authenticated. It reads no context: everything comes in as
// `payload` and the three lazy cards fetch `/api/public?resource=…` when the projection did
// not carry their rows.

export interface DoorShellProps {
    payload: DoorPayload;
    /** Defaults to the payload's own switch; `/login` forces `off`. */
    mode?: DoorMode;
    /** The org's slug, for the lazy public reads. */
    slug?: string;
    /** The admin's preview: the mono strip on top, and every sign-in inert. */
    preview?: boolean;
    /** Absent ⇒ no sign-in action anywhere (the preview). */
    onSignIn?: () => void;
    /**
     * The org's theme for THIS root: its accent fitted for the chosen ground and the org's
     * `data-ground` — spread on the shell's own root so a draft (the identity step's preview) or the
     * door never touches <body>, and never wears a member's own ground (DashboardApp passes
     * doorThemeOf, which always names one). Null ⇒ inherit the body.
     */
    theme?: DoorTheme | null;
    /**
     * The shell grows into a min-height column its caller draws (the door under the maintenance strip) instead of
     * owning the window's height itself, so the strip and the page together fill it and the footer stays at the foot.
     */
    grow?: boolean;
}

/** The door's one column: centred, 1,180px with its gutters. */
const COLUMN = 'mx-auto w-full max-w-[1180px]';

async function fetchJson<T>(url: string): Promise<T | null> {
    try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) return null;
        return (await res.json()) as T;
    } catch {
        return null;
    }
}

const encode = (slug: string) => encodeURIComponent(slug);

// ── Small pieces ────────────────────────────────────────────────────────────────

/** A section's eyebrow: the canvas draws every one at 700. */
const SectionHead: React.FC<{ id: string; icon: string; title: string; children?: ReactNode }> = ({ id, icon, title, children }) => (
    <div className="flex items-center gap-2.5 px-5 py-3.5 border-b border-line-2">
        <i className={cx('fa-solid text-[11px] text-accent', icon)} aria-hidden="true" />
        <MonoLabel as="h2" id={id} size="sm" tone="ink" weight="bold" className="tracking-[0.22em]">{title}</MonoLabel>
        {children != null && <div className="ml-auto flex items-center">{children}</div>}
    </div>
);

const SectionCard: React.FC<{ id?: string; labelledBy: string; className?: string; children: ReactNode }> = ({ id, labelledBy, className, children }) => (
    <Panel as="section" padding="none" id={id} aria-labelledby={labelledBy} className={cx('scroll-mt-[calc(70px+var(--shell-inset-top))]', className)}>
        {children}
    </Panel>
);

/** The accent-tinted outline button of the canvas (SIGN IN TO REQUEST / SIGN IN TO APPLY). Inert without a handler. */
const AccentOutline: React.FC<{ onClick?: () => void; children: ReactNode }> = ({ onClick, children }) => {
    const cls = 'inline-flex items-center font-mono font-bold text-[9.5px] uppercase tracking-[0.14em] leading-none text-accent border border-accent-line rounded-md px-2.5 py-[7px]';
    if (!onClick) return <span className={cls}>{children}</span>;
    return (
        <button type="button" onClick={onClick} className={cx(cls, 'hover:bg-accent-soft outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line')}>
            {children}
        </button>
    );
};

const Stars: React.FC<{ n: number }> = ({ n }) => (
    <span className="text-accent text-xs tracking-[2px]" aria-label={`${n} out of 5 stars`}>
        {Array.from({ length: 5 }, (_, i) => (
            <i key={i} className={cx('fa-solid fa-star', i < n ? '' : 'opacity-25')} aria-hidden="true" />
        ))}
    </span>
);

/**
 * The plate: the org's own mark drawn bare, whole and with its transparency kept (no tile and no ring behind a logo,
 * contained, never cropped), its glow following the mark's own shape on the hero; with no mark, or one that will not
 * load, the shield on the BRAND gradient, the colour exact with computed ink.
 */
export const Plate: React.FC<{ src: string; name: string; size: 'band' | 'hero' | 'mark' }> = ({ src, name, size }) => {
    const [broken, setBroken] = useState(false);
    const image = !!src && !broken;
    // `mark`: the sign-in door's (SignInDoor.tsx), the org's mark in its rings beside its name; bare like the others.
    const box = size === 'band'
        ? 'size-7 rounded-lg'
        : size === 'mark'
            ? 'size-14 @min-[48rem]:size-20 rounded-xl @min-[48rem]:rounded-2xl'
            : cx(
                'size-[66px] @min-[40rem]:size-24 rounded-[15px] @min-[40rem]:rounded-[18px]',
                image
                    ? 'drop-shadow-[0_0_18px_var(--sf-accent-glow)]'
                    : 'border-[3px] @min-[40rem]:border-4 border-ground shadow-[0_0_34px_-6px_var(--sf-accent-glow)]',
            );
    return (
        <div
            className={cx('flex-none flex items-center justify-center overflow-hidden', !image && 'bg-linear-160 from-brand to-brand-deep', box)}
            data-testid={`door-plate-${size}`}
            data-plate={image ? 'image' : 'glyph'}
        >
            {/* Decorative beside the name the band and the h1 already carry; the fallback glyph likewise. */}
            {image
                ? <img src={src} alt="" className="size-full object-contain" onError={() => setBroken(true)} />
                : <i className={cx('fa-solid fa-shield-halved text-on-brand', size === 'band' ? 'text-sm' : size === 'mark' ? 'text-[24px] @min-[48rem]:text-[34px]' : 'text-3xl @min-[40rem]:text-[40px]')} aria-hidden="true" title={name} />}
        </div>
    );
};

// ── The band, the hero, the plate row, the footer ───────────────────────────────

const Band: React.FC<{
    payload: DoorPayload; mode: DoorMode; anchors: Array<{ id: string; label: string }>;
    chip: ReactNode; onSignIn?: () => void; inertSignIn: boolean; preview: boolean;
}> = ({ payload, mode, anchors, chip, onSignIn, inertSignIn, preview }) => (
    <header className={cx('sticky z-20 h-[58px] border-b border-line-2 bg-chrome/92 backdrop-blur-sm', preview ? 'top-0' : 'top-(--shell-inset-top)')}>
        <div className={cx(COLUMN, 'h-full flex items-center gap-3 @min-[40rem]:gap-[18px] px-4 @min-[40rem]:px-7')} data-testid="door-band-row">
            <Plate src={payload.org.iconUrl} name={payload.org.name} size="band" />
            <div className="font-sans font-bold text-[13.5px] leading-none tracking-[0.05em] uppercase text-ink truncate min-w-0" data-testid="door-band-name">{payload.org.name}</div>
            {mode === 'on' && anchors.length > 0 && (
                <>
                    <div className="hidden @min-[48rem]:block w-px h-5 bg-line-2" aria-hidden="true" />
                    <nav aria-label="Sections" className="hidden @min-[48rem]:flex items-center gap-[18px]" data-testid="door-anchors">
                        {anchors.map((a) => (
                            <a key={a.id} href={`#${a.id}`} className="font-sans font-medium text-[12.5px] leading-none text-mute hover:text-ink transition-colors">{a.label}</a>
                        ))}
                    </nav>
                </>
            )}
            <div className="flex-1" />
            {chip != null && <div className="hidden @min-[40rem]:flex items-center">{chip}</div>}
            {(onSignIn || inertSignIn) && (
                <DiscordButton onClick={onSignIn} size="band" data-testid="door-band-signin">Sign in</DiscordButton>
            )}
        </div>
    </header>
);

const Hero: React.FC<{ src: string; preview: boolean }> = ({ src, preview }) => {
    const [broken, setBroken] = useState(false);
    const image = src && !broken;
    return (
        <div
            className={cx(
                COLUMN,
                'relative overflow-hidden bg-linear-135 from-accent-soft via-panel via-58% to-ground @min-[76rem]:mt-5 @min-[76rem]:rounded-[14px]',
                // The banner at the shape an org is asked for (1600x420); the wash, which has no shape of its own, at the canvas's heights.
                image ? 'aspect-[1600/420]' : 'h-[120px] @min-[40rem]:h-[214px]',
            )}
            data-testid="door-hero"
            data-hero={image ? 'banner' : 'wash'}
        >
            {image
                ? <img src={src} alt="" className="absolute inset-0 size-full object-cover object-center" onError={() => setBroken(true)} />
                : (
                    <>
                        <div className="absolute inset-0 bg-[repeating-linear-gradient(115deg,var(--sf-accent-soft)_0_2px,transparent_2px_11px)] opacity-40" aria-hidden="true" />
                        <div className="absolute inset-0 bg-radial-[120%_90%_at_22%_15%] from-brand/25 to-transparent to-[62%]" aria-hidden="true" />
                        {preview && (
                            <MonoLabel size="xs" tone="accent" className="absolute left-[26px] top-[22px] inline-flex items-center gap-2 border border-dashed border-accent-line rounded-md px-2.5 py-[7px] tracking-[0.16em]">
                                <i className="fa-regular fa-image text-[10px]" aria-hidden="true" />Banner · org supplied 1600×420
                            </MonoLabel>
                        )}
                    </>
                )}
            <div className="absolute inset-0 bg-linear-to-b from-transparent from-40% to-ground/90" aria-hidden="true" />
        </div>
    );
};

/** A count groups its thousands; a year never does (2952, not 2,952). */
const HeroStat: React.FC<{ value: number; label: string; testId: string; kind: 'count' | 'year' }> = ({ value, label, testId, kind }) => (
    <div className="text-right" data-testid={testId}>
        <div className="font-sans font-bold text-xl leading-none text-ink tabular-nums">{kind === 'year' ? String(value) : value.toLocaleString()}</div>
        <MonoLabel size="xs" tone="faint" as="div" className="mt-2 tracking-[0.16em]">{label}</MonoLabel>
    </div>
);

const PlateRow: React.FC<{ payload: DoorPayload; chip: ReactNode }> = ({ payload, chip }) => {
    const members = typeof payload.memberCount === 'number' ? payload.memberCount : null;
    const founded = typeof payload.founded === 'number' ? payload.founded : null;
    return (
        <div className={cx(COLUMN, 'px-4 @min-[40rem]:px-7')} data-testid="door-plate-row">
            <div className="relative flex flex-wrap items-end gap-4 @min-[40rem]:gap-5 -mt-[34px] @min-[40rem]:-mt-[46px]">
                <Plate src={payload.org.iconUrl} name={payload.org.name} size="hero" />
                {/* Padded by the row's lift, so the name starts at the banner's foot however tall the tagline and chip make it. */}
                <div className="flex-1 min-w-[200px] pb-1.5 pt-[34px] @min-[40rem]:pt-[46px]">
                    <h1 className="font-sans font-bold text-[22px] @min-[40rem]:text-[30px] leading-[1.05] tracking-[-0.02em] text-ink text-balance" data-testid="door-name">{payload.org.name}</h1>
                    {payload.motto && (
                        <MonoLabel as="p" size="lg" tone="accent" className="mt-2.5 tracking-[0.22em] text-pretty" data-testid="door-motto">{payload.motto}</MonoLabel>
                    )}
                    {payload.recruitment != null && (
                        <Chip tone={payload.recruitment === 'Open' ? 'ok' : 'neutral'} size="sm" boxed className="mt-3 tracking-[0.14em]" data-testid="door-recruitment" data-recruitment={payload.recruitment}>
                            {FACE_RECRUITMENT_CHIP[payload.recruitment]}
                        </Chip>
                    )}
                    {chip != null && <div className="@min-[40rem]:hidden mt-3">{chip}</div>}
                </div>
                {(members !== null || founded !== null) && (
                    <div className="flex gap-[22px] pb-2" data-testid="door-hero-stats">
                        {members !== null && <HeroStat value={members} label="Members" testId="door-stat-members" kind="count" />}
                        {members !== null && founded !== null && <div className="w-px bg-line-2" aria-hidden="true" />}
                        {founded !== null && <HeroStat value={founded} label="Founded" testId="door-stat-founded" kind="year" />}
                    </div>
                )}
            </div>
        </div>
    );
};

export const Footer: React.FC<{ name: string }> = ({ name }) => (
    <footer className="mt-auto border-t border-line-2 bg-ground-2">
        <div className={cx(COLUMN, 'px-4 @min-[40rem]:px-7 py-[18px] flex flex-wrap items-center gap-3.5')} data-testid="door-footer-row">
            <MonoLabel size="sm" tone="faint" className="tracking-[0.2em]">{name}</MonoLabel>
            <span className="text-line" aria-hidden="true">·</span>
            <MonoLabel size="sm" tone="faint" weight="normal">{POWERED_BY}</MonoLabel>
            <div className="flex-1" />
        </div>
    </footer>
);

// ── The left column's cards ─────────────────────────────────────────────────────

// SAFETY: blurbHtml is emitted server-side by the JSON-to-safe-HTML walker in lib/tiptapValidate.ts
// (allowlisted tags, every text node escaped), so parsing it into elements here is XSS-safe by
// construction. Do NOT swap to a different source without re-evaluating.
const AboutCard: React.FC<{ text: string; html: string; tags: string[] }> = ({ text, html, tags }) => (
    <SectionCard id="about" labelledBy="door-about-heading">
        <SectionHead id="door-about-heading" icon="fa-circle-info" title="About" />
        <div className="px-5 pt-[18px] pb-5">
            {html
                ? <div className="minimal-rich-editor-content max-w-none text-[14.5px] leading-[1.7] text-ink-2">{parse(html)}</div>
                : text
                    ? <p className="font-sans text-[14.5px] leading-[1.7] text-ink-2 whitespace-pre-line text-pretty">{text}</p>
                    : null}
            {tags.length > 0 && (
                <ul className={cx('flex flex-wrap gap-[7px] list-none', (html || text) && 'mt-[18px]')} data-testid="door-tags">
                    {tags.map((t) => (
                        <li key={t} className="font-mono font-medium text-[10px] leading-none uppercase tracking-[0.1em] text-mute border border-line bg-well rounded-[5px] px-2.5 py-2">{t}</li>
                    ))}
                </ul>
            )}
        </div>
    </SectionCard>
);

/**
 * The notices, signed by the org: the public projection carries no member's name, and the card signed `org` never
 * reads one even if a payload carried it. The clock is read once per mount (a visitor's page).
 */
export const NoticesCard: React.FC<{ notices: Announcement[]; orgName: string; orgIconUrl: string }> = ({ notices, orgName, orgIconUrl }) => {
    const [now] = useState(() => Date.now());
    return (
        <div id="notices" className="scroll-mt-[calc(70px+var(--shell-inset-top))]">
            <OrgNoticeGroup
                notices={notices}
                signedBy="org"
                orgName={orgName}
                orgIconUrl={orgIconUrl || undefined}
                bareIcon
                now={now}
                data-testid="door-notices"
            />
        </div>
    );
};

const ServicesCard: React.FC<{ slug: string; rows?: DoorService[]; onSignIn?: () => void; inert: boolean }> = ({ slug, rows, onSignIn, inert }) => {
    const [items, setItems] = useState<DoorService[] | null>(rows ?? null);
    useEffect(() => {
        if (rows || !slug) return;
        let cancelled = false;
        void fetchJson<{ items: DoorService[] }>(`/api/public?resource=services&slug=${encode(slug)}`).then((data) => {
            if (!cancelled) setItems(data?.items || []);
        });
        return () => { cancelled = true; };
    }, [rows, slug]);
    if (!items || items.length === 0) return null;
    return (
        <SectionCard id="services" labelledBy="door-services-heading">
            <SectionHead id="door-services-heading" icon="fa-briefcase" title="Services">
                {(onSignIn || inert) && <AccentOutline onClick={onSignIn}>Sign in to request</AccentOutline>}
            </SectionHead>
            <ul className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2.5 px-5 pt-4 pb-5 list-none">
                {items.map((svc) => (
                    <li key={svc.name} className="border border-line-2 bg-well rounded-[10px] px-[15px] py-3.5 hover:border-accent-line transition-colors">
                        <div className="flex items-center gap-2.5">
                            {svc.icon && <i className={cx(svc.icon, 'text-[13px] text-accent w-4 text-center')} aria-hidden="true" />}
                            <h3 className="font-sans font-semibold text-[13px] leading-none text-ink">{svc.name}</h3>
                        </div>
                        {svc.description && <p className="font-sans text-xs leading-[1.55] text-mute mt-[9px] text-pretty">{svc.description}</p>}
                    </li>
                ))}
            </ul>
        </SectionCard>
    );
};

/**
 * OPENINGS: the external openings `public_openings` allows, each applied for after sign-in; and, where the org's model
 * takes them, the general path. Apply is the sign-in: the applicant's own form, after it, resolves the opening.
 */
const OpeningsCard: React.FC<{ openings: NonNullable<DoorPayload['openings']>; general: boolean; onSignIn?: () => void; inert: boolean }> = ({ openings, general, onSignIn, inert }) => {
    const acts = !!onSignIn || inert;
    return (
        <SectionCard id="openings" labelledBy="door-openings-heading">
            <SectionHead id="door-openings-heading" icon="fa-user-plus" title="Openings">
                {acts && openings.length > 0 && <AccentOutline onClick={onSignIn}>Sign in to apply</AccentOutline>}
            </SectionHead>
            {openings.length > 0 && (
                <ul className="px-3 py-2.5 list-none" data-testid="door-openings">
                    {openings.map((o) => (
                        <li key={o.id} className="flex items-center gap-3 px-2.5 py-[11px] border-b border-line-2 last:border-b-0">
                            <i className="fa-solid fa-briefcase text-xs text-accent w-[15px] text-center" aria-hidden="true" />
                            <span className="flex-1 min-w-0">
                                <span className="block font-sans font-medium text-[13px] text-ink-2 truncate">{o.title}</span>
                                {o.readerLabel && <span className="block mt-1 font-sans text-xs text-mute truncate" data-testid="door-opening-reader">Read by {o.readerLabel}</span>}
                            </span>
                            {o.department && <MonoLabel size="xs" tone="faint" className="truncate max-w-[40%]">{o.department}</MonoLabel>}
                            {/* The hue is the registry's, never this call site's. */}
                            <StatusChip word="Open" size="sm" />
                        </li>
                    ))}
                </ul>
            )}
            {general && (
                <div className={cx('flex flex-wrap items-center gap-3 px-5 py-4', openings.length > 0 && 'border-t border-line-2')} data-testid="door-general-apply">
                    <p className="flex-1 min-w-[200px] font-sans text-xs leading-[1.6] text-mute text-pretty">
                        {openings.length > 0 ? 'No match? Send a general application.' : 'No openings. Send a general application.'}
                    </p>
                    {acts && <AccentOutline onClick={onSignIn}>General application</AccentOutline>}
                </div>
            )}
        </SectionCard>
    );
};

/** "Fri 20 Nov, 19:00 GMT": the visitor's own clock (the door knows no member's settings). */
const doorEventWhen = (iso: string): { day: string; month: string; line: string } => {
    const d = new Date(iso);
    const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', o).format(d);
    return {
        day: part({ day: 'numeric' }),
        month: part({ month: 'short' }),
        line: new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(d),
    };
};

/** v16 Events EB: the org's open days, exactly as the server sent them (title, start, place). Drawn only when it sent some. */
const EventsCard: React.FC<{ events: NonNullable<DoorPayload['events']> }> = ({ events }) => (
    <SectionCard id="events" labelledBy="door-events-heading">
        <SectionHead id="door-events-heading" icon="fa-calendar-days" title="Events" />
        <ul className="px-3 py-2.5 list-none" data-testid="door-events">
            {events.map((ev) => {
                const when = doorEventWhen(ev.startsAt);
                return (
                    <li key={`${ev.startsAt}|${ev.title}`} className="flex items-center gap-3.5 px-2.5 py-[11px] border-b border-line-2 last:border-b-0" data-testid="door-event">
                        <span className="grid w-11 shrink-0 place-items-center rounded-lg border border-accent-line bg-accent-soft py-1.5 leading-none" aria-hidden="true">
                            <span className="font-mono font-bold text-[15px] text-ink tabular-nums">{when.day}</span>
                            <span className="mt-1 font-mono text-[9px] uppercase tracking-[0.12em] text-accent">{when.month}</span>
                        </span>
                        <span className="flex-1 min-w-0">
                            <span className="block font-sans font-medium text-[13px] text-ink-2 truncate">{ev.title}</span>
                            <span className="block mt-1 font-sans text-xs text-mute truncate">
                                <time dateTime={ev.startsAt}>{when.line}</time>
                                {ev.placeLabel ? <> · {ev.placeLabel}</> : null}
                            </span>
                        </span>
                    </li>
                );
            })}
        </ul>
    </SectionCard>
);

const TestimonialsCard: React.FC<{ slug: string; rows?: DoorTestimonial[] }> = ({ slug, rows }) => {
    const [items, setItems] = useState<DoorTestimonial[] | null>(rows ?? null);
    const [index, setIndex] = useState(0);
    const [paused, setPaused] = useState(false);

    useEffect(() => {
        if (rows || !slug) return;
        let cancelled = false;
        void fetchJson<{ items: DoorTestimonial[] }>(`/api/public?resource=testimonials&slug=${encode(slug)}`).then((data) => {
            if (!cancelled) setItems(data?.items || []);
        });
        return () => { cancelled = true; };
    }, [rows, slug]);

    useEffect(() => {
        if (!items || items.length <= 1 || paused) return;
        const id = setInterval(() => setIndex((i) => (i + 1) % items.length), 7000);
        return () => clearInterval(id);
    }, [items, paused]);

    if (!items || items.length === 0) return null;
    const current = items[Math.min(index, items.length - 1)];
    const ratedAt = formatRatedAt(current.ratedAt);
    const step = (d: number) => setIndex((i) => (i + d + items.length) % items.length);
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowLeft') { step(-1); e.preventDefault(); }
        else if (e.key === 'ArrowRight') { step(1); e.preventDefault(); }
        else if (e.key === 'Home') { setIndex(0); e.preventDefault(); }
        else if (e.key === 'End') { setIndex(items.length - 1); e.preventDefault(); }
    };

    return (
        <SectionCard id="testimonials" labelledBy="door-testimonials-heading">
            <SectionHead id="door-testimonials-heading" icon="fa-comment-dots" title="Testimonials">
                {items.length > 1 && (
                    <div className="flex items-center gap-1.5">
                        {items.map((t, i) => (
                            <button
                                key={t.id}
                                type="button"
                                onClick={() => setIndex(i)}
                                aria-label={`Show testimonial ${i + 1}`}
                                aria-current={i === index}
                                className={cx('size-[7px] rounded-full transition-colors', i === index ? 'bg-accent' : 'bg-trace hover:bg-line-strong')}
                            />
                        ))}
                    </div>
                )}
            </SectionHead>
            <div
                role="region"
                aria-roledescription="carousel"
                aria-label="Client testimonials"
                tabIndex={0}
                onKeyDown={onKeyDown}
                onMouseEnter={() => setPaused(true)}
                onMouseLeave={() => setPaused(false)}
                onFocus={() => setPaused(true)}
                onBlur={() => setPaused(false)}
                className="px-5 pt-[18px] pb-5 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
            >
                <div role="group" aria-roledescription="slide" aria-label={`Testimonial ${index + 1} of ${items.length}`}>
                    <div className="flex items-center gap-2.5">
                        <Stars n={current.rating} />
                        {current.serviceType && <span className="font-sans text-[11.5px] leading-none text-mute">{current.serviceType}</span>}
                    </div>
                    <blockquote className="font-sans text-base leading-[1.65] text-ink mt-3.5 text-pretty" aria-live="polite">&ldquo;{current.quote}&rdquo;</blockquote>
                    <MonoLabel as="p" size="sm" tone="faint" className="mt-4 tracking-[0.18em]" data-testid="door-testimonial-attribution">· Verified client{ratedAt ? ` · ${ratedAt}` : ''}</MonoLabel>
                </div>
                {items.length > 1 && (
                    <div className="mt-4 flex items-center justify-between">
                        <button type="button" onClick={() => step(-1)} className="font-sans text-xs text-mute hover:text-ink px-2 py-1 rounded-sm" aria-label="Previous testimonial"><i className="fa-solid fa-chevron-left mr-1" aria-hidden="true" />Prev</button>
                        <MonoLabel size="xs" tone="faint">{index + 1} / {items.length}</MonoLabel>
                        <button type="button" onClick={() => step(1)} className="font-sans text-xs text-mute hover:text-ink px-2 py-1 rounded-sm" aria-label="Next testimonial">Next<i className="fa-solid fa-chevron-right ml-1" aria-hidden="true" /></button>
                    </div>
                )}
            </div>
        </SectionCard>
    );
};

// ── The rail's cards ────────────────────────────────────────────────────────────

const StatsCard: React.FC<{ slug: string; stats?: DoorStats | null }> = ({ slug, stats }) => {
    const [live, setLive] = useState<DoorStats | null>(stats ?? null);
    useEffect(() => {
        if (stats !== undefined || !slug) return;
        let cancelled = false;
        void fetchJson<DoorStats>(`/api/public?resource=stats&slug=${encode(slug)}`).then((data) => {
            if (!cancelled && data) setLive(data);
        });
        return () => { cancelled = true; };
    }, [stats, slug]);
    if (!live) return null;
    // NO "awake right now" row: the count never leaves the server (the chip carries the word).
    const rows: Array<{ label: string; value: string; icon: string; testId: string }> = [
        { label: 'Median pickup', value: formatPickup(live.medianPickupMinutes), icon: 'fa-clock', testId: 'door-stat-pickup' },
        { label: 'Jobs completed', value: (live.totalCompleted || 0).toLocaleString(), icon: 'fa-check-double', testId: 'door-stat-completed' },
        { label: 'Client standing', value: formatRating(live.avgRatingTimes10), icon: 'fa-star', testId: 'door-stat-rating' },
    ];
    return (
        <SectionCard labelledBy="door-stats-heading">
            <SectionHead id="door-stats-heading" icon="fa-chart-simple" title="Statistics" />
            <dl className="px-[18px] pt-1.5 pb-3" data-testid="door-stats">
                {rows.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-3 py-[11px] border-b border-line-2 last:border-b-0" data-testid={row.testId}>
                        <dt className="flex items-center gap-2.5 font-sans text-xs leading-none text-mute">
                            <i className={cx('fa-solid text-[11px] text-accent w-3.5 text-center', row.icon)} aria-hidden="true" />
                            <span>{row.label}</span>
                        </dt>
                        <dd className="font-mono font-bold text-base leading-none text-ink tabular-nums">{row.value}</dd>
                    </div>
                ))}
            </dl>
        </SectionCard>
    );
};

const LinksCard: React.FC<{ links: NonNullable<DoorPayload['links']> }> = ({ links }) => {
    // Render-site defence in depth: only a public https:// / discord:// URL becomes an href, even
    // if a future write path ever forgot the save-time sanitizer.
    const safe = links.map((l) => ({ ...l, href: safeExternalHref(l.url) })).filter((l) => !!l.href);
    if (safe.length === 0) return null;
    return (
        <SectionCard labelledBy="door-links-heading">
            <SectionHead id="door-links-heading" icon="fa-link" title="Links" />
            <ul className="px-3 pt-2.5 pb-3 flex flex-col gap-0.5 list-none" data-testid="door-links">
                {safe.map((link) => (
                    <li key={link.id}>
                        <a href={link.href} target="_blank" rel="noopener noreferrer" className="flex items-center gap-[11px] px-2.5 py-[11px] rounded-lg text-ink-2 hover:bg-well transition-colors">
                            {link.icon && <i className={cx(link.icon, 'text-xs text-accent w-[15px] text-center')} aria-hidden="true" />}
                            <span className="flex-1 min-w-0 font-sans font-medium text-[12.5px] leading-none truncate">{link.label}</span>
                            <i className="fa-solid fa-arrow-up-right-from-square text-[9px] text-faint" aria-hidden="true" />
                        </a>
                    </li>
                ))}
            </ul>
        </SectionCard>
    );
};

// ── The shell ───────────────────────────────────────────────────────────────────

export default function DoorShell({ payload, mode: modeProp, slug = '', preview = false, onSignIn, theme = null, grow = false }: DoorShellProps) {
    const mode: DoorMode = modeProp ?? (payload.enabled ? 'on' : 'off');
    const on = mode === 'on' && payload.enabled;
    const purpose = payload.purpose;
    const answers = on && purposeAnswersWork(purpose);
    const recruits = on && purposeRecruits(purpose);
    const notices = doorNotices(payload);
    const modules = payload.modules ?? { stats: false, testimonials: false, services: false, links: false };
    const tags = payload.tags ?? [];
    const openings = payload.openings ?? [];
    const links = payload.links ?? [];
    const events = on ? payload.events ?? [] : [];
    const hasAbout = on && !!(payload.blurb || payload.blurbHtml || tags.length > 0);
    // The card stands for a named opening or, where the model takes one, the general path.
    const generalApply = recruits && payload.generalApply === true;
    const hasOpenings = recruits && (openings.length > 0 || generalApply);
    const hasServices = answers && modules.services;
    const hasTestimonials = answers && modules.testimonials;
    // The card's words describe the ORG, whatever layout was forced: its switch, its purpose,
    // and whether an opening is actually on offer.
    const orgHasOpenings = payload.enabled && purposeRecruits(purpose) && openings.length > 0;

    // The chip is a claim about answering work: only where the org answers it, and only with the
    // server's word — null draws nothing. The boxed dot shape: border + tint + the disc, and the disc
    // pulses only for Answering now.
    const chipSpec = on && answers ? answeringChip(payload.answering) : null;
    const chip = chipSpec ? (
        <Chip
            tone={chipSpec.tone}
            size="sm"
            dot
            boxed
            data-testid="door-answering"
            data-answering={chipSpec.tone === 'ok' ? 'true' : 'false'}
            className={cx('tracking-[0.14em]', chipSpec.pulse && '[&>span:first-child]:animate-pulse-live')}
        >
            {chipSpec.label}
        </Chip>
    ) : null;

    const anchors = [
        hasAbout && { id: 'about', label: 'About' },
        hasServices && { id: 'services', label: 'Services' },
        hasOpenings && { id: 'openings', label: 'Openings' },
        notices.length > 0 && { id: 'notices', label: 'Notices' },
        events.length > 0 && { id: 'events', label: 'Events' },
    ].filter((a): a is { id: string; label: string } => !!a);

    // Sign-in is inert in the preview (drawn, not wired).
    const inert = preview;
    const signIn = onSignIn;
    const rail = <SignInCard enabled={payload.enabled} purpose={purpose} hasOpenings={orgHasOpenings} onSignIn={signIn} inert={inert} />;

    // The root: an @container and a column with the footer last. The page owns the document height (or grows into its caller's, `grow`); the preview is a card.
    // `overflow-x-clip`, not `-hidden`: hidden would make the root a scroll container and the sticky band would stick to it (which never scrolls) instead of the viewport.
    // It is also the org's GROUND root: `groundRootProps` spreads the org's `data-ground` and the fitted token set inline here, so the org's door — or a draft in the
    // identity step — re-scopes every var(--sf-*) beneath it without touching <body>.
    return (
        <div
            {...groundRootProps(theme)}
            className={cx('@container flex flex-col bg-ground text-ink font-sans overflow-x-clip', !preview && (grow ? 'flex-1' : cx('min-h-dvh', CLOCK_STRIP)))}
            data-testid="door-shell"
            data-door-mode={on ? 'on' : 'off'}
        >
            {preview && (
                <MonoLabel as="div" size="xs" tone="dim" className="border-b border-line-2 bg-well px-4 @min-[40rem]:px-7 py-2.5 text-center" data-testid="door-preview-strip">{PREVIEW_STRIP}</MonoLabel>
            )}
            <a href="#door-card" className="sr-only focus:not-sr-only fixed top-[calc(0.5rem+var(--shell-inset-top))] left-2 z-50 bg-panel border border-line text-ink text-xs px-3 py-1.5 rounded-sm">Skip to sign in</a>

            <Band payload={payload} mode={on ? 'on' : 'off'} anchors={anchors} chip={chip} onSignIn={signIn} inertSignIn={inert} preview={preview} />
            <Hero src={payload.heroImageUrl || ''} preview={preview} />
            <PlateRow payload={payload} chip={chip} />

            <main
                className={cx(
                    COLUMN,
                    'grid gap-5 px-4 @min-[40rem]:px-7 pt-[30px] pb-[34px] items-start',
                    on ? '@min-[64rem]:grid-cols-[minmax(0,1.95fr)_minmax(0,1fr)]' : 'justify-center grid-cols-[minmax(0,420px)]',
                )}
                data-testid="door-body"
            >
                {on && (
                    <div className="flex flex-col gap-4 min-w-0" data-testid="door-main">
                        {hasAbout && <AboutCard text={payload.blurb || ''} html={payload.blurbHtml || ''} tags={tags} />}
                        {notices.length > 0 && <NoticesCard notices={notices} orgName={payload.org.name} orgIconUrl={payload.org.iconUrl} />}
                        {events.length > 0 && <EventsCard events={events} />}
                        {hasServices && <ServicesCard slug={slug} rows={payload.services} onSignIn={signIn} inert={inert} />}
                        {hasOpenings && <OpeningsCard openings={openings} general={generalApply} onSignIn={signIn} inert={inert} />}
                        {hasTestimonials && <TestimonialsCard slug={slug} rows={payload.testimonials} />}
                    </div>
                )}
                {/* The rail: capped at the canvas's 420px and centred while the body is one column; beside the body at lg. */}
                <aside
                    className="flex flex-col gap-4 min-w-0 w-full max-w-[420px] mx-auto @min-[64rem]:max-w-none @min-[64rem]:mx-0 @min-[64rem]:sticky @min-[64rem]:top-[calc(74px+var(--shell-inset-top))] @min-[64rem]:self-start"
                    data-testid="door-rail"
                >
                    <div id="door-card" className="scroll-mt-[calc(70px+var(--shell-inset-top))]">{rail}</div>
                    {on && modules.stats && <StatsCard slug={slug} stats={payload.stats} />}
                    {on && modules.links && links.length > 0 && <LinksCard links={links} />}
                    {!on && notices.length > 0 && <NoticesCard notices={notices} orgName={payload.org.name} orgIconUrl={payload.org.iconUrl} />}
                </aside>
            </main>

            <Footer name={payload.org.name} />
        </div>
    );
}
