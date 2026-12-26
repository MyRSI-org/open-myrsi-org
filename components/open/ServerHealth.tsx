import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { ActionButton, MonoLabel, Panel } from '../shared/ui';

interface Line { id: string; state: 'ok' | 'bad' | 'off' | 'unknown'; words: string }
interface Health { checkedAt: string; lines: Line[] }
const NAMES: Readonly<Record<string, string>> = {
    database: 'Database', jobs: 'Scheduled jobs', errors: 'Errors', encryption: 'Saved keys', session: 'Session key', cookies: 'Sign-in cookies', browserKey: 'Old Supabase key', visitors: 'Open database', discord: 'Discord', livekit: 'LiveKit', starcomms: 'Star Comms', version: 'Version',
};
const MARK: Readonly<Record<Line['state'], { icon: string; tone: string; word: string }>> = {
    ok: { icon: 'fa-circle-check', tone: 'text-ok', word: 'Good' }, bad: { icon: 'fa-circle-exclamation', tone: 'text-risk', word: 'Needs a look' },
    off: { icon: 'fa-circle-minus', tone: 'text-mute', word: 'Off' }, unknown: { icon: 'fa-circle-question', tone: 'text-warn', word: 'Not known' },
};

/** This server's own health, for the Admin role. */
export default function ServerHealth() {
    const { hasPermission } = useAuth();
    return hasPermission('admin:config:roles') ? <Board /> : null;
}

function Board() {
    const { rpcAction } = useData();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const [health, setHealth] = useState<Health | null>(null);
    const [state, setState] = useState<'asking' | 'told' | 'unread' | 'refused'>('asking');
    const ask = useCallback(() => (callRef.current('admin:server_health', {}) as Promise<Health>).then(
        (h) => { setHealth(h); setState('told'); },
        (e: unknown) => { setState((e as { status?: number } | null)?.status === 403 ? 'refused' : 'unread'); },
    ), []);
    useEffect(() => { void ask(); }, [ask]);
    if (state === 'refused') return null;
    return (
        <section aria-label="This server" className="flex flex-col gap-3" data-testid="server-health">
            <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">This server</MonoLabel>
            <Panel padding="md"><div className="flex flex-col gap-3">
                {health === null ? <p className="text-[12.5px] text-mute">{state === 'unread' ? 'It could not be checked.' : 'Checking'}</p> : (
                    <ul className="flex flex-col">
                        {health.lines.map((l) => (
                            <li key={l.id} className="flex items-start gap-3 border-b border-line-2 py-2 last:border-b-0" data-testid={`server-health-${l.id}`} data-state={l.state}>
                                <i className={`fa-solid ${MARK[l.state].icon} ${MARK[l.state].tone} mt-[3px] text-[13px]`} role="img" aria-label={MARK[l.state].word} />
                                <span className="flex min-w-0 flex-1 flex-wrap gap-x-4 gap-y-0.5">
                                    <span className="min-w-[110px] text-[13.5px] font-semibold text-ink">{NAMES[l.id] ?? l.id}</span>
                                    <span className="min-w-0 flex-1 basis-[200px] text-[12.5px] leading-[1.5] text-ink-2">{l.words}</span>
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                {health !== null && state === 'unread' && <p role="alert" className="text-[12.5px] text-risk">It could not be checked again.</p>}
                <div><ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={state === 'asking'} onClick={() => { setState('asking'); void ask(); }}>Check again</ActionButton></div>
            </div></Panel>
        </section>
    );
}
