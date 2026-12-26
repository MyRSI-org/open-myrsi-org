import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import type { IntelIndexRow } from '../../../../lib/intelReads';
import { ActionButton, MonoLabel, Panel } from '../../../shared/ui';
import EmptyNote from '../../../shared/ui/surface/EmptyNote';
import StandingMark from '../../../shared/ui/surface/StandingMark';
import { cx } from '../../../shared/ui/surface/cx';
import IntelSubjectChip from '../../intel/IntelSubjectChip';
import { readIntel } from '../../intel/intelClient';
import { useEncounterSheet } from '../../intel/collection/useEncounterSheet';
import RiskVerdictPanel, { FileLink } from '../requests/RiskVerdictPanel';
import HandleSearch from './HandleSearch';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import { lookUpHandle, type Lookup } from './mdtLookup';

interface Props {
    target: string | null;
    /** Intelligence opens for this viewer at all (`intel:view` reads the file; `intel:create` alone may only log). */
    canViewIntel: boolean;
    onChangeTarget: (handle: string) => void;
}

type Shown = { state: 'reading' } | Lookup;

/** The handle's rows on the Index as this reader sees them (lookUpHandle: its cursor followed until found or spent). */
function useSubjectLookup(handle: string | null, reads: boolean): { lookup: Shown; retry: () => void } {
    const [attempt, setAttempt] = useState(0);
    // The answer is held against the lookup it answers: a new handle or a retry reads as reading until its own lands.
    const key = `${handle ?? ''}|${attempt}`;
    const [got, setGot] = useState<{ key: string; lookup: Lookup } | null>(null);
    const setLookup = useCallback((l: Lookup) => setGot({ key, lookup: l }), [key]);
    useEffect(() => {
        if (!handle || !reads) return undefined;
        let live = true;
        lookUpHandle(handle, (q) => readIntel(q))
            .then((l) => { if (live) setLookup(l); })
            .catch(() => { if (live) setLookup({ state: 'failed' }); });
        return () => { live = false; };
    }, [handle, reads, setLookup]);
    const retry = useCallback(() => setAttempt((n) => n + 1), []);
    return { lookup: got?.key === key ? got.lookup : { state: 'reading' }, retry };
}

const recordsWord = (n: number): string => (n === 1 ? '1 record' : `${n.toLocaleString('en-GB')} records`);

/**
 * The MDT (Org Dashboard 1g with Intelligence 1i): look up a handle and get the subject as the kit draws it everywhere
 * (the chip and its peek), the risk verdict inline under it (the word's hue from WATCH, taped at HOSTILE, the evidence
 * the reader clears), "Open the full file" last, and the one encounter gesture where the viewer may log. A handle with no
 * row the reader may read says so and names the files it may be. Every read is the Index's own (`intel_index`,
 * `intel_peek`): the server's listing rule, clearance and Client denial decide what is drawn.
 */
