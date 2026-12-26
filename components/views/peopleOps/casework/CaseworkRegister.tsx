import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    ActionButton, AgeStain, FilterBar, MemberChip, MonoLabel, Pager, RowTable, Segmented, SkeletonRows, StatusChip, useCursorPages, usePageSize,
    type Column, type MonoLabelTone,
} from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import SealBand from '../../../shared/ui/surface/SealBand';
import { cx } from '../../../shared/ui/surface/cx';
import type { CaseKind } from '../../../../lib/peopleOps';
import type { CaseListRow, CaseRegisterEntry, CaseworkState } from '../../../../lib/peopleOpsReads';
import { HIDDEN_WHILE_RECUSED } from '../../../../lib/recusalWords';
import type { CaseworkFilter, CaseworkPage } from '../peopleOpsClient';
import { ReadFailed } from '../ReadFailed';
import { caseworkFacts, isReadableCase, type CaseworkFact } from './caseworkModel';
import { ageWords, caseKindWord, caseStageWords, daysSince, overdueWords, tierWord } from '../peopleOpsWords';
import { recusalReasonWords, recusalStageWords } from '../withheldRecusal';
import { OverrideRecusalDialog } from '../caseFile/OverrideRecusal';
import { OVERRIDE_RECUSAL_LABEL } from '../caseFile/caseFileModel';

/**
 * The Casework register (HR Redesign 1g): `people_casework` as a RowTable (kind, subject, stage, access, owner, age),
 * overdue first then oldest (the server's order), the tier a StatusChip with its word, the seal band along a sealed row,
 * the age an AgeStain. The kind quick row (Vetting, Conduct, Transfer, Ban appeal) and Open / Decided sit on the kit
 * FilterBar; a Pager walks the server's cursor. Unfaceted, a withheld row keeps its place and its count with no payload,
 * laid out as its neighbours are (RowTable `withheldVariant: 'columns'`): "A case exists" where the subject would be, its
 * tier and its age. For the ONE viewer the override would lift, the row carries `recusal`: its kind, its stage, "Hidden
 * while you're recused" where the MemberChip would be, why on the line under it, and Override where the owner would be.
 * With a kind chosen the server leaves withheld rows out, uncounted, and so does this list (it draws exactly the rows it
 * was sent). A row opens its case only where the app can open it.
 */
export interface CaseworkRegisterProps {
    load: (f: CaseworkFilter, limit: number, after: string | null) => Promise<CaseworkPage>;
    now: number;
    /** Whether this readable row's case file opens here. */
    canOpen: (row: CaseListRow) => boolean;
    onOpen: (row: CaseListRow) => void;
    /**
     * A withheld row opens its file by its handle (the withheld view answers nothing else). Passed only for a viewer that
     * file offers an act (break glass, the override); absent, a withheld row opens nothing.
     */
    onOpenWithheld?: (handle: string) => void;
    /** A change bumps this: page 1 is read again in place (a later page holds still). */
    refreshSignal?: number;
    /** The header's facts, from the unfaceted open register's first page. */
    onFacts?: (facts: CaseworkFact[]) => void;
    /**
     * A covered row's Override (`hr:override_recusal` by its handle, a reason required). Absent, no row offers it (the
     * withheld file still does).
     */
    act?: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    /** After an override: the case id the server answered (null when it named none) and the handle it was sent by. */
    onOverridden?: (caseId: string | null, handle: string) => void;
}

const KINDS: ReadonlyArray<{ key: CaseKind; label: string }> = [
    { key: 'vetting', label: 'Vetting' }, { key: 'conduct', label: 'Conduct' }, { key: 'transfer', label: 'Transfer' }, { key: 'ban_appeal', label: 'Ban appeal' },
];
const KIND_TONE: Readonly<Record<string, MonoLabelTone>> = {
    vetting: 'info', conduct: 'risk', transfer: 'warn', ban_appeal: 'alert', application: 'ok',
};
const OPEN: CaseworkFilter = { state: 'open', kind: null };
const isRow = isReadableCase;
const CAPTURE = { 'data-capture': 'classified' } as const;

