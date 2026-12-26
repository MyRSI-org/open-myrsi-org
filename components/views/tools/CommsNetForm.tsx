import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ActionButton, Banner, Chip, Field, Modal, MonoLabel, Select, SkeletonRows, TextInput } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import AutoField from '../../shared/ui/surface/AutoField';
import type {
    CommsAccessMode, CommsAccessPreset, CommsAccessRule, CommsCarrier, CommsNet, CreateCommsNetPayload,
    OrganizationalUnit, Role,
} from '../../../types';
import {
    CARRIER_WORDS, COMMS_NET_LIMITS, COMMS_PRESETS, PRESET_WORDS, accessRuleKey, accessRuleOf, floorWords, isCommsCarrier, isCommsPreset,
} from '../../../lib/commsNets';
import {
    CARRIER_GROUPS, CARRIER_ROW_WORDS, EMPTY_DRAFT, STALE_LIST, STALE_LIST_RELOADED, baseRuleKeysOf, carrierNote, carrierSentence,
    draftOf, draftProblems, fieldPatch, fieldsFor, isEmptyPatch, listsToReload, patchFrom, refusalOf, ruleWords, sameRules, unitNameNote,
    type AccessSave, type DraftProblems, type NetDraft, type NetField, type NetPatch, type TypedNetField,
} from './commsNetsModel';
import type { DiscordChannelsRead, NetDiscordRolesRead } from '../../../lib/commsBot/shapes';
import { bindingNoteText } from '../../../lib/commsBot/words';
import { CHANNELS_UNREAD, channelHint, channelOptions } from './commsNetChannels';
import { drawnColour, MARK_FLOOR } from '../../../lib/orgTheme';
import { useDocumentGround } from '../../../hooks/useDocumentGround';

/**
 * The two nets dialogs of OPERATE › Comms › Nets: make a standing net, and one net's details
 * with its two ADVISORY lists (a record of who is expected to listen and to speak, never a gate)
 * and, beside them, the rule the server actually enforces (`floorWords`). The carrier is shown,
 * never edited. No colour field.
 */

const L = COMMS_NET_LIMITS;

// ── Make a net ───────────────────────────────────────────────────────────────────────────────────

interface CreateNetModalProps {
    /** LiveKit credentials are in: a LiveKit net can be joined. */
    livekitReady: boolean;
    onClose: () => void;
    /** Throws with the server's words on a refusal. */
    onCreate: (payload: CreateCommsNetPayload) => Promise<void>;
}

export function CreateNetModal({ livekitReady, onClose, onCreate }: CreateNetModalProps) {
    const discardQuestion = useDiscardQuestion();
    const [name, setName] = useState('');
    const [carrier, setCarrier] = useState<CommsCarrier>('livekit');
    const [problem, setProblem] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        const found = draftProblems({ ...EMPTY_DRAFT, name }, [], true).name ?? null;
        setProblem(found);
        if (found) return;
        setBusy(true);
        setError(null);
        try {
            await onCreate({ name: name.trim(), carrier });
            onClose();
        } catch (e) {
            setError(refusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="New net"
            consequence="A standing net. It stays until someone deletes it."
            dirty={name.trim() !== ''}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy}>Create net</ActionButton>
                </>
            )}
        >
            <div className="space-y-4">
                {error && <Banner tone="risk" variant="boxed" title="The net was not created." data-testid="create-net-error">{error}</Banner>}
                <Field label="Name" required error={problem ?? undefined} hint="What people call it out loud.">
                    <TextInput
                        value={name}
                        maxLength={L.nameMax}
                        autoComplete="off"
                        onChange={(e) => { setName(e.target.value); setProblem(null); }}
                        disabled={busy}
                    />
                </Field>
                <Field
                    label="Carried by"
                    hint={(
                        <>
                            {carrierSentence(carrier)}
                            {carrier === 'livekit' && !livekitReady && (
                                <span className="block mt-1 text-warn" data-testid="livekit-not-ready">
                                    LiveKit isn&apos;t set up for this org yet. Nobody can join this net until an admin adds it in the Admin console, under Connections.
                                </span>
                            )}
                        </>
                    )}
                >
                    <Select
                        value={carrier}
                        onChange={(e) => { if (isCommsCarrier(e.target.value)) setCarrier(e.target.value); }}
                        disabled={busy}
                    >
                        {CARRIER_GROUPS.map((g) => (
                            <optgroup key={g.row} label={CARRIER_ROW_WORDS[g.row]}>
                                {g.carriers.map((c) => <option key={c} value={c}>{CARRIER_WORDS[c]}</option>)}
                            </optgroup>
                        ))}
                    </Select>
                </Field>
            </div>
        </Modal>
    );
}