export default function MDTPanel({ target, canViewIntel, onChangeTarget }: Props) {
    const { hasPermission } = useAuth();
    const reads = hasPermission('intel:view');
    const encounter = useEncounterSheet();
    const { lookup, retry } = useSubjectLookup(target, reads);
    const [formQuery, setFormQuery] = useState(target ?? '');
    // The field says the handle on screen whenever one is looked up from elsewhere (the CAD board's field, a near file).
    const [fieldFor, setFieldFor] = useState(target);
    if (fieldFor !== target) { setFieldFor(target); setFormQuery(target ?? ''); }

    if (!canViewIntel) {
        return (
            <div className="px-4 sm:px-8 py-16">
                <EmptyNote icon="fa-lock" words="Intelligence is not open to you" detail="The MDT looks a handle up in Intelligence. Work the live queue from CAD." />
            </div>
        );
    }

    const lookupForm = (
        <HandleSearch
            value={formQuery}
            onChange={setFormQuery}
            onSubmit={onChangeTarget}
            reads={reads}
            label="RSI handle"
            placeholder="An RSI handle"
            leadingIcon
            inputClassName="border-accent-line"
            button={<ActionButton type="submit" variant="ghost" disabled={!formQuery.trim()} icon={<i className="fa-solid fa-magnifying-glass" />}>Look up</ActionButton>}
        />
    );

    if (!target) {
        return (
            <div className="mx-auto flex max-w-xl flex-col gap-4 px-4 py-16 sm:px-8">
                <div className="text-center">
                    <h2 className="text-[18px] font-bold text-ink">Mobile data terminal</h2>
                    <p className="mt-2 text-[13px] text-dim">Look up an RSI handle: what Intelligence holds on them, at a glance.</p>
                </div>
                {lookupForm}
            </div>
        );
    }

    const handle = target.trim();
    const logFor = (row: IntelIndexRow | null) => encounter.open({
        suggest: row
            ? { id: row.id, handle: row.handle, kind: row.kind, standing: row.word }
            : { id: null, handle, kind: 'person' },
    });
    const logButton = (row: IntelIndexRow | null) => (encounter.may ? (
        <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-fingerprint" />} onClick={() => logFor(row)} data-testid="mdt-log-sighting">
            Log sighting
        </ActionButton>
    ) : null);
    const card = (key: string, body: React.ReactNode, opts: { title?: string; hostile?: boolean; testId?: string } = {}) => (
        <Panel key={key} as="section" padding="none" tone={opts.hostile ? 'danger' : 'default'} aria-label={`MDT: ${opts.title ?? handle}`} className="overflow-hidden">
            {/* Hazard tape only at HOSTILE (the subject file's own rule): decoration, the verdict says the word. */}
            {opts.hostile && <div aria-hidden="true" className="sf-tape sf-tape-risk h-1.5" />}
            <div className="flex items-center gap-2.5 border-b border-line-2 bg-chrome px-5 py-3">
                <i className="fa-solid fa-magnifying-glass text-[11px] text-accent" aria-hidden="true" />
                <MonoLabel as="h2" size="sm" tone="accent" className="min-w-0 flex-1 truncate">{opts.title ?? handle}</MonoLabel>
                <MonoLabel size="xs" tone="faint">MDT</MonoLabel>
            </div>
            <div className="flex flex-col gap-3 px-5 py-4" data-testid={opts.testId}>{body}</div>
        </Panel>
    );

    let result: React.ReactNode;
    if (!reads) {
        result = card('log', (
            <div className="flex flex-wrap items-center gap-3">
                <p className="min-w-0 flex-1 text-[13px] text-mute">You can log a sighting of this handle; reading its file is for those who read Intelligence.</p>
                {logButton(null)}
            </div>
        ));
    } else if (lookup.state === 'reading') {
        result = card('reading', (
            <div className="flex flex-col gap-2" aria-hidden="true" data-testid="mdt-reading">
                <span className="h-4 w-1/2 rounded-sm bg-line-2 motion-safe:animate-pulse" />
                <span className="h-3 w-1/3 rounded-sm bg-line-2 motion-safe:animate-pulse" />
            </div>
        ));
    } else if (lookup.state === 'failed') {
        result = card('failed', (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-mute" data-testid="mdt-failed">
                <span>Couldn&apos;t look this handle up.</span>
                <ActionButton variant="link" size="sm" onClick={retry}>Try again</ActionButton>
            </p>
        ));
    } else if (lookup.state === 'none') {
        result = card('none', (
            <>
                <div className="flex flex-wrap items-center gap-3">
                    <p className="min-w-0 flex-1 text-[13px] text-mute">Nothing on file you can read for this handle.</p>
                    {logButton(null)}
                </div>
                {lookup.near.length > 0 && (
                    <div className="flex flex-col gap-2 border-t border-line-2 pt-3" data-testid="mdt-near">
                        <MonoLabel as="h3" size="xs" tone="mute">Similar handles on file</MonoLabel>
                        <ul className="flex flex-col gap-1">
                            {lookup.near.map((r) => (
                                <li key={r.id}>
                                    <button
                                        type="button"
                                        onClick={() => onChangeTarget(r.handle)}
                                        data-handle={r.handle}
                                        {...CLASSIFIED_MARK}
                                        className="flex w-full min-h-11 items-center gap-2.5 rounded-lg border border-line bg-well px-3 py-2 text-left transition-colors hover:border-line-strong md:min-h-0 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                                    >
                                        <i className={cx('fa-solid w-3 flex-none text-center text-[11px] text-faint', r.kind === 'org' ? 'fa-building' : 'fa-user')} aria-hidden="true" />
                                        <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-semibold text-ink">{r.handle}</span>
                                        <StandingMark standing={r.word} size="sm" className="flex-none" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </>
        ), { testId: 'mdt-none' });
    } else {
        result = lookup.rows.map((row) => card(row.id, (
            <>
                <div className="flex flex-wrap items-center gap-3">
                    <IntelSubjectChip
                        density="row"
                        className="min-w-0 flex-1"
                        subject={{
                            id: row.id,
                            handle: row.handle,
                            kind: row.kind,
                            standing: row.word,
                            // A confidence withheld from this reader is not drawn (it is not "Not checked").
                            ...(row.confidence !== null ? { confidence: row.confidence } : {}),
                            meta: recordsWord(row.records),
                        }}
                        actions={encounter.may ? [{ key: 'sighting', label: 'Log sighting', icon: 'fa-fingerprint', onSelect: () => logFor(row) }] : []}
                    />
                    {logButton(row)}
                </div>
                {row.word ? (
                    <RiskVerdictPanel subjectId={row.id} word={row.word} confidence={row.confidence} records={row.records} openLabel="Open the full file ›" testIdPrefix="mdt" />
                ) : (
                    // No assessment on file yet: no verdict to draw, and the way into the file still last.
                    <div className="flex items-center gap-2.5 rounded-[11px] border border-line bg-ground px-[15px] py-[11px]" data-testid="mdt-not-checked">
                        <span className="min-w-0 font-mono text-[10px] uppercase leading-[1.4] text-dim" {...CLASSIFIED_MARK}>Not checked · {recordsWord(row.records)}</span>
                        <div className="flex-1" />
                        <FileLink id={row.id} tint="text-accent" label="Open the full file ›" testId="mdt-open-dossier" />
                    </div>
                )}
            </>
        ), { title: row.handle, hostile: row.word === 'hostile', testId: 'mdt-found' }));
    }

    return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-8" data-testid="mdt-panel">
            {lookupForm}
            {result}
            {encounter.sheet}
        </div>
    );
}