/** The age cell, the same for a readable row and a withheld one (a withheld row's due date is not this viewer's: never overdue). */
function AgeCell({ createdAt, now, overdue = false, stageDueAt = null }: { createdAt: string; now: number; overdue?: boolean; stageDueAt?: string | null }) {
    const days = daysSince(createdAt, now);
    return (
        <span className="inline-flex flex-col items-end gap-1">
            <span data-age="" data-overdue={overdue ? '' : undefined} className={cx('font-mono text-[11.5px] tabular-nums', overdue ? 'font-bold text-risk' : 'text-ink-2')}>
                {overdue ? overdueWords(stageDueAt, now) : ageWords(days)}
            </span>
            <AgeStain days={days} className="w-14" />
        </span>
    );
}

export default function CaseworkRegister({ load, now, canOpen, onOpen, onOpenWithheld, refreshSignal = 0, onFacts, act, onOverridden }: CaseworkRegisterProps) {
    const [filter, setFilter] = useState<CaseworkFilter>(OPEN);
    const [overriding, setOverriding] = useState<string | null>(null);
    const [size, setSize] = usePageSize('people-casework');
    const headRef = useRef<HTMLHeadingElement>(null);
    const unfaceted = filter.state === 'open' && filter.kind === null;
    const [allCount, setAllCount] = useState<number | null>(null);
    const factsRef = useRef(onFacts);
    useEffect(() => { factsRef.current = onFacts; });

    const read = useCallback(async (cursor: string | null) => {
        const page = await load(filter, size, cursor);
        if (cursor === null && filter.state === 'open' && filter.kind === null) {
            // The whole open register on one page: its count is exact; otherwise a floor.
            setAllCount(page.next === null && page.meta !== null ? page.rows.length : null);
            factsRef.current?.(caseworkFacts(page.rows, page.next !== null || page.unsure === true));
        }
        return { rows: page.rows, next: page.next, unsure: page.unsure };
    }, [load, filter, size]);
    const pages = useCursorPages<CaseRegisterEntry, string>(read, `${filter.state}|${filter.kind ?? ''}|${size}`);
    const { refresh } = pages;
    const seenRef = useRef(refreshSignal);
    useEffect(() => {
        if (seenRef.current === refreshSignal) return;
        seenRef.current = refreshSignal;
        refresh();
    }, [refreshSignal, refresh]);

    const columns: Column<CaseRegisterEntry>[] = [
        {
            key: 'kind', header: 'Kind', width: '104px', hideBelow: 'md',
            render: (e) => {
                const r = e as CaseListRow;
                return <MonoLabel size="xs" tone={KIND_TONE[r.kind] ?? 'mute'}>{caseKindWord(r.kind)}</MonoLabel>;
            },
        },
        {
            key: 'subject', header: 'Subject', width: 'minmax(0,2fr)', phone: true,
            render: (e) => {
                const r = e as CaseListRow;
                const name = r.subject.name || r.subject.handle || 'Unnamed';
                return (
                    <span className="flex min-w-0 flex-col">
                        {/* The seal band runs along the whole sealed row (the row is its frame), from the one cell drawn at every width. */}
                        {r.tier === 'sealed' && <span className="pointer-events-none absolute inset-x-0 top-0"><SealBand variant="edge" /></span>}
                        <MemberChip userId={r.subject.userId ?? undefined} person={{ id: r.subject.userId ?? 0, name }} density="inline" shift={null} />
                        <span className="truncate text-[11.5px] text-mute">
                            <span className="md:hidden">{`${caseKindWord(r.kind)} · ${tierWord(r.tier)} · `}</span>
                            {r.subject.handle ? `@${r.subject.handle}` : <span className="md:hidden">{caseStageWords(r)}</span>}
                        </span>
                    </span>
                );
            },
        },
        { key: 'stage', header: 'Stage', width: 'minmax(0,1.3fr)', hideBelow: 'md', render: (e) => <span className="text-ink-2">{caseStageWords(e as CaseListRow)}</span> },
        { key: 'access', header: 'Access', width: '124px', hideBelow: 'lg', render: (e) => <StatusChip word={tierWord((e as CaseListRow).tier)} size="sm" /> },
        {
            key: 'owner', header: 'Owner', width: 'minmax(0,1fr)', hideBelow: 'lg',
            render: (e) => {
                const r = e as CaseListRow;
                return r.ownerId !== null
                    ? <MemberChip userId={r.ownerId} density="inline" shift={null} />
                    : <span className="font-medium text-warn">Unclaimed</span>;
            },
        },
        {
            key: 'age', header: 'Age', width: '96px', align: 'end', phone: true,
            render: (e) => {
                const r = e as CaseListRow;
                return <AgeCell createdAt={r.createdAt} now={now} overdue={r.overdue} stageDueAt={r.stageDueAt} />;
            },
        },
    ];

    /** The covered viewer's Override: the server's offer (`recusal` present) and an act to send it by. */
    const overrideButton = (handle: string, className?: string) => (
        <ActionButton variant="ghost" size="sm" className={cx('max-md:min-h-11', className)} onClick={() => setOverriding(handle)} data-verb="override" aria-label={OVERRIDE_RECUSAL_LABEL}>
            Override
        </ActionButton>
    );

    /**
     * A withheld row's cells, on the columns above (RowTable `withheldVariant: 'columns'`). Every withheld row: "A case
     * exists" where the subject would be, its tier and its age. The covered viewer's (`recusal`): its kind, "Hidden while
     * you're recused" with why under it, its stage, and Override where the owner would be; below lg, where the Owner column
     * is hidden, Override sits beside the placeholder instead, so the row offers it at every width. Never who.
     */
    const withheldCell = (e: CaseRegisterEntry, key: string): React.ReactNode => {
        if (!e.withheld) return null;
        const rec = e.recusal ?? null;
        switch (key) {
            case 'kind':
                return rec ? <MonoLabel size="xs" tone={KIND_TONE[rec.kind] ?? 'mute'} {...CAPTURE}>{caseKindWord(rec.kind)}</MonoLabel> : null;
            case 'subject': {
                const person = (
                    <span className="flex min-w-0 flex-col" data-withheld-person="">
                        <span className="flex min-w-0 items-center gap-1.5 text-faint">
                            <i className="fa-solid fa-lock shrink-0 text-[10px] text-alert" aria-hidden="true" />
                            <span className="truncate text-[12.5px] font-medium">{rec ? HIDDEN_WHILE_RECUSED : 'A case exists'}</span>
                        </span>
                        <span className="truncate text-[11.5px] text-mute" data-withheld-why={rec ? '' : undefined} {...(rec ? CAPTURE : {})}>
                            {/* The plain row's tier stays until the Access column takes it at lg. */}
                            <span className={rec ? 'md:hidden' : 'lg:hidden'}>{rec ? `${caseKindWord(rec.kind)} · ${tierWord(e.sensitivity)} · ` : tierWord(e.sensitivity)}</span>
                            {rec ? recusalReasonWords(rec.why) : null}
                        </span>
                    </span>
                );
                if (!rec || !act) return person;
                return (
                    <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1">{person}</span>
                        {overrideButton(e.handle, 'shrink-0 lg:hidden')}
                    </span>
                );
            }
            case 'stage':
                return rec ? <span className="text-ink-2" {...CAPTURE}>{recusalStageWords(rec)}</span> : null;
            case 'access':
                return <StatusChip word={tierWord(e.sensitivity)} size="sm" />;
            case 'owner':
                // The owner is not this viewer's to see; where it would be, the covered viewer's Override (the server's offer).
                return rec && act ? overrideButton(e.handle) : null;
            case 'age':
                return <AgeCell createdAt={e.createdAt} now={now} />;
            default:
                return null;
        }
    };

    const rows = pages.rows;
    const state = filter.state;
    const kindValue = filter.kind ?? 'all';
    const empty = filter.kind
        ? `No ${state === 'open' ? 'open' : 'decided'} ${caseKindWord(filter.kind).toLowerCase()} cases you can read.`
        : state === 'open' ? 'No open cases.' : 'Nothing decided yet.';

    return (
        <section aria-labelledby="casework-head" className="flex min-w-0 flex-col gap-4" data-casework-register="">
            <h2 id="casework-head" ref={headRef} tabIndex={-1} className="sr-only">Casework register</h2>
            <FilterBar
                label="Filter casework"
                quick={{
                    label: 'Filter by kind',
                    options: [{ key: 'all', label: 'All', count: unfaceted ? allCount : null }, ...KINDS.map((k) => ({ key: k.key, label: k.label, count: null }))],
                    value: kindValue,
                    onChange: (k) => setFilter((f) => ({ ...f, kind: k === 'all' ? null : k as CaseKind })),
                    defaultValue: 'all',
                }}
                count={{ shown: null, noun: 'cases', nounOne: 'case', order: state === 'open' ? 'overdue first, then oldest' : 'newest first', narrowedOnly: true }}
                view={(
                    <Segmented
                        label="Cases shown"
                        size="sm"
                        options={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Decided' }]}
                        value={state}
                        onChange={(v) => setFilter((f) => ({ ...f, state: v as CaseworkState }))}
                    />
                )}
                onClearAll={() => setFilter(OPEN)}
            />
            {pages.status === 'error' && rows.length === 0 ? (
                <ReadFailed what="the casework register" onRetry={pages.retry} />
            ) : pages.status === 'loading' && rows.length === 0 ? (
                <SkeletonRows rows={6} bar="h-9" label="Reading the register" delay={SKELETON_DELAY_MS} className="py-8" />
            ) : (
                <>
                    <RowTable<CaseRegisterEntry>
                        caption={state === 'open' ? 'Open cases' : 'Decided cases'}
                        columns={columns}
                        rows={rows}
                        rowKey={(e) => (e.withheld ? e.handle : e.id)}
                        withheld={(e) => (e.withheld ? { reason: tierWord(e.sensitivity), ageDays: daysSince(e.createdAt, now) } : null)}
                        withheldVariant="columns"
                        withheldCell={withheldCell}
                        onWithheldClick={onOpenWithheld ? (e) => { if (e.withheld) onOpenWithheld(e.handle); } : undefined}
                        rowClassName={(e) => (!e.withheld && e.tier === 'sealed' ? 'relative' : undefined)}
                        onRowClick={(e) => { if (isRow(e) && canOpen(e)) onOpen(e); }}
                        emptyState={empty}
                    />
                    {overriding !== null && act && (
                        <OverrideRecusalDialog
                            caseId={overriding}
                            act={act}
                            onDone={(id) => {
                                const handle = overriding;
                                setOverriding(null);
                                if (onOverridden) onOverridden(id, handle); else refresh();
                            }}
                            onClose={() => setOverriding(null)}
                        />
                    )}
                    {pages.status === 'error' && <ReadFailed what="the next page" onRetry={pages.retry} />}
                    <Pager
                        page={pages.page}
                        pages={null}
                        hasNext={pages.hasOlder}
                        unsure={pages.unsure}
                        busy={pages.status === 'loading'}
                        noun="cases"
                        nounOne="case"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                        size={size}
                        onSize={setSize}
                        focusRef={headRef}
                        label="Casework pages"
                    />
                </>
            )}
        </section>
    );
}
