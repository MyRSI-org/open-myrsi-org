import React, { useCallback, useRef, useState } from 'react';
import { SubjectChip } from '../../shared/ui';
import type { SubjectChipData, SubjectChipDensity, SubjectPeek, SubjectPeekAction } from '../../shared/ui/surface/SubjectChip';
import apiService from '../../../services/apiService';
import type { IntelPeek } from '../../../lib/intelReads';
import { useIntelTime } from './useIntelTime';
import { landPeek } from './intelScreensModel';
import { peekIsLive, subjectPeekView } from './subjectPeekModel';

/**
 * The subject chip with its peek read on demand. The kit chip never fetches; this one reads the server's peek (`intel_peek`,
 * the Index's listing rule, ONE 404 for anything the reader may not open) the first time the peek opens and hands it to the
 * chip: the verdict, what the reader is meant to do, two facts, the two latest records (who each is from, and "Waiting for an
 * officer" while it waits), and "Open the full file" last. A read that failed says so in the peek and is read again the next
 * time it opens. The Intelligence directions: the reader's marking as the peek's band when the caller hands it (`marking`),
 * and the one pulse when the read says Hostile, seen within the day.
 */
export interface IntelSubjectChipProps {
    subject: SubjectChipData;
    density: SubjectChipDensity;
    actions?: readonly SubjectPeekAction[];
    onOpen?: (id: string) => void;
    className?: string;
    /** The reader's classification marking ("SECRET (MED)"), drawn as the peek's band. Absent: no band. */
    marking?: string | null;
}

export default function IntelSubjectChip({ subject, density, actions, onOpen, className, marking }: IntelSubjectChipProps) {
    const { rel } = useIntelTime();
    const [peek, setPeek] = useState<SubjectPeek | true>(true);
    const [read, setRead] = useState<IntelPeek | null>(null);
    const [live, setLive] = useState(false);
    const askedRef = useRef(false);
    const onPeek = useCallback(() => {
        if (askedRef.current || !subject.id) return;
        askedRef.current = true;
        apiService.getStateSubset(`intel_peek&id=${encodeURIComponent(subject.id)}`)
            .then((data: unknown) => {
                const p = landPeek(data);
                if (!p) throw new Error('bad peek');
                setRead(p);
                setLive(peekIsLive(p, Date.now()));
                setPeek(subjectPeekView(p, rel, marking));
            })
            .catch(() => {
                askedRef.current = false;
                setPeek({ verdict: "Couldn't read this file. Open the peek again to retry." });
            });
    }, [subject.id, rel, marking]);
    // The peek's word and confidence are the server's; the row's own are kept until it lands.
    const shown: SubjectChipData = read
        // A confidence withheld from this reader is not drawn (it is not "Not checked"); nothing on file reads No record.
        ? {
            ...subject,
            standing: subject.standing !== undefined ? read.word : subject.standing,
            confidence: read.confidence ?? (read.records === 0 ? 'none' : undefined),
            ...(subject.live === undefined && live ? { live } : {}),
        }
        : subject;
    return <SubjectChip subject={shown} density={density} peek={peek} onPeek={onPeek} actions={actions} onOpen={onOpen} className={className} />;
}
