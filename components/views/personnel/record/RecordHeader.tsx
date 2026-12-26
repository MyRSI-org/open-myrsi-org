import React, { ReactNode } from 'react';
import { Chip, MonoLabel, RankInsignia, StatusChip } from '../../../shared/ui';
import { MemberAvatar } from '../../../shared/ui/surface/MemberChip';
import { useMemberChipRoster } from '../../../shared/ui/surface/memberChipRoster';
import { useMembers } from '../../../../contexts/MembersContext';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { dutyLineOf } from '../../../../lib/dutyLine';
import { awayUntilWords } from '../../../../lib/memberChip';
import { formatUserTime, type FormatPrefs } from '../../../../lib/time';
import type { DutyShiftWire, PersonnelRecord, RecordSubject } from '../../../../types';
import { ENTER_CLASS, dayMonthYear } from './recordFormat';


/**
 * The file's identity band, its focal point: the portrait, the rank with its insignia, who, the unit and the clearance
 * with its markers (each only as the server sent it to this viewer), their own line, the duty line; over the unit's own
 * banner where it has one. Under them the service line (ServiceLine), where tenure is said once; the duty line is the
 * board's shift in Duty's words, rendered verbatim: no shift, no line.
 */
interface RecordHeaderProps {
    subject: RecordSubject;
    now: number;
    variant: 'page' | 'embedded';
    /** The phone's Actions button, when the record has a rail. */
    actions?: ReactNode;
    /** The member's one-line intro, as the server sent it for this viewer (absent when hidden or empty). */
    intro?: string;
    /** A quiet line about the page itself, inside the hero (top right on a wide file): "Members see this page too." */
    note?: ReactNode;
    /** The record's tabs, drawn at the foot of the hero so the selected tab's underline sits on its edge. */
    tabs?: ReactNode;
    /** The clearance as the server sent it to this viewer. */
    clearance?: PersonnelRecord['clearance'];
    /** w6: the service line, under the identity. */
    serviceLine?: ReactNode;
    /** w6: opens the unit's page; absent where the viewer may not open it (the unit is then plain words). */
    openUnit?: (id: number) => void;
}

/** The clearance beside the unit: the level, its name and every limiting marker, as one phrase to assistive tech. */
function ClearanceLine({ clearance }: { clearance: NonNullable<PersonnelRecord['clearance']> }) {
    const level = typeof clearance.level === 'number' ? clearance.level : null;
    const markers = clearance.markers ?? [];
    const said = [
        level !== null ? `Clearance L${level}${clearance.name ? `, ${clearance.name}` : ''}` : 'No clearance',
        markers.length > 0 ? `with the ${markers.map((m) => m.code).join(', ')} ${markers.length === 1 ? 'marker' : 'markers'}` : null,
    ].filter(Boolean).join(', ');
    return (
        <span className="inline-flex flex-wrap items-center gap-2 min-w-0" aria-label={said} role="group" data-record-clearance={level ?? 'none'}>
            <i aria-hidden="true" className="fa-solid fa-user-shield text-[11px] text-ok" />
            {level !== null ? (
                <>
                    <span aria-hidden="true" className="font-mono text-[12px] font-semibold text-ok tabular-nums">{`L${level}`}</span>
                    {clearance.name && <span aria-hidden="true" className="text-[13px] text-ink">{clearance.name}</span>}
                </>
            ) : (
                <span aria-hidden="true" className="text-[13px] text-mute">No clearance</span>
            )}
            {markers.map((m) => (
                <span key={m.id} aria-hidden="true" title={m.name} className="rounded-[4px] border border-warn/35 px-1.5 font-mono text-[11px] leading-[18px] font-semibold tracking-[0.08em] text-warn" data-record-marker={m.code}>{m.code}</span>
            ))}
        </span>
    );
}

/**
 * The shift in Duty's words: Available / Crewed (the callsign) / Rostered (the viewer's own running watch, "until" its
 * end) / Tasked with the end time, Lapsed with the time it ended. The crew and the watch come from the board through the
 * chip roster (DutyLineProvider), never a read of their own.
 */