// ── One net's details ────────────────────────────────────────────────────────────────────────────

const FIELD_LABEL: Readonly<Record<NetField, string>> = {
    frequency: 'In-game frequency',
    callsign: 'Callsign',
    address: 'Server address',
    port: 'Port',
    url: 'Link',
    discordChannelId: 'Discord channel',
};

const FIELD_HINT: Readonly<Record<NetField, string | undefined>> = {
    frequency: 'Written down, never dialled by MyRSI.',
    callsign: undefined,
    address: 'The host name only, like ts.example.com.',
    port: undefined,
    url: 'An https:// link people can open.',
    discordChannelId: undefined,
};

const FIELD_MAX: Readonly<Record<NetField, number>> = {
    frequency: L.frequencyMax,
    callsign: L.callsignMax,
    address: L.addressMax,
    port: 5,
    url: L.urlMax,
    discordChannelId: 20,
};

const MODE_TITLE: Readonly<Record<CommsAccessMode, string>> = {
    hear: 'Expected to listen',
    speak: 'Expected to speak',
};

const MODE_HINT: Readonly<Record<CommsAccessMode, string>> = {
    hear: 'Who should have this net on.',
    speak: 'Who should talk on it. A discipline, not a gate.',
};

interface EditNetModalProps {
    /** The net as the list has it now (re-read after every refresh). */
    net: CommsNet;
    units: readonly OrganizationalUnit[];
    roles: readonly Role[];
    /**
     * The permission names an "A permission" rule may name: the server's `permissionChoices` (the
     * catalogue its rule check reads). Empty hides the preset. Never derived from `roles`: the roles
     * slice carries no grants.
     */
    permissions: readonly string[];
    /** The viewer can open the console's Units page (the unit's name and radio live there). */
    canEditUnits: boolean;
    /** The standing net this unit's net is linked to, when it is (the dock opens that one). */
    uses?: string | null;
    onClose: () => void;
    /**
     * Writes one field (never an empty patch): each short text saves itself, and Save sends the channel. Throws with the
     * server's words on a refusal.
     */
    onSaveDetails: (patch: NetPatch) => Promise<void>;
    /** Replaces one list whole, with the base it was edited from. Throws (409 STALE_LIST when that base is out of date). */
    onSaveList: (list: AccessSave) => Promise<void>;
    /** Save wrote the channel and the lists that changed (they change who hears it). */
    onSaved: (name: string) => void;
    /**
     * A field's write refused after the dialog has gone (the viewer left with it still out): its line is off screen, so the
     * editor says the server's words (a toast).
     */
    onRefusedAfterClose?: (words: string) => void;
    /** Present only for a standing LiveKit net that is not already the start net. */
    onMakeStartNet?: () => Promise<void>;
    /** Present only for a standing net (a unit's net goes with the unit's radio switch). */
    onDelete?: () => void;
    /** comms:discord_channels: the guild's channels for the channel picker. */
    readChannels: () => Promise<DiscordChannelsRead>;
    /**
     * comms:net_discord_roles: the Discord roles the role map grants this net's saved hear list (1g "Who may hear it"). Present only
     * for a viewer who holds admin:config:discord, the role map's own permission; without it the block is not drawn.
     */
    readDiscordRoles?: () => Promise<NetDiscordRolesRead>;
}

