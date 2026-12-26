import React from 'react';
import Dial from './Dial';
import { crewWords } from './crewWords';

/**
 * The CREW RING (Fleet 1m): a ship's crew on its operation against the seats its model has, drawn as the kit Dial at its
 * inline size, so the ring's angle is the registered `--sf-arc` (`@property`) sweeping to the figure once and folding
 * still under reduced motion. Full is ok, short is warn; the figure is said in words (its label, "2 of 4 crew") and drawn
 * in the centre. A model whose crew is not known draws no ring at all (never a guessed one): the caller says the crew in
 * words instead.
 */
export interface CrewRingProps {
    /** Crew on the ship for the operation (members and allied guests). */
    have: number;
    /** The model's crew; null when the catalogue does not say. */
    of: number | null;
    className?: string;
}

export default function CrewRing({ have, of, className }: CrewRingProps) {
    if (of === null || !Number.isFinite(of) || of <= 0) return null;
    return (
        <Dial value={Math.min(have, of)} max={of} size={28} tone={have >= of ? 'ok' : 'warn'} label={crewWords(have, of)}
            className={className} data-crew-ring="">
            {`${have}/${of}`}
        </Dial>
    );
}
