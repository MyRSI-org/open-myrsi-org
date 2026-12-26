import { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';
import type { GovStatuteRow } from '../../../../lib/governmentReads';
import { hasIdTitleStatus, isIdCursor, landPage } from '../shell/govList';

/**
 * The acts in force a form may name (a new bill's parent, a repeal's repealing act, the act an order carries out): the
 * statute book's newest ACTS_READ acts in force, read when the form opens and landed only in the list's own shape (a failed
 * read is `unavailable`, never an empty list; a list with more behind it says `cut`, so the form can say only the newest are
 * listed). `exclude` leaves one act out (an act never repeals itself).
 */
export const ACTS_READ = 100;
export const ACTS_CUT_WORDS = `The ${ACTS_READ} newest acts in force are listed.`;

export type ActsInForce =
    | { state: 'loading' }
    | { state: 'ok'; rows: GovStatuteRow[]; cut: boolean }
    | { state: 'unavailable' };

export function useActsInForce(enabled = true, exclude: number | null = null): ActsInForce {
    const [acts, setActs] = useState<ActsInForce>({ state: 'loading' });
    useEffect(() => {
        if (!enabled) return undefined;
        let live = true;
        void apiService.getStateSubset(`gov_statutes&limit=${ACTS_READ}&status=Passed,Amended`)
            .then((raw) => {
                const page = landPage<GovStatuteRow, number>(raw, 'govStatutes', hasIdTitleStatus as (r: unknown) => r is GovStatuteRow, isIdCursor);
                if (!live) return;
                setActs(page ? { state: 'ok', rows: page.rows.filter((r) => r.id !== exclude), cut: page.next !== null } : { state: 'unavailable' });
            })
            .catch(() => { if (live) setActs({ state: 'unavailable' }); });
        return () => { live = false; };
    }, [enabled, exclude]);
    return acts;
}