export function EditNetModal({
    net, units, roles, permissions, canEditUnits, uses, onClose, onSaveDetails, onSaveList, onSaved, onRefusedAfterClose, onMakeStartNet, onDelete,
    readChannels, readDiscordRoles,
}: EditNetModalProps) {
    const standing = net.scope === 'standing';
    const fields = fieldsFor(net.carrier);
    // The save model: the name, the purpose and the written details save themselves as they are typed; the channel and the
    // two lists change who hears the net, so they wait for Save.
    const typed = fields.filter((f) => f !== 'discordChannelId');
    const saveFields = fields.filter((f) => f === 'discordChannelId');
    // What the dialog opened on. A change is judged against this, not against a list a realtime
    // refresh swapped in underneath, so only what THIS viewer changed is sent; and each list is
    // saved with this as its base, so a save never deletes a rule this viewer did not see. A part
    // that is written becomes the new "opened on" for it.
    const [initial, setInitial] = useState<NetDraft>(() => draftOf(net));
    const [initialAccess, setInitialAccess] = useState(() => net.access);
    const [draft, setDraft] = useState<NetDraft>(initial);
    const [hear, setHear] = useState<CommsAccessRule[]>(() => [...initialAccess.hear]);
    const [speak, setSpeak] = useState<CommsAccessRule[]>(() => [...initialAccess.speak]);
    const [problems, setProblems] = useState<DraftProblems>({});
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [startBusy, setStartBusy] = useState(false);
    const [startError, setStartError] = useState<string | null>(null);

    const patch = patchFrom(initial, draft, saveFields, false);
    const hearChanged = !sameRules(initialAccess.hear, hear);
    const speakChanged = !sameRules(initialAccess.speak, speak);
    const dirty = !isEmptyPatch(patch) || hearChanged || speakChanged;

    // 409 STALE_LIST: someone changed a list while this dialog had it open, and nothing was written
    // to it. The writer re-reads the nets; when that fresh copy of this net lands (a new
    // `net.access` — `from` is the one the refused save was made from), the refused list reloads
    // from it, as what is shown and as its new base, and so does anything without an unsaved change
    // (`listsToReload`; the fields were written before any list). A list whose change was never sent
    // keeps it. The words then say what happened. Until the fresh copy lands (a re-read that failed)
    // the server's own sentence stays. Adjusted during render, not in an effect.
    const [stale, setStale] = useState<{ from: CommsNet['access']; refused: CommsAccessMode } | null>(null);
    if (stale !== null && net.access !== stale.from) {
        const reload = listsToReload(stale.refused, { hear: hearChanged, speak: speakChanged });
        const hearFresh = reload.includes('hear');
        const speakFresh = reload.includes('speak');
        setStale(null);
        if (isEmptyPatch(patch)) {
            const fresh = draftOf(net);
            setInitial(fresh);
            setDraft(fresh);
        }
        setInitialAccess({ hear: hearFresh ? net.access.hear : initialAccess.hear, speak: speakFresh ? net.access.speak : initialAccess.speak });
        if (hearFresh) setHear([...net.access.hear]);
        if (speakFresh) setSpeak([...net.access.speak]);
        setError(STALE_LIST_RELOADED);
    }

    const names = useMemo(() => ({
        units: new Map(units.map((u) => [u.id, u.name])),
        roles: new Map(roles.map((r) => [r.id, r.name])),
    }), [units, roles]);

    const confirmDiscard = useDiscardQuestion();

    // The field writes still out, each settling to whether it was written: Save and Close wait for them, and a refusal keeps
    // the dialog open with the server's words on that field's line. One refused after the dialog has gone is said by the editor.
    const fieldWritesRef = useRef(new Set<Promise<boolean>>());
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    // One field's write: checked on the page in the form's words first (nothing is sent for a bad value), then only its own
    // column, as typed (`fieldPatch`): never compared with a read, so a value typed behind a write still out always goes.
    const sendField = (k: TypedNetField, value: string): Promise<void> => {
        const write = (async () => {
            const problem = draftProblems({ ...EMPTY_DRAFT, [k]: value }, typed, standing && k === 'name')[k];
            if (problem) throw new Error(problem);
            await onSaveDetails(fieldPatch(k, value));
        })();
        const settled = write.then(() => true, (e: unknown) => {
            if (!mountedRef.current) onRefusedAfterClose?.(refusalOf(e).message);
            return false;
        });
        fieldWritesRef.current.add(settled);
        void settled.then(() => { fieldWritesRef.current.delete(settled); });
        return write;
    };

    /** Waits for every field write still out (a value queued behind one goes when it lands); false when one was refused. */
    const settleFields = async (): Promise<boolean> => {
        let written = true;
        while (fieldWritesRef.current.size > 0) {
            const answers = await Promise.all([...fieldWritesRef.current]);
            if (answers.includes(false)) written = false;
        }
        return written;
    };

    // Close (and Esc, the backdrop, the X) waits for the fields: a refused one keeps the dialog open, its words on its line.
    const close = async () => {
        if ((await settleFields()) && mountedRef.current) onClose();
    };

    const submit = async () => {
        const found = draftProblems(draft, saveFields, false);
        setProblems(found);
        if (Object.keys(found).length > 0) return;
        if (fieldWritesRef.current.size > 0) {
            setBusy(true);
            const written = await settleFields();
            setBusy(false);
            if (!written) return;
        }
        if (!dirty) {
            onClose();
            return;
        }
        // The channel first, then each list that changed, one at a time: a refusal stops the Save
        // there, and the dialog knows which list was refused and which were never sent.
        const lists: AccessSave[] = [];
        if (hearChanged) lists.push({ mode: 'hear', rules: hear, baseRuleKeys: baseRuleKeysOf(initialAccess.hear) });
        if (speakChanged) lists.push({ mode: 'speak', rules: speak, baseRuleKeys: baseRuleKeysOf(initialAccess.speak) });
        const from = net.access;
        let sending: CommsAccessMode | null = null;
        setBusy(true);
        setError(null);
        setStale(null);
        try {
            if (!isEmptyPatch(patch)) {
                await onSaveDetails(patch);
                // Written: the fields are judged against what the server now holds.
                setInitial(draft);
            }
            for (const list of lists) {
                sending = list.mode;
                await onSaveList(list);
                // Written: what was sent is this list's base now (a second Save never reads it as stale).
                setInitialAccess((prev) => (list.mode === 'hear' ? { ...prev, hear: list.rules } : { ...prev, speak: list.rules }));
                sending = null;
            }
            onSaved(net.name);
            onClose();
        } catch (e) {
            const r = refusalOf(e);
            setError(r.message);
            if (r.code === STALE_LIST && sending !== null) setStale({ from, refused: sending });
        } finally {
            setBusy(false);
        }
    };

    // "Delete net" leaves this dialog: unsaved changes get the same question as closing it.
    const requestDelete = async () => {
        if (!onDelete) return;
        if (dirty && !(await confirmDiscard())) return;
        onDelete();
    };

    const makeStartNet = async () => {
        if (!onMakeStartNet) return;
        setStartBusy(true);
        setStartError(null);
        try {
            await onMakeStartNet();
        } catch (e) {
            setStartError(refusalOf(e).message);
        } finally {
            setStartBusy(false);
        }
    };

    const whoId = useId();

    return (
        <Modal
            open
            onClose={() => { void close(); }}
            size="wide"
            eyebrow={standing ? 'Standing net' : 'Unit net'}
            title={net.name}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            onSubmit={() => { void submit(); }}
            data-testid="edit-net"
            footer={(
                <>
                    {onDelete && (
                        <span className="mr-auto">
                            <ActionButton variant="danger" onClick={() => { void requestDelete(); }} disabled={busy}>Delete net</ActionButton>
                        </span>
                    )}
                    <ActionButton variant="ghost" onClick={() => { void close(); }} disabled={busy}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy}>Save</ActionButton>
                </>
            )}
        >
            <div className="space-y-5">
                {error && <Banner tone="risk" variant="boxed" title="Not everything was saved." data-testid="edit-net-error">{error}</Banner>}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {standing ? (
                        // A rename is one write, on Enter or leaving the field: a bound Discord channel's topic follows each name
                        // write, and Discord takes two topic edits per channel per ten minutes (lib/commsBot/bindings.ts).
                        <AutoField label="Name" required record={net.key} value={net.name} hint="What people call it out loud." maxLength={L.nameMax} sendOn="leave" send={(value) => sendField('name', value)} />
                    ) : (
                        <div className="flex flex-col gap-1.5">
                            <MonoLabel as="div" size="md">Name</MonoLabel>
                            <p className="text-[13px] text-ink">{net.name}</p>
                            <p className="text-[12px] text-mute" data-testid="unit-name-note">{unitNameNote(net, uses, canEditUnits)}</p>
                        </div>
                    )}
                    <div className="flex flex-col gap-1.5">
                        <MonoLabel as="div" size="md">Carried by</MonoLabel>
                        <p className="text-[13px] text-ink" data-testid="net-carrier">{CARRIER_WORDS[net.carrier]}</p>
                        <p className="text-[12px] text-mute" data-testid="net-carrier-note">{carrierNote(net)}</p>
                    </div>
                </div>

                {uses && (
                    <p className="text-[12.5px] text-mute" data-testid="net-uses">
                        This unit is linked to {uses}, so its members&apos; radios open on {uses}.
                    </p>
                )}

                <AutoField label="Purpose" record={net.key} value={net.purpose ?? ''} hint="One line: what the net is for." maxLength={L.purposeMax} send={(value) => sendField('purpose', value)} />

                {fields.includes('discordChannelId') && (
                    <ChannelPicker
                        net={net}
                        name={net.name}
                        value={draft.discordChannelId}
                        error={problems.discordChannelId}
                        disabled={busy}
                        readChannels={readChannels}
                        readDiscordRoles={readDiscordRoles}
                        roleNames={names.roles}
                        hearChanged={hearChanged}
                        onChange={(v) => {
                            setDraft((d) => ({ ...d, discordChannelId: v }));
                            setProblems((p) => {
                                if (!p.discordChannelId) return p;
                                const next = { ...p };
                                delete next.discordChannelId;
                                return next;
                            });
                        }}
                    />
                )}

                {typed.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {typed.map((f) => (
                            <AutoField
                                key={f}
                                label={FIELD_LABEL[f]}
                                hint={FIELD_HINT[f]}
                                record={net.key}
                                value={draftOf(net)[f]}
                                maxLength={FIELD_MAX[f]}
                                send={(value) => sendField(f as Exclude<NetField, 'discordChannelId'>, value)}
                            />
                        ))}
                    </div>
                )}

                {standing && net.carrier === 'livekit' && (
                    <div className="flex flex-wrap items-center gap-3" data-testid="start-net">
                        {net.isStartNet ? (
                            <>
                                <Chip size="sm" tone="accent">Start net</Chip>
                                <span className="text-[12.5px] text-ink-2">The radio opens on this net when someone turns it on.</span>
                            </>
                        ) : onMakeStartNet ? (
                            <>
                                <ActionButton variant="ghost" size="sm" onClick={() => { void makeStartNet(); }} loading={startBusy}>
                                    Make this the start net
                                </ActionButton>
                                <span className="text-[12px] text-mute">The radio opens on the start net when someone turns it on.</span>
                            </>
                        ) : null}
                        {startError && <p role="alert" className="basis-full text-[12px] text-risk">{startError}</p>}
                    </div>
                )}

                <section aria-labelledby={whoId} className="space-y-4 border-t border-line-2 pt-5">
                    <div>
                        <MonoLabel as="h3" id={whoId} size="md" tone="accent">Who&apos;s expected on this net</MonoLabel>
                        <p className="mt-1.5 text-[12.5px] text-mute">
                            These lists are a record, not a gate. They don&apos;t let anyone in or keep anyone out.
                        </p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <AccessList mode="hear" rules={hear} onChange={setHear} units={units} roles={roles} permissions={permissions} names={names} disabled={busy} />
                        <AccessList mode="speak" rules={speak} onChange={setSpeak} units={units} roles={roles} permissions={permissions} names={names} disabled={busy} />
                    </div>
                    <div className="rounded-lg border border-line-2 bg-ground-2/60 px-3.5 py-3" data-testid="net-floor">
                        <MonoLabel as="div" size="xs">Who can join</MonoLabel>
                        {/* MyRSI gates only the LiveKit rooms it mints for; any other carrier decides for itself. */}
                        <p className="mt-1 text-[12.5px] text-ink-2">{floorWords(net.scope, net.carrier)}</p>
                    </div>
                </section>
            </div>
        </Modal>
    );
}

