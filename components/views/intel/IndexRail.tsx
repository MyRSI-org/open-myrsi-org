import React from 'react';
import { cx } from '../../shared/ui/surface/cx';
import { INTEL_UPDATE_EVENT } from '../../../lib/intelRealtime';
import type { IntelSourceRow, IntelTaskRow } from '../../../lib/intelReads';
import { TIER_WORD, feedingSources, landSources, landTasks } from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import { useIntelRead } from './useIntelRead';

/**
 * The Index's right rail. Eyes requested: the org's open asks for eyes this reader clears (`intel_tasks`, intel:view),
 * newest first. Sources feeding us: the partners whose reports reach the file and how far each is trusted
 * (`intel_sources`, intel:manage's alone, so the panel is not drawn for anyone else and never read). A read that failed
 * says so with Retry; a list the server cut says it is cut.
 */
const RAIL_EVENTS = { events: [INTEL_UPDATE_EVENT] } as const;
const TASKS_SHOWN = 3;
const TIER_TEXT: Record<'ok' | 'warn' | 'mute' | 'risk', string> = { ok: 'text-ok', warn: 'text-warn', mute: 'text-mute', risk: 'text-risk' };
const TIER_DOT: Record<'ok' | 'warn' | 'mute' | 'risk', string> = { ok: 'bg-ok', warn: 'bg-warn', mute: 'bg-mute', risk: 'bg-risk' };

function RailHead({ icon, title, count, id }: { icon: string; title: string; count?: string | null; id: string }) {
    return (
        <h3 id={id} className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-accent">
            <i className={`fa-solid ${icon} text-[10px] text-warn`} aria-hidden="true" />
            {title}
            {count && <span className="ml-auto text-faint">{count}</span>}
        </h3>
    );
}

function TaskCard({ task, rel, onOpenSubject }: { task: IntelTaskRow; rel: (iso: string) => string; onOpenSubject: (id: string) => void }) {
    const place = task.place ? task.place.name ?? task.place.text : null;
    const meta = [
        place,
        task.windowEndsAt ? `Closes ${rel(task.windowEndsAt)}` : `Asked ${rel(task.postedAt)}`,
        `${task.takers.toLocaleString('en-GB')} ${task.takers === 1 ? 'taker' : 'takers'}`,
    ].filter((m): m is string => !!m);
    const body = (
        <>
            <span className="block text-[12.5px] font-semibold leading-snug text-ink">{task.question}</span>
            <span className="mt-1.5 block font-mono text-[9.5px] uppercase tracking-[0.08em] text-mute">{meta.join(' · ')}</span>
        </>
    );
    const box = cx('block w-full rounded-[10px] border px-3 py-2.5 text-left', task.priority === 'priority' ? 'border-warn/40 bg-warn/[0.05]' : 'border-line bg-panel');
    const subject = task.subject;
    return subject
        ? <button type="button" className={cx(box, 'transition-colors hover:border-line-strong')} onClick={() => onOpenSubject(subject.id)} data-rail-task={task.id}>{body}</button>
        : <div className={box} data-rail-task={task.id}>{body}</div>;
}

function EyesRequested({ rel, onOpenSubject }: { rel: (iso: string) => string; onOpenSubject: (id: string) => void }) {
    const read = useIntelRead<{ rows: IntelTaskRow[]; more: boolean }>('intel_tasks', landTasks, RAIL_EVENTS);
    const rows = read.data?.rows ?? null;
    const count = rows ? `${rows.length.toLocaleString('en-GB')}${read.data?.more ? '+' : ''}` : null;
    return (
        <section aria-labelledby="rail-eyes" className="flex flex-col gap-2" data-testid="rail-eyes">
            <RailHead icon="fa-binoculars" title="Eyes requested" count={count} id="rail-eyes" />
            {read.status === 'loading' && !rows && <IntelSkeleton rows={2} label="Loading the asks for eyes" />}
            {read.status === 'error' && !rows && <IntelUnavailable what="the asks for eyes" onRetry={read.retry} className="text-[12px]" />}
            {rows && rows.length === 0 && <p className="text-[12px] text-mute">No open asks for eyes.</p>}
            {rows && rows.slice(0, TASKS_SHOWN).map((t) => <TaskCard key={t.id} task={t} rel={rel} onOpenSubject={onOpenSubject} />)}
            {rows && rows.length > TASKS_SHOWN && <p className="text-[11.5px] text-faint">{`${(rows.length - TASKS_SHOWN).toLocaleString('en-GB')}${read.data?.more ? '+' : ''} more open`}</p>}
        </section>
    );
}

function sourceName(s: IntelSourceRow): string {
    return s.partnerName ?? s.feed?.label ?? 'A partner no longer here';
}

function SourcesFeeding() {
    const read = useIntelRead<IntelSourceRow[]>('intel_sources', landSources, RAIL_EVENTS);
    const rows = read.data ? feedingSources(read.data) : null;
    return (
        <section aria-labelledby="rail-sources" className="flex flex-col gap-2" data-testid="rail-sources">
            <RailHead icon="fa-satellite-dish" title="Sources feeding us" id="rail-sources" />
            {read.status === 'loading' && !rows && <IntelSkeleton rows={3} label="Loading the sources" />}
            {read.status === 'error' && !rows && <IntelUnavailable what="the sources" onRetry={read.retry} className="text-[12px]" />}
            {rows && rows.length === 0 && <p className="text-[12px] text-mute">No partner feeds the file.</p>}
            {rows && rows.length > 0 && (
                <ul className="flex flex-col">
                    {rows.map((s) => {
                        const tier = TIER_WORD[s.tier];
                        return (
                            <li key={s.id} className="flex items-center gap-2 border-b border-line-2 py-1.5 text-[12.5px] last:border-b-0" data-rail-source={s.tier}>
                                <span aria-hidden="true" className={cx('size-1.5 shrink-0 rounded-full', TIER_DOT[tier.tone])} />
                                <span className="min-w-0 flex-1 truncate text-ink-2">{sourceName(s)}</span>
                                <span className={cx('font-mono text-[9px] font-semibold uppercase tracking-[0.1em]', TIER_TEXT[tier.tone])}>{tier.word}</span>
                            </li>
                        );
                    })}
                </ul>
            )}
            {rows && rows.some((s) => s.tier === 'review') && (
                <p className="text-[11px] leading-snug text-faint">A source on review shows on files but moves no threat assessment.</p>
            )}
        </section>
    );
}

export default function IndexRail({ rel, onOpenSubject, sources }: { rel: (iso: string) => string; onOpenSubject: (id: string) => void; sources: boolean }) {
    return (
        <aside aria-label="Beside the Index" className="flex min-w-0 flex-col gap-6 xl:border-l xl:border-line-2 xl:pl-5" data-testid="intel-index-rail">
            <EyesRequested rel={rel} onOpenSubject={onOpenSubject} />
            {sources && <SourcesFeeding />}
        </aside>
    );
}
