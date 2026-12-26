import { useCallback, useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';
import { useAcademyMemberRelay } from '../../../../hooks/useAcademyMemberRelay';
import { useAcademyLiveRelay } from '../record/useAcademyRecord';
import { ACADEMY_CATALOGUE_EVENT } from '../shell/academyShellModel';
import type { AcademyLearning } from '../../../../lib/academyReads';
import { landLearning } from './learningModel';

/**
 * The member's own `academy_learning`, read where it is shown (Learning, Home's My courses) and kept in the screen, never
 * a context. A read again (after an answer, or when the inbox brings an Academy row: useAcademyMemberRelay) keeps what is
 * on screen until its answer lands; a read that fails with nothing on screen is `error`, and one that fails behind a page
 * already shown keeps that page.
 */
export type AcademyLearningRead =
    | { status: 'loading' }
    | { status: 'error' }
    | { status: 'ready'; learning: AcademyLearning };

/** The one read: throws on a failure or on an answer that is not the read. */
export async function fetchAcademyLearning(): Promise<AcademyLearning> {
    const learning = landLearning(await apiService.getStateSubset('academy_learning'));
    if (!learning) throw new Error('academy_learning: not the read');
    return learning;
}

/** A course published, archived or edited reads Learning (and Home's My courses) again. */
const CATALOGUE_EVENTS = [ACADEMY_CATALOGUE_EVENT] as const;

export function useAcademyLearning(): { read: AcademyLearningRead; reload: () => void; againFailed: boolean } {
    const [read, setRead] = useState<AcademyLearningRead>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    // A read again that failed behind a shown page: the page keeps what it drew and says so (`againFailed`), never silent.
    const [againFailed, setAgainFailed] = useState(false);
    useEffect(() => {
        let live = true;
        fetchAcademyLearning().then(
            (learning) => { if (live) { setRead({ status: 'ready', learning }); setAgainFailed(false); } },
            () => { if (live) { setRead((r) => (r.status === 'ready' ? r : { status: 'error' })); setAgainFailed(true); } },
        );
        return () => { live = false; };
    }, [nonce]);
    const reload = useCallback(() => setNonce((n) => n + 1), []);
    useAcademyMemberRelay(reload);
    useAcademyLiveRelay(reload, CATALOGUE_EVENTS);
    return { read, reload, againFailed };
}
