import React, { useMemo, useRef, useState } from 'react';
import type { LimitingMarker, SecurityClearance, StructureClearanceRow } from '../../../../../types';
import type { StructureSend } from '../../../../../contexts/landing';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNavActions } from '../../../../../contexts/useNavActions';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { canOpenView } from '../../../../../lib/viewGates';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { blockData, useStructure, useStructureRefreshKey } from '../../../../../hooks/useStructure';
import { ActionButton, Field, MonoLabel, Panel, Switch, TextInput } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import type { ConsolePageRenderProps } from '../registry/types';

import { grouped, plural, refusalWords } from './structureModel';
import SectionHead from '../../../../shared/ui/surface/SectionHead';

/**
 * Structure › Classification & vetting: the org's VOCABULARY for classified work, set here and read by Intelligence.
 * Six levels in a fixed order with the org's own names — a report stores its level, never the words, so a rename
 * re-classifies nothing, and a level left unnamed reads "Level 5" — and the markers that narrow a level, each saying in
 * words whether it blocks sharing.
 *
 * Who holds which clearance is NOT here: it is granted on a member's record through a vetting case in People Ops. The
 * per-level counts are the server's (`structure.classification`): live members cleared at or above the level, and the reports
 * filed at it only where the server sends them (a viewer who reads every level, with Intelligence on) — never a count of
 * reports withheld from the viewer. There is no review-date line: nothing records one yet.
 *
 * The preview of how it renders sits beside the form on a wide page (≥1440) and under it below that.
 */
type RowStatus = { state: 'saving' } | { state: 'saved' } | { state: 'error'; words: string };

