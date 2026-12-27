import React, { ReactNode, useId } from 'react';
import type { DutyShiftWire, MemberProfileView } from '../../../../types';
import { wireShiftState } from '../../../../lib/duty';
import { formatUserDate, formatUserTime, type FormatPrefs } from '../../../../lib/time';
import AwardIcon from '../../../common/AwardIcon';
import Chip from '../../../shared/ui/surface/Chip';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import RankInsignia from '../../../shared/ui/surface/RankInsignia';
import StatusChip from '../../../shared/ui/surface/StatusChip';
import MemberChip, { MemberAvatar } from '../../../shared/ui/surface/MemberChip';
import { cx } from '../../../shared/ui/surface/cx';
import WeekStrip from './WeekStrip';
import {
    commendationCount,
    earliestAward,
    monthYear,
    newestFirst,
    type ProfilePerson,
} from './profileModel';

/**
 * A member's profile as the org sees it. Who they are, what they do, whether you can get them
 * tonight: a header band (identity left, the duty line right), then a grid of ABOUT · what they do
 * · USUAL WEEK · COMMENDATIONS.
 *
 * It draws ONLY the view keys (`profile`: callsign, intro, week, utcOffset, languages, craft — what the server
 * projects for someone other than the member) and the issued facts (`person`). A block with nothing in it is
 * not drawn (empty renders as absent, never as a gap or a zero), and a hidden field and an empty one are the
 * same bytes, so they render the same. Never here: conduct, clearance, money, a score, a last-seen.
 */

