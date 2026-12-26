import React, { useEffect, useId, useState } from 'react';
import type { OfficeGrantChangePreviewRead, OfficeGrantsEditorOffice, OfficeGrantsEditorRead } from '../../../../../../lib/officeGrantContracts';
import { useData } from '../../../../../../contexts/DataContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import { ActionButton, Panel } from '../../../../../shared/ui';
import { refusalCode, refusalWords } from '../../people/refusal';
import {
    NAMED_TAG, OFFICE_GRANT_MAX, OFFICE_STALE_WORDS, PERMISSIONS, SEAT_POWER_ROWS, apexAfter, countWords, landChange, nameDiff, namedState, officeKey, officeOffer, rebaseDraft, wordsFor,
    type EditorHolds,
} from './officeGrantsModel';
import PermissionPicker from './PermissionPicker';
import { ChangeLine, ChangeRail, GrantRow, PeopleDiff, PowerRow, RailLayout, StateLine, type PersonChange } from './parts';
import SectionHead from '../../../../../shared/ui/surface/SectionHead';

/**
 * One office's named permissions: what it carries now (its permissions, and its seat powers read-only beside them, edited
 * with the office itself), an editor that picks ONLY from the org's released list (and only what this editor may hand
 * out: the delegation rule at the office writer), the diff in named people before Save (`gov:preview_office_grants`), and
 * the save through `gov:update_position { permissionsGranted }` alone, with the list it loaded (`baseNamed`): a list
 * another editor changed in between is a 409, never silently undone; a list read again under an open draft (a realtime
 * re-read, or the 409's) carries the editor's OWN change onto it and says so, so the save's base is never moved under a
 * draft that would undo someone else's change. A name no longer released is shown as giving nothing and can be taken off;
 * a never-grantable name is never offered. Every refusal is the server's words (OFFICE_GRANT_REFUSED, the delegation 403,
 * the 409).
 */

