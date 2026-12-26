import React from 'react';
import type { GovBlock, GovList, GovStructureHolder, GovStructureOffice, GovVacancy } from '../../../lib/governmentReads';
import { EmptyChair, MemberChip, MonoLabel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { emptyChairDays, emptyChairTone, emptyDays } from '../../shared/ui/surface/governmentMeasure';
import { emptySinceOf, seatHoldersPreview, termLeft } from './overview/overviewModel';

/**
 * One column of the Overview's structure: a branch and its live offices, each office a row that opens its record. The one
 * fact every v15 card lacked leads each row: is anyone in the chair. A held single seat shows its holder (the kit
 * MemberChip) and the seat's recorded term end, warn when 14 days or fewer are left; a multi-seat office its count ("4 of
 * 6 filled"); an empty chair, single or one of several, is drawn ONE way: the dashed disc and the kit EmptyChair's day
 * word in its tone (warn while young, risk from 13 days; the server's replay of the seat history; Vacant only when that
 * is not known, never a guessed 0). No branch hue: the org's accent and the state colours only. The card rises in on the
 * structure's stagger.
 *
 * A multi-seat office previews who holds its seats (MemberChips, the first three the read can name, then how many more),
 * and its vacant seats in words ("2 vacant"); the row still opens the office record and the chips never link on their
 * own. Every row leads with the same disc (held solid, empty dashed, several counted), and the card's header is the
 * accent (the card-header rule), in the mono the module's other card heads wear.
 */
export interface GovernmentBranchCardProps {
    /** The column's title (a branch's name, or "Other offices" for offices in no branch). */
    title: string;
    /** The branch's kind (Executive, Legislative, Judicial, Custom), said quietly beside a name that does not already say it. */
    branchType?: string | null;
    icon: string | null;
    offices: readonly GovStructureOffice[];
    vacancies: GovBlock<GovList<GovVacancy>>;
    nowMs: number;
    fmt: (iso: string) => string;
    onOpenOffice: (id: number) => void;
    /** Its place in the structure, for the entrance stagger. */
    enterIndex?: number;
}

const TONE = { warn: 'text-warn', risk: 'text-risk' } as const;
const DISC = { warn: 'border-warn/60 text-warn', risk: 'border-risk/60 text-risk' } as const;
/** The holders a multi-seat office names on its card; the rest are counted. */
const PREVIEW = 3;

export default function GovernmentBranchCard({ title, icon, branchType = null, offices, vacancies, nowMs, fmt, onOpenOffice, enterIndex = 0 }: GovernmentBranchCardProps) {
    const kind = branchType && branchType.toLowerCase() !== title.trim().toLowerCase() && branchType !== 'Custom' ? branchType : null;
    return (
        <section
            className="sf-enter min-w-0 overflow-hidden rounded-xl border border-line bg-panel"
            style={{ '--sf-stagger': `${Math.min(enterIndex, 10) * 22}ms` } as React.CSSProperties}
            aria-label={title}
            data-testid="gov-branch"
        >
            <h3 className="flex min-h-10 items-center gap-2 border-b border-line-2 px-4 py-2">
                <i className={cx(icon || 'fa-solid fa-building-columns', 'text-[11px] text-accent')} aria-hidden="true" />
                <MonoLabel size="sm" tone="accent" weight="bold" className="truncate" data-testid="gov-branch-title">{title}</MonoLabel>
                {kind && <span className="ml-auto flex-none text-[11.5px] font-normal text-mute" data-testid="gov-branch-kind">{kind}</span>}
            </h3>
            {offices.length === 0 ? (
                <p className="px-4 py-3 text-[12.5px] text-mute">No offices in it yet.</p>
            ) : (
                <ul>
                    {offices.map((o) => (
                        <li key={o.id} className="border-b border-line-2 last:border-b-0">
                            <OfficeRow office={o} vacancies={vacancies} nowMs={nowMs} fmt={fmt} onOpen={() => onOpenOffice(o.id)} />
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

/** A holder as the kit chip, inside a row whose press opens the office: never a link or a peek of its own. */
function HolderChip({ h, className }: { h: GovStructureHolder & { person: NonNullable<GovStructureHolder['person']> }; className?: string }) {
    return (
        <MemberChip
            userId={h.person.id}
            person={{ id: h.person.id, name: h.person.name, avatarUrl: h.person.avatarUrl }}
            density="inline"
            link="none"
            peek={false}
            className={cx('min-w-0', className)}
        />
    );
}

function OfficeRow({ office, vacancies, nowMs, fmt, onOpen }: { office: GovStructureOffice; vacancies: GovBlock<GovList<GovVacancy>>; nowMs: number; fmt: (iso: string) => string; onOpen: () => void }) {
    const held = office.holders.length;
    const seats = office.maxHolders;
    const since = emptySinceOf(vacancies, office.id);
    const oldest = since && since.length > 0 ? since[0] : null;
    const days = emptyDays(oldest, nowMs);
    const cls = 'flex w-full min-h-11 items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-panel-2 motion-reduce:transition-none';

    // An empty single seat: the empty chair is the row.
    if (seats <= 1 && held === 0) {
        return (
            <button type="button" className={cls} onClick={onOpen} data-office-id={office.id} data-office-state="vacant">
                <EmptyChair office={office.name} days={days} size="compact" className="flex-1" />
                <i className="fa-solid fa-chevron-right text-[10px] text-faint" aria-hidden="true" />
            </button>
        );
    }

    if (seats > 1) {
        const empty = Math.max(0, seats - held);
        // An empty chair among several reads as the empty chair does: the dashed disc in its tone, the vacant seats in words
        // and, when the seat history was read, how long the oldest has stood empty.
        const tone = emptyChairTone(days);
        const counted = empty > 0 ? emptyChairDays(days) : null;
        const preview = seatHoldersPreview(office.holders, PREVIEW);
        return (
            <button type="button" className={cls} onClick={onOpen} data-office-id={office.id} data-office-state={empty > 0 ? 'short' : 'full'}>
                <span aria-hidden="true" className={cx('flex size-6 flex-none items-center justify-center self-start rounded-full border text-[11px] font-semibold tabular-nums', empty > 0 ? cx('border-dashed', DISC[tone]) : 'border-line-strong text-ink-2')}>
                    {held}
                </span>
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-ink">{office.name}</span>
                    {preview.shown.length > 0 && (
                        <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px]" data-testid="office-holders">
                            {preview.shown.map((h) => <HolderChip key={h.holderId} h={h} />)}
                            {preview.more > 0 && <span className="text-mute" data-testid="office-holders-more">{`+${preview.more.toLocaleString('en-GB')} more`}</span>}
                        </span>
                    )}
                    <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2" data-testid="office-seats">
                        <span className="text-[12px] text-mute">{`${Math.min(held, seats)} of ${seats} filled`}</span>
                        {empty > 0 && <span className={cx('text-[12px] font-semibold', TONE[tone])} data-testid="office-seats-vacant">{`${empty.toLocaleString('en-GB')} vacant`}</span>}
                        {counted !== null && (
                            // The oldest empty chair's days with their noun, as the attention list says them (the server's replay;
                            // never a guessed 0).
                            <span className={cx('font-mono text-[10px] font-semibold uppercase tracking-[0.1em]', TONE[tone])} data-testid="office-seats-empty">
                                {counted === 'Today' ? 'Empty today' : `${counted} empty`}
                            </span>
                        )}
                    </span>
                </span>
                <i className="fa-solid fa-chevron-right text-[10px] text-faint" aria-hidden="true" />
            </button>
        );
    }

    const h = office.holders[0];
    const term = termLeft(h.termEndsAt, nowMs, fmt);
    return (
        <button type="button" className={cls} onClick={onOpen} data-office-id={office.id} data-office-state="held">
            {/* Someone is in the chair: the solid disc, as the empty one is dashed. */}
            <span aria-hidden="true" className="size-6 flex-none rounded-full border border-line-strong bg-well" />
            <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold text-ink">{office.name}</span>
                <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 text-[12px] text-mute">
                    {h.person ? <HolderChip h={{ ...h, person: h.person }} /> : <span data-testid="office-holder-unnamed">Held</span>}
                    {term && <span className={term.warn ? 'font-semibold text-warn' : undefined} data-testid="office-term-left">{term.words}</span>}
                </span>
            </span>
            <i className="fa-solid fa-chevron-right text-[10px] text-faint" aria-hidden="true" />
        </button>
    );
}