export interface MemberProfileProps {
    /** The issued half. Null when the tab could not resolve the person (the offered blocks still draw). */
    person: ProfilePerson | null;
    /** The offered half, as others see it; null = nothing offered (or nothing shown — the same). */
    profile: MemberProfileView | null;
    /** The member's shift from the duty board; null when off, withheld or the mode is off. */
    shift: DutyShiftWire | null;
    /** The shared clock (ms). */
    now: number;
    /** The VIEWER's time preferences. */
    prefs: FormatPrefs;
    className?: string;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const RACK_MAX = 8;

/** The header's avatar is the kit's (one rendering of a person), with the duty pip on it. */
const HEADER_AVATAR_PX = 64;

/**
 * The duty line: Available · {capability} · ends {HH:MM}; Tasked · {capability}; Lapsed · ended
 * {HH:MM}. Off is the absence of a shift, so there is no line at all.
 */
function DutyLine({ shift, now, prefs }: { shift: DutyShiftWire; now: number; prefs: FormatPrefs }) {
    const state = wireShiftState(shift, now);
    const capability = text(shift.capability);
    const parts: string[] = [];
    if (state === 'lapsed') {
        parts.push(`ended ${formatUserTime(shift.endedAt ?? shift.endsAt, prefs)}`);
    } else {
        if (capability) parts.push(capability);
        if (state === 'available') parts.push(`ends ${formatUserTime(shift.endsAt, prefs)}`);
    }
    const word = state === 'lapsed' ? 'Lapsed' : state === 'tasked' ? 'Tasked' : 'Available';
    return (
        <div
            data-testid="profile-duty"
            className={cx(
                'flex flex-col gap-1.5 rounded-[11px] border px-[15px] py-[13px] min-w-0',
                state === 'available' ? 'border-ok/25 bg-ok/5' : state === 'tasked' ? 'border-warn/25 bg-warn/5' : 'border-line bg-well',
            )}
        >
            <div className="flex items-center gap-2 flex-wrap min-w-0">
                <StatusChip word={word} size="sm" />
                {parts.length > 0 && <span className="font-mono text-[11px] leading-[1.4] text-ink-2 tabular-nums break-words min-w-0">{parts.join(' · ')}</span>}
            </div>
        </div>
    );
}

function Block({ title, aside, children, className = '' }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
    const id = useId();
    return (
        <section aria-labelledby={id} className={cx('flex flex-col gap-3 rounded-[13px] border border-line bg-panel px-[18px] py-4 min-w-0', className)}>
            <div className="flex items-center gap-3">
                <MonoLabel as="h3" id={id} size="xs" tone="accent" weight="bold" className="flex-1 min-w-0">{title}</MonoLabel>
                {aside}
            </div>
            {children}
        </section>
    );
}

function WhatTheyDo({ person, prefs }: { person: ProfilePerson; prefs: FormatPrefs }) {
    const specs = person.specialisations;
    const certs = newestFirst(person.certifications).map((c) => ({ ...c, when: monthYear(c.awardedAt, prefs.timezone) }));
    if (specs.length === 0 && certs.length === 0) return null;
    const academy = <MonoLabel size="xs" tone="dim">Academy</MonoLabel>;
    return (
        <Block title={specs.length > 0 ? 'Specialisations' : 'Certificates'} aside={specs.length > 0 ? undefined : academy}>
            {specs.length > 0 && (
                <ul role="list" aria-label="Specialisations" className="flex flex-wrap gap-1.5">
                    {specs.map((s) => (
                        <li key={s.id}>
                            <Chip tone="neutral" size="md" className="gap-1.5 border-line">
                                <AwardIcon imageUrl={s.imageUrl} icon={s.icon} fallbackIcon="fa-solid fa-star" className="size-3 text-accent" />
                                {s.name}
                            </Chip>
                        </li>
                    ))}
                </ul>
            )}
            {certs.length > 0 && (
                <div className="flex flex-col gap-2">
                    {specs.length > 0 && (
                        <div className="flex items-center gap-3 pt-1">
                            {/* Faint on purpose: a sub-head inside the card, under the card's accent header (the card-header rule). */}
                            <MonoLabel as="h4" size="xs" tone="faint" weight="bold" className="flex-1">Certificates</MonoLabel>
                            {academy}
                        </div>
                    )}
                    <ul role="list" aria-label="Certificates" className="flex flex-col gap-2">
                        {certs.map((c) => (
                            <li key={c.id} className="flex items-center gap-2.5 min-w-0">
                                <AwardIcon imageUrl={c.imageUrl} icon={c.icon} fallbackIcon="fa-solid fa-certificate" className="size-3.5 shrink-0 text-ok" />
                                <span className="flex-1 min-w-0 truncate text-[12.5px] text-ink-2">{c.name}</span>
                                {c.when && <span className="font-mono text-[10.5px] text-dim tabular-nums shrink-0">{c.when}</span>}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </Block>
    );
}

function UsualWeek({ profile }: { profile: MemberProfileView }) {
    const week = profile.week;
    const offset = text(profile.utcOffset);
    if (!week && !offset) return null;
    const line = [week ? text(week.note) : null, offset].filter((v): v is string => v !== null).join(' · ');
    return (
        <Block title={week ? 'Usual week' : 'Timezone'} aside={week ? <MonoLabel size="xs" tone="dim">Declared</MonoLabel> : undefined}>
            {week && <WeekStrip days={week.days} />}
            {line && <p className="text-[12.5px] leading-[1.5] text-ink-2 tabular-nums">{line}</p>}
        </Block>
    );
}

function Commendations({ person, prefs }: { person: ProfilePerson; prefs: FormatPrefs }) {
    const list = newestFirst(person.commendations);
    if (list.length === 0) return null;
    const since = monthYear(earliestAward(list), prefs.timezone);
    const latest = list.find((c) => c.citation !== null) ?? null;
    const shown = list.slice(0, RACK_MAX);
    const more = list.length - shown.length;
    return (
        <Block title="Commendations">
            <div className="flex items-center gap-3 flex-wrap">
                <ul role="list" aria-label="Commendations" className="flex flex-wrap gap-[7px]">
                    {shown.map((c, i) => (
                        <li
                            key={c.id}
                            title={c.name}
                            className={cx(
                                'size-[34px] rounded-[7px] flex items-center justify-center border',
                                i === 0 ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-well text-mute',
                            )}
                        >
                            <AwardIcon imageUrl={c.imageUrl} icon={c.icon} fallbackIcon="fa-solid fa-medal" className="max-w-[22px] max-h-[22px] text-[13px]" />
                            <span className="sr-only">{c.name}</span>
                        </li>
                    ))}
                    {more > 0 && (
                        <li className="size-[34px] rounded-[7px] flex items-center justify-center border border-line bg-well font-mono text-[10.5px] text-mute tabular-nums">
                            +{more}<span className="sr-only"> more</span>
                        </li>
                    )}
                </ul>
                <span className="ml-auto font-mono text-[10.5px] leading-[1.4] uppercase tracking-[0.1em] text-dim text-right tabular-nums">
                    {commendationCount(list.length)}{since ? ` · since ${since}` : ''}
                </span>
            </div>
            {latest && latest.citation && (
                <figure className="flex flex-col gap-1.5 border-t border-line-2 pt-3">
                    <blockquote className="font-serif text-[14.5px] leading-[1.6] text-ink">{latest.citation}</blockquote>
                    <figcaption className="flex items-center gap-1.5 flex-wrap text-[11.5px] text-mute">
                        <span className="text-ink-2">{latest.name}</span>
                        {latest.awardedBy && (<><span aria-hidden="true">·</span><MemberChip person={latest.awardedBy} density="inline" /></>)}
                        {latest.awardedAt && (<><span aria-hidden="true">·</span><span className="tabular-nums">{formatUserDate(latest.awardedAt, prefs)}</span></>)}
                    </figcaption>
                </figure>
            )}
        </Block>
    );
}

export default function MemberProfile({ person, profile, shift, now, prefs, className = '' }: MemberProfileProps) {
    const intro = profile ? text(profile.intro) : null;
    const callsign = text(profile?.callsign) ?? text(person?.chip.callsign);
    const chip = person?.chip ?? null;
    // Rank · unit · positions, each keyed by what it is (a primary and a secondary seat never collide).
    const issued: { key: string; label: string }[] = [];
    if (chip) {
        const rank = text(chip.rank?.name);
        const unit = text(chip.unit?.name);
        if (rank) issued.push({ key: 'rank', label: rank });
        if (unit) issued.push({ key: 'unit', label: unit });
        (person?.positions ?? []).forEach((p, n) => { if (text(p)) issued.push({ key: `seat-${n}`, label: p }); });
    }

    const blocks: ReactNode[] = [];
    if (intro) {
        blocks.push(
            <Block key="about" title="About">
                <p className="font-serif text-[15px] leading-[1.65] text-ink break-words">{intro}</p>
            </Block>,
        );
    }
    // The member's craft and languages, drawn only when the server sent them (shown, and not empty).
    const craft = profile ? text(profile.craft) : null;
    if (craft) {
        blocks.push(
            <Block key="craft" title="Craft">
                <p className="text-[13.5px] leading-[1.5] text-ink break-words" data-testid="profile-craft">{craft}</p>
            </Block>,
        );
    }
    if (person && (person.specialisations.length > 0 || person.certifications.length > 0)) {
        blocks.push(<WhatTheyDo key="what" person={person} prefs={prefs} />);
    }
    const languages = profile && Array.isArray(profile.languages) ? profile.languages.filter((l) => text(l) !== null) : [];
    if (languages.length > 0) {
        blocks.push(
            <Block key="languages" title="Languages">
                <ul role="list" aria-label="Languages" className="flex flex-wrap gap-1.5" data-testid="profile-languages">
                    {languages.map((l) => <li key={l.toLowerCase()}><Chip tone="neutral" size="md" className="border-line">{l}</Chip></li>)}
                </ul>
            </Block>,
        );
    }
    if (profile && (profile.week || text(profile.utcOffset))) blocks.push(<UsualWeek key="week" profile={profile} />);
    if (person && person.commendations.length > 0) blocks.push(<Commendations key="commendations" person={person} prefs={prefs} />);

    if (!chip && blocks.length === 0) {
        return <p className={cx('text-[13px] text-mute', className)}>No profile details</p>;
    }

    return (
        <article aria-label={chip ? `${chip.name}'s profile` : 'Profile'} data-testid="member-profile" className={cx('@container/profile flex flex-col gap-[14px] min-w-0', className)}>
            {chip && (
                <header className="flex flex-col @xl/profile:flex-row @xl/profile:items-center gap-4 rounded-[13px] border border-line bg-panel px-4 py-4 @xl/profile:px-5 min-w-0">
                    <div className="flex items-center gap-4 flex-1 min-w-0">
                        <MemberAvatar person={chip} size={HEADER_AVATAR_PX} shift={shift} now={now} />
                        <div className="min-w-0 flex flex-col gap-1.5">
                            <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                                <h2 className="text-[20px] font-bold leading-[1.1] tracking-[-0.01em] text-ink break-words min-w-0">{chip.name}</h2>
                                {callsign && <Chip tone="accent" size="sm" data-testid="profile-callsign">{callsign}</Chip>}
                            </div>
                            {person?.rsiHandle && <div className="font-mono text-[12px] leading-none text-mute break-all">@{person.rsiHandle}</div>}
                            {issued.length > 0 && (
                                <div className="flex items-center gap-2 flex-wrap font-mono text-[10.5px] leading-[1.3] uppercase tracking-[0.1em] text-mute min-w-0">
                                    <RankInsignia src={chip.rank?.iconUrl} size="md" align="start" className="-mr-1" />
                                    {issued.map((item) => (
                                        <React.Fragment key={item.key}>
                                            {item !== issued[0] && <span aria-hidden="true" className="text-trace">·</span>}
                                            <span className="break-words min-w-0">{item.label}</span>
                                        </React.Fragment>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                    {shift && <div className="@xl/profile:w-[min(46%,360px)] @xl/profile:shrink-0 min-w-0"><DutyLine shift={shift} now={now} prefs={prefs} /></div>}
                </header>
            )}
            {blocks.length > 0 && <div className="grid gap-[14px] @xl/profile:grid-cols-2 min-w-0">{blocks}</div>}
        </article>
    );
}
