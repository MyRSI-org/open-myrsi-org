import React, { useMemo, useState } from 'react';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import type { GovDivision } from '../../../../lib/governmentReads';
import { Chamber, ChamberKey, DEFAULT_CHAMBER_LAYOUT, Segmented, officeOrderOf, type ChamberColouring, type ChamberLayout, type ChamberSeat } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { billOutlook, formerSeatsLine, type OutlookLine } from './billModel';

/**
 * The government chamber on a bill's record (v16 design wave, GovChamberVote): the division drawn as each chamber's seats,
 * in the layout the console chose for it (hemicycle by default), coloured by the vote, by who sits or by office, the
 * viewer's own seat ringed; beside it the tally and, while the bill is at the vote, what concluding now would do, whether
 * it is settled and what settles it. All of it from the division the record already carries: a bill's division is public
 * by design. A chamber is the branch its offices sit in; offices in no branch are drawn together.
 */
export interface ChamberGroup { key: string; label: string; layout: ChamberLayout; seats: ChamberSeat[] }

/** The division's seats grouped into chambers by their offices' branches, in the branches' order (no branch last). */
function chambersOf(
    division: GovDivision,
    meId: number | null | undefined,
    branchOfOffice: ReadonlyMap<number, number>,
    branches: ReadonlyArray<{ id: number; name: string }>,
    layouts: Readonly<Record<string, ChamberLayout>>,
): ChamberGroup[] {
    const by = new Map<string, ChamberSeat[]>();
    division.seats.forEach((s, i) => {
        const branchId = branchOfOffice.get(s.office.id);
        const key = branchId != null && branches.some((b) => b.id === branchId) ? String(branchId) : 'none';
        const seats = by.get(key) ?? [];
        seats.push({
            key: `${s.office.id}:${s.holder?.id ?? `empty-${i}`}`,
            office: s.office.name || 'Office',
            holder: s.holder ? s.holder.name : null,
            vote: s.vote,
            mine: meId != null && s.holder?.id === meId,
        });
        by.set(key, seats);
    });
    const groups: ChamberGroup[] = [];
    for (const b of branches) {
        const seats = by.get(String(b.id));
        if (seats) groups.push({ key: String(b.id), label: b.name || 'Chamber', layout: layouts[String(b.id)] ?? DEFAULT_CHAMBER_LAYOUT, seats });
    }
    const loose = by.get('none');
    if (loose) groups.push({ key: 'none', label: groups.length === 0 ? 'The chamber' : 'Other seats', layout: DEFAULT_CHAMBER_LAYOUT, seats: loose });
    return groups;
}

const COLOURINGS = [
    { value: 'vote', label: 'The vote' },
    { value: 'holder', label: 'Who sits' },
    { value: 'office', label: 'Office' },
] as const;

const LINE_GLYPH: Readonly<Record<OutlookLine['tone'], string>> = Object.freeze({
    ok: 'fa-solid fa-circle-check text-ok',
    risk: 'fa-solid fa-circle-xmark text-risk',
    warn: 'fa-solid fa-circle-half-stroke text-warn',
    mute: 'fa-solid fa-circle-info text-mute',
});

export interface ChamberDivisionProps {
    division: GovDivision;
    status: string;
    meId: number | null | undefined;
}