type Load<T> = { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error'; words: string };

export default function OfficeGrantEditor({ office, editor, holds, onSaved, onPowers }: {
    office: OfficeGrantsEditorOffice;
    editor: OfficeGrantsEditorRead;
    holds: EditorHolds;
    /** Read the list again (after a save, or a refusal that says the office moved). */
    onSaved: () => Promise<void>;
    /** Open the office itself (Structure › Government) to change its powers; absent for a viewer who cannot. */
    onPowers?: () => void;
}) {
    const id = useId();
    const { rpcAction } = useData();
    const { addToast } = useNotification();

    // The draft follows the office until the editor changes it. A re-read under an edit (another editor's save relayed, or
    // the 409's re-read) carries the editor's OWN change onto the list read now, and says the office moved: the draft is
    // never kept against an older list, since the save sends the list read now as its base and would undo what moved.
    const [draft, setDraft] = useState<string[]>(office.named);
    const [syncedTo, setSyncedTo] = useState<string[]>(office.named);
    const [staleNote, setStaleNote] = useState(false);
    if (office.named !== syncedTo) {
        setSyncedTo(office.named);
        const own = nameDiff(syncedTo, draft);
        if (own.added.length + own.removed.length === 0) setDraft(office.named);
        else {
            const rebased = rebaseDraft(syncedTo, draft, office.named);
            setDraft(rebased.draft);
            if (rebased.moved) setStaleNote(true);
        }
    }
    const diff = nameDiff(office.named, draft);
    const changed = diff.added.length + diff.removed.length > 0;
    // A 409 asks for the change to be previewed again even when the office read back the same (`epoch`): Save waits on it.
    const [epoch, setEpoch] = useState(0);
    const key = `${officeKey(office.id, draft)}@${[...office.named].sort().join(',')}#${epoch}`;

    const [preview, setPreview] = useState<{ key: string; load: Load<OfficeGrantChangePreviewRead> } | null>(null);
    useEffect(() => {
        if (!changed) return undefined;
        let cancelled = false;
        const body = { positionId: office.id, permissions: [...draft] };
        const timer = window.setTimeout(() => {
            void (async () => {
                if (cancelled) return;
                setPreview({ key, load: { status: 'loading' } });
                try {
                    const data = landChange(await rpcAction('gov:preview_office_grants', body));
                    if (!cancelled) setPreview({ key, load: data ? { status: 'ok', data } : { status: 'error', words: 'Couldn’t work out what this changes.' } });
                } catch (e) {
                    if (!cancelled) setPreview({ key, load: { status: 'error', words: refusalWords(e, 'Couldn’t work out what this changes.') } });
                }
            })();
        }, 300);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [changed, key, office.id, draft, rpcAction]);

    const p = preview && preview.key === key && preview.load.status === 'ok' ? preview.load.data : null;
    const [picker, setPicker] = useState(false);
    const [saving, setSaving] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const toggle = (name: string) => {
        setRefusal(null);
        setStaleNote(false);
        setDraft((d) => {
            if (d.includes(name)) return d.filter((n) => n !== name);
            return d.length >= OFFICE_GRANT_MAX ? d : [...d, name];
        });
    };

    const save = async () => {
        if (!changed || !p || saving) return;
        setSaving(true);
        setRefusal(null);
        try {
            // The office's named permissions ALONE (no other office field rides this save), with the list this editor
            // loaded: the writer refuses (409) when the office carries anything else by now.
            await rpcAction('gov:update_position', { positionId: office.id, updates: { permissionsGranted: [...draft] }, baseNamed: [...office.named] });
            addToast('Saved', null, '', { variant: 'success', description: `${office.name} carries the new list now.` });
            setStaleNote(false);
            setPreview(null);
            await onSaved();
        } catch (e) {
            if (refusalCode(e) === 'STALE_PREVIEW') {
                setStaleNote(true);
                setPreview(null);
                await onSaved();
                setEpoch((n) => n + 1);
            } else {
                setRefusal(refusalWords(e, 'Not saved. Try again.'));
            }
        } finally {
            setSaving(false);
        }
    };

    const discard = () => { setDraft(office.named); setPreview(null); setRefusal(null); setStaleNote(false); };

    const labelOf = (name: string): string => {
        const released = editor.released.find((r) => r.name === name);
        return released ? wordsFor(released) : (editor.labels[name] ?? name);
    };
    const offer = officeOffer(editor, draft, holds);
    const offerAll = [...editor.released.filter((r) => draft.includes(r.name)), ...offer];
    const releasedEmpty = editor.released.length === 0;
    const shown = [...draft, ...diff.removed];
    const powers = SEAT_POWER_ROWS.filter((r) => office.powers?.[r.key] === true);
    const willBeApex = apexAfter(office, draft);
    const people: PersonChange[] = p ? p.members.map((m) => ({
        userId: m.userId,
        name: m.name,
        gains: m.gains.map((g) => ({ words: labelOf(g) })),
        loses: m.loses.map((g) => ({ words: labelOf(g) })),
    })) : [];
    const canSave = changed && p !== null && !saving;
    const changedCount = diff.added.length + diff.removed.length;
    const affected = p && p.seated !== null ? people.length : null;
    const previewState = !changed ? { status: 'idle' as const }
        : preview?.key === key && preview.load.status === 'error' ? { status: 'error' as const, words: preview.load.words }
            : p ? { status: 'ok' as const } : { status: 'loading' as const };
    // Nothing left to add: say the one reason it is so.
    const notOnIt = editor.released.filter((r) => !draft.includes(r.name));
    const nothingToAdd = notOnIt.length === 0
        ? 'Everything offices may give is on this office already.'
        : !holds.editorIsAdmin && holds.roleGrants === null
            ? 'Couldn’t check what your role has, so only taking a permission off is offered.'
            : 'Your role doesn’t have the rest of what offices may give, so it isn’t offered.';

    const rail = (
        <ChangeRail
            idBase={`${id}-office-rail`}
            prefix="office"
            changed={changedCount}
            changes={(
                <>
                    {diff.added.map((n) => <ChangeLine key={`+${n}`} kind="added">{labelOf(n)}</ChangeLine>)}
                    {diff.removed.map((n) => <ChangeLine key={`-${n}`} kind="removed">{labelOf(n)}</ChangeLine>)}
                </>
            )}
            emptyHint="Add a permission or take one off. Who it changes shows here before you save."
            preview={previewState}
            affected={affected}
            refusal={refusal}
            canSave={canSave}
            saving={saving}
            onSave={() => { void save(); }}
            onDiscard={discard}
            footnote="A save takes effect at once for whoever holds it."
        >
            {staleNote && <StateLine icon="fa-rotate" tone="warn" testId="office-stale">{OFFICE_STALE_WORDS}</StateLine>}
            {p && !p.live && <StateLine icon="fa-power-off" testId="office-preview-not-live">Offices give no permissions here right now, so this changes nothing for anyone yet.</StateLine>}
            {p && p.live && p.seated === null && <StateLine icon="fa-circle-exclamation" tone="warn" testId="office-preview-unread">Couldn’t check who holds it, so nobody is named here.</StateLine>}
            {p && p.live && p.seated === 0 && <StateLine icon="fa-chair" testId="office-preview-empty">Nobody holds this office, so nobody gains or loses anything now.</StateLine>}
            {p && p.live && p.seated !== null && p.seated > 0 && people.length === 0 && <StateLine icon="fa-circle-check" testId="office-preview-nobody">Nobody gains or loses anything: whoever holds it already has these another way.</StateLine>}
            {people.length > 0 && <PeopleDiff people={people} testId="office-preview-people" />}
            {p?.saturated && p.seated !== null && <StateLine icon="fa-triangle-exclamation" tone="warn" testId="office-preview-saturated">Some holders may be missing here: there are more offices or seats than one preview reads.</StateLine>}
        </ChangeRail>
    );

    return (
        <div data-testid="office-grant-editor" data-office={office.id}>
            <RailLayout rail={rail} changed={changedCount} affected={affected} sheetTitle={`${office.name} · your changes`} prefix="office">
                {(!editor.grantsEnabled || !editor.governmentOn) && (
                    <StateLine icon="fa-power-off" tone="warn" testId="office-grants-off">
                        {!editor.governmentOn
                            ? 'Government is off, so offices give nothing right now. What this office names gives nothing until Government is back on.'
                            : 'Offices don’t grant permissions here right now. What this office names gives nothing until they do.'}
                    </StateLine>
                )}

                <Panel
                    as="section"
                    aria-labelledby={`${id}-carries`}
                    padding="none"
                    header={<SectionHead as="h3" size="sm" id={`${id}-carries`} title="What it carries" chip={<span className="text-[12px] tabular-nums text-mute" data-testid="office-count">{countWords(draft.length, OFFICE_GRANT_MAX, PERMISSIONS)}</span>} />}
                >
                    {shown.length === 0 && powers.length === 0 ? (
                        <p className="px-4 py-4 text-[13px] text-mute md:px-6">It carries no permissions and no powers.</p>
                    ) : (
                        <ul className="divide-y divide-line-2" data-testid="office-carries-list">
                            {shown.map((n) => {
                                const removed = diff.removed.includes(n);
                                return (
                                    <GrantRow
                                        key={n}
                                        words={labelOf(n)}
                                        name={n}
                                        tag={NAMED_TAG[namedState(n, editor)]}
                                        change={removed ? 'removed' : diff.added.includes(n) ? 'added' : null}
                                        onRemove={() => toggle(n)}
                                        restore={removed}
                                        removeLabel={removed ? `Put ${labelOf(n)} back` : `Take ${labelOf(n)} off ${office.name}`}
                                    />
                                );
                            })}
                            {powers.map((r) => <PowerRow key={r.key} power={r.key} icon={r.icon} words={r.words} />)}
                        </ul>
                    )}
                    <div className="flex flex-col gap-2.5 border-t border-line-2 px-4 py-3 md:px-6">
                        {(offer.length > 0 && draft.length < OFFICE_GRANT_MAX) || (powers.length > 0 && onPowers) ? (
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                                {offer.length > 0 && draft.length < OFFICE_GRANT_MAX && (
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11 max-md:w-full max-md:justify-center" icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} onClick={() => setPicker(true)} data-testid="office-add">
                                        Add permissions
                                    </ActionButton>
                                )}
                                {powers.length > 0 && onPowers && (
                                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onPowers} trailing={<i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />} data-testid="office-change-powers">
                                        Change its powers on the Government page
                                    </ActionButton>
                                )}
                            </div>
                        ) : null}
                        {releasedEmpty && (
                            <StateLine icon="fa-lock" testId="office-nothing-released">Nothing has been released for offices yet, so there is nothing to add. Whoever manages permission sets chooses what offices may give.</StateLine>
                        )}
                        {!releasedEmpty && offer.length === 0 && draft.length < OFFICE_GRANT_MAX && (
                            <StateLine icon="fa-circle-info" testId="office-nothing-to-add">{nothingToAdd}</StateLine>
                        )}
                        {draft.length >= OFFICE_GRANT_MAX && <StateLine icon="fa-circle-info" tone="warn">{`An office carries at most ${OFFICE_GRANT_MAX} permissions.`}</StateLine>}
                        {willBeApex && (
                            <StateLine icon="fa-shield-halved" testId="office-apex">
                                {office.apex || office.apexByPowers
                                    ? 'A seat with power: only a government administrator seats or unseats whoever holds it.'
                                    : 'Naming a permission makes this a seat with power: from then on only a government administrator seats or unseats whoever holds it.'}
                            </StateLine>
                        )}
                    </div>
                </Panel>

                {picker && (
                    <PermissionPicker
                        open
                        title={`Add to ${office.name}`}
                        consequence="Only what offices may give is listed. Nothing changes until you save."
                        options={offerAll}
                        chosen={new Set(draft)}
                        max={OFFICE_GRANT_MAX}
                        limited={!holds.editorIsAdmin}
                        onToggle={toggle}
                        onClose={() => setPicker(false)}
                    />
                )}
            </RailLayout>
        </div>
    );
}
