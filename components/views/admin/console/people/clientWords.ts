import { useEffect, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import apiService from '../../../../../services/apiService';
import { moduleOn } from '../../../../../lib/modules';
import { INTEL_UPDATE_EVENT } from '../../../../../lib/intelRealtime';
import type { RequestAssessment } from '../../../../../types';

/**
 * A client's word, the SERVER's. Read only for an intel:view holder while Intelligence is on; anyone else gets nothing at
 * all (no mark, never a guess). A read that failed reads Not checked for every client it asked about (never a confident
 * clean list). The ids are this page's, at most 100 a read.
 */
export type ClientWordOf = (clientId: number) => RequestAssessment | null;

const ASSESSMENTS: readonly string[] = ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted', 'not_checked'];
const MAX_IDS = 100;

export function landClientWords(raw: unknown): Record<string, RequestAssessment> | null {
    const w = (raw as { intelClientWords?: unknown } | null)?.intelClientWords;
    if (!w || typeof w !== 'object' || Array.isArray(w)) return null;
    const out: Record<string, RequestAssessment> = {};
    for (const [k, v] of Object.entries(w)) {
        if (typeof v !== 'string' || !ASSESSMENTS.includes(v)) return null;
        out[k] = v as RequestAssessment;
    }
    return out;
}

/** The marks a register row draws: WATCH or worse, and Not checked. */
export type MarkedWord = 'hostile' | 'caution' | 'watch' | 'not_checked';
export const isMarkedWord = (w: RequestAssessment | null): w is MarkedWord =>
    w === 'hostile' || w === 'caution' || w === 'watch' || w === 'not_checked';

export function useClientWords(clientIds: readonly number[]): ClientWordOf {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const reads = hasPermission('intel:view') && moduleOn(orgMeta?.features, 'intel');
    const key = reads ? [...new Set(clientIds)].sort((a, b) => a - b).slice(0, MAX_IDS).join(',') : '';
    const [held, setHeld] = useState<{ key: string; words: Record<string, RequestAssessment> | 'failed' } | null>(null);
    const [nonce, setNonce] = useState(0);

    useEffect(() => {
        if (key === '') return undefined;
        let live = true;
        apiService.getStateSubset(`intel_client_words&ids=${key}`)
            .then((raw: unknown) => {
                const words = landClientWords(raw);
                if (live) setHeld({ key, words: words ?? 'failed' });
            })
            .catch(() => { if (live) setHeld({ key, words: 'failed' }); });
        return () => { live = false; };
    }, [key, nonce]);

    useEffect(() => {
        if (key === '') return undefined;
        const on = () => setNonce((n) => n + 1);
        window.addEventListener(INTEL_UPDATE_EVENT, on);
        return () => window.removeEventListener(INTEL_UPDATE_EVENT, on);
    }, [key]);

    return (clientId: number) => {
        if (key === '' || !held || held.key !== key) return null;
        if (held.words === 'failed') return 'not_checked';
        return held.words[String(clientId)] ?? null;
    };
}
