import React, { useEffect, useRef, useState } from 'react';
import { ActionButton, MonoLabel, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import type { CaseListRow } from '../../../../lib/peopleOpsReads';
import type { User } from '../../../../types';
import { ReadFailed } from '../ReadFailed';
import { caseKindWord } from '../peopleOpsWords';
import { OUTCOME_WORDS, shortDate, type CaseFileView as CaseFileData } from './caseFileModel';

/**
 * The screening stage's background, "What we know about them". With this org: their standing from the member read the app
 * already makes (`user_detail`: reputation, the conduct record when this viewer was sent it, certifications and
 * commendations) and the cases about them this viewer may read (`member_casework`: the earlier ones and any still open);
 * then Intelligence's standing and record count for an intel:view reader (the screening panel, lent). No new read: each is
 * one the case file's other parts already make. A read that failed says so, with Try again.
 */

export interface ScreeningBackgroundProps {
    file: CaseFileData;
    /** Their account here, or null: an applicant with no account has no standing with this org yet. */
    userId: number | null;
    loadDetail?: (userId: number) => Promise<User | null>;
    loadCasework?: (memberId: number) => Promise<CaseListRow[]>;
    /** The Intelligence panel (standing and record count), for an intel:view reader; null for anyone else. */
    intel?: React.ReactNode;
    /** Opens their member record (lent only where it opens for this viewer and they are not a Client); absent, no link. */
    onOpenRecord?: () => void;
}

type Read<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'failed' };

/** One lent loader, run on its key (never on the loader's identity) and again on Try again. */
function useLoaded<T>(load: (() => Promise<T>) | null, key: string): [Read<T>, () => void] {
    const [state, setState] = useState<Read<T>>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    const loadRef = useRef(load);
    useEffect(() => { loadRef.current = load; });
    const has = load !== null;
    useEffect(() => {
        const run = loadRef.current;
        if (!has || !run) return undefined;
        let live = true;
        setState({ status: 'loading' });
        run().then((value) => { if (live) setState({ status: 'ready', value }); }, () => { if (live) setState({ status: 'failed' }); });
        return () => { live = false; };
    }, [key, nonce, has]);
    return [state, () => setNonce((n) => n + 1)];
}