// ── The Discord channel ─────────────────────────────────────────

type ChannelsState = { status: 'loading' } | { status: 'read'; read: DiscordChannelsRead } | { status: 'failed' };

/**
 * 1g's three blocks: the channel, picked from the guild's channels the bot lists (never typed), in their categories; who can join
 * (the floor below states it); and, on a Discord voice net while the bot is on, the note the channel carries. A channel another net
 * carries is not offered (one channel per net, one net per channel); the server refuses it in words anyway.
 */
function ChannelPicker({ net, name, value, error, disabled, readChannels, readDiscordRoles, roleNames, hearChanged, onChange }: {
    net: CommsNet;
    name: string;
    value: string;
    error: string | undefined;
    disabled: boolean;
    readChannels: () => Promise<DiscordChannelsRead>;
    readDiscordRoles: (() => Promise<NetDiscordRolesRead>) | undefined;
    roleNames: ReadonlyMap<number, string>;
    hearChanged: boolean;
    onChange: (channelId: string) => void;
}) {
    const [state, setState] = useState<ChannelsState>({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);
    // Read on open and on Try again, never because the reader's identity changed.
    const readRef = useRef(readChannels);
    useEffect(() => { readRef.current = readChannels; });
    useEffect(() => {
        let live = true;
        readRef.current().then(
            (read) => { if (live) setState({ status: 'read', read }); },
            () => { if (live) setState({ status: 'failed' }); },
        );
        return () => { live = false; };
    }, [attempt]);
    const again = useCallback(() => {
        setState({ status: 'loading' });
        setAttempt((n) => n + 1);
    }, []);

    const read = state.status === 'read' ? state.read : null;
    const options = read !== null && read.ok ? channelOptions(read, net, value) : null;
    const botOn = read !== null && read.ok ? read.botOn : null;
    const words = state.status === 'failed' ? CHANNELS_UNREAD : read !== null && !read.ok ? read.words : null;
    const retry = state.status === 'failed' || (read !== null && !read.ok && read.reason === 'unread');
    const picked = options?.groups.some((g) => g.channels.some((c) => c.id === value)) === true;

    return (
        <div className="flex flex-col gap-4" data-testid="net-channel">
            <Field label={FIELD_LABEL.discordChannelId} error={error} hint={channelHint(net.carrier, botOn)}>
                {options !== null ? (
                    <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} data-testid="channel-picker">
                        <option value="">No channel</option>
                        {options.unknown !== null && <option value={options.unknown}>A channel MyRSI can&apos;t find</option>}
                        {options.groups.map((g) => (
                            g.label === null
                                ? g.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)
                                : (
                                    <optgroup key={g.key} label={g.label}>
                                        {g.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                    </optgroup>
                                )
                        ))}
                    </Select>
                ) : words !== null ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[44px]" data-testid="channel-unread">
                        <span className="text-[12.5px] text-warn">{words}</span>
                        {retry && <ActionButton variant="link" size="sm" onClick={again} disabled={disabled}>Try again</ActionButton>}
                    </div>
                ) : (
                    <SkeletonRows rows={1} bar="h-11 rounded-[8px]" label="Reading your Discord server" delay={SKELETON_DELAY_MS} data-testid="channel-loading" />
                )}
            </Field>
            {value !== '' && readDiscordRoles && <WhoMayHear read={readDiscordRoles} roleNames={roleNames} hearChanged={hearChanged} disabled={disabled} />}
            {net.carrier === 'discord_voice' && botOn === true && picked && (
                <div className="rounded-lg border border-line-2 bg-ground-2/60 px-3.5 py-3" data-testid="channel-note">
                    <MonoLabel as="div" size="xs" tone="accent">The channel describes itself</MonoLabel>
                    <p className="mt-1 text-[12.5px] text-ink-2">{bindingNoteText(name)}</p>
                    <p className="mt-1 text-[12px] text-mute">Posted in the channel&apos;s chat when you save.</p>
                </div>
            )}
        </div>
    );
}