function DutyLine({ shift, now, prefs }: { shift: DutyShiftWire; now: number; prefs: FormatPrefs }) {
    const roster = useMemberChipRoster();
    const line = dutyLineOf(shift, now, { callsign: roster.crewOf?.(shift.id) ?? null, watch: roster.watchOf?.(shift.userId) ?? null });
    const lapsed = line.word === 'Lapsed';
    const parts = [
        line.callsign,
        lapsed ? null : shift.capability,
        `${lapsed ? 'ended' : line.word === 'Rostered' ? 'until' : 'ends'} ${formatUserTime(line.at, prefs)}`,
    ].filter((p): p is string => !!p);
    return (
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0" data-testid="member-shift" data-duty-line={line.word}>
            <StatusChip word={line.word} size="sm" />
            <span className="font-mono text-[11px] text-mute tabular-nums truncate">{parts.join(' · ')}</span>
        </span>
    );
}

export default function RecordHeader({ subject, now, variant, actions, intro, note, tabs, clearance, serviceLine, openUnit }: RecordHeaderProps) {
    const { dutyMode, shiftFor, units } = useMembers();
    const fmt = useFormatDate();
    // Duty off ⇒ nothing about duty renders.
    const shift = dutyMode === 'off' ? null : shiftFor(subject.id);
    const probationUntil = subject.probationEnd && new Date(subject.probationEnd).getTime() > now ? subject.probationEnd : null;
    // The away line, the last day of the spell running today; never a start or a reason.
    const awayUntil = awayUntilWords(subject.awayUntil, now);
    // The unit, with its own logo and banner from the org's units list (nothing more is read for them).
    const unit = subject.unit ? (units ?? []).find((u) => u.id === subject.unit?.id) ?? null : null;
    const banner = unit?.bannerUrl || null;
    const page = variant === 'page';
    // The portrait's pixel size sets its initials; the box around it scales it down on a narrow file.
    const portrait = page ? 112 : 64;

    return (
        <header
            className={`relative isolate overflow-hidden ${page ? 'border-b border-line bg-chrome px-4 md:px-8 pt-7 pb-6' : 'pb-5'} ${ENTER_CLASS}`}
            data-record-header=""
        >
            {/* The ground: the unit's banner where it has one, faded into the chrome, else the org's accent from the portrait's corner. */}
            {page && (banner ? (
                <span aria-hidden="true" className="pointer-events-none absolute right-0 top-0 -z-10 h-[310px] w-full @3xl/file:w-[68%]" data-record-banner="">
                    <img src={banner} alt="" className="size-full object-cover opacity-60" />
                    <span className="absolute inset-0 bg-linear-to-r from-chrome via-chrome/70 via-22% to-chrome/15 to-62%" />
                    <span className="absolute inset-0 bg-linear-to-b from-transparent from-40% to-chrome" />
                </span>
            ) : (
                <span aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(90%_130%_at_0%_0%,var(--color-accent-soft),transparent_65%)]" />
            ))}
            {note != null && (
                <p className="mb-3 flex items-center gap-1.5 text-[11.5px] text-dim @3xl/file:absolute @3xl/file:right-6 @3xl/file:top-4 @3xl/file:mb-0" data-record-note="">
                    <i aria-hidden="true" className="fa-solid fa-eye text-[10px]" />
                    {note}
                </p>
            )}
            {/* By the record's own width (`@container/file`, MemberRecord), never the viewport. */}
            <div className="flex flex-col @3xl/file:flex-row @3xl/file:items-end gap-5 @3xl/file:gap-8 min-w-0">
                <div className="flex items-start gap-4 @md/file:gap-5 min-w-0 flex-1">
                    {/* The kit's avatar as the file's portrait: the picture, or initials on the well, and the duty pip. */}
                    <span className={`shrink-0 ${page ? 'size-[72px] @xl/file:size-[112px]' : 'size-16'}`}>
                        <MemberAvatar
                            person={subject}
                            size={portrait}
                            shape="portrait"
                            shift={shift}
                            now={now}
                            className="size-full! ring-1 ring-accent-line shadow-[0_14px_36px_-16px_var(--color-accent)]"
                        />
                    </span>
                    <div className="min-w-0 flex-1 pt-0.5">
                        {subject.rank && (
                            <p className="flex items-center gap-2 min-w-0" data-record-rank="">
                                <span className="flex h-9 w-12 shrink-0 items-center justify-center rounded-md border border-accent-line bg-accent-soft">
                                    <RankInsignia src={subject.rank.iconUrl} size="md" fallback={<i className="fa-solid fa-angles-up text-[14px] text-accent" />} />
                                </span>
                                <MonoLabel size="md" tone="accent" weight="bold" className="truncate">{subject.rank.name}</MonoLabel>
                            </p>
                        )}
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                            <h2 className={`${page ? 'text-[24px] @3xl/file:text-[26px]' : 'text-[22px]'} font-bold leading-tight tracking-[-0.01em] text-ink wrap-break-word min-w-0`}>{subject.name}</h2>
                            {/* One callsign across the me surface: the kit Chip the profile draws it in. */}
                            {subject.callsign && <Chip tone="accent" size="sm" data-testid="record-callsign">{subject.callsign}</Chip>}
                            {subject.rsiHandle && <span className="font-mono text-[12px] text-dim truncate">@{subject.rsiHandle}</span>}
                        </div>
                        {(subject.unit || clearance) && (
                            <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 min-w-0" data-record-standing="">
                                {subject.unit && (
                                    <span className="inline-flex items-center gap-2 min-w-0" data-record-unit={subject.unit.id}>
                                        <span aria-hidden="true" className="flex size-[22px] shrink-0 items-center justify-center overflow-hidden rounded-md border border-line-strong bg-panel">
                                            {unit?.logoUrl ? <img src={unit.logoUrl} alt="" className="size-full object-cover" /> : <i className="fa-solid fa-shield-halved text-[10px] text-dim" />}
                                        </span>
                                        {openUnit ? (
                                            <a
                                                href={`?view=unit-detail&unit=${subject.unit.id}`}
                                                className="truncate text-[13px] font-medium text-ink-2 underline-offset-2 hover:text-accent hover:underline"
                                                onClick={(e) => { e.preventDefault(); if (subject.unit) openUnit(subject.unit.id); }}
                                                data-testid="record-unit-link"
                                            >
                                                {subject.unit.name}
                                            </a>
                                        ) : (
                                            <span className="truncate text-[13px] font-medium text-ink-2">{subject.unit.name}</span>
                                        )}
                                    </span>
                                )}
                                {subject.unit && clearance && <span aria-hidden="true" className="h-4 w-px bg-line-strong" />}
                                {clearance && <ClearanceLine clearance={clearance} />}
                            </p>
                        )}
                        {/* The member's own line, only when they show it (hidden and empty are the same bytes). */}
                        {intro && <p className="mt-3 max-w-[62ch] font-serif text-[17px] leading-snug text-ink-2 line-clamp-3" data-record-intro="">{intro}</p>}
                    </div>
                </div>
                {/* Tenure and the join date are the service line's, said once (not here too). */}
                {(shift || probationUntil || awayUntil || actions) && (
                    <div className="flex flex-col gap-1.5 min-w-0 @3xl/file:items-end @3xl/file:text-right">
                        {awayUntil && (
                            <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0" data-testid="record-away">
                                <StatusChip word="Away" size="sm" />
                                <span className="font-mono text-[11px] text-mute tabular-nums">{awayUntil}</span>
                            </span>
                        )}
                        {shift && <DutyLine shift={shift} now={now} prefs={fmt.prefs} />}
                        {probationUntil && (
                            <span className="font-mono text-[11px] text-warn tabular-nums">
                                {`On probation until ${dayMonthYear(probationUntil, fmt.prefs.timezone)}`}
                            </span>
                        )}
                        {actions}
                    </div>
                )}
            </div>
            {serviceLine}
            {tabs != null && <div className={page ? 'mt-5 -mb-6' : 'mt-4'} data-record-tabs="">{tabs}</div>}
        </header>
    );
}
