import React, { useState } from 'react';
import { useSession } from '../../contexts/SessionContext';
import { useDataCore } from '../../contexts/DataCoreContext';
import { useNow } from '../../hooks/useNow';
import type { BanNotice } from '../../types';
import { ActionButton, MonoLabel } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import DeleteAccountModal from '../modals/DeleteAccountModal';
import {
    WALL_CHECK_FAILED, WALL_STILL_IN_FORCE, banWallOf, wallHasSession, type WallRoute, type WallTone,
} from './banWallModel';

// =============================================================================
// BanWall — the wall a banned member meets.
// =============================================================================
// In the door's card slot (the org's band and colour still around it). The risk tape across the top is the ban panel's
// hazard tape (`.sf-tape`), folded still by both reduce rules; then what happened (the kind, the head, how far it
// reaches), the facts (reason, who decided, when, how long, and the appeal), the clock and appeal lines, and the routes
// off it: appeal once, delete the account, sign out. No fourth route. Every word is banWall.ts's, from the facts
// `ban:my_notice` hands this member about their own ban; the two acts reachable here are ban-exempt and self-scoped
// server-side.

const MAX_STATEMENT = 4000;

const TONE_TEXT: Readonly<Record<WallTone, string>> = { risk: 'text-risk', warn: 'text-warn', info: 'text-info', ok: 'text-ok', ink: 'text-ink-2' };

export interface BanWallProps {
    notice: BanNotice;
    /** The org's public name, from the door. */
    orgName: string;
    /** The reader's zone for the dates (the browser's when absent). */
    timeZone?: string;
}

