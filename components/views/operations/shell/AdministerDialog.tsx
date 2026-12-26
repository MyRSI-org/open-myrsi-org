import React, { useEffect, useMemo, useRef, useState } from 'react';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import { HeldInputContext, useHeldInputs, useHoldsInput } from '../../../shared/ui/surface/heldInput';
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, Field, MemberChip, MonoLabel, Popover, Select, Switch, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { OPERATION_PHASE_WORDS, OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { joinCodeProblem } from '../../../../lib/operations/joinCode';
import { announceDetailChanged } from '../debrief/debriefClient';
import { seriesSaveLine, type OpAbilities } from './shellModel';
import type { UpdateSeriesAnswer } from '../../../../lib/opSeries';
import { discordSaveWordsOf, rosterSaveWordsOf, useOrderWrite } from '../plan/orderWrite';
import CouldntLoad from '../CouldntLoad';
import EligibleStatus, { MemberPickEmpty } from '../EligibleStatus';
import { useEligiblePicks } from '../useEligiblePicks';
import { ALLIES_UNCHECKED, useJointOpsPartners } from '../useJointOpsPartners';
import { PARTNER_WITHHELD_LABEL } from '../../../../lib/guestLabel';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const SECTION = 'flex flex-col gap-3 border-t border-line-2 pt-5 first:border-t-0 first:pt-0';

/** The gear's sections' headings. */
function Heading({ id, children }: { id: string; children: React.ReactNode }) {
    return <MonoLabel as="h3" id={id} size="sm" weight="bold" tone="accent" className="tracking-[0.16em]">{children}</MonoLabel>;
}

/**
 * "Administer" — the operation's settings, for its staff only (the gear is not drawn for anyone else), as a section at the top
 * of the operation's page: who can see it (the code, the clearance, the markers; its own Save, a change others feel at once),
 * the RUN deputies, the allied orgs, the Discord post, saving it as a template, and deleting one that never ran. Done closes
 * it; while a section holds typed or picked input, Done asks in place first. Every status move, Reopen included, is the
 * header's command control.
 */
export default function AdministerDialog({ operation, abilities, onClose, onDeleted }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    onClose: () => void;
    onDeleted: () => void;
}) {
    // Each section holds its own fields: Done asks while any of them holds input.
    const held = useHeldInputs();
    const [asking, setAsking] = useState(false);
    const headRef = useRef<HTMLHeadingElement>(null);
    useEffect(() => {
        const head = headRef.current;
        head?.focus({ preventScroll: true });
        head?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    }, []);
    const done = () => {
        if (held.dirty) setAsking(true);
        else onClose();
    };
    return (
        <section aria-labelledby="administer-title" data-testid="administer"
            className="scroll-mt-28 rounded-[13px] border border-accent-line bg-panel px-4 py-4 @min-[40rem]:px-5 motion-safe:animate-rise">
            <div className="mb-4 flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                    <h2 id="administer-title" ref={headRef} tabIndex={-1} className="scroll-mt-28 text-[15px] font-semibold text-accent outline-hidden">Administer</h2>
                    <p className="mt-1 text-[12.5px] text-dim">Settings the staff hold while the operation is open.</p>
                </div>
                {!asking && <ActionButton variant="ghost" size="sm" onClick={done}>Done</ActionButton>}
            </div>
            {asking && (
                <InlineAsk className="mb-4" tone="warn" question="Discard your changes?" consequence="What you typed or picked here and did not save goes."
                    confirmLabel="Discard" keepLabel="Keep editing" onConfirm={onClose} onKeep={() => setAsking(false)} />
            )}
            <HeldInputContext value={held.report}>
            <div className="flex flex-col gap-5">
                {abilities.editSettings && <VisibilitySettings operation={operation} />}
                {abilities.editSettings && <Deputies operation={operation} />}
                {abilities.host && !abilities.concluded && <Allies operation={operation} />}
                {!abilities.concluded && <DiscordPost operation={operation} />}
                <SaveAsTemplate operation={operation} />
                <Lifecycle operation={operation} abilities={abilities} onDeleted={onDeleted} />
            </div>
            </HeldInputContext>
        </section>
    );
}

