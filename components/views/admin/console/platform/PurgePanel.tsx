import React, { useEffect, useId, useState } from 'react';
import type { PurgePreview, PurgeResult } from '../../../../../types';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { PURGE_TARGETS, type PurgeTargetId, type PurgeWindowDays } from '../../../../../lib/console/purgeTargets';
import { ActionButton, MonoLabel, Select, TypedPhraseField, useTypedPhrase } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { SkeletonBar } from '../shell/ConsoleSkeleton';
import { grouped } from '../shell/consoleNav';
import {
    DEFAULT_TARGET, DEFAULT_WINDOW, WINDOWS, WINDOW_WORDS, charactersLeft, cutoffWords, landPurgePreview, purgeArmed,
} from './purgeModel';

/**
 * The purge. Choose what and how old; the SERVER counts it (`admin:data_purge_preview`) and names what goes with
 * it and what survives; the phrase carries that count ("PURGE 1847 OPS"), so a screen that counted fewer can
 * never confirm more. The button arms only on the exact phrase; the server counts again and refuses a phrase for
 * a different count (409 STALE_PREVIEW), whose new count and phrase this panel then shows. MyRSI records the act
 * with the purger's name.
 */
type Preview = { status: 'loading' } | { status: 'ok'; data: PurgePreview } | { status: 'error' };

const RADIO = 'inline-flex items-center rounded-[7px] border px-2.5 min-h-8 max-md:min-h-11 text-[12px] font-medium transition-[background-color,border-color,color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const RADIO_ON = 'border-risk bg-risk text-ground';
const RADIO_OFF = 'border-line bg-panel text-ink-2 hover:border-line-strong hover:text-ink';

