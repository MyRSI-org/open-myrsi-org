import React, { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Announcement } from '../../../../types';
import { noticeDateWords, noticeKind, untilWords, upForWords } from '../../../../lib/orgNotices';
import { prefersReducedMotion } from '../../../../lib/motion';
import type { FormatPrefs } from '../../../../lib/time';
import Chip from './Chip';
import MonoLabel from './MonoLabel';
import Panel from './Panel';
import SignedLine from './SignedLine';
import { cx } from './cx';

/**
 * The org's notice (Broadcasts, the org's quiet voice). A row, not a box: the headline, the body clamped to three lines
 * with Read all, then the signed line ("Posted by Kael Drexler · 3 Oct") and when it comes down. A Warning wears a warn
 * chip and a 3px warn edge; Danger reads "Urgent", a risk chip and a risk edge. It never moves, never wears the alert
 * hue and never carries the VoiceMark: those are the emergency message's.
 *
 * `signedBy="org"` never reads `author`: the row sits under "From {org}", so it says only when it was posted. The sign-in
 * door's projection carries no member's name and the client home speaks as the org.
 *
 * Narrower than 420px (a phone, the composer's preview) the chip drops under the headline, so the headline keeps the
 * row's width. The headline and the body keep a reading measure on a wide page; the head row, the signed line and the
 * tools span the row, so the chip and the buttons sit at its edge.
 */
export type OrgNoticeData = Pick<Announcement, 'id' | 'title' | 'body' | 'type' | 'expiryDate'> & {
    author?: string;
    /** Omitted on a notice not yet posted (the composer's preview): it reads "today". */
    publishDate?: string;
};

export interface OrgNoticeProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    notice: OrgNoticeData;
    /** `author` (default) signs it with the poster; `org` with the org's name and never the poster's. */
    signedBy?: 'author' | 'org';
    orgName: string;
    /** The reader's date format and zone; omitted (the door) is the default format in the browser's zone. */
    prefs?: FormatPrefs;
    /** The clock "today" and "Up until" are read against (the caller's one clock). */
    now: number;
    /** The headline's level in the page's outline. Default 3 (under the group's heading). */
    headingLevel?: 2 | 3 | 4;
    /** False draws the row without its headline and chip, where a row above already shows them (the console list). */
    head?: boolean;
    /** The row's own controls under the signed line, for whoever runs the notices (the Broadcasts desk). Never on a home. */
    tools?: React.ReactNode;
    /** Lines the body shows before Read all: 3 (default), or 2 where rows sit beside another panel (the Broadcasts desk). */
    bodyLines?: 2 | 3;
    /** A quiet word in the meta line about who it reaches ("Admins only"), where a home mixes audiences. */
    tag?: string | null;
    className?: string;
}

const CLAMP: Record<2 | 3, string> = { 2: 'line-clamp-2', 3: 'line-clamp-3' };

const EDGE: Record<'warn' | 'risk', string> = { warn: 'bg-warn', risk: 'bg-risk' };

// A body this long or with this many lines is clamped where layout cannot be measured (a test, a print).
const LONG_BODY_CHARS = 220;
const LONG_BODY_LINES = 3;

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const roughlyLong = (body: string, lines: number = LONG_BODY_LINES): boolean =>
    body.length > Math.round((LONG_BODY_CHARS * lines) / LONG_BODY_LINES) || body.split('\n').length > lines;