export default function ScreeningBackground({ file, userId, loadDetail, loadCasework, intel, onOpenRecord }: ScreeningBackgroundProps) {
    const [detail, retryDetail] = useLoaded<User | null>(userId !== null && loadDetail ? () => loadDetail(userId).then((u) => {
        if (!u) throw new Error('user_detail unreadable');
        return u;
    }) : null, `detail:${userId ?? ''}`);
    const [cases, retryCases] = useLoaded<CaseListRow[]>(userId !== null && loadCasework ? () => loadCasework(userId) : null, `cases:${userId ?? ''}`);
    const opened = Date.parse(file.createdAt);
    const others = cases.status === 'ready' ? cases.value.filter((r) => r.id.toLowerCase() !== file.id.toLowerCase()) : [];
    const earlier = others.filter((r) => Date.parse(r.createdAt) < opened && r.outcome !== null);
    const open = others.filter((r) => r.outcome === null || r.outcome === 'on_hold' || r.outcome === 'referred_command');
    return (
        <section aria-labelledby="case-background-title" className="flex min-w-0 flex-col gap-4 rounded-xl bg-well p-4" data-testid="case-background" data-capture="classified">
            <MonoLabel as="h4" id="case-background-title" size="md" tone="accent" weight="semibold">What we know about them</MonoLabel>
            <div className="flex flex-col gap-2">
                <MonoLabel as="p" size="sm" tone="dim" weight="semibold">With this org</MonoLabel>
                {userId === null ? (
                    <p className="text-[12.5px] text-mute" data-testid="case-background-no-account">They have no account here yet, so nothing with this org is under their name.</p>
                ) : !loadDetail ? null : detail.status === 'loading' ? (
                    <SkeletonRows rows={3} bar="h-4 rounded" label="Reading their standing" delay={SKELETON_DELAY_MS} />
                ) : detail.status === 'failed' ? (
                    <ReadFailed what="their standing" onRetry={retryDetail} density="line" />
                ) : detail.value ? <Standing user={detail.value} /> : null}
                {userId !== null && onOpenRecord && (
                    <div>
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onOpenRecord} data-testid="case-background-open-record">
                            Open their record
                            <i className="fa-solid fa-arrow-right ml-1.5 text-[10px]" aria-hidden="true" />
                        </ActionButton>
                    </div>
                )}
            </div>
            {userId !== null && loadCasework && (
                <div className="flex flex-col gap-2" data-testid="case-background-cases">
                    {cases.status === 'loading' ? <SkeletonRows rows={2} bar="h-4 rounded" label="Reading their cases" delay={SKELETON_DELAY_MS} />
                        : cases.status === 'failed' ? <ReadFailed what="their cases" onRetry={retryCases} density="line" />
                            : (
                                <>
                                    <MonoLabel as="p" size="sm" tone="dim" weight="semibold">{`Earlier cases · ${earlier.length.toLocaleString('en-GB')}`}</MonoLabel>
                                    {earlier.length === 0 ? <p className="text-[12.5px] text-mute">None you can read.</p> : (
                                        <ul className="flex flex-col gap-1">
                                            {earlier.map((r) => (
                                                <li key={r.id} className="text-[12.5px] text-ink-2">{`${caseKindWord(r.kind)} · ${OUTCOME_WORDS[r.outcome ?? ''] ?? 'Decided'} · opened ${shortDate(r.createdAt)}`}</li>
                                            ))}
                                        </ul>
                                    )}
                                    <p className="text-[12.5px] text-ink-2" data-testid="case-background-open">
                                        {open.length === 0 ? 'No other open case about them.' : `Open cases about them: ${open.length.toLocaleString('en-GB')}.`}
                                    </p>
                                </>
                            )}
                </div>
            )}
            {intel && (
                <div className="flex flex-col gap-2" data-testid="case-background-intel">
                    <MonoLabel as="p" size="sm" tone="dim" weight="semibold">Intelligence</MonoLabel>
                    {intel}
                </div>
            )}
        </section>
    );
}

const names = (rows: ReadonlyArray<{ id: number; name: string }> | null | undefined) => (rows ?? []).filter((r) => typeof r?.name === 'string');

/** Their standing here: reputation, the conduct record (only when this viewer was sent it), certificates and commendations. */
function Standing({ user }: { user: User }) {
    const hasConduct = Object.prototype.hasOwnProperty.call(user, 'conductRecord');
    const conduct = hasConduct ? (user.conductRecord ?? []) : [];
    const certs = names(user.certifications);
    const awards = names(user.commendations);
    const since = user.tenureStartDate ?? user.createdAt;
    return (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-[12.5px] sm:grid-cols-[auto_minmax(0,1fr)]" data-testid="case-background-standing">
            {since && <><dt className="text-mute">Account</dt><dd className="text-ink">{`Here since ${shortDate(since)}`}</dd></>}
            <dt className="text-mute">Reputation</dt>
            <dd className="font-semibold tabular-nums text-ink" data-testid="case-background-reputation">{typeof user.reputation === 'number' ? user.reputation.toLocaleString('en-GB') : 'Not recorded'}</dd>
            {hasConduct && (
                <>
                    <dt className="text-mute">Conduct record</dt>
                    <dd className="min-w-0 text-ink">{conduct.length === 0 ? 'Nothing on record' : (
                        <ul className="flex flex-col gap-1">{conduct.map((c) => <li key={c.id} className="wrap-break-word">{`${String(c.type)}: ${c.reason}`}</li>)}</ul>
                    )}</dd>
                </>
            )}
            <dt className="text-mute">Certificates</dt>
            <dd className="min-w-0 text-ink">{certs.length === 0 ? 'None' : certs.map((c) => c.name).join(', ')}</dd>
            <dt className="text-mute">Commendations</dt>
            <dd className="min-w-0 text-ink">{awards.length === 0 ? 'None' : awards.map((c) => c.name).join(', ')}</dd>
        </dl>
    );
}