// ── Who may hear it ─────────────────────────────────────────────────────────────

type RolesState = { status: 'loading' } | { status: 'read'; read: NetDiscordRolesRead } | { status: 'failed' };

/**
 * On a net with a Discord channel: each role on the saved hear list and the Discord role the org's role map grants it, synced
 * when that Discord role is on the guild's role list. Read on open and on Try again (admin:config:discord with comms:manage).
 */
function WhoMayHear({ read, roleNames, hearChanged, disabled }: {
    read: () => Promise<NetDiscordRolesRead>;
    roleNames: ReadonlyMap<number, string>;
    hearChanged: boolean;
    disabled: boolean;
}) {
    const [state, setState] = useState<RolesState>({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);
    const readRef = useRef(read);
    // A Discord role's dot: Discord's colour drawn for the ground the page wears (lib/orgTheme.ts drawnColour).
    const ground = useDocumentGround();
    useEffect(() => { readRef.current = read; });
    useEffect(() => {
        let live = true;
        readRef.current().then(
            (r) => { if (live) setState({ status: 'read', read: r }); },
            () => { if (live) setState({ status: 'failed' }); },
        );
        return () => { live = false; };
    }, [attempt]);
    const again = useCallback(() => {
        setState({ status: 'loading' });
        setAttempt((n) => n + 1);
    }, []);
    const roles = state.status === 'read' ? state.read.roles : null;

    return (
        <div className="rounded-lg border border-line-2 bg-ground-2/60 px-3.5 py-3" data-testid="net-who-hears">
            <MonoLabel as="div" size="xs" tone="accent">Who may hear it</MonoLabel>
            {state.status === 'loading' && <SkeletonRows rows={2} bar="h-11 rounded-lg" label="Reading the Discord role map" delay={SKELETON_DELAY_MS} className="mt-1" />}
            {state.status === 'failed' && (
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[44px]">
                    <span className="text-[12.5px] text-warn">MyRSI couldn&apos;t read the Discord role map.</span>
                    <ActionButton variant="link" size="sm" onClick={again} disabled={disabled}>Try again</ActionButton>
                </div>
            )}
            {roles !== null && roles.length === 0 && (
                <p className="mt-1 text-[12.5px] text-ink-2">No named role is expected to listen, so no Discord role is mapped to this net.</p>
            )}
            {roles !== null && roles.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1.5" aria-label="Discord roles for this net">
                    {roles.map((r) => {
                        // Synced roles by name (one line a name), the unsynced ones, which carry no name, counted on one line.
                        const named = [...new Map(r.discord.flatMap((d) => (d.synced && d.name !== null ? [[d.name, d] as const] : []))).values()];
                        const unsynced = r.discord.filter((d) => !d.synced).length;
                        return (
                            <li key={r.roleId} className="flex min-h-11 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-line bg-well px-3 py-2">
                                <i className="fa-solid fa-user-shield text-[11px] text-accent" aria-hidden="true" />
                                <span className="text-[12.5px] text-ink">{roleNames.get(r.roleId) ?? 'A role'}</span>
                                <span className="ml-auto flex flex-wrap items-center gap-2">
                                    {r.discord.length === 0 && <span className="text-[12px] text-mute">No Discord role</span>}
                                    {named.map((d) => (
                                        <span key={d.name} className="inline-flex items-center gap-1.5 text-[12px] text-ink-2">
                                            {d.color !== null && <span className="size-2 rounded-full" style={{ backgroundColor: drawnColour(d.color, ground, MARK_FLOOR) ?? undefined }} aria-hidden="true" />}
                                            {d.name}
                                            <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.1em] text-ok">Synced</span>
                                        </span>
                                    ))}
                                    {unsynced > 0 && (
                                        <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-2">
                                            {unsynced === 1 ? 'A Discord role' : `${unsynced} Discord roles`}
                                            <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.1em] text-warn">Not synced</span>
                                        </span>
                                    )}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
            {hearChanged && roles !== null && <p className="mt-1.5 text-[12px] text-mute">As the list was last saved.</p>}
            <p className="mt-1.5 text-[12px] text-mute">MyRSI gives members their role&apos;s mapped Discord role. Discord&apos;s channel permissions decide who can join.</p>
        </div>
    );
}

// ── One advisory list ────────────────────────────────────────────────────────────────────────────

interface AccessListProps {
    mode: CommsAccessMode;
    rules: CommsAccessRule[];
    onChange: (rules: CommsAccessRule[]) => void;
    units: readonly OrganizationalUnit[];
    roles: readonly Role[];
    /** The permissions a rule may name (the server's `permissionChoices`): a picker, never free text. */
    permissions: readonly string[];
    names: { units: ReadonlyMap<number, string>; roles: ReadonlyMap<number, string> };
    disabled: boolean;
}

function AccessList({ mode, rules, onChange, units, roles, permissions, names, disabled }: AccessListProps) {
    const labelId = useId();
    const title = MODE_TITLE[mode];
    // Hide, don't disable: a preset with nothing to pick from is not offered (a viewer without the
    // roles slice has no roles; a nets read without the catalogue has no permissions).
    const presets = COMMS_PRESETS.filter((p) => (p === 'unit' ? units.length > 0
        : p === 'role' ? roles.length > 0
            : p === 'permission' ? permissions.length > 0
                : true));
    const [chosenPreset, setChosenPreset] = useState<CommsAccessPreset>('everyone');
    const preset: CommsAccessPreset = presets.includes(chosenPreset) ? chosenPreset : 'everyone';
    const [unitId, setUnitId] = useState('');
    const [roleId, setRoleId] = useState('');
    const [permission, setPermission] = useState('');
    const [problem, setProblem] = useState<string | null>(null);

    const add = () => {
        const candidate: Record<string, unknown> = { preset };
        if (preset === 'unit') candidate.unitId = unitId ? Number(unitId) : undefined;
        if (preset === 'role') candidate.roleId = roleId ? Number(roleId) : undefined;
        if (preset === 'permission') candidate.permission = permissions.includes(permission) ? permission : undefined;
        const rule = accessRuleOf(candidate);
        if (!rule) {
            setProblem(preset === 'unit' ? 'Pick a unit.' : preset === 'role' ? 'Pick a role.' : 'Pick a permission.');
            return;
        }
        if (rules.some((r) => accessRuleKey(r) === accessRuleKey(rule))) {
            setProblem('That is already on the list.');
            return;
        }
        onChange([...rules, rule]);
        setProblem(null);
    };

    return (
        <div role="group" aria-labelledby={labelId} className="flex flex-col gap-2" data-testid={`access-${mode}`}>
            <MonoLabel as="div" id={labelId} size="md">{title}</MonoLabel>
            <p className="text-[12px] text-mute">{MODE_HINT[mode]}</p>
            {rules.length === 0 ? (
                <p className="text-[12.5px] text-dim">Nobody listed.</p>
            ) : (
                <ul className="flex flex-wrap gap-1.5" aria-label={title}>
                    {rules.map((r) => {
                        const words = ruleWords(r, names);
                        return (
                            <li key={accessRuleKey(r)} className="inline-flex items-center gap-1 rounded-[6px] border border-line bg-well pl-2.5 pr-1 py-1 text-[12px] text-ink-2">
                                <span className={r.preset === 'permission' ? 'font-mono' : undefined}>{words}</span>
                                <button
                                    type="button"
                                    onClick={() => onChange(rules.filter((x) => accessRuleKey(x) !== accessRuleKey(r)))}
                                    disabled={disabled}
                                    aria-label={`Remove ${words} from ${title.toLowerCase()}`}
                                    className="size-6 inline-flex items-center justify-center rounded-md text-dim hover:text-ink hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                >
                                    <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
            <div className="flex flex-wrap items-center gap-2">
                <Select
                    aria-label={`Add to ${title.toLowerCase()}`}
                    value={preset}
                    onChange={(e) => { if (isCommsPreset(e.target.value)) setChosenPreset(e.target.value); setProblem(null); }}
                    disabled={disabled}
                    className="w-auto py-2"
                >
                    {presets.map((p) => <option key={p} value={p}>{PRESET_WORDS[p]}</option>)}
                </Select>
                {preset === 'unit' && (
                    <Select aria-label="Unit" value={unitId} onChange={(e) => { setUnitId(e.target.value); setProblem(null); }} disabled={disabled} className="w-auto py-2">
                        <option value="">Pick a unit</option>
                        {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </Select>
                )}
                {preset === 'role' && (
                    <Select aria-label="Role" value={roleId} onChange={(e) => { setRoleId(e.target.value); setProblem(null); }} disabled={disabled} className="w-auto py-2">
                        <option value="">Pick a role</option>
                        {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </Select>
                )}
                {preset === 'permission' && (
                    <Select aria-label="Permission" value={permission} onChange={(e) => { setPermission(e.target.value); setProblem(null); }} disabled={disabled} className="w-auto max-w-full py-2 font-mono">
                        <option value="">Pick a permission</option>
                        {permissions.map((p) => <option key={p} value={p}>{p}</option>)}
                    </Select>
                )}
                <ActionButton variant="ghost" size="sm" onClick={add} disabled={disabled}>Add</ActionButton>
            </div>
            {problem && <p role="alert" className="text-[12px] text-risk">{problem}</p>}
        </div>
    );
}
