import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import ListEntries from './ListEntries';
import { ActionButton, MonoLabel, Panel, refusalWords } from '../shared/ui';

type ListId = 'ships' | 'commodities' | 'items' | 'places';
interface ListState { id: ListId; count: number | null; last: { at: string; ok: boolean; words: string } | null }
interface Lists { running: ListId | null; uexKey: boolean; lists: ListState[] }

const NAMES: Readonly<Record<ListId, { name: string; from: string }>> = {
    ships: { name: 'Ships', from: 'the Star Citizen Wiki' },
    commodities: { name: 'Commodities', from: 'UEX' },
    items: { name: 'Items', from: 'UEX' },
    places: { name: 'Places', from: 'UEX' },
};
const POLL_MS = 4_000;

/** The lists of the game that Fleet, Quartermaster, Warehouse and every place picker choose from, and the one button that fetches them. */
export default function GameLists() {
    const { hasPermission } = useAuth();
    return hasPermission('admin:config:features') ? <Lists /> : null;
}

const landed = (raw: unknown): Lists | null => (raw !== null && typeof raw === 'object' && Array.isArray((raw as Lists).lists) ? raw as Lists : null);

function Lists() {
    const { rpcAction } = useData();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const [state, setState] = useState<Lists | null>(null);
    const [unread, setUnread] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [asking, setAsking] = useState(false);
    const [readNo, setReadNo] = useState(0);
    const land = useCallback((raw: unknown) => { const s = landed(raw); if (s) setState(s); setUnread(s === null); }, []);

    useEffect(() => {
        let live = true;
        void callRef.current('admin:catalogue_lists', {}).then((raw: unknown) => { if (live) land(raw); }, () => { if (live) setUnread(true); });
        return () => { live = false; };
    }, [readNo, land]);
    const running = state?.running ?? null;
    useEffect(() => {
        if (running === null) return undefined;
        const timer = setTimeout(() => setReadNo((n) => n + 1), POLL_MS);
        return () => clearTimeout(timer);
    }, [running, state, readNo]);

    const start = async () => {
        setAsking(true);
        setRefusal(null);
        try {
            land(await callRef.current('admin:fetch_catalogue_lists', {}));
        } catch (e) {
            setRefusal(refusalWords(e, 'Update failed. Try again.'));
        } finally {
            setAsking(false);
        }
    };
    return (
        <section aria-label="Game data" className="flex flex-col gap-3" data-testid="game-lists">
            <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Game data</MonoLabel>
            <Panel padding="md"><div className="flex flex-col gap-3">
                <p className="text-[12.5px] leading-[1.5] text-mute">Ships, items, commodities and places. Update after each game patch. Runs in the background for a few minutes.</p>
                {state === null ? <p className="text-[12.5px] text-mute">{unread ? "Couldn't load game data. Reload the page." : 'Loading'}</p> : (
                    <ul className="flex flex-col">
                        {state.lists.map((l) => (
                            <li key={l.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 border-b border-line-2 py-2 last:border-b-0" data-testid={`game-list-${l.id}`}>
                                <span className="min-w-[110px] text-[13.5px] font-semibold text-ink">{NAMES[l.id].name}</span>
                                <span className="text-[12.5px] tabular-nums text-ink-2">{l.count === null ? 'Count unavailable' : l.count === 0 ? 'None' : l.count.toLocaleString('en-GB')}</span>
                                <span className="basis-full text-[12.5px] text-mute">{running === l.id ? `Updating from ${NAMES[l.id].from}` : l.last?.words ?? `From ${NAMES[l.id].from}.`}</span>
                            </li>
                        ))}
                    </ul>
                )}
                {state !== null && !state.uexKey && <p className="text-[12.5px] leading-[1.5] text-ink-2" data-testid="needs-uex-key">Items, commodities and places require a free UEX key, added below by an Admin.</p>}
                {refusal !== null && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
                <div>
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={asking || running !== null} onClick={() => { void start(); }}>{running !== null ? 'Updating' : 'Update'}</ActionButton>
                </div>
                <ListEntries />
            </div></Panel>
        </section>
    );
}
