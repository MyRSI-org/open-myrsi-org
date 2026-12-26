import { useCallback, useEffect, useState } from 'react';
import apiService from '../../../services/apiService';
import { landHouseRules, type HouseRule } from '../../../lib/help/houseRules';

/** One screen's house rules (`help_house_rules`). Throws on a failed read or an answer of another shape. */
export async function readHouseRules(screen: string): Promise<HouseRule[]> {
    const raw: unknown = await apiService.getStateSubset(`help_house_rules&screen=${encodeURIComponent(screen)}`);
    const landed = landHouseRules(raw);
    if (!landed) throw new Error('help_house_rules: unexpected answer');
    return landed.rules;
}

export type HouseRulesRead = { status: 'off' } | { status: 'loading' } | { status: 'failed' } | { status: 'ok'; rules: HouseRule[] };

/**
 * The read, sent while the panel shows a screen and only when `enabled` (a member holding wiki:view with the Wiki on, never a
 * Client): otherwise nothing is asked and nothing is drawn. Read again on Try again and when the screen changes; an answer is
 * kept with the read it answered, so a new screen or a retry reads as loading until its own answer lands.
 */
export function useHouseRules(screen: string, enabled: boolean): { read: HouseRulesRead; retry: () => void } {
    const [tick, setTick] = useState(0);
    const retry = useCallback(() => setTick((t) => t + 1), []);
    const key = `${screen}#${tick}`;
    const [landed, setLanded] = useState<{ key: string; read: HouseRulesRead } | null>(null);
    useEffect(() => {
        if (!enabled) return undefined;
        let gone = false;
        readHouseRules(screen).then(
            (rules) => { if (!gone) setLanded({ key, read: { status: 'ok', rules } }); },
            () => { if (!gone) setLanded({ key, read: { status: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [screen, enabled, key]);
    if (!enabled) return { read: { status: 'off' }, retry };
    return { read: landed !== null && landed.key === key ? landed.read : { status: 'loading' }, retry };
}
