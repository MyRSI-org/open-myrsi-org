import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { CataloguedPermission, OfficePolicyPreviewRead, OfficePolicyRead } from '../../../../../../lib/officeGrantContracts';
import { useAuth } from '../../../../../../contexts/AuthContext';
import { useData } from '../../../../../../contexts/DataContext';
import { useMembers } from '../../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import { ActionButton, Chip, Panel, Switch } from '../../../../../shared/ui';
import ConsoleSkeleton from '../../shell/ConsoleSkeleton';
import { useConsoleRead } from '../../shell/useConsoleRead';
import { refusalCode, refusalWords } from '../../people/refusal';
import { systemSetIds } from '../../people/peopleModel';
import {
    ON_THE_LIST, OFFICE_POLICY_RELEASED_MAX, STALE_POLICY_WORDS, countWords, landPolicy, landPolicyPreview, nameDiff, policyChanged, policyKey, releaseOffer, turnOnRefused,
    wordsFor, wordsList, type EditorHolds, type PolicyDraft,
} from './officeGrantsModel';
import PermissionPicker from './PermissionPicker';
import { ChangeLine, ChangeRail, CouldNotCheck, GrantRow, PeopleDiff, RailLayout, StateLine, type PersonChange } from './parts';
import SectionHead from '../../../../../shared/ui/surface/SectionHead';

/**
 *   read     `office_grant_policy` (the switch, the list, its version, whether Government is on), and the permission
 *            catalogue in its words and groups (the editor's own permission set's details, `admin:get_role_details`,
 *            which also gives the editor's ROLE grants exactly: the delegation rule's input);
 *   offer    the catalogue less never-grantable and retired names; a name may be added only when the editor's role holds
 *            it exactly, or they hold the system Admin role by id (the server's delegation rule, mirrored; it decides);
 *   preview  every change, the switch included, is previewed in named people before Save
 *            (`admin:preview_office_grant_policy`), and Save sends the preview's version
 *            (`admin:update_office_grant_policy`); a 409 STALE_PREVIEW reads the policy again, keeps the draft, previews it
 *            against what is stored now and says so; every refusal is the server's words.
 */