function VisibilitySettings({ operation }: { operation: HydratedOperation }) {
    // Clearance and markers are the series' brief, so they go as the shell's switch says; the code and the start notice stay this operation's.
    const { write, note: reach } = useOrderWrite(operation.id);
    const { securityClearances, limitingMarkers } = useMembers();
    const [special, setSpecial] = useState(!!operation.isSpecial);
    const [code, setCode] = useState(operation.joinCode ?? '');
    const [level, setLevel] = useState(String(operation.clearanceLevel ?? 0));
    const [markers, setMarkers] = useState<Set<number>>(() => new Set((operation.limitingMarkers ?? []).map((m) => m.id)));
    const [startNotice, setStartNotice] = useState(!!operation.discordStartNotice);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<{ tone: 'ok' | 'warn' | 'risk'; text: string } | null>(null);
    const openedMarkers = (operation.limitingMarkers ?? []).map((m) => m.id);
    useHoldsInput(!busy && (special !== !!operation.isSpecial || (special && code !== (operation.joinCode ?? '')) || level !== String(operation.clearanceLevel ?? 0)
        || startNotice !== !!operation.discordStartNotice || markers.size !== openedMarkers.length || openedMarkers.some((id) => !markers.has(id))));
    const save = async () => {
        if (special && !code.trim()) { setNote({ tone: 'risk', text: 'Set the code members enter.' }); return; }
        const weak = special && code.trim() !== (operation.joinCode ?? '') ? joinCodeProblem(code) : null;
        if (weak) { setNote({ tone: 'risk', text: weak }); return; }
        setBusy(true);
        setNote(null);
        try {
            const answer = await write({
                isSpecial: special,
                ...(special ? { joinCode: code.trim() } : {}),
                clearanceLevel: Number(level) || 0,
                markerIds: Array.from(markers),
                discordStartNotice: startNotice,
            });
            announceDetailChanged(operation.id);
            const saved = visibilitySavedNote(answer, operation.series?.occurrences ?? 0);
            const discord = discordSaveWordsOf(answer);
            const roster = rosterSaveWordsOf(answer);
            const said = [saved.text, roster, discord].filter((w): w is string => !!w).join(' ');
            setNote(discord || roster ? { tone: saved.tone === 'risk' ? 'risk' : 'warn', text: said } : saved);
        } catch (e) {
            setNote({ tone: 'risk', text: opRefusalOf(e).message });
        } finally {
            setBusy(false);
        }
    };
    return (
        <section aria-labelledby="admin-visibility" className={SECTION}>
            <Heading id="admin-visibility">Who can see it</Heading>
            {reach && <p className="text-[12.5px] leading-snug text-mute" data-testid="admin-visibility-reach">{reach}</p>}
            <Switch label="Code required" hint="Members off the roster see when it runs and nothing else until they enter the code." checked={special} onChange={setSpecial} />
            {special && (
                <Field label="Code" className="max-w-xs">
                    <TextInput value={code} onChange={(e) => setCode(e.target.value)} maxLength={64} autoComplete="off" className="font-mono tracking-[0.2em]" />
                </Field>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Cleared to">
                    <Select value={level} onChange={(e) => setLevel(e.target.value)}>
                        <option value="0">Everyone</option>
                        {securityClearances.filter((c) => c.level > 0).map((c) => <option key={c.id} value={c.level}>Level {c.level} · {c.name}</option>)}
                    </Select>
                </Field>
                {limitingMarkers.length > 0 && (
                    <fieldset className="flex flex-col gap-1.5 min-w-0">
                        <legend className="mb-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">Markers</legend>
                        {limitingMarkers.map((m) => (
                            <label key={m.id} className="flex items-center gap-2 text-[12.5px] text-ink-2">
                                <input type="checkbox" checked={markers.has(m.id)} onChange={() => setMarkers((prev) => { const next = new Set(prev); if (next.has(m.id)) next.delete(m.id); else next.add(m.id); return next; })} className="accent-accent" />
                                {m.code || m.name}
                            </label>
                        ))}
                    </fieldset>
                )}
            </div>
            <Switch label="Start notice in Discord" hint="A reminder 15 minutes before the start, once it is published." checked={startNotice} onChange={setStartNotice} />
            <div className="flex items-center gap-3">
                <ActionButton size="sm" loading={busy} onClick={() => { void save(); }}>Save who can see it</ActionButton>
                {note && <p role={note.tone === 'risk' ? 'alert' : 'status'} className={cx('text-[12px]', note.tone === 'risk' ? 'text-risk' : note.tone === 'warn' ? 'text-warn' : 'text-ok')} data-testid="admin-visibility-note">{note.text}</p>}
            </div>
        </section>
    );
}

/** A save on The series names every operation it could not reach (the clearance among them), never a bare Saved. */
function visibilitySavedNote(answer: unknown, occurrences: number): { tone: 'ok' | 'risk'; text: string } {
    const a = answer as Partial<UpdateSeriesAnswer> | null;
    if (!a || !Array.isArray(a.reached) || !Array.isArray(a.failed)) return { tone: 'ok', text: 'Saved.' };
    const line = seriesSaveLine({ reached: a.reached, failed: a.failed, takenOver: a.takenOver === true }, occurrences);
    return line.failed.length > 0 ? { tone: 'risk', text: `${line.said} Not saved on ${line.failed.join('; ')}` } : { tone: 'ok', text: line.said };
}

function Deputies({ operation }: { operation: HydratedOperation }) {
    const { grantRun, revokeRun } = useOperations();
    const { members, rosterState } = useMembers();
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const deputies = operation.runDeputies ?? [];
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const [error, setError] = useState<string | null>(null);
    // Who may be named a deputy is the SERVER's answer (operation:get_eligible_members' `deputy`, grant_run's own
    // verdict: can open operations, never a Client, would see this operation as its deputy), asked as the picker opens.
    const eligible = useEligiblePicks(rpcAction, 'operation:get_eligible_members', operation.id, 'deputy');
    const allowed = eligible.view.state === 'ready' ? eligible.view.ids : null;
    const term = q.trim().toLowerCase();
    const taken = new Set([...deputies.map((d) => d.userId), operation.ownerId]);
    const choices = allowed === null ? [] : members.filter((m) => allowed.has(m.id) && !taken.has(m.id) && m.id !== currentUser?.id && (!term || m.name.toLowerCase().includes(term))).slice(0, 12);
    const run = async (fn: () => Promise<unknown>) => {
        setError(null);
        try {
            await fn();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            announceDetailChanged(operation.id);
        }
    };
    return (
        <section aria-labelledby="admin-deputies-h" className={SECTION} id="admin-deputies">
            <Heading id="admin-deputies-h">RUN deputies</Heading>
            <p className="text-[12px] leading-relaxed text-dim">A deputy can take the operation live, run it and close it, without the plan or the ledger. At most {OPERATION_TEXT_LIMITS.runDeputies}.</p>
            {/* Deputies the detail could not read are said; nothing is listed, removed or added over an unknown list. */}
            {operation.runDeputiesUnavailable && <CouldntLoad what="the deputies" operationId={operation.id} />}
            {!operation.runDeputiesUnavailable && deputies.length > 0 && (
                <ul className="flex flex-col gap-2">
                    {deputies.map((d) => (
                        <li key={d.userId} className="flex items-center gap-3 rounded-[10px] border border-line bg-ground px-3 py-2">
                            <MemberChip userId={d.userId} person={{ id: d.userId, name: d.name, avatarUrl: d.avatarUrl }} density="inline" className="min-w-0 flex-1" />
                            <ActionButton variant="link" size="sm" onClick={() => { void run(() => revokeRun(operation.id, d.userId)); }} aria-label={`Remove ${d.name} as a deputy`}>Remove</ActionButton>
                        </li>
                    ))}
                </ul>
            )}
            {!operation.runDeputiesUnavailable && deputies.length < OPERATION_TEXT_LIMITS.runDeputies && (
                <Popover
                    open={open}
                    onOpenChange={(next) => { setOpen(next); if (next) eligible.ask(); }}
                    label="Add a deputy"
                    role="dialog"
                    placement="bottom-start"
                    className="w-64"
                    trigger={(t) => <ActionButton {...t} variant="ghost" size="sm" icon={<i className="fa-solid fa-user-plus" />} className="self-start">Add a deputy</ActionButton>}
                >
                    <div className="flex flex-col gap-2 p-1">
                        <TextInput type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a member" aria-label="Find a member" autoComplete="off" className="py-2" />
                        <ul className="max-h-56 overflow-y-auto flex flex-col">
                            <EligibleStatus view={eligible.view} onRetry={eligible.ask} checking="Checking who can be a deputy" failed="Couldn't check who can be a deputy." />
                            {allowed !== null && choices.length === 0 && <MemberPickEmpty rosterState={rosterState} members={members.length} none={term ? 'Nobody matches.' : 'Nobody else can be a deputy.'} />}
                            {choices.map((m) => (
                                <li key={m.id}>
                                    <button type="button" onClick={() => { setOpen(false); void run(() => grantRun(operation.id, m.id)); }} className={cx('w-full rounded-md px-2 py-1.5 text-left hover:bg-panel-2', FOCUS)}>
                                        <MemberChip userId={m.id} person={{ id: m.id, name: m.name, avatarUrl: m.avatarUrl }} density="inline" link="none" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                </Popover>
            )}
            {error && <p role="alert" className="text-[12px] text-risk">{error}</p>}
        </section>
    );
}

function Allies({ operation }: { operation: HydratedOperation }) {
    const { rpcAction } = useData();
    const { confirm } = useNotification();
    const [error, setError] = useState<string | null>(null);
    // The allies an invite may name are the partners read's (joint operations in force both ways), never the
    // context's v15 alliances.
    const partnersRead = useJointOpsPartners(true);
    const options = useMemo(() => {
        const invited = new Set((operation.alliedOrgs ?? []).map((a) => a.organizationId));
        return (partnersRead.status === 'ready' ? partnersRead.partners : [])
            .filter((p) => !invited.has(p.orgId)).map((p) => ({ orgId: p.orgId, name: p.name }));
    }, [partnersRead, operation.alliedOrgs]);
    const [pick, setPick] = useState('');
    useHoldsInput(pick !== '');
    const run = async (action: string, payload: Record<string, unknown>) => {
        setError(null);
        try {
            await rpcAction(action, { operationId: operation.id, ...payload });
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            announceDetailChanged(operation.id);
        }
    };
    const allies = operation.alliedOrgs ?? [];
    const unchecked = partnersRead.status === 'error';
    if (allies.length === 0 && options.length === 0 && !unchecked) return null;
    return (
        <section aria-labelledby="admin-allies" className={SECTION}>
            <Heading id="admin-allies">Allied orgs</Heading>
            {allies.length > 0 && (
                <ul className="flex flex-col gap-2">
                    {allies.map((a) => (
                        <li key={a.id} className="flex flex-col gap-2 rounded-[10px] border border-line bg-ground px-3 py-2" data-testid="admin-ally">
                            <div className="flex items-center gap-3">
                                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{a.withheld ? PARTNER_WITHHELD_LABEL : a.profile?.displayName ?? 'An allied org'}</span>
                                <MonoLabel size="xs" tone={a.accepted ? 'ok' : 'warn'}>{a.accepted ? 'Accepted' : 'Invited'}</MonoLabel>
                                {/* An ally withheld from this reader comes with no id: drawn as another org, nothing to act on. */}
                                {a.organizationId && <ActionButton variant="link" size="sm" onClick={() => {
                                    void confirm({ title: 'Remove this allied org?', message: 'Their members come off the operation.', confirmText: 'Remove', variant: 'danger' })
                                        .then((ok) => { if (ok) void run('operation:remove_ally', { allyOrgId: a.organizationId }); });
                                }}>Remove</ActionButton>}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {unchecked && <p className="text-[12px] text-mute" data-testid="admin-allies-unchecked">{ALLIES_UNCHECKED}</p>}
            {options.length > 0 && (
                <div className="flex flex-wrap items-end gap-2">
                    <Field label="Invite an allied org" className="min-w-[220px] flex-1">
                        <Select value={pick} onChange={(e) => setPick(e.target.value)}>
                            <option value="">Pick an ally</option>
                            {options.map((o) => <option key={o.orgId} value={o.orgId}>{o.name}</option>)}
                        </Select>
                    </Field>
                    <ActionButton variant="ghost" size="sm" disabled={!pick} onClick={() => { const id = pick; setPick(''); void run('operation:invite_ally', { allyOrgId: id }); }}>Invite</ActionButton>
                </div>
            )}
            {error && <p role="alert" className="text-[12px] text-risk">{error}</p>}
        </section>
    );
}

function DiscordPost({ operation }: { operation: HydratedOperation }) {
    const { rpcAction } = useData();
    const { discordConfig } = useConfig();
    const [channels, setChannels] = useState<Array<{ id: string; name: string; type: number }>>([]);
    const [channel, setChannel] = useState(operation.discordAnnouncementChannelId || discordConfig?.defaultOperationAnnounceChannelId || '');
    const [openedChannel] = useState(channel);
    useHoldsInput(channel !== openedChannel && channel !== (operation.discordAnnouncementChannelId ?? ''));
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<{ tone: 'ok' | 'risk'; text: string } | null>(null);
    if (!discordConfig?.clientId) return null;
    const draft = operation.status === OperationStatus.Planning;
    const load = async () => {
        try {
            const r = await rpcAction('discord:list_guild_channels', {}) as { channels?: Array<{ id: string; name: string; type: number }> } | null;
            setChannels((r?.channels ?? []).filter((c) => c.type === 0 || c.type === 5));
        } catch (e) {
            setNote({ tone: 'risk', text: opRefusalOf(e).message });
        }
    };
    const post = async () => {
        if (!channel) { setNote({ tone: 'risk', text: 'Pick a channel first.' }); return; }
        setBusy(true);
        setNote(null);
        try {
            const r = await rpcAction('operation:repost_announcement', { operationId: operation.id, channelId: channel }) as { ok?: boolean; mode?: string; error?: string } | null;
            setNote(r?.ok ? { tone: 'ok', text: r.mode === 'edited' ? 'The post was updated in place.' : 'Posted to Discord.' } : { tone: 'risk', text: r?.error ?? 'Discord did not take the post.' });
            announceDetailChanged(operation.id);
        } catch (e) {
            setNote({ tone: 'risk', text: opRefusalOf(e).message });
        } finally {
            setBusy(false);
        }
    };
    return (
        <section aria-labelledby="admin-discord" className={SECTION}>
            <Heading id="admin-discord">Discord post</Heading>
            {draft ? (
                <p className="text-[12.5px] text-dim">A draft posts nothing. Publishing sends the post the operation asked for.</p>
            ) : (
                <div className="flex flex-wrap items-end gap-2">
                    <Field label="Channel" className="min-w-[220px] flex-1">
                        <Select value={channel} onFocus={() => { if (channels.length === 0) void load(); }} onChange={(e) => setChannel(e.target.value)}>
                            {!channel && <option value="">Pick a channel</option>}
                            {channel && !channels.some((c) => c.id === channel) && <option value={channel}>The current channel</option>}
                            {channels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
                        </Select>
                    </Field>
                    <ActionButton variant="ghost" size="sm" loading={busy} icon={<i className="fa-brands fa-discord" />} onClick={() => { void post(); }}>
                        {operation.discordAnnouncementMessageId ? 'Post again' : 'Post to Discord'}
                    </ActionButton>
                </div>
            )}
            {note && <p role={note.tone === 'risk' ? 'alert' : 'status'} className={cx('text-[12px]', note.tone === 'risk' ? 'text-risk' : 'text-ok')}>{note.text}</p>}
        </section>
    );
}

function SaveAsTemplate({ operation }: { operation: HydratedOperation }) {
    const { hasPermission } = useAuth();
    const { extractTemplateFromOperation, createOperationTemplate } = useOperations();
    const [name, setName] = useState(operation.name);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<{ tone: 'ok' | 'risk'; text: string } | null>(null);
    useHoldsInput(!busy && name !== operation.name && note?.tone !== 'ok');
    if (!hasPermission('operations:create')) return null;
    const save = async () => {
        if (!name.trim()) { setNote({ tone: 'risk', text: 'Name the template.' }); return; }
        setBusy(true);
        setNote(null);
        try {
            const payload = await extractTemplateFromOperation(operation.id);
            await createOperationTemplate({ name: name.trim(), payload });
            setNote({ tone: 'ok', text: 'Saved as a template.' });
        } catch (e) {
            setNote({ tone: 'risk', text: opRefusalOf(e).message });
        } finally {
            setBusy(false);
        }
    };
    return (
        <section aria-labelledby="admin-template" className={SECTION}>
            <Heading id="admin-template">Save as a template</Heading>
            <p className="text-[12px] leading-relaxed text-dim">The phases, the rules of engagement, the comms plan and the elements with their seats. Not the people, the hulls or the log.</p>
            <div className="flex flex-wrap items-end gap-2">
                <Field label="Template name" className="min-w-[220px] flex-1">
                    <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" />
                </Field>
                <ActionButton variant="ghost" size="sm" loading={busy} icon={<i className="fa-solid fa-bookmark" />} onClick={() => { void save(); }}>Save the template</ActionButton>
            </div>
            {note && <p role={note.tone === 'risk' ? 'alert' : 'status'} className={cx('text-[12px]', note.tone === 'risk' ? 'text-risk' : 'text-ok')}>{note.text}</p>}
        </section>
    );
}

/** The record: delete a draft that never ran. Reopen is the header's command control (the Operations rework). */
function Lifecycle({ operation, abilities, onDeleted }: { operation: HydratedOperation; abilities: OpAbilities; onDeleted: () => void }) {
    const { deleteOperation } = useOperations();
    const { confirm } = useNotification();
    const [busy, setBusy] = useState<'delete' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const remove = async () => {
        const ok = await confirm({ title: `Delete ${operation.name}?`, message: 'The draft, its order and its seats go. This cannot be undone.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        setBusy('delete');
        setError(null);
        try {
            await deleteOperation(operation.id);
            onDeleted();
        } catch (e) {
            setError(opRefusalOf(e).message);
            setBusy(null);
        }
    };
    return (
        <section aria-labelledby="admin-lifecycle" className={SECTION}>
            <Heading id="admin-lifecycle">The record</Heading>
            {abilities.prelive ? (
                <div className="flex flex-wrap items-center gap-3">
                    <p className="min-w-0 flex-1 text-[12.5px] text-ink-2">An operation that never ran can be deleted.</p>
                    <ActionButton variant="danger" size="sm" loading={busy === 'delete'} onClick={() => { void remove(); }}>Delete the operation</ActionButton>
                </div>
            ) : (
                <p className="text-[12.5px] text-dim">{OPERATION_PHASE_WORDS.ran}</p>
            )}
            {error && <p role="alert" className="text-[12px] text-risk">{error}</p>}
        </section>
    );
}
