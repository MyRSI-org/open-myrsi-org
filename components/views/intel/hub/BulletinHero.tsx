import React from 'react';
import { ActionButton, MemberChip, MonoLabel, Panel, WindowRail } from '../../../shared/ui';
import type { WindowTone } from '../../../shared/ui/surface/WindowRail';
import { cx } from '../../../shared/ui/surface/cx';
import { railWhen, timeLeftWords } from '../../../shared/ui/surface/intelMeasure';
import { useFormatDate } from '../../../../contexts/AuthContext';
import type { IntelBulletinRow } from '../../../../lib/intelReads';
import IntelSubjectChip from '../IntelSubjectChip';
import { BULLETIN_SEVERITY } from './liveBulletins';
import { markingOf, type LevelName } from '../intelScreensModel';
import { grouped, windowStart } from './hubModel';

/**
 * The hub's lead (the situation room, x6): the worst live bulletin at full size, its window running down. The figure is the
 * time left in words (the kit's `timeLeftWords`), read off the caller's clock, so it changes as the minutes pass; while
 * motion is allowed it lands with one short rise each time it changes, and the rail carries its one scan. Under Reduce
 * motion (the device or the member) neither moves: the figure is simply replaced. Every act on a bulletin is the Bulletins
 * page's; this card opens the subject's file and nothing else.
 */
const DOT: Readonly<Record<WindowTone, string>> = { risk: 'bg-risk', caution: 'bg-caution', warn: 'bg-warn', info: 'bg-info', ok: 'bg-ok', neutral: 'bg-mute', dim: 'bg-dim' };
const TEXT: Readonly<Record<WindowTone, string>> = { risk: 'text-risk', caution: 'text-caution', warn: 'text-warn', info: 'text-info', ok: 'text-ok', neutral: 'text-mute', dim: 'text-dim' };

/** The severity word with its dot, in the word's hue: the one colour a bulletin row carries. */
export function SeverityWord({ b, size = 'sm' }: { b: IntelBulletinRow; size?: 'sm' | 'md' }) {
    const sev = BULLETIN_SEVERITY[b.severity] ?? BULLETIN_SEVERITY.watch;
    return (
        <span className="inline-flex flex-none items-center gap-1.5">
            <span aria-hidden="true" className={cx('size-1.5 rounded-full', DOT[sev.tone])} />
            <span className={cx('font-semibold', size === 'md' ? 'text-[13px]' : 'text-[12px]', TEXT[sev.tone])}>{sev.word}</span>
        </span>
    );
}

/**
 * A moment on a bulletin as the kit's rail says it, in the reader's zone: the 24-hour time within a day of now, else the
 * date (a seven-day window never reads as a bare time).
 */
function useRailWhen(now: number): { at: (iso: string) => string; prefs: { timezone?: string | null } | undefined } {
    const prefs = useFormatDate().prefs;
    return { at: (iso: string) => railWhen(Date.parse(iso), now, prefs?.timezone), prefs };
}

/** Who raised it, in words: an ally's copy names the ally, ours the member, a partner feed's says so. */
function Byline({ b, now }: { b: IntelBulletinRow; now: number }) {
    const { at } = useRailWhen(now);
    const raised = `Raised ${at(windowStart(b))}`;
    if (b.fromAlly) return <span>{`${raised}, via ${b.fromAlly.orgName ?? 'an ally'}`}</span>;
    if (!b.author) return <span>{`${raised} by a partner feed`}</span>;
    return (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
            <span>{`${raised} by`}</span>
            <MemberChip person={{ id: b.author.id, name: b.author.name, avatarUrl: b.author.avatarUrl }} density="inline" />
        </span>
    );
}

export interface BulletinHeroProps {
    b: IntelBulletinRow;
    now: number;
    levels: readonly LevelName[];
    /** The device or the member asks for less motion: no rise on the figure, no scan on the rail. */
    reduce: boolean;
    onOpenSubject: (id: string) => void;
}

