import { useCallback, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { BerthWarning } from '../../../lib/fleet/sizes';

/**
 * One Fleet write and what the member hears about it; the server's refusal in its own words (never a generic "failed"), a
 * short confirmation, and a berth's over-size or over-capacity WARNING when the answer carries one. `busy` names the write in
 * flight, so only its button spins. `refused` takes a refusal's words in the toast's place, for a screen that says them where
 * the act was made.
 */
export function berthWarningWords(warnings: readonly BerthWarning[] | undefined): string | null {
    if (!warnings || warnings.length === 0) return null;
    const lines = warnings.map((w) => (w.kind === 'over_capacity'
        ? `${w.berthName} is over capacity.`
        : w.kind === 'over_size'
            ? `${w.berthName} takes smaller hulls.`
            : `The catalogue has no size for this model, so the fit at ${w.berthName} is not checked.`));
    return lines.join(' ');
}

export function useFleetAct(refused?: (words: string) => void) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);

    const act = useCallback(async <T = unknown>(key: string, action: string, payload: Record<string, unknown>, done?: string | ((res: T) => string | null)): Promise<T | null> => {
        setBusy(key);
        try {
            const res = (await rpcAction(action, payload)) as T;
            const said = typeof done === 'function' ? done(res) : done ?? null;
            const warn = berthWarningWords((res as { warnings?: BerthWarning[] } | null)?.warnings);
            if (warn) addToast(said ?? 'Saved', null, '', { variant: 'warning', description: warn });
            else if (said) addToast(said, null, '', { variant: 'success' });
            return res;
        } catch (err) {
            const words = err instanceof Error && err.message ? err.message : undefined;
            if (refused) refused(words ?? 'That did not go through.');
            else addToast('That did not go through', null, '', { variant: 'error', description: words });
            return null;
        } finally {
            setBusy(null);
        }
    }, [rpcAction, addToast, refused]);

    return { act, busy };
}