export function OrgNotice({ notice, signedBy = 'author', orgName, prefs, now, headingLevel = 3, head = true, tools, bodyLines = 3, tag = null, className = '', ...rest }: OrgNoticeProps) {
    const kind = noticeKind(notice.type);
    const bodyId = useId();
    const bodyRef = useRef<HTMLParagraphElement>(null);
    const [open, setOpen] = useState(false);
    const [clamps, setClamps] = useState(() => roughlyLong(notice.body, bodyLines));

    // Read all is offered only where the three lines actually hide something; where nothing is laid out (no height),
    // the length decides.
    useLayoutEffect(() => {
        const el = bodyRef.current;
        if (!el || open) return;
        const measure = () => {
            if (el.clientHeight > 0) setClamps(el.scrollHeight > el.clientHeight + 1);
            else setClamps(roughlyLong(notice.body, bodyLines));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [notice.body, open, bodyLines]);

    // Read all eases the body's height open and shut; under either reduce setting it snaps (the words carry it).
    const fromHeightRef = useRef<number | null>(null);
    const toggle = useCallback(() => {
        fromHeightRef.current = bodyRef.current?.getBoundingClientRect().height ?? null;
        setOpen((o) => !o);
    }, []);
    useLayoutEffect(() => {
        const el = bodyRef.current;
        const from = fromHeightRef.current;
        fromHeightRef.current = null;
        if (!el || from === null || typeof el.animate !== 'function' || prefersReducedMotion()) return;
        const to = el.getBoundingClientRect().height;
        if (!to || Math.abs(to - from) < 2) return;
        el.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    }, [open]);
    const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
    const when = notice.publishDate ? noticeDateWords(notice.publishDate, now, prefs) : 'today';
    const until = notice.expiryDate ? untilWords(notice.expiryDate, now, prefs) : '';
    // Whoever runs the notices (a row with tools) is told a notice with no end has none; a reader is not.
    const noEnd = !notice.expiryDate && tools != null;
    const down = notice.expiryDate ? Date.parse(notice.expiryDate) <= now : false;
    // Whoever runs the notices is told how long one has been up (past two weeks), in the warn tone once it is stale.
    const age = tools != null && !down ? upForWords(notice.publishDate, now) : null;

    return (
        <article
            className={cx('@container relative px-[18px] py-4', className)}
            data-org-notice=""
            data-kind={kind.word.toLowerCase()}
            {...rest}
        >
            {/* Always drawn, so a kind changed in the composer's preview eases its colour in rather than snapping. */}
            <span
                aria-hidden="true"
                data-notice-edge={kind.tone ? '' : undefined}
                className={cx('absolute inset-y-0 left-0 w-[3px] transition-colors duration-200', kind.tone ? EDGE[kind.tone] : 'bg-transparent')}
            />
            <div>
                {head && (
                    <div className="flex flex-col items-start gap-1.5 @min-[420px]:flex-row @min-[420px]:justify-between @min-[420px]:gap-3">
                        <Heading className="min-w-0 max-w-[80ch] text-[15px] font-semibold leading-[1.35] text-ink text-pretty break-words">{notice.title}</Heading>
                        {kind.tone && <Chip tone={kind.tone} size="sm" className="shrink-0 tracking-[0.12em] @min-[420px]:mt-0.5">{kind.word}</Chip>}
                    </div>
                )}
            <p
                ref={bodyRef}
                id={bodyId}
                className={cx(head && 'mt-1.5', 'max-w-[80ch] whitespace-pre-line break-words text-[13.5px] leading-[1.6] text-ink-2 text-pretty', !open && CLAMP[bodyLines])}
                data-notice-body=""
            >
                {notice.body}
            </p>
            <div className="mt-2.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                {signedBy === 'org'
                    ? (
                        <p data-signed-line="" className="min-w-0 font-serif text-[13.5px] leading-[1.4] text-ink-2">
                            {'Posted '}<span className="text-mute">{when}</span>
                        </p>
                    )
                    : <SignedLine verb="Posted by" name={notice.author || orgName} when={when} className="min-w-0" />}
                {until && (
                    <span className="font-mono text-[11px] tracking-[0.04em] text-dim" data-notice-until="">
                        {down ? `Ended ${until}` : `Until ${until}`}
                    </span>
                )}
                {noEnd && <span className="font-mono text-[11px] tracking-[0.04em] text-dim" data-notice-until="">No expiry</span>}
                {age && (
                    <span className={cx('font-mono text-[11px] tracking-[0.04em]', age.stale ? 'text-warn' : 'text-dim')} data-notice-age={age.stale ? 'stale' : ''}>
                        {age.words}
                    </span>
                )}
                {tag && <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim" data-notice-tag="">{tag}</span>}
                {(clamps || open) && (
                    <button
                        type="button"
                        onClick={toggle}
                        aria-expanded={open}
                        aria-controls={bodyId}
                        className={cx('ml-auto rounded-sm text-[12.5px] font-semibold text-accent hover:underline max-md:-my-3 max-md:min-h-11', FOCUS)}
                    >
                        {open ? 'Show less' : 'Read all'}
                    </button>
                )}
            </div>
            {tools != null && <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2" data-notice-tools="">{tools}</div>}
            </div>
        </article>
    );
}

export interface OrgNoticeGroupProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    notices: readonly OrgNoticeData[];
    orgName: string;
    /** The org's icon for the plate; omitted draws the shield. */
    orgIconUrl?: string;
    /** The icon drawn bare (OrgPlate `bare`): its transparency kept, the accent tile only behind the shield. Default off. */
    bareIcon?: boolean;
    signedBy?: 'author' | 'org';
    prefs?: FormatPrefs;
    now: number;
    /** How many rows show before "Show {n} more". Default 3. */
    shown?: number;
    /** The heading; default "From {org}" (a home) over "{n} up now". A named list (the desk's "Notices up now") shows the bare count. */
    title?: string;
    /** Each row's own controls (OrgNotice `tools`): the desk's Edit and Take down. */
    rowTools?: (notice: OrgNoticeData) => React.ReactNode;
    /** Body lines per row before Read all (OrgNotice `bodyLines`). */
    bodyLines?: 2 | 3;
    /** Each row's quiet audience word (OrgNotice `tag`): a home that mixes audiences marks the narrow ones. */
    rowTag?: (notice: OrgNoticeData) => string | null;
    /** The count in the head, when the bare number would mislead ("200+" when the list was cut). */
    countLabel?: string;
    /** A line at the foot of the panel (the desk: "200 newest shown"). */
    footer?: React.ReactNode;
    /** The group heading's level. Default 2. */
    headingLevel?: 2 | 3;
    /**
     * Each notice as ONE quiet line (its kind's dot, the headline, the kind word when it has a hue, the audience word, who
     * posted it and when) that opens the whole notice in place. Omitted: the rows as they were.
     */
    lines?: boolean;
    className?: string;
}

/**
 * The org's plate: its icon, or the shield, on the accent. `bare` draws an icon with no tile behind it, whole and with
 * its transparency kept; the shield keeps its tile either way.
 */
export function OrgPlate({ iconUrl, bare = false, className = '' }: { iconUrl?: string; bare?: boolean; className?: string }) {
    const bareImage = bare && !!iconUrl;
    return (
        <span aria-hidden="true" className={cx('inline-flex size-[22px] flex-none items-center justify-center overflow-hidden rounded-md', !bareImage && 'bg-linear-to-br from-accent-2 to-accent-deep text-on-accent', className)}>
            {iconUrl
                ? <img src={iconUrl} alt="" className={cx('size-full', bareImage ? 'object-contain' : 'object-cover')} />
                : <i className="fa-solid fa-shield-halved text-[11px]" />}
        </span>
    );
}

/**
 * Every notice up now, in ONE panel: the org's plate and "From {org}" over "{n} up now", rows separated by hairlines,
 * three shown and "Show {n} more" opening the rest in place (all of them when only one more would hide). Nothing to
 * show draws nothing. Rows rise in once, one after another; an Urgent row is simply there (it never moves).
 */
/** One notice as a quiet line that opens the whole notice under it (OrgNoticeGroup `lines`). */
function NoticeLine({ notice, orgName, signedBy, prefs, now, headingLevel, tools, bodyLines, tag }: {
    notice: OrgNoticeData;
    orgName: string;
    signedBy: 'author' | 'org';
    prefs?: FormatPrefs;
    now: number;
    headingLevel: 3 | 4;
    tools?: React.ReactNode;
    bodyLines?: 2 | 3;
    tag: string | null;
}) {
    const [open, setOpen] = useState(false);
    const bodyId = useId();
    const kind = noticeKind(notice.type);
    const Heading = `h${headingLevel}` as 'h3' | 'h4';
    const when = notice.publishDate ? noticeDateWords(notice.publishDate, now, prefs) : 'today';
    const who = signedBy === 'org' ? null : notice.author || orgName;
    return (
        <div className="@container/line" data-notice-line="" data-kind={kind.word.toLowerCase()}>
            <Heading className="m-0">
                <button
                    type="button"
                    onClick={() => setOpen((o) => !o)}
                    aria-expanded={open}
                    aria-controls={bodyId}
                    className={cx('flex w-full min-h-11 items-center gap-3 px-[18px] py-2.5 text-left transition-colors duration-150 hover:bg-ghost motion-reduce:transition-none', FOCUS)}
                >
                    <span aria-hidden="true" className={cx('size-2 flex-none rounded-full', kind.tone ? EDGE[kind.tone] : 'bg-line-strong')} />
                    <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold leading-[1.35] text-ink">{notice.title}</span>
                    {kind.tone && <Chip tone={kind.tone} size="sm" className="shrink-0 tracking-[0.12em]">{kind.word}</Chip>}
                    {tag && <span className="shrink-0 font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim" data-notice-tag="">{tag}</span>}
                    <span className="hidden shrink-0 whitespace-nowrap text-[12px] text-mute @min-[30rem]/line:inline">{who ? `${who} · ${when}` : when}</span>
                    <i aria-hidden="true" className={cx('fa-solid fa-chevron-down flex-none text-[10px] text-faint transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-180')} />
                </button>
            </Heading>
            <div id={bodyId} hidden={!open}>
                {open && <OrgNotice notice={notice} signedBy={signedBy} orgName={orgName} prefs={prefs} now={now} head={false} tools={tools} bodyLines={bodyLines} className="pt-0" />}
            </div>
        </div>
    );
}

export function OrgNoticeGroup({ notices, orgName, orgIconUrl, bareIcon = false, signedBy = 'author', prefs, now, shown = 3, headingLevel = 2, title, rowTools, rowTag, bodyLines, countLabel, footer, lines = false, className = '', ...rest }: OrgNoticeGroupProps) {
    const headingId = useId();
    const listId = useId();
    const [all, setAll] = useState(false);
    if (notices.length === 0) return null;
    const Heading = `h${headingLevel}` as 'h2' | 'h3';
    const rowHeading = (headingLevel + 1) as 3 | 4;
    // A button to reveal one row is a click for nothing: with only one past the limit, every row shows.
    const limit = notices.length <= shown + 1 ? notices.length : shown;
    const visible = all ? notices : notices.slice(0, limit);
    const more = notices.length - visible.length;
    return (
        <Panel as="section" padding="none" aria-labelledby={headingId} className={className} data-org-notices="" {...rest}>
            <div className="flex items-center justify-between gap-3 border-b border-line-2 px-[18px] py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                    <OrgPlate iconUrl={orgIconUrl} bare={bareIcon} />
                    <MonoLabel as={Heading} id={headingId} size="sm" tone="accent" weight="bold" className="truncate tracking-[0.16em]">
                        {title ?? `From ${orgName}`}
                    </MonoLabel>
                </div>
                <span className="shrink-0 font-mono text-[11px] tracking-[0.04em] text-dim tabular-nums">{countLabel ?? (title ? notices.length.toLocaleString('en-GB') : `${notices.length} active`)}</span>
            </div>
            <ul id={listId} className="list-none divide-y divide-line-2">
                {visible.map((n, i) => (
                    <li
                        key={n.id}
                        className={noticeKind(n.type).tone === 'risk' ? undefined : 'sf-enter'}
                        style={{ '--sf-stagger': `${(i >= limit ? i - limit : i) * 50}ms` } as React.CSSProperties}
                    >
                        {lines
                            ? <NoticeLine notice={n} signedBy={signedBy} orgName={orgName} prefs={prefs} now={now} headingLevel={rowHeading} tools={rowTools?.(n)} bodyLines={bodyLines} tag={rowTag?.(n) ?? null} />
                            : <OrgNotice notice={n} signedBy={signedBy} orgName={orgName} prefs={prefs} now={now} headingLevel={rowHeading} tools={rowTools?.(n)} bodyLines={bodyLines} tag={rowTag?.(n) ?? null} />}
                    </li>
                ))}
            </ul>
            {(more > 0 || (all && notices.length > limit)) && (
                <div className="border-t border-line-2 px-[18px] py-2.5">
                    <button
                        type="button"
                        onClick={() => setAll((a) => !a)}
                        aria-expanded={all}
                        aria-controls={listId}
                        className={cx('rounded-sm text-[12.5px] font-semibold text-accent hover:underline max-md:min-h-11', FOCUS)}
                    >
                        {all ? 'Show fewer' : `Show ${more} more`}
                    </button>
                </div>
            )}
            {footer != null && <div className="border-t border-line-2 px-[18px] py-2.5 text-[12px] text-mute" data-org-notices-footer="">{footer}</div>}
        </Panel>
    );
}

export default OrgNoticeGroup;