export function BulletinHero({ b, now, levels, reduce, onOpenSubject }: BulletinHeroProps) {
    const { at, prefs } = useRailWhen(now);
    const sev = BULLETIN_SEVERITY[b.severity] ?? BULLETIN_SEVERITY.watch;
    const left = b.durationMinutes > 0 ? timeLeftWords(b.expiresAt, now) : null;
    const headId = `hub-hero-${b.id}`;
    const subject = b.subject;
    return (
        <Panel as="article" padding="none" aria-labelledby={headId} data-hub-hero={b.id} data-severity={b.severity} className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-col gap-3 px-4 pb-4 pt-4 md:px-5 md:pt-5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <SeverityWord b={b} size="md" />
                    <span className="min-w-0 text-[12.5px] text-mute"><Byline b={b} now={now} /></span>
                    <MonoLabel size="xs" tone="faint" className="ml-auto">{markingOf(b.level, b.markers, levels)}</MonoLabel>
                </div>
                <h4 id={headId} className="text-[17px] font-semibold leading-snug text-ink">{b.title}</h4>
                {b.body && <p className="line-clamp-3 max-w-[68ch] text-[13.5px] leading-relaxed text-mute">{b.body}</p>}
                {(subject || b.location || b.sharedWithAllies) && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px] text-mute">
                        {subject && <IntelSubjectChip subject={{ id: subject.id, handle: subject.handle, kind: subject.kind }} density="inline" onOpen={onOpenSubject} />}
                        {b.location && <span className="min-w-0 truncate">{b.location}</span>}
                        {b.sharedWithAllies && !b.fromAlly && <span>Shared with allies</span>}
                    </div>
                )}
            </div>
            <div className="border-t border-line-2 px-4 py-4 md:px-5" data-hub-window="">
                {b.durationMinutes > 0 ? (
                    <>
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            {/* The figure lands once per change while motion is allowed (keyed by what it says); under Reduce
                                motion it is replaced in place. */}
                            <span
                                key={reduce ? 'still' : left ?? 'dark'}
                                data-hub-left=""
                                data-tick={reduce ? undefined : ''}
                                className={cx('font-mono text-[26px] font-semibold leading-none tabular-nums', left ? TEXT[sev.tone] : 'text-mute', !reduce && 'animate-rise')}
                            >
                                {left ?? 'Dark'}
                            </span>
                            {left && <span className="text-[13px] text-mute">left</span>}
                            <span className="ml-auto text-[12.5px] text-mute tabular-nums">{left ? `Goes dark ${at(b.expiresAt)}` : `Went dark ${at(b.expiresAt)}`}</span>
                        </div>
                        <WindowRail
                            className="mt-3"
                            startsAt={windowStart(b)}
                            segments={[{ key: 'live', label: 'Live', endsAt: b.expiresAt, tone: sev.tone }]}
                            now={now}
                            live={!reduce}
                            prefs={prefs}
                            label={left ? `Goes dark in ${left}, at ${at(b.expiresAt)}` : 'Went dark'}
                        />
                    </>
                ) : (
                    <p className="text-[13px] text-mute">No end set. It stays live until it is ended on Bulletins.</p>
                )}
            </div>
            {subject && (
                <div className="flex flex-wrap items-center gap-3 border-t border-line-2 px-4 py-2.5 md:px-5">
                    <ActionButton variant="link" size="sm" onClick={() => onOpenSubject(subject.id)} data-testid="hub-hero-open">Open the file</ActionButton>
                </div>
            )}
        </Panel>
    );
}

/**
 * The other live bulletins, compact. Each row is the word and the title, then the time left, an ally's name and the marking
 * under them (as both boards draw a second bulletin), so a title keeps its line on a phone; each opens Bulletins where this
 * reader has it. `more` is how many further live ones were sent; when the read was cut (`cut`) it is a floor and says so.
 */
export function AlsoLive({ rows, now, levels, onBulletins, more, cut }: {
    rows: readonly IntelBulletinRow[];
    now: number;
    levels: readonly LevelName[];
    onBulletins: (() => void) | null;
    more: number;
    cut: boolean;
}) {
    const { at } = useRailWhen(now);
    const moreWords = cut ? (more > 0 ? `${grouped(more)}+ more on Bulletins` : 'More on Bulletins') : more > 0 ? `${grouped(more)} more on Bulletins` : null;
    return (
        <Panel as="section" padding="none" aria-labelledby="hub-also-live" data-hub-also-live="">
            <div className="flex items-center gap-3 px-4 pb-2.5 pt-3.5 md:px-5">
                <MonoLabel as="h4" id="hub-also-live" size="sm" weight="semibold" tone="accent">Also live</MonoLabel>
            </div>
            <ul className="divide-y divide-line-2 border-t border-line-2">
                {rows.map((b) => {
                    const left = b.durationMinutes > 0 ? timeLeftWords(b.expiresAt, now) : null;
                    const body = (
                        <>
                            <span className="flex w-full min-w-0 items-baseline gap-2.5">
                                <SeverityWord b={b} />
                                <span className="line-clamp-2 min-w-0 flex-1 text-[13px] font-medium leading-snug text-ink">{b.title}</span>
                            </span>
                            <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-mute tabular-nums">
                                <span data-hub-also-left="">
                                    {b.durationMinutes <= 0 ? 'No end set' : left ? <><span className="font-mono text-ink-2">{left}</span>{` left, dark ${at(b.expiresAt)}`}</> : 'Went dark'}
                                </span>
                                {b.fromAlly && <span>{`Via ${b.fromAlly.orgName ?? 'an ally'}`}</span>}
                                <MonoLabel size="xs" tone="faint" className="ml-auto" data-hub-also-marking="">{markingOf(b.level, b.markers, levels)}</MonoLabel>
                            </span>
                        </>
                    );
                    return (
                        <li key={b.id} data-bulletin={b.id}>
                            {onBulletins
                                ? <button type="button" onClick={onBulletins} className="flex min-h-11 w-full flex-col gap-1 px-4 py-2.5 text-left transition-colors md:px-5 duration-150 hover:bg-ghost">{body}</button>
                                : <div className="flex min-h-11 flex-col gap-1 px-4 py-2.5 md:px-5">{body}</div>}
                        </li>
                    );
                })}
            </ul>
            {moreWords && onBulletins && (
                <div className="border-t border-line-2 px-4 py-2 md:px-5">
                    <ActionButton variant="link" size="sm" onClick={onBulletins} data-testid="hub-also-more">{moreWords}</ActionButton>
                </div>
            )}
        </Panel>
    );
}