export default function ClassificationPage({ page }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { setActiveView } = useNavActions();
    const { securityClearances = [], limitingMarkers = [], sendStructure } = useMembers();
    const { addToast, confirm } = useNotification();

    // Re-read on the slices realtime refreshes, the roster among them: a clearance granted on a record elsewhere moves
    // the holders per level (user_update).
    const refreshKey = useStructureRefreshKey(securityClearances);
    const { read, retry } = useStructure(refreshKey);
    const counts = read.status === 'ok' && read.data.classification ? blockData(read.data.classification) : null;
    const countsFailed = read.status === 'error' || (read.status === 'ok' && read.data.classification?.state === 'unavailable');
    const withReports = counts !== null && counts.some((c) => typeof c.reports === 'number');

    // The levels as the bundle carries them (names and descriptions the write needs), in their fixed order.
    const levels = useMemo(() => [...securityClearances].sort((a, b) => a.level - b.level), [securityClearances]);
    const countFor = (id: number): StructureClearanceRow | null => counts?.find((c) => c.id === id) ?? null;

    const [shown, setShown] = useState<Record<number, string>>({});
    // The names as typed right now, for a save that answers while the next one is being typed.
    const draftsRef = useRef<Record<number, string>>({});
    const setDrafts = (next: (d: Record<number, string>) => Record<number, string>) => {
        draftsRef.current = next(draftsRef.current);
        setShown(draftsRef.current);
    };
    const [status, setStatus] = useState<Record<number, RowStatus | undefined>>({});
    /** The level whose field has the focus now. */
    const focusRef = useRef<number | null>(null);
    const [focusLevel, setFocusLevel] = useState<number | null>(null);
    // Enter saves and the blur that follows would save again: one write per level at a time.
    const savingRef = useRef(new Set<number>());

    const saveLevel = async (c: SecurityClearance) => {
        if (savingRef.current.has(c.id)) return;
        let held = c.name;
        for (let draft = draftsRef.current[c.id]; draft !== undefined; draft = draftsRef.current[c.id]) {
            const name = draft.trim();
            if (name === held) {
                setDrafts((d) => { const n = { ...d }; delete n[c.id]; return n; });
                return;
            }
            savingRef.current.add(c.id);
            setStatus((s) => ({ ...s, [c.id]: { state: 'saving' } }));
            try {
                // The answer lands the name here; the counts and the rest follow behind it.
                await sendStructure('admin:update_clearance', { id: c.id, name, description: c.description ?? '' });
            } catch (err) {
                setStatus((s) => ({ ...s, [c.id]: { state: 'error', words: refusalWords(err, 'Name not saved.') } }));
                return;
            } finally {
                savingRef.current.delete(c.id);
            }
            setStatus((s) => ({ ...s, [c.id]: { state: 'saved' } }));
            held = name;
            // Typed again and left while this one was out: the newer name goes now. Still being typed, its own blur sends it.
            if (draftsRef.current[c.id] !== draft && focusRef.current === c.id) { setStatus((s) => ({ ...s, [c.id]: undefined })); return; }
        }
    };

    const canHr = canOpenView('hr', ctx);
    const previewLevel = levels.find((l) => l.level === focusLevel) ?? levels.find((l) => l.level === 3) ?? levels[Math.floor(levels.length / 2)] ?? null;
    const topNamed = [...levels].reverse().find((l) => l.name.trim() !== '' && l.level > 0) ?? null;
    const blockingMarker = limitingMarkers.find((m) => m.syncRestricted) ?? null;

    return (
        <ConsolePage
            page={page}
        >
            <div className="@container">
                <div className="grid gap-x-8 gap-y-8 @[1080px]:grid-cols-[minmax(0,1fr)_340px]">
                    <div className="flex min-w-0 flex-col gap-9">
                        <section aria-label="Levels" className="flex flex-col" data-testid="levels">
                            <SectionHead rule title="Levels" right={counts ? <span className="text-[11.5px] text-faint">{withReports ? 'holders · reports' : 'holders'}</span> : undefined} className="mb-2" />
                            {countsFailed && <ConsoleUnavailable onRetry={retry} className="mb-1" />}
                            {levels.map((c) => {
                                const row = countFor(c.id);
                                const st = status[c.id];
                                const value = shown[c.id] ?? c.name;
                                return (
                                    // 2e: one row per level under a hairline, the row being named tinted while its field has focus.
                                    <div key={c.id} className="group/level grid grid-cols-[34px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 border-b border-line-2 px-2 py-2 transition-[background-color] duration-150 last:border-b-0 has-[input:focus]:bg-accent-soft/50 @[520px]:grid-cols-[34px_minmax(0,1fr)_112px]" data-level={c.level}>
                                        <span className="font-mono text-[11px] text-faint group-has-[input:focus]/level:text-accent">{`L${c.level}`}</span>
                                        <TextInput
                                            value={value}
                                            aria-label={`Level name: ${c.level}`}
                                            placeholder={`Shown as “Level ${c.level}”`}
                                            maxLength={60}
                                            autoComplete="off"
                                            onFocus={() => { focusRef.current = c.id; setFocusLevel(c.level); }}
                                            onChange={(e) => { const v = e.target.value; setDrafts((d) => ({ ...d, [c.id]: v })); setStatus((s) => ({ ...s, [c.id]: undefined })); }}
                                            onBlur={() => { focusRef.current = null; void saveLevel(c); }}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') { e.preventDefault(); void saveLevel(c); }
                                                if (e.key === 'Escape') { setDrafts((d) => { const n = { ...d }; delete n[c.id]; return n; }); }
                                            }}
                                        />
                                        <span className="col-start-2 flex items-center gap-2 font-mono text-[12px] text-faint @[520px]:col-start-auto" data-testid="level-counts">
                                            {row ? (withReports && typeof row.reports === 'number' ? `${grouped(row.holders)} · ${grouped(row.reports)}` : grouped(row.holders)) : countsFailed ? '·' : ''}
                                        </span>
                                        {st && (
                                            <span className={cx('col-start-2 text-[12px] @[520px]:col-span-2', st.state === 'error' ? 'text-risk' : st.state === 'saved' ? 'text-ok' : 'text-mute')} role={st.state === 'error' ? 'alert' : 'status'}>
                                                {st.state === 'saving' ? 'Saving…' : st.state === 'saved' ? 'Saved.' : st.words}
                                                {st.state === 'error' && (
                                                    <button type="button" className="ml-2 font-semibold text-accent hover:text-accent-hover" onClick={() => { void saveLevel(c); }}>Try again</button>
                                                )}
                                            </span>
                                        )}
                                    </div>
                                );
                            })}
                            {levels.length === 0 && <p className="text-[12.5px] text-mute">No clearance levels</p>}
                        </section>
                        <MarkersSection markers={limitingMarkers} send={sendStructure} addToast={addToast} confirm={confirm} />
                    </div>

                    <aside className="flex min-w-0 flex-col gap-4" aria-label="Preview">
                        <Panel padding="none" data-testid="classification-preview">
                            <div className="px-4 pt-4 pb-1">
                                <MonoLabel as="h2" size="xs" tone="accent" weight="bold">Preview</MonoLabel>
                            </div>
                            <div className="flex flex-col gap-3 px-4 py-3">
                                {topNamed && blockingMarker && (
                                    <div className="overflow-hidden rounded-[10px] border border-risk/40 bg-risk/5">
                                        <div aria-hidden="true" className="sf-tape sf-tape-risk h-1.5 opacity-80" />
                                        <div className="px-3.5 py-3">
                                            <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-risk">{`${topNamed.name} (${blockingMarker.code})`}</div>
                                            <div className="mt-1 text-[13px] font-semibold text-ink">Report at L{topNamed.level}</div>
                                            <div className="mt-1 text-[11.5px] text-mute">Never sent to partners</div>
                                        </div>
                                    </div>
                                )}
                                {previewLevel && (
                                    <div className="rounded-[10px] border border-line bg-panel px-3.5 py-3">
                                        <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-accent">{previewLevel.name.trim() || `Level ${previewLevel.level}`}</div>
                                        <div className="mt-1 text-[13px] font-semibold text-ink">Report at L{previewLevel.level}</div>
                                        {countFor(previewLevel.id) && (
                                            <div className="mt-1 text-[11.5px] text-mute">{`${plural(countFor(previewLevel.id)?.holders ?? 0, 'member', 'members')} cleared to read`}</div>
                                        )}
                                    </div>
                                )}
                                {previewLevel && (
                                    <p className="text-[12px] leading-[1.5] text-faint">
                                        {(() => {
                                            const reports = countFor(previewLevel.id)?.reports;
                                            const what = typeof reports === 'number' ? `all ${grouped(reports)} live ${reports === 1 ? 'report' : 'reports'}` : 'every report';
                                            return `Renaming level ${previewLevel.level} updates ${what}.`;
                                        })()}
                                    </p>
                                )}
                            </div>
                        </Panel>
                        <Panel padding="none">
                            <div className="px-4 pt-4 pb-1">
                                <MonoLabel as="h2" size="xs" tone="accent" weight="bold">Granting clearance</MonoLabel>
                            </div>
                            <div className="flex flex-col gap-3 px-4 py-3">
                                <p className="text-[12.5px] leading-[1.55] text-ink-2">
                                    Clearance is granted through a vetting case in People Ops.
                                </p>
                                {canHr && (
                                    <div>
                                        <ActionButton variant="link" size="sm" onClick={() => setActiveView('hr')} trailing={<i className="fa-solid fa-arrow-right text-[10px]" />}>Open People Ops</ActionButton>
                                    </div>
                                )}
                            </div>
                        </Panel>
                    </aside>
                </div>
            </div>
        </ConsolePage>
    );
}

