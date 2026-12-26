import React from 'react';
import type { ServiceRequestStatus } from '../../../types';
import { bandLabel, bandTone, reputationBand, DEFAULT_REPUTATION, REPUTATION_MAX, type BandTone } from '../../../lib/reputation';
import { REPUTATION_EXPLAINER, reputationSummary } from '../../../lib/clientThread';
import { MonoLabel, Panel, type MonoLabelTone } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';

/**
 * The two cards about the client's own account (canvas 4a, right column; canvas 4d's rules).
 * Home and My account both show them, so they live once, here.
 *
 * The same 0–100 number the org sees beside their handle, private to THIS org, and the word
 * for it is "reputation"; never "standing", which is the org's number in the public
 * directory. The explainer sentence is the substrate's, so the two words stay apart in one
 * place.
 *
 * The canvases' WHAT THIS ACCOUNT COSTS card is not built; a client surface says nothing about
 * money at all.
 */

// The band's hue (lib/reputation.ts bandTone): POOR risk · NEUTRAL info · GOOD/TRUSTED ok · NEW neutral — never the org accent.
const BAND_TEXT: Record<BandTone, string> = { risk: 'text-risk', neutral: 'text-mute', ok: 'text-ok', info: 'text-info' };

/**
 * The card's header row, the same shape on every client card: a 12px glyph and the mono title.
 * The canvas draws the title a step above the card's copy (ink) and the glyph a step below it
 * (dim), except where the card is the accent's — the rating ask — where both take the accent;
 * the reputation card is the one that splits them (accent glyph, ink title), hence `iconTone`.
 */
export const CardHeading: React.FC<{
    icon: string;
    tone?: MonoLabelTone;
    iconTone?: 'dim' | 'accent';
    children: React.ReactNode;
    trailing?: React.ReactNode;
}> = ({ icon, tone = 'ink', iconTone = tone === 'accent' ? 'accent' : 'dim', children, trailing }) => (
    <div className="flex items-center gap-[11px]">
        <i className={cx('fa-solid text-[12px]', icon, iconTone === 'accent' ? 'text-accent' : 'text-dim')} aria-hidden="true" />
        <MonoLabel as="h2" size="sm" tone={tone} className="flex-1 min-w-0">{children}</MonoLabel>
        {trailing}
    </div>
);

/**
 * The canvas sets "this org only" in a heavier ink. The sentence stays the substrate's one
 * string: the phrase is FOUND in it, never re-typed here, so a copy change upstream is a
 * no-op, not a fork.
 */
const EMPHASIS: ReadonlyArray<{ phrase: string; as: 'strong' | 'em' }> = [
    { phrase: 'this org only', as: 'strong' },
];
const EMPHASIS_RE = new RegExp(`\\b(${EMPHASIS.map((e) => e.phrase).join('|')})\\b`);

function emphasise(text: string): React.ReactNode[] {
    // A capturing split alternates plain runs (even indices) with the matched phrases (odd).
    // Plain strings need no key; a phrase is keyed by itself plus its occurrence, never its index.
    const seen = new Map<string, number>();
    return text.split(EMPHASIS_RE).map((part, i) => {
        if (i % 2 === 0) return part;
        const n = (seen.get(part) ?? 0) + 1;
        seen.set(part, n);
        const key = `${part}#${n}`;
        return EMPHASIS.find((e) => e.phrase === part)?.as === 'strong'
            ? <strong key={key} className="font-semibold text-ink-2">{part}</strong>
            : <em key={key} className="not-italic text-ink-2">{part}</em>;
    });
}

/** The explainer is one constant, so its emphasis is cut once, not on every render. */
const EXPLAINER = emphasise(REPUTATION_EXPLAINER);

interface ReputationCardProps {
    /** The client's stored score with this org. */
    reputation: number | null | undefined;
    /** The client's own rows here — NEW (a dash) until there is at least one. */
    rows: ReadonlyArray<{ status: ServiceRequestStatus }>;
    className?: string;
}

export default function ReputationCard({ reputation, rows, className = '' }: ReputationCardProps) {
    // NEW until there is history with this org — a closed request, OR a score the org has
    // already moved off the default (the reputation-as-ban workflow lowers a client who has
    // never filed; the home's lock and this card must tell the same story).
    const hasHistory = rows.length > 0 || (typeof reputation === 'number' && reputation !== DEFAULT_REPUTATION);
    const band = reputationBand(reputation, hasHistory);
    // `bandLabel` is the one place that decides the number's spelling ("58", or the canvas's
    // dash until there is history), so the card reads it back rather than formatting its own.
    const shown = bandLabel(reputation, hasHistory).split(' · ')[1] ?? '·';
    const tone = bandTone(band);
    const score = typeof reputation === 'number' && Number.isFinite(reputation) ? Math.min(Math.max(reputation, 0), REPUTATION_MAX) : 0;
    const readout = `${shown} / ${REPUTATION_MAX} · ${band}`;

    return (
        <Panel as="section" padding="none" aria-label="Your reputation here" className={className} data-testid="reputation-card">
            <div className="px-[18px] py-[13px] border-b border-line-2">
                <CardHeading icon="fa-id-badge" iconTone="accent">YOUR REPUTATION HERE</CardHeading>
            </div>
            <div className="px-[18px] py-4 flex flex-col gap-[15px]">
                <p className="flex items-end gap-[11px]" data-testid="reputation-readout">
                    {/* Only the number takes the band's hue; the "/ 100 · BAND" beside it is the quiet
                        half of the readout — the word already says the band, the colour need not twice. */}
                    <span className={cx('font-mono text-[32px] font-bold leading-none tabular-nums', BAND_TEXT[tone])}>{shown}</span>
                    {/* A real space between the two spans: the flex row ignores it, a screen reader and a text copy keep it. */}
                    {' '}
                    {/* Not a MonoLabel: the band is already its own uppercase word, and the "/ 100" reads at its natural tracking. */}
                    <span className="font-mono text-[11px] leading-none pb-[5px] text-dim">/ {REPUTATION_MAX} · {band}</span>
                </p>
                <div>
                    {/* The three words are the track's legend — its two ends and its middle — not the
                        four bands' floors, which is why they are spread evenly and not placed at 25 / 60 / 85. */}
                    <div className="flex items-center justify-between" data-testid="reputation-bands">
                        <MonoLabel size="xs" tone="dim">POOR</MonoLabel>
                        <MonoLabel size="xs" tone="dim">NEUTRAL</MonoLabel>
                        <MonoLabel size="xs" tone="dim">TRUSTED</MonoLabel>
                    </div>
                    <div
                        role="meter"
                        aria-label="Reputation"
                        aria-valuemin={0}
                        aria-valuemax={REPUTATION_MAX}
                        aria-valuenow={hasHistory ? score : 0}
                        aria-valuetext={readout}
                        className="relative mt-2 h-[7px] rounded-full bg-linear-to-r from-alert via-trace to-ok"
                    >
                        {/* The marker sits at the score; a NEW client has no position yet, so no marker. */}
                        {hasHistory && (
                            <span
                                className="absolute -top-1 h-[15px] w-1 -translate-x-1/2 rounded-[2px] bg-ink"
                                style={{ left: `${score}%` }}
                                data-testid="reputation-marker"
                                aria-hidden="true"
                            />
                        )}
                    </div>
                </div>
                <p className="text-[12px] leading-[1.6] text-dim text-pretty">
                    {reputationSummary(rows)} {EXPLAINER}
                </p>
            </div>
        </Panel>
    );
}
