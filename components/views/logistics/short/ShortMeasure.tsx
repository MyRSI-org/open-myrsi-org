import React from 'react';
import { Comb, LevelBar } from '../../../shared/ui';
import type { ShortLine } from '../logisticsModel';

/** Kit at or under this level is drawn as a comb, one tooth a unit (1o); a bigger level, and any bulk, is a bar. */
export const COMB_LEVEL = 12;

/** A short line's picture against its level: the comb for small kit (seven of twelve is a fact), the bar for bulk. */
export default function ShortMeasure({ line, className = '', barClassName = 'w-24' }: { line: ShortLine; className?: string; barClassName?: string }) {
    if (line.kind === 'kit' && line.minLevel > 0 && line.minLevel <= COMB_LEVEL) {
        return <Comb held={line.held} level={line.minLevel} className={className} />;
    }
    return <LevelBar held={line.held} level={line.minLevel} unit={line.unit} barClassName={barClassName} className={className} />;
}
