import { useCallback, useMemo, useState } from 'react';
import { clampLevel, levelChoices, levelName, type LevelDef, type SurenessChoice } from '../flowsModel';
import { useIntelReader } from '../intelClient';
import { samePlace, type FilePlace } from './subjectPick';

/** What the report form holds, whoever it is about: filed new, or changed on a record. */
export interface ReportFields {
    org: string;
    what: string;
    place: FilePlace;
    /** A datetime-local value; empty: no time given. */
    when: string;
    sureness: SurenessChoice | null;
    level: number;
}

export interface ReportForm extends ReportFields {
    /** What it opened with. */
    start: ReportFields;
    set: (patch: Partial<ReportFields>) => void;
    /** Something in it is not as it opened. */
    touched: boolean;
    /** The levels this member may set, the one it opened at always among them, so what is sent is what is shown. */
    levels: LevelDef[];
}

/** The fields of File a report and Edit this report, read once when it mounts. */
export function useReportForm(opening: () => ReportFields): ReportForm {
    const { reader, ladder } = useIntelReader();
    const [start] = useState(opening);
    const [fields, setFields] = useState(start);
    const set = useCallback((patch: Partial<ReportFields>) => setFields((f) => ({ ...f, ...patch })), []);
    const levels = useMemo(() => {
        const mine = levelChoices(ladder, reader);
        if (mine.some((l) => l.level === start.level)) return mine;
        return [...mine, { level: start.level, name: levelName(start.level, ladder) }].sort((a, b) => a.level - b.level);
    }, [ladder, reader, start.level]);
    const touched = (Object.keys(start) as Array<keyof ReportFields>).some((k) => (k === 'place' ? !samePlace(fields.place, start.place) : fields[k] !== start[k]));
    return { ...fields, level: clampLevel(fields.level, levels), start, set, touched, levels };
}