type Confirm = ReturnType<typeof useNotification>['confirm'];
type AddToast = ReturnType<typeof useNotification>['addToast'];

interface MarkerDraft { code: string; name: string; description: string; syncRestricted: boolean }
const CODE_MAX = 16;
const NO_MARKER: MarkerDraft = { code: '', name: '', description: '', syncRestricted: false };
const markerValues = (m: LimitingMarker | null): MarkerDraft => (m
    ? { code: m.code, name: m.name, description: m.description ?? '', syncRestricted: !!m.syncRestricted }
    : NO_MARKER);
type WriteOutcome = 'saved' | 'declined' | 'failed';

/**
 * The markers: code · name · what it means, and whether it blocks sharing — said in words beside the switch and drawn in
 * the risk hue while it does. Turning the block ON is immediate; turning it OFF lets marked reports reach allied orgs, so
 * it asks first — from the row's switch or the edit form alike. The writers take a marker whole (admin:add_marker /
 * update_marker), so the form keeps only what was typed in it (`edits`) and every other field is the marker as the server
 * has it NOW: another admin's change made while the form is open is sent back as theirs, never as a stale copy — a block
 * they switched on included.
 */
function MarkersSection({ markers, send, addToast, confirm }: {
    markers: readonly LimitingMarker[];
    send: StructureSend;
    addToast: AddToast;
    confirm: Confirm;
}) {
    const [editing, setEditing] = useState<number | 'new' | null>(null);
    const [edits, setEdits] = useState<Partial<MarkerDraft>>({});
    const [busy, setBusy] = useState<number | 'new' | null>(null);
    const [error, setError] = useState<string | null>(null);
    // In the order they were made (the drawing's): a new marker joins the foot of the list.
    const sorted = useMemo(() => [...markers].sort((a, b) => a.id - b.id), [markers]);
    const draftOf = (m: LimitingMarker | null): MarkerDraft => ({ ...markerValues(m), ...edits });
    const edit = (patch: Partial<MarkerDraft>) => setEdits((e) => ({ ...e, ...patch }));

    const startEdit = (m: LimitingMarker | null) => {
        setError(null);
        setEditing(m ? m.id : 'new');
        setEdits({});
    };
    const stopEditing = () => { setEditing(null); setEdits({}); setError(null); };

    const write = async (m: LimitingMarker | null, d: MarkerDraft): Promise<WriteOutcome> => {
        const code = d.code.trim().toUpperCase();
        const name = d.name.trim();
        if (code === '' || name === '') { setError('Code and name required.'); return 'failed'; }
        // Lifting a block lets marked reports reach allied orgs: asked first, whichever control lifts it.
        if (m && m.syncRestricted && !d.syncRestricted) {
            const ok = await confirm({
                title: `Allow sharing of ${m.code} reports?`,
                message: 'Partners you share reports with could receive these.',
                confirmText: 'Allow sharing',
                variant: 'warning',
            });
            if (!ok) return 'declined';
        }
        const key = m ? m.id : 'new';
        setBusy(key);
        setError(null);
        try {
            const body = { name, code, description: d.description.trim(), syncRestricted: d.syncRestricted };
            await send(m ? 'admin:update_marker' : 'admin:add_marker', m ? { id: m.id, ...body } : body);
            return 'saved';
        } catch (err) {
            setError(refusalWords(err, 'Marker not saved. Try again.'));
            return 'failed';
        } finally {
            setBusy(null);
        }
    };

    const toggle = async (m: LimitingMarker, next: boolean) => {
        const outcome = await write(m, { ...markerValues(m), syncRestricted: next });
        if (outcome === 'failed') addToast(`${m.code} not changed`, null, '', { variant: 'error' });
    };

    const remove = async (m: LimitingMarker) => {
        const ok = await confirm({
            title: `Delete ${m.code}?`,
            message: 'Removed from all reports. Partners may show them differently. This can’t be undone.',
            confirmText: 'Delete',
            variant: 'danger',
        });
        if (!ok) return;
        setBusy(m.id);
        setError(null);
        try {
            await send('admin:delete_marker', { id: m.id });
            setEditing(null);
            setEdits({});
            addToast(`Deleted ${m.code}`, null, '', { variant: 'success' });
        } catch (err) {
            setError(refusalWords(err, 'Marker not deleted. Try again.'));
        } finally {
            setBusy(null);
        }
    };

    const form = (m: LimitingMarker | null) => {
        const draft = draftOf(m);
        return (
            <form
                className="flex flex-col gap-3 rounded-[10px] border border-accent-line bg-accent-soft/40 px-4 py-3.5 animate-rise"
                onSubmit={(e) => { e.preventDefault(); void write(m, draft).then((outcome) => { if (outcome === 'saved') stopEditing(); }); }}
                aria-label={m ? `Edit ${m.code}` : 'New marker'}
                data-testid="marker-form"
            >
                <div className="grid gap-3 @[520px]:grid-cols-[140px_minmax(0,1fr)]">
                    <Field label="Code" required>
                        <TextInput value={draft.code} onChange={(e) => edit({ code: e.target.value.toUpperCase() })} maxLength={CODE_MAX} autoComplete="off" className="font-mono uppercase" />
                    </Field>
                    <Field label="Name" required>
                        <TextInput value={draft.name} onChange={(e) => edit({ name: e.target.value })} maxLength={80} autoComplete="off" />
                    </Field>
                </div>
                <Field label="Description">
                    <TextInput value={draft.description} onChange={(e) => edit({ description: e.target.value })} maxLength={200} autoComplete="off" />
                </Field>
                <Switch
                    label="Blocks sharing"
                    hint={draft.syncRestricted ? 'Never sent to partners.' : 'Can be sent to partners.'}
                    checked={draft.syncRestricted}
                    onChange={(next) => edit({ syncRestricted: next })}
                    tone="risk"
                />
                {error && <p role="alert" className="text-[12.5px] text-risk">{error}</p>}
                <div className="flex flex-wrap items-center gap-2">
                    <ActionButton type="submit" size="sm" loading={busy === (m ? m.id : 'new')} className="max-md:min-h-11">{m ? 'Save marker' : 'Create marker'}</ActionButton>
                    <ActionButton variant="ghost" size="sm" onClick={stopEditing} className="max-md:min-h-11">Cancel</ActionButton>
                    {m && <ActionButton variant="danger" size="sm" onClick={() => { void remove(m); }} className="ml-auto max-md:min-h-11">Delete marker</ActionButton>}
                </div>
            </form>
        );
    };

    return (
        <section aria-label="Markers" className="flex flex-col gap-3" data-testid="markers">
            <SectionHead
                rule
                title="Markers"
                right={editing !== 'new' ? <ActionButton variant="ghost" size="sm" onClick={() => startEdit(null)} className="max-md:min-h-11">New marker</ActionButton> : undefined}
            />
            <p className="max-w-[600px] text-[12.5px] leading-[1.55] text-mute">
                Restricts who can read a classified report, in addition to its level.
            </p>
            {editing === 'new' && form(null)}
            {error && editing === null && <p role="alert" className="text-[12.5px] text-risk">{error}</p>}
            <ul className="flex flex-col">
                {sorted.map((m) => (
                    <li key={m.id} className={cx('border-t border-line-2 first:border-t-0', m.syncRestricted && editing !== m.id && 'bg-risk/5')} data-marker={m.code}>
                        {editing === m.id ? <div className="py-3">{form(m)}</div> : (
                            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-2 py-3 @[520px]:grid-cols-[88px_minmax(0,1fr)_auto]">
                                <span className={cx('font-mono text-[12px] font-bold', m.syncRestricted ? 'text-risk' : 'text-ink')}>{m.code}</span>
                                <span className="col-start-1 min-w-0 @[520px]:col-start-auto">
                                    <button type="button" onClick={() => startEdit(m)} className="block text-left text-[13px] font-semibold text-ink hover:underline outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line" aria-label={`Edit ${m.code}, ${m.name}`}>
                                        {m.name}
                                    </button>
                                    {m.description && <span className="mt-0.5 block text-[12px] leading-[1.45] text-mute">{m.description}</span>}
                                </span>
                                <Switch
                                    label="blocks sharing"
                                    accessibleName={`${m.code} blocks sharing`}
                                    checked={!!m.syncRestricted}
                                    onChange={(next) => { void toggle(m, next); }}
                                    disabled={busy === m.id}
                                    tone="risk"
                                    className="col-start-2 row-start-1 row-span-2 @[520px]:col-start-auto @[520px]:row-start-auto @[520px]:row-span-1"
                                />
                            </div>
                        )}
                    </li>
                ))}
                {sorted.length === 0 && editing !== 'new' && <li className="py-3 text-[12.5px] text-mute">No markers</li>}
            </ul>
        </section>
    );
}
