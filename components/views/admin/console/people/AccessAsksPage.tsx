import React, { useCallback, useId, useRef, useState } from 'react';
import { ActionButton } from '../../../../shared/ui';
import { TextArea } from '../../../../shared/ui/surface/Field';
import MemberChip from '../../../../shared/ui/surface/MemberChip';
import Pager from '../../../../shared/ui/surface/Pager';
import { useCursorPages } from '../../../../shared/ui/surface/useCursorPages';
import ConsolePage from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import type { ConsolePageRenderProps } from '../registry/types';
import { useNavActions } from '../../../../../contexts/useNavActions';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { ACCESS_ASK_WORDS, ASK_TEXT_MAX, askTargetOf, type AccessAskRow } from '../../../../../lib/accessAsks';
import { requestInboxRefresh } from '../../../../../lib/inboxRefresh';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { formatRelativeTime } from '../../../../../lib/time';
import { askRefusal, declineAsk, isAskRefusal, readAskQueue } from '../../../home/accessAskClient';

/**
 * Admin Console › People › Access asks (`people-asks`, the owed row's link), on admin:config:roles, the permission that gives.
 * The open asks, oldest first, 50 a page from the server (`access_asks`, keyset): each row the member (MemberChip), the widget
 * or page they asked for, their reason and when. The ways to give it are links, each drawn only for a viewer it opens for: the
 * member's record on Manage (where a role is changed) and Permission sets. Decline opens in the row and needs words; the
 * member reads them on their Home. "Nobody is waiting." only on a read that succeeded.
 */

/** The record's Manage tab changes a member's role: drawn for a viewer who opens Members and may move a role. */
const MOVE_ROLE = 'admin:user:update_role';

function AskRow({ row, mayRecord, maySets, onDecided }: { row: AccessAskRow; mayRecord: boolean; maySets: boolean; onDecided: () => void }) {
    const { openConsole } = useNavActions();
    const { addToast } = useNotification();
    const [declining, setDeclining] = useState(false);
    const [words, setWords] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const wordsId = useId();
    const what = askTargetOf(row.key)?.word ?? row.key;

    const decline = async () => {
        if (busy) return;
        const text = words.trim();
        if (text === '') { setError(ACCESS_ASK_WORDS.wordsMissing); return; }
        setBusy(true);
        setError(null);
        try {
            const out = await declineAsk(row.id, text);
            requestInboxRefresh();
            if (out.outcome === 'granted') addToast(out.message ?? ACCESS_ASK_WORDS.nowHeld, null, '', { variant: 'info' });
            onDecided();
        } catch (e) {
            setError(askRefusal(e, 'Could not decline it. Try again.'));
            // A refusal can mean the ask closed under the viewer: read the list again so the row follows the server.
            if (isAskRefusal(e)) onDecided();
        } finally {
            setBusy(false);
        }
    };

    return (
        <li className="flex flex-col gap-2.5 px-4 py-3" data-access-ask={row.id}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <MemberChip userId={row.memberId} person={row.member} density="row" className="min-w-0 md:w-[240px] md:flex-none" />
                <span className="min-w-0 flex-1 text-[12.5px] font-semibold leading-[1.35] text-ink">{what}</span>
                <span className="font-mono text-[10.5px] uppercase leading-[1.3] tracking-[0.04em] text-mute">{`Asked ${formatRelativeTime(row.at)}`}</span>
            </div>
            <p className="m-0 text-[12.5px] leading-[1.45] text-ink-2 md:pl-[252px]" data-access-ask-reason="">{`“${row.reason}”`}</p>
            {declining ? (
                <div className="flex w-full max-w-[560px] flex-col gap-2 md:ml-[252px]" data-access-ask-decline="">
                    <label htmlFor={wordsId} className="text-[12px] font-medium leading-[1.35] text-ink-2">Why it was declined</label>
                    <TextArea id={wordsId} rows={2} required maxLength={ASK_TEXT_MAX} value={words} onChange={(e) => setWords(e.target.value)} />
                    <span className="flex flex-wrap gap-2">
                        <ActionButton variant="danger" size="sm" className="min-h-11" loading={busy} onClick={() => { void decline(); }}>Decline</ActionButton>
                        <ActionButton variant="ghost" size="sm" className="min-h-11" onClick={() => { setDeclining(false); setError(null); }}>Cancel</ActionButton>
                    </span>
                </div>
            ) : (
                <div className="flex flex-wrap items-center gap-2 md:pl-[252px]">
                    {mayRecord && (
                        <ActionButton variant="ghost" size="sm" className="min-h-11" onClick={() => openConsole('people.members', String(row.memberId), 'manage')}>
                            Change their role
                        </ActionButton>
                    )}
                    {maySets && (
                        <ActionButton variant="ghost" size="sm" className="min-h-11" onClick={() => openConsole('people.sets', null)}>
                            Permission sets
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" size="sm" className="min-h-11" onClick={() => { setDeclining(true); setError(null); }}>Decline</ActionButton>
                </div>
            )}
            {error && <p role="alert" className="m-0 text-[12px] leading-[1.35] text-risk md:pl-[252px]">{error}</p>}
        </li>
    );
}

export default function AccessAsksPage({ page }: ConsolePageRenderProps) {
    const gate = useViewGateContext();
    const mayRecord = canOpenConsolePage('people.members', gate) && gate.hasPermission(MOVE_ROLE);
    const maySets = canOpenConsolePage('people.sets', gate);
    const load = useCallback((cursor: string | null) => readAskQueue(cursor), []);
    const paged = useCursorPages(load);
    const headRef = useRef<HTMLHeadingElement>(null);
    const { page: at, refresh, reload } = paged;
    const decided = useCallback(() => { if (at === 1) refresh(); else reload(); }, [at, refresh, reload]);

    let body: React.ReactNode;
    if (paged.status === 'error' && paged.rows.length === 0) body = <ConsoleUnavailable onRetry={paged.retry} />;
    else if (paged.status === 'loading' && paged.rows.length === 0) body = <ConsoleSkeleton rows={3} />;
    else if (paged.rows.length === 0) body = <p className="m-0 py-3 text-[12.5px] text-mute" data-access-asks-empty="">{at > 1 ? 'Nobody else is waiting.' : 'Nobody is waiting.'}</p>;
    else {
        body = (
            <ul className="m-0 flex list-none flex-col divide-y divide-line-2 overflow-hidden rounded-[10px] border border-line bg-panel p-0" aria-label="Access asks" data-access-asks="">
                {paged.rows.map((row) => <AskRow key={row.id} row={row} mayRecord={mayRecord} maySets={maySets} onDecided={decided} />)}
            </ul>
        );
    }

    return (
        <ConsolePage page={page} explainer="Members asking for something they cannot open, and why.">
            <h2 ref={headRef} tabIndex={-1} className="sr-only">Waiting, oldest first</h2>
            {body}
            {paged.status === 'error' && paged.rows.length > 0 && (
                <p role="alert" className="m-0 mt-2 flex items-center gap-3 text-[12px] text-risk">
                    {"Couldn't read the next page."}
                    <ActionButton variant="ghost" size="sm" className="min-h-11" onClick={paged.retry}>Try again</ActionButton>
                </p>
            )}
            {(paged.hasOlder || paged.hasNewer) && (
                <Pager page={paged.page} pages={null} hasNext={paged.hasOlder} noun="asks" nounOne="ask" words="pages" onPage={(p) => (p > paged.page ? paged.older() : paged.newer())} busy={paged.status === 'loading'} focusRef={headRef} label="Access asks" className="mt-3" />
            )}
        </ConsolePage>
    );
}