export default function BanWall({ notice: given, orgName, timeZone }: BanWallProps) {
    const { logout } = useSession();
    const { rpcAction } = useDataCore();
    // Words to the minute; a once-a-second tick so "Less than a minute" turns into the end line on time.
    const now = useNow(1000);
    const [notice, setNotice] = useState<BanNotice>(given);
    const wall = banWallOf(notice, orgName, now.getTime(), { timeZone });
    const session = wallHasSession(notice);

    const [statement, setStatement] = useState('');
    const [writing, setWriting] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [checking, setChecking] = useState(false);
    const [checked, setChecked] = useState<string | null>(null);

    const submitAppeal = async () => {
        const text = statement.trim();
        if (!text || submitting) return;
        setSubmitting(true);
        setError(null);
        try {
            await rpcAction('ban:submit_appeal', { statement: text });
            setNotice((n) => ({ ...n, appealStatus: 'pending', canAppeal: false, appealedAt: new Date().toISOString() }));
            setWriting(false);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Your appeal was not sent. Try again.');
        } finally {
            setSubmitting(false);
        }
    };

    // The server answers whether the ban still holds. None: the wall goes and the app boots as normal.
    const checkAgain = async () => {
        if (checking) return;
        setChecking(true);
        setChecked(null);
        try {
            const fresh = await rpcAction('ban:my_notice', {}) as BanNotice | null;
            if (!fresh) {
                window.location.reload();
                return;
            }
            setNotice(fresh);
            setChecked(WALL_STILL_IN_FORCE);
        } catch {
            setChecked(WALL_CHECK_FAILED);
        } finally {
            setChecking(false);
        }
    };
    const offersCheck = session && (wall.endPassed || notice.appealStatus === 'accepted');

    const onRoute = (r: WallRoute) => {
        if (r.key === 'appeal') { setWriting(true); setError(null); }
        else if (r.key === 'delete') setDeleting(true);
        else if (r.key === 'signout') logout();
    };

    return (
        <section
            aria-labelledby="ban-wall-head"
            className="border border-risk/30 rounded-[13px] overflow-hidden bg-panel"
            data-testid="door-refusal-card"
            data-refusal="banned"
        >
            <div aria-hidden="true" data-wall-tape="" className="sf-tape sf-tape-risk h-2.5 opacity-80" />
            <div className="px-[22px] sm:px-[30px] pt-6 pb-6 flex flex-col gap-5" data-testid="door-banned-body">
                <div className="flex flex-col gap-3">
                    <MonoLabel as="div" size="sm" tone="risk" weight="bold" className="tracking-[0.22em]" data-testid="ban-wall-kind">{wall.kind}</MonoLabel>
                    <h2 id="ban-wall-head" className="font-sans font-bold text-[22px] sm:text-[25px] leading-[1.25] tracking-[-0.015em] text-ink text-pretty" data-testid="ban-wall-head">{wall.head}</h2>
                    <p className="font-sans text-[13px] leading-[1.6] text-mute max-w-[520px] text-pretty" data-testid="ban-wall-reach">{wall.reach}</p>
                </div>

                <div className="rounded-[11px] border border-line bg-well overflow-hidden">
                    <dl data-testid="ban-wall-facts">
                        {wall.facts.map((f) => (
                            <div key={f.key} className="flex gap-3.5 px-4 py-3.5 border-b border-line-2 last:border-b-0 max-sm:flex-col max-sm:gap-1" data-fact={f.key}>
                                <dt className="w-[92px] flex-none pt-0.5"><MonoLabel size="xs" tone="faint">{f.label}</MonoLabel></dt>
                                <dd className={cx('flex-1 min-w-0 leading-[1.6] whitespace-pre-wrap break-words text-pretty', f.key === 'date' ? 'font-mono text-[12px] tabular-nums' : 'font-sans text-[13px]', f.key === 'reason' ? 'text-ink' : TONE_TEXT[f.tone], (f.key === 'duration' || f.key === 'appeal') && 'font-medium')}>
                                    {f.value}
                                </dd>
                            </div>
                        ))}
                    </dl>
                    {(wall.clock.length > 0 || checked || offersCheck) && (
                        <div className="border-t border-line-2 bg-ground/40 px-4 py-3 flex flex-col gap-2" data-testid="ban-wall-clock">
                            {wall.clock.map((line) => <p key={line} className="font-sans text-[12.5px] leading-[1.6] text-dim text-pretty">{line}</p>)}
                            {offersCheck && (
                                <div className="flex flex-wrap items-center gap-3">
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={checking} onClick={() => { void checkAgain(); }} data-testid="ban-wall-check">Check again</ActionButton>
                                    {checked && <span role="status" className="font-sans text-[12.5px] text-mute">{checked}</span>}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <div className="flex flex-col gap-2.5" data-testid="ban-wall-routes">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="bold">What you can do from here</MonoLabel>
                    {wall.routes.map((r) => {
                        const inner = (
                            <>
                                <i className={cx('fa-solid text-[12px] w-[15px] flex-none mt-[3px]', r.icon, TONE_TEXT[r.tone])} aria-hidden="true" />
                                <span className="min-w-0 flex flex-col gap-1">
                                    <span className={cx('font-sans font-semibold text-[13px] leading-[1.3] text-pretty', r.tone === 'ink' ? 'text-ink' : TONE_TEXT[r.tone])}>{r.label}</span>
                                    <span className="font-sans text-[12px] leading-[1.5] text-dim text-pretty">{r.sub}</span>
                                </span>
                            </>
                        );
                        const shell = cx(
                            'flex gap-3 items-start w-full text-left rounded-[9px] border px-[15px] py-[13px]',
                            r.tone === 'info' ? 'border-info/40 bg-info/8' : r.tone === 'ok' ? 'border-ok/40 bg-ok/8' : 'border-line bg-ground/30',
                        );
                        return r.acts ? (
                            <button
                                key={r.key}
                                type="button"
                                onClick={() => onRoute(r)}
                                aria-expanded={r.key === 'appeal' ? writing : undefined}
                                className={cx(shell, 'hover:bg-ghost hover:border-line-strong transition-colors outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line')}
                                data-route={r.key}
                            >
                                {inner}
                            </button>
                        ) : (
                            <div key={r.key} className={shell} data-route={r.key}>{inner}</div>
                        );
                    })}
                    {wall.declineReason && (
                        <p className="rounded-[9px] border border-line bg-ground/30 px-[15px] py-3 font-sans text-[13px] leading-[1.6] text-ink-2 whitespace-pre-wrap break-words" data-testid="door-appeal-decline-reason">{wall.declineReason}</p>
                    )}
                </div>

                {writing && notice.canAppeal && (
                    <div className="rounded-[10px] border border-line bg-well px-4 py-3.5" data-testid="ban-wall-appeal">
                        <label htmlFor="ban-appeal" className="block mb-2"><MonoLabel size="xs" tone="faint" weight="bold">Your appeal · you may submit one</MonoLabel></label>
                        <textarea
                            id="ban-appeal"
                            value={statement}
                            onChange={(e) => setStatement(e.target.value.slice(0, MAX_STATEMENT))}
                            rows={5}
                            disabled={submitting}
                            placeholder="Why should this ban be reconsidered?"
                            className="w-full rounded-lg bg-ground border border-line p-3 font-sans text-[13px] text-ink-2 placeholder:text-mute focus:outline-hidden focus:border-line-strong resize-none"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 mt-2">
                            <MonoLabel size="xs" tone="faint" className="normal-case tabular-nums">{`${statement.length}/${MAX_STATEMENT}`}</MonoLabel>
                            <div className="flex gap-2">
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={submitting} onClick={() => { setWriting(false); setError(null); }}>Cancel</ActionButton>
                                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={submitting} disabled={!statement.trim()} onClick={() => { void submitAppeal(); }}>Submit appeal</ActionButton>
                            </div>
                        </div>
                        {error && <p role="alert" className="font-sans text-risk-soft text-xs mt-2">{error}</p>}
                    </div>
                )}
            </div>
            {/* Mounted only while open: the dialog reads the session's data layer, which the wall otherwise never touches. */}
            {session && deleting && <DeleteAccountModal isOpen onClose={() => setDeleting(false)} bannedFrom={orgName.trim() || null} />}
        </section>
    );
}
