import React, { useEffect, useState } from 'react';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import StandingMark from '../../../shared/ui/surface/StandingMark';
import { standingHue, standingWord, type StandingHue } from '../../../shared/ui/surface/intelMeasure';
import { STANDING_SCALE, standingStop } from '../flowsModel';

const DOT: Record<StandingHue, string> = {
    risk: 'bg-risk', caution: 'bg-caution', warn: 'bg-warn', dim: 'bg-dim', neutral: 'bg-mute', info: 'bg-info', ok: 'bg-ok',
};
const at = (stop: number): string => `${(stop / (STANDING_SCALE.length - 1)) * 100}%`;

/**
 * "Accepting this will" as a move on the threat scale (Intelligence directions, the review queue): the kit StandingMark for
 * the word after, riding the six stops (Trusted to Hostile, least threat at the left) from where the subject stands now. Words
 * only: the server's preview gives the word before and after, never a score, so no score or threshold is drawn. A word the
 * scale does not hold (not checked, not cleared) draws no scale at all; the caller says it in words. The after mark glides
 * from the before stop once; reduced motion places it.
 */
export default function StandingShift({ before, after }: { before: unknown; after: unknown }) {
    const from = standingStop(before);
    const to = standingStop(after);
    const [moved, setMoved] = useState(false);
    // One frame at the before stop, then the after: the glide (a placement under reduced motion, which drops the transition).
    useEffect(() => {
        const t = setTimeout(() => setMoved(true), 16);
        return () => clearTimeout(t);
    }, []);
    if (from === null || to === null) return null;
    const shown = moved ? to : from;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    return (
        <div aria-hidden="true" className="pb-1 pt-7" data-testid="intel-queue-scale" data-before-stop={from} data-after-stop={to}>
            <div className="relative mx-2 h-px bg-line-strong">
                {STANDING_SCALE.map((k, i) => (
                    <span key={k} className="absolute top-1/2 size-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-line-strong" style={{ left: at(i) }} />
                ))}
                {from !== to && (
                    <span className={`absolute top-1/2 h-[2px] -translate-y-1/2 ${DOT[standingHue(after)]} opacity-60`} style={{ left: at(lo), width: `calc(${at(hi)} - ${at(lo)})` }} />
                )}
                {from !== to && (
                    <span className="absolute top-1/2 size-[9px] -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-mute bg-panel" style={{ left: at(from) }} data-scale-before="" />
                )}
                <span
                    className={`absolute top-1/2 size-[9px] -translate-x-1/2 -translate-y-1/2 rounded-full ${DOT[standingHue(after)]} motion-safe:transition-[left] motion-safe:duration-300 motion-safe:ease-out`}
                    style={{ left: at(shown) }}
                />
                <span
                    className={`absolute bottom-[7px] ${shown === 0 ? '-translate-x-[4px]' : shown === STANDING_SCALE.length - 1 ? '-translate-x-full' : '-translate-x-1/2'} motion-safe:transition-[left,transform] motion-safe:duration-300 motion-safe:ease-out`}
                    style={{ left: at(shown) }}
                    data-scale-after=""
                >
                    <StandingMark standing={STANDING_SCALE[to]} size="sm" />
                </span>
            </div>
            <div className="mx-2 mt-2 flex justify-between">
                <MonoLabel size="xs" tone="faint">{standingWord(STANDING_SCALE[0])}</MonoLabel>
                <MonoLabel size="xs" tone="faint">{standingWord(STANDING_SCALE[STANDING_SCALE.length - 1])}</MonoLabel>
            </div>
        </div>
    );
}
