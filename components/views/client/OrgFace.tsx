import React from 'react';
import { pageBodyClass } from '../../shared/ui/surface/pageFrame';
import { cx } from '../../shared/ui/surface/cx';
import { orgInitials } from '../../layout/orgChromeModel';
import type { OrgFaceModel } from './orgFaceModel';

/**
 * The org's face on the client's pages (direction A, the front desk): the banner, the org's plate, its name and its tagline
 * (orgFaceModel.ts: the server's `org_face` read: Branding's name and logo, the page's tagline and banner). A signed-in Client
 * sees the face whether or not the public page is switched on; the public stats are a separate read with their own switch
 * (`trackRecordFromStats`). The About is the public page's alone.
 *
 * The org's own words (the tagline) are in Newsreader; the app's words around them stay sans.
 */

/** The org's plate: its picture, else its initials. Decoration: the name beside it says who. */
function Plate({ face, className, initials }: { face: OrgFaceModel; className: string; initials: string }) {
    if (face.plate) return <img src={face.plate} alt="" data-testid="org-plate" className={cx('shrink-0 rounded-xl border border-line-strong bg-panel object-cover', className)} />;
    return (
        <span aria-hidden="true" data-testid="org-plate" className={cx('inline-flex shrink-0 items-center justify-center rounded-xl border border-line-strong bg-panel font-bold text-accent', initials, className)}>
            {orgInitials(face.name)}
        </span>
    );
}

/**
 * The banner, or the house's dusk where the org set none, under its washes (each a layer, in order) so the words over it read
 * whatever the picture: dark, light or mixed. It fills `className`'s box.
 */
function Backdrop({ src, washes, className }: { src: string; washes: readonly string[]; className: string }) {
    return (
        <div aria-hidden="true" className={cx('pointer-events-none overflow-hidden', className)}>
            {src
                ? <img src={src} alt="" data-testid="org-banner" className="absolute inset-0 size-full object-cover" />
                : <span className="absolute inset-0 bg-[radial-gradient(120%_95%_at_76%_118%,var(--sf-panel-2)_0%,var(--sf-panel)_28%,var(--sf-ground-2)_50%,var(--sf-ground)_78%)]" />}
            {washes.map((wash) => <span key={wash} data-hero-wash="" className={cx('absolute inset-0', wash)} />)}
        </div>
    );
}

/** The org's tagline, in its own voice. */
export function OrgTagline({ text, className }: { text: string; className?: string }) {
    if (!text) return null;
    return <p className={cx('font-serif text-ink-2', className)} data-testid="org-tagline">{text}</p>;
}

/**
 * The hero's washes, both the page's own ground so the ink over them reads on dark and light alike: the fade into the page
 * from the foot, and from md the scrim under the words, held at three quarters or more across the first half (a white or a
 * black banner under it leaves the ink well past AA on either ground).
 */
const HERO_WASHES = [
    'bg-linear-to-b from-ground/0 from-30% via-ground/80 via-78% to-ground',
    'max-md:hidden bg-linear-to-r from-ground/90 via-ground/75 via-50% to-ground/15',
] as const;

/**
 * The home's hero: the face, and (`aside`) whether the org is answering. From md the banner is behind it all (ClientA); on a phone it is a strip across the
 * top with the plate over its foot, and the name, tagline and answering card on the page's ground under it (ClientAPhone). From md the words sit on the
 * banner's left, and an open request's room lifts them to its middle, so a fade from the foot alone cannot carry them: a scrim of the page's own ground
 * runs from the left under them. `roomForCard` leaves the foot clear on a desk for the open request's card, which sits on the hero's bottom edge there; on
 * a phone the card is above the face (call 6).
 */
export function OrgHero({ face, aside, roomForCard, welcome }: { face: OrgFaceModel; aside?: React.ReactNode; roomForCard: boolean; welcome?: { name: string; avatar: React.ReactNode } }) {
    // Signed in: the client's own avatar and a welcome where the org's plate and name stood, and no tagline or About, so the
    // home never reads as the public page; the org's banner stays, and the top bar keeps its mark and name.
    return (
        <section aria-label={welcome ? 'Welcome' : face.name} className="relative isolate overflow-hidden bg-ground" data-testid="org-hero">
            <Backdrop
                src={face.banner}
                washes={HERO_WASHES}
                className="relative h-[168px] md:absolute md:inset-0 md:-z-10 md:h-auto"
            />
            <div className={cx(pageBodyClass(), 'relative -mt-10 flex flex-col gap-5 pb-6 md:mt-0 md:flex-row md:items-end md:justify-between md:gap-8 md:pb-8', welcome ? 'md:min-h-[260px] md:pt-14' : 'md:min-h-[400px] md:pt-20', roomForCard && 'md:pb-24')}>
                <div className={cx('flex min-w-0 flex-col gap-3 md:flex-row md:gap-6', welcome ? 'md:items-center' : 'md:items-end')}>
                    {welcome ? welcome.avatar : <Plate face={face} className="size-[76px] md:size-[116px]" initials="text-[24px] md:text-[26px]" />}
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <h1 className="text-[clamp(30px,5.4vw,48px)] font-bold leading-[1.1] tracking-[-0.03em] text-ink text-balance [text-shadow:0_1px_16px_var(--sf-ground)]" data-testid={welcome ? 'client-welcome' : undefined}>
                            {welcome ? `Welcome, ${welcome.name}` : face.name}
                        </h1>
                        {!welcome && <OrgTagline text={face.tagline} className="text-[clamp(19px,2.6vw,26px)] leading-[1.25]" />}
                    </div>
                </div>
                {aside}
            </div>
        </section>
    );
}