type Load<T> = { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error'; words: string };

interface Catalogue { all: CataloguedPermission[]; roleGrants: ReadonlySet<string> }

export default function PolicyBlock({ onSaved }: { onSaved?: () => void }) {
    const id = useId();
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { roles, getRoleDetails } = useMembers();
    const { addToast } = useNotification();
    const { read, retry } = useConsoleRead('office_grant_policy', landPolicy);
    const stored = read.status === 'ok' ? read.data : null;

    // The catalogue (words and groups) and the editor's own role grants, exactly: from their permission set's details.
    const [catalogue, setCatalogue] = useState<Load<Catalogue>>({ status: 'loading' });
    const [catalogueTry, setCatalogueTry] = useState(0);
    const roleId = currentUser?.roleId;
    useEffect(() => {
        if (typeof roleId !== 'number') return undefined;
        let cancelled = false;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            try {
                const d = await getRoleDetails(roleId);
                if (cancelled) return;
                const all = [...d.allPermissions].sort((a, b) => a.id - b.id)
                    .map((p) => ({ name: p.name, label: p.description?.trim() || null, category: p.category?.trim() || null }));
                setCatalogue({ status: 'ok', data: { all, roleGrants: new Set(d.role.permissions) } });
            } catch (e) {
                if (!cancelled) setCatalogue({ status: 'error', words: refusalWords(e, 'Couldn’t read the permission catalogue.') });
            }
        })();
        return () => { cancelled = true; };
    }, [roleId, getRoleDetails, catalogueTry]);

    const editorIsAdmin = typeof roleId === 'number' && systemSetIds(roles).admin === roleId;
    const holds: EditorHolds = useMemo(() => ({
        editorIsAdmin,
        roleGrants: catalogue.status === 'ok' ? catalogue.data.roleGrants : null,
    }), [editorIsAdmin, catalogue]);

    // The draft follows what is stored until the editor changes it; a re-read under an edit keeps the edit.
    const [draft, setDraft] = useState<PolicyDraft | null>(null);
    const [syncedTo, setSyncedTo] = useState<OfficePolicyRead | null>(null);
    if (stored && stored !== syncedTo) {
        setSyncedTo(stored);
        if (draft === null || syncedTo === null || !policyChanged(syncedTo, draft)) setDraft({ grantsEnabled: stored.grantsEnabled, released: stored.released });
    }
    const changed = stored !== null && draft !== null && policyChanged(stored, draft);
    // A preview answers one draft against one stored version: a re-read previews the same draft again.
    const storedVersion = stored?.baseVersion ?? '';
    // A 409 asks for the draft to be previewed again even when the re-read shows the same version (`epoch`).
    const [epoch, setEpoch] = useState(0);
    const draftKey = draft ? `${policyKey(draft)}@${storedVersion}#${epoch}` : '';

    // The preview: every change, a beat after the last one.
    const [preview, setPreview] = useState<{ key: string; load: Load<OfficePolicyPreviewRead> } | null>(null);
    useEffect(() => {
        if (!changed || !draft) return undefined;
        let cancelled = false;
        const key = draftKey;
        const body = { grantsEnabled: draft.grantsEnabled, released: [...draft.released] };
        const timer = window.setTimeout(() => {
            void (async () => {
                if (cancelled) return;
                setPreview({ key, load: { status: 'loading' } });
                try {
                    const data = landPolicyPreview(await rpcAction('admin:preview_office_grant_policy', body));
                    if (!cancelled) setPreview({ key, load: data ? { status: 'ok', data } : { status: 'error', words: 'Couldn’t work out what this changes.' } });
                } catch (e) {
                    if (!cancelled) setPreview({ key, load: { status: 'error', words: refusalWords(e, 'Couldn’t work out what this changes.') } });
                }
            })();
        }, 300);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [changed, draft, draftKey, storedVersion, rpcAction]);

    const p = preview && preview.key === draftKey && preview.load.status === 'ok' ? preview.load.data : null;
    const previewCurrent = p !== null && stored !== null && p.baseVersion === stored.baseVersion;
    const refusedOnTurnOn = stored && draft ? turnOnRefused(stored, draft, holds) : [];
    // The role's grants could not be read: a non-Admin is told that, never that their role lacks each name.
    const roleUnknown = !holds.editorIsAdmin && holds.roleGrants === null;

    const [picker, setPicker] = useState(false);
    const [saving, setSaving] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [staleNote, setStaleNote] = useState(false);

    // A preview answered against another version than the one read (another tab saved; the policy has no realtime): read
    // the policy again, once for that answer, and say so. The draft stays and is previewed against what is stored now.
    const mismatch = p !== null && stored !== null && !previewCurrent ? `${draftKey}|${p.baseVersion}` : null;
    const [reReadFor, setReReadFor] = useState<string | null>(null);
    if (mismatch !== null && mismatch !== reReadFor) {
        setReReadFor(mismatch);
        setStaleNote(true);
    }
    useEffect(() => {
        if (reReadFor !== null) void retry();
    }, [reReadFor, retry]);

    const toggle = useCallback((name: string) => {
        setRefusal(null);
        setStaleNote(false);
        setDraft((d) => {
            if (!d) return d;
            const on = d.released.includes(name);
            if (!on && d.released.length >= OFFICE_POLICY_RELEASED_MAX) return d;
            return { ...d, released: on ? d.released.filter((n) => n !== name) : [...d.released, name] };
        });
    }, []);

    const save = async () => {
        if (!draft || !previewCurrent || !p || saving) return;
        setSaving(true);
        setRefusal(null);
        try {
            await rpcAction('admin:update_office_grant_policy', { grantsEnabled: draft.grantsEnabled, released: [...draft.released], baseVersion: p.baseVersion });
            addToast('Office policy saved', null, '', { variant: 'success', description: 'It takes effect at once.' });
            setStaleNote(false);
            setPreview(null);
            await retry();
            onSaved?.();
        } catch (e) {
            if (refusalCode(e) === 'STALE_PREVIEW') {
                // Read the policy again; the draft stays and is previewed against what is stored now.
                setStaleNote(true);
                setPreview(null);
                await retry();
                setEpoch((n) => n + 1);
            } else {
                setRefusal(refusalWords(e, 'Not saved. Try again.'));
            }
        } finally {
            setSaving(false);
        }
    };

    const discard = () => {
        if (!stored) return;
        setDraft({ grantsEnabled: stored.grantsEnabled, released: stored.released });
        setPreview(null);
        setRefusal(null);
        setStaleNote(false);
    };

    const head = (
        <SectionHead
            as="h3"
            size="sm"
            id={`${id}-policy`}
            title="What offices may give"
            // What is saved, said only while the switch below shows a change (the switch says it otherwise).
            chip={stored && draft && draft.grantsEnabled !== stored.grantsEnabled
                ? <Chip size="sm" tone="neutral" data-testid="policy-state">{stored.grantsEnabled ? 'On now' : 'Off now'}</Chip>
                : undefined}
        />
    );

    if (read.status === 'loading' || (catalogue.status === 'loading' && typeof roleId === 'number')) {
        return <Panel as="section" aria-labelledby={`${id}-policy`} header={head} padding="md" data-testid="policy-block"><ConsoleSkeleton rows={4} /></Panel>;
    }
    if (read.status === 'error' || !stored || !draft) {
        return (
            <Panel as="section" aria-labelledby={`${id}-policy`} header={head} padding="md" data-testid="policy-block">
                <CouldNotCheck words="Couldn't read the office policy." onRetry={() => { void retry(); }} />
            </Panel>
        );
    }

    const words = new Map((catalogue.status === 'ok' ? catalogue.data.all : []).map((c) => [c.name, wordsFor(c)]));
    const wordOf = (n: string) => words.get(n) ?? n;
    const diff = nameDiff(stored.released, draft.released);
    const shownNames = [...draft.released, ...diff.removed];
    const offer = catalogue.status === 'ok' ? releaseOffer(catalogue.data.all, draft.released, holds) : [];
    const canAdd = offer.some((o) => !draft.released.includes(o.name));
    const people: PersonChange[] = p
        ? p.members
            .map((m) => ({
                userId: m.userId,
                name: m.name,
                gains: m.gains.filter((g) => g.isNew).map((g) => ({ words: wordOf(g.permission), via: wordsList(g.offices.map((o) => o.name), 2) })),
                loses: m.loses.map((g) => ({ words: wordOf(g.permission), via: wordsList(g.offices.map((o) => o.name), 2) })),
            }))
            .filter((m) => m.gains.length > 0 || m.loses.length > 0)
        : [];
    const keeping = p ? p.members.length - people.length : 0;
    const canSave = changed && previewCurrent && refusedOnTurnOn.length === 0 && !saving;
    const switchMoved = draft.grantsEnabled !== stored.grantsEnabled;
    const changedCount = changed ? (switchMoved ? 1 : 0) + diff.added.length + diff.removed.length : 0;
    const affected = p && previewCurrent ? people.length : null;
    const previewState = !changed ? { status: 'idle' as const }
        : preview?.key === draftKey && preview.load.status === 'error' ? { status: 'error' as const, words: preview.load.words }
            : p ? { status: 'ok' as const } : { status: 'loading' as const };
    const limited = !holds.editorIsAdmin && catalogue.status === 'ok';

    const rail = (
        <ChangeRail
            idBase={`${id}-policy-rail`}
            prefix="policy"
            changed={changedCount}
            changes={(
                <>
                    {switchMoved && <ChangeLine kind="switch">{draft.grantsEnabled ? 'Offices will grant permissions' : 'Offices will stop granting permissions'}</ChangeLine>}
                    {diff.added.map((n) => <ChangeLine key={`+${n}`} kind="added">{wordOf(n)}</ChangeLine>)}
                    {diff.removed.map((n) => <ChangeLine key={`-${n}`} kind="removed">{wordOf(n)}</ChangeLine>)}
                </>
            )}
            emptyHint="Switch offices on or off, or change the list. Who it changes shows here before you save."
            preview={previewState}
            affected={affected}
            refusal={refusal}
            canSave={canSave}
            saving={saving}
            onSave={() => { void save(); }}
            onDiscard={discard}
            footnote="A save takes effect at once for every office."
        >
            {staleNote && <StateLine icon="fa-rotate" tone="warn" testId="policy-stale">{STALE_POLICY_WORDS}</StateLine>}
            {p && !p.governmentOn && <StateLine icon="fa-landmark" testId="policy-preview-government-off">Government is off, so this changes nothing for anyone now. It applies once Government is back on.</StateLine>}
            {p && p.governmentOn && people.length === 0 && <StateLine icon="fa-circle-check" testId="policy-preview-nobody">Nobody gains or loses anything.</StateLine>}
            {p && people.length > 0 && <PeopleDiff people={people} testId="policy-preview-people" />}
            {p && keeping > 0 && people.length > 0 && <p className="text-[12px] text-mute">{keeping === 1 ? '1 other member keeps what their offices give them now.' : `${keeping} other members keep what their offices give them now.`}</p>}
            {p && p.saturated && <StateLine icon="fa-triangle-exclamation" tone="warn" testId="policy-preview-saturated">Some members may be missing here: there are more offices or seats than one preview reads.</StateLine>}
        </ChangeRail>
    );

    return (
        <RailLayout rail={rail} changed={changedCount} affected={affected} sheetTitle="What offices may give · your changes" prefix="policy">
            <Panel as="section" aria-labelledby={`${id}-policy`} header={head} padding="none" data-testid="policy-block">
                <div className="flex flex-col divide-y divide-line-2">
                    <div className="px-4 py-4 md:px-6">
                        <Switch
                            layout="title"
                            label="Offices grant permissions"
                            consequence={switchMoved ? 'Takes effect when you save.' : undefined}
                            checked={draft.grantsEnabled}
                            onChange={(next) => { setRefusal(null); setStaleNote(false); setDraft({ ...draft, grantsEnabled: next }); }}
                        />
                        {!stored.governmentOn && (
                            <div className="mt-3"><StateLine icon="fa-landmark" tone="warn" testId="policy-government-off">Government is off, so offices give nothing right now, whatever this says.</StateLine></div>
                        )}
                    </div>

                    <div className="px-4 py-4 md:px-6" data-testid="policy-released">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <h4 className="text-[13.5px] font-semibold text-ink">Permissions offices may give</h4>
                            <span className="text-[12px] tabular-nums text-mute" data-testid="policy-count">{countWords(draft.released.length, OFFICE_POLICY_RELEASED_MAX, ON_THE_LIST)}</span>
                        </div>
                        {shownNames.length === 0 ? (
                            <p className="mt-2 text-[13px] text-mute">Nothing yet. Offices give nothing until a permission is on this list.</p>
                        ) : (
                            <ul className="mt-3 overflow-hidden divide-y divide-line-2 border-y border-line bg-well/40 max-md:-mx-4 md:rounded-[11px] md:border">
                                {shownNames.map((n) => {
                                    const removed = diff.removed.includes(n);
                                    return (
                                        <GrantRow
                                            key={n}
                                            words={wordOf(n)}
                                            name={n}
                                            change={removed ? 'removed' : diff.added.includes(n) ? 'added' : null}
                                            onRemove={() => toggle(n)}
                                            restore={removed}
                                            removeLabel={removed ? `Put ${wordOf(n)} back` : `Take ${wordOf(n)} off the list`}
                                        />
                                    );
                                })}
                            </ul>
                        )}
                        {canAdd && (
                            <ActionButton variant="ghost" size="sm" className="mt-3 max-md:min-h-11 max-md:w-full max-md:justify-center" icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} onClick={() => setPicker(true)} data-testid="policy-add">
                                Add permissions
                            </ActionButton>
                        )}
                        {catalogue.status === 'error' && (
                            <div className="mt-2"><CouldNotCheck words={catalogue.words} onRetry={() => { setCatalogue({ status: 'loading' }); setCatalogueTry((n) => n + 1); }} /></div>
                        )}
                        {refusedOnTurnOn.length > 0 && (
                            <div className="mt-3">
                                <StateLine icon="fa-hand" tone="warn" testId="policy-turn-on-refused">
                                    {roleUnknown
                                        ? `Couldn't check what your role has, so you can't let offices give ${wordsList(refusedOnTurnOn.map(wordOf))} yet.`
                                        : `Your role doesn't have ${wordsList(refusedOnTurnOn.map(wordOf))}, so you can't let offices give it. Take it off the list, or ask someone whose role has it.`}
                                </StateLine>
                            </div>
                        )}
                    </div>
                </div>

                {picker && catalogue.status === 'ok' && (
                    <PermissionPicker
                        open
                        title="Permissions offices may give"
                        consequence="Only what is on this list can be named on an office. Nothing changes until you save."
                        options={offer}
                        chosen={new Set(draft.released)}
                        max={OFFICE_POLICY_RELEASED_MAX}
                        limited={limited}
                        onToggle={toggle}
                        onClose={() => setPicker(false)}
                    />
                )}
            </Panel>
        </RailLayout>
    );
}