export default function PurgePanel() {
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [target, setTarget] = useState<PurgeTargetId>(DEFAULT_TARGET);
    const [days, setDays] = useState<PurgeWindowDays>(DEFAULT_WINDOW);
    const [preview, setPreview] = useState<Preview>({ status: 'loading' });
    const [run, setRun] = useState(0);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const phraseId = useId();
    // The kit's typed-phrase part on the preview's phrase; armed on the server's own check (purgeArmed).
    const typed = useTypedPhrase(preview.status === 'ok' ? preview.data.phrase : '', { match: 'trim' });
    const resetTyped = typed.reset;
    const timeZone = currentUser?.timezone || undefined;

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            setPreview({ status: 'loading' });
            resetTyped();
            try {
                const p = landPurgePreview(await rpcAction('admin:data_purge_preview', { target, olderThanDays: days }));
                if (!cancelled) setPreview(p === null ? { status: 'error' } : { status: 'ok', data: p });
            } catch {
                if (!cancelled) setPreview({ status: 'error' });
            }
        })();
        return () => { cancelled = true; };
    }, [rpcAction, target, days, run, resetTyped]);

    const p = preview.status === 'ok' ? preview.data : null;
    const armed = purgeArmed(p, typed.value) && !busy;
    const left = p ? charactersLeft(typed.value, p.phrase) : null;
    const t = PURGE_TARGETS.find((x) => x.id === target) ?? PURGE_TARGETS[0];

    const purge = async () => {
        if (!p || !armed) return;
        await typed.act(() => send(p));
    };
    const send = async (p: PurgePreview) => {
        setBusy(true);
        setNotice(null);
        try {
            const res = await rpcAction('admin:data_purge', { target, olderThanDays: days, phrase: typed.value.trim() }) as PurgeResult;
            addToast('Old records deleted', null, '', {
                variant: 'success',
                description: `${grouped(res.deleted)} of ${grouped(res.confirmed)} deleted.`,
            });
            setRun((n) => n + 1);
        } catch (err) {
            const e = err as Error & { code?: string; body?: Record<string, unknown> };
            if (e.code === 'STALE_PREVIEW' && typeof e.body?.count === 'number') {
                setNotice(`The count changed to ${grouped(e.body.count)} since you looked. Type the new phrase.`);
                setRun((n) => n + 1);
            } else {
                addToast('Nothing was deleted', null, '', { variant: 'error', description: e.message });
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        // 1n: a dark inset box inside the rose zone (the zone carries the tint, not the panel).
        <div className="rounded-[13px] border border-risk/30 bg-ground px-4 sm:px-5 py-5 flex flex-col gap-5" data-testid="purge-panel">
            <div>
                <MonoLabel as="div" id={`${phraseId}-what`} size="xs" tone="faint">What to purge</MonoLabel>
                <div role="radiogroup" aria-labelledby={`${phraseId}-what`} className="mt-2.5 flex flex-wrap gap-2">
                    {PURGE_TARGETS.map((x) => (
                        <button
                            key={x.id}
                            type="button"
                            role="radio"
                            aria-checked={target === x.id}
                            onClick={() => { setTarget(x.id); setNotice(null); }}
                            className={cx(RADIO, target === x.id ? RADIO_ON : RADIO_OFF)}
                        >
                            {x.label}
                        </button>
                    ))}
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                    <label htmlFor={`${phraseId}-days`} className="text-[13px] text-ink-2">Older than</label>
                    {/* 1n: a narrow select inline with its label and the cut-off (the kit input is full width, so its box sets the width). */}
                    <div className="w-[150px]">
                        <Select id={`${phraseId}-days`} value={days} onChange={(e) => { setDays(Number(e.target.value) as PurgeWindowDays); setNotice(null); }} className="font-mono py-2">
                            {WINDOWS.map((w) => <option key={w} value={w}>{WINDOW_WORDS[w]}</option>)}
                        </Select>
                    </div>
                    {p && <span className="font-mono text-[12px] text-faint">{`before ${cutoffWords(p.cutoff, timeZone)}`}</span>}
                </div>
                <p className="mt-2 text-[12px] text-mute">{`${t.rule}, dated ${t.datedBy}.`}</p>
            </div>

            <div className="border-t border-risk/20 pt-5" aria-live="polite">
                <MonoLabel as="div" size="xs" tone="risk" weight="bold">This will delete</MonoLabel>
                {preview.status === 'error' ? (
                    <ConsoleUnavailable onRetry={() => setRun((n) => n + 1)} />
                ) : p === null ? (
                    <div className="mt-3 flex flex-col gap-2.5"><SkeletonBar className="h-8 w-40" /><SkeletonBar className="h-4 w-2/3" /></div>
                ) : (
                    <div className="mt-2" data-testid="purge-preview">
                        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <span className="text-[30px] leading-none font-semibold text-ink" data-testid="purge-count">{grouped(p.count)}</span>
                            <span className="text-[13.5px] text-ink-2">{t.rowWords}</span>
                        </p>
                        {p.count === 0 ? (
                            <p className="mt-3 text-[13px] text-mute">Nothing that old. Choose a shorter window, or another kind of record.</p>
                        ) : (
                            <ul className="mt-3 flex flex-col gap-1.5 text-[12.5px] leading-[1.5]">
                                {p.cascade.map((c) => (
                                    <li key={c.words} className="flex gap-2.5 text-ink-2">
                                        <span aria-hidden="true" className="text-risk">−</span>
                                        <span>{c.count === null ? c.words : `${grouped(c.count)} ${c.words}`}</span>
                                    </li>
                                ))}
                                {/* Operations only. A count the server could not take (null) is said without a number — the
                                       credits still go — never dropped as if there were none. */}
                                {p.members !== undefined && p.members !== 0 && (
                                    <li className="flex gap-2.5 text-ink-2">
                                        <span aria-hidden="true" className="text-risk">−</span>
                                        <span>
                                            {p.members === null
                                                ? 'Op credits on member records. How many could not be counted. Service histories get shorter.'
                                                : `Op credits on ${grouped(p.members)} member records. Service histories get shorter.`}
                                        </span>
                                    </li>
                                )}
                                {p.alsoGoes.length > 0 && (
                                    <li className="flex gap-2.5 text-mute">
                                        <span aria-hidden="true" className="text-risk">−</span>
                                        <span>{`Also: ${p.alsoGoes.join(', ')}.`}</span>
                                    </li>
                                )}
                                {p.survives.map((s) => (
                                    <li key={s} className="flex gap-2.5 text-ink-2">
                                        <i aria-hidden="true" className="fa-solid fa-check mt-[5px] text-[10px] text-ok" />
                                        <span>{s}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {p.overLimit && (
                            <p role="alert" className="mt-3 text-[12.5px] text-warn">More than 20,000 would go in one purge. Choose an older cut-off.</p>
                        )}
                    </div>
                )}
            </div>

            {p !== null && p.count > 0 && !p.overLimit && (
                <div className="border-t border-risk/20 pt-5 flex flex-col gap-3">
                    <TypedPhraseField
                        id={phraseId}
                        state={typed}
                        trail={left === null ? 'Not the phrase' : left === 0 ? 'Matches' : `${left} ${left === 1 ? 'character' : 'characters'} left`}
                    />
                    {notice !== null && <p role="alert" className="text-[12.5px] text-warn">{notice}</p>}
                    <div className="flex flex-wrap items-center gap-2">
                        <ActionButton
                            variant="danger"
                            className="flex-1 justify-center min-h-11"
                            disabled={!armed}
                            loading={busy}
                            onClick={() => { void purge(); }}
                        >
                            {`Purge ${grouped(p.count)} records`}
                        </ActionButton>
                        <ActionButton variant="ghost" className="min-h-11" onClick={() => { typed.reset(); setNotice(null); }}>Cancel</ActionButton>
                    </div>
                    <p className="text-[12px] text-mute">MyRSI records this with your name.</p>
                </div>
            )}
        </div>
    );
}