export default function ChamberDivision({ division, status, meId }: ChamberDivisionProps) {
    const { governmentBranches, governmentPositions, governmentChamberLayouts } = useGovernment();
    const [colouring, setColouring] = useState<ChamberColouring>('vote');
    const groups = useMemo(() => {
        const branchOfOffice = new Map<number, number>();
        for (const p of governmentPositions ?? []) if (p.branchId != null) branchOfOffice.set(p.id, p.branchId);
        return chambersOf(division, meId, branchOfOffice, governmentBranches ?? [], governmentChamberLayouts ?? {});
    }, [division, meId, governmentBranches, governmentPositions, governmentChamberLayouts]);
    const outlook = billOutlook(division, status);
    const former = formerSeatsLine(division);
    const allSeats = groups.flatMap((g) => g.seats);
    // Offices numbered once over every chamber, so a seat and its key row wear the same hue.
    const officeOrder = officeOrderOf(allSeats);
    const share = outlook.seats > 0 ? Math.round((outlook.voted / outlook.seats) * 100) : 0;
    const labels = groups.map((g) => g.label);
    const names = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}` : labels.join('');

    return (
        // The section's own width decides (a container, never the viewport): the tally sits beside the chambers only when the
        // division has room for both, as drawn; otherwise it follows them. The key wraps in a row under the chambers.
        <div className="@container flex flex-col gap-4" data-testid="bill-chamber">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12.5px] text-mute" data-testid="bill-chamber-names">{names}</p>
                <Segmented size="sm" label="Colour seats by" options={COLOURINGS} value={colouring} onChange={(v) => setColouring(v as ChamberColouring)} data-testid="bill-chamber-colouring" />
            </div>
            <div className="grid gap-5 @3xl:grid-cols-[minmax(0,1fr)_340px]" data-testid="bill-chamber-hero">
                <div className="flex min-w-0 flex-col gap-4" data-testid="bill-chamber-seats">
                    <div className="flex min-w-0 flex-wrap items-end justify-center gap-6">
                        {groups.map((g) => (
                            <Chamber key={g.key} label={g.label} layout={g.layout} seats={g.seats} colouring={colouring} officeOrder={officeOrder}
                                className={g.seats.length > 10 || groups.length === 1 ? 'max-w-[600px] flex-[1_1_400px]' : 'flex-[0_1_260px]'}
                                data-testid={`bill-chamber-${g.key}`} />
                        ))}
                    </div>
                    <ChamberKey seats={allSeats} colouring={colouring} officeOrder={officeOrder} orientation="row" className="border-t border-line-2 pt-3" data-testid="bill-chamber-key" />
                </div>
                <div className="flex flex-col gap-3 rounded-lg border border-line bg-well px-4 py-3" data-testid="bill-tally" aria-live="polite">
                    <div>
                        <p className="flex items-baseline gap-2 text-[13px] text-ink-2">
                            <span className="font-mono font-semibold text-ink">{`${outlook.voted} of ${outlook.seats}`}</span>
                            <span>seats have voted</span>
                        </p>
                        <div aria-hidden="true" className="mt-1.5 h-1 overflow-hidden rounded-full bg-line">
                            <div className="h-full rounded-full bg-accent transition-[width] duration-[240ms] ease-out motion-reduce:transition-none" style={{ width: `${share}%` }} />
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <p className="flex flex-col">
                            <span className="text-[12px] text-mute">For</span>
                            <span className="font-mono text-[26px] font-semibold leading-8 text-ok" data-testid="bill-tally-for">{outlook.for}</span>
                        </p>
                        <p className="flex flex-col">
                            <span className="text-[12px] text-mute">Against</span>
                            <span className="font-mono text-[26px] font-semibold leading-8 text-risk" data-testid="bill-tally-against">{outlook.against}</span>
                        </p>
                    </div>
                    <p className="text-[12.5px] text-mute">
                        <span className="font-mono text-ink-2">{outlook.abstain}</span> abstained · <span className="font-mono text-ink-2">{outlook.notVoted}</span> not yet voted · <span className="font-mono text-ink-2">{outlook.vacant}</span> vacant
                    </p>
                    {/* The key counts the seats drawn; the tally also counts the votes of seats whose holders have since left. */}
                    {former && (
                        <p className="text-[12.5px] text-mute" data-testid="bill-tally-former">{former}</p>
                    )}
                    {outlook.lines.length > 0 && (
                        <ul className="m-0 flex list-none flex-col gap-2 border-t border-line-2 p-0 pt-3" data-testid="bill-outlook">
                            {outlook.lines.map((l) => (
                                <li key={l.key} className="flex items-start gap-2 text-[13px]" data-outlook={l.key} data-tone={l.tone}>
                                    <i aria-hidden="true" className={cx('mt-[3px] text-[12px]', LINE_GLYPH[l.tone])} />
                                    <span className="flex flex-col">
                                        <span className="font-semibold text-ink">{l.title}</span>
                                        {l.detail && <span className="text-[12.5px] text-mute">{l.detail}</span>}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>
        </div>
    );
}
