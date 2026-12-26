import React, { useMemo, useState } from 'react';
import { useData } from '../../../../../../contexts/DataContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import type { GovStructureBranch } from '../../../../../../lib/governmentReads';
import { ActionButton, Banner, Field, Modal, TextArea, TextInput } from '../../../../../shared/ui';
import { useDiscardQuestion } from '../../../../../shared/useDiscardQuestion';
import ChoiceCard from '../../../../../shared/ui/surface/ChoiceCard';
import { refusalWords } from '../structureModel';
import { BRANCH_KINDS, NO_GLYPH, glyphChoices } from './governmentConsoleModel';

/**
 * A branch, made or changed (1c): its name, its kind (a legislative branch seats a member once, 022's chamber rule), its
 * description and its icon (None clears it). An edit sends only what changed; a description the page could not read is
 * sent only when typed. No place is sent for a new branch: the server puts it last. Every refusal is the server's words
 * (turning a branch legislative while a member holds two of its seats is one).
 */
export type BranchFormTarget = { mode: 'create' } | { mode: 'edit'; branch: GovStructureBranch; description: string | null };

interface BranchFormProps {
    target: BranchFormTarget;
    onClose: () => void;
    onSaved: () => void | Promise<void>;
}

type Kind = typeof BRANCH_KINDS[number]['value'];
const NAME_MAX = 100;

export default function BranchForm({ target, onClose, onSaved }: BranchFormProps) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const editing = target.mode === 'edit' ? target.branch : null;
    const start = useMemo(() => ({
        name: editing?.name ?? '',
        kind: (BRANCH_KINDS.find((k) => k.value === editing?.branchType)?.value ?? 'Custom') as Kind,
        description: target.mode === 'edit' ? target.description ?? '' : '',
        icon: editing?.icon ?? '',
    }), [editing, target]);
    const [d, setD] = useState(start);
    const [touchedDescription, setTouchedDescription] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [tried, setTried] = useState(false);
    const nameProblem = d.name.trim() === '' ? 'A branch needs a name.' : null;
    const glyphs = glyphChoices(d.icon);
    const unknownDescription = target.mode === 'edit' && target.description === null;

    const save = async () => {
        setTried(true);
        if (nameProblem) return;
        const all = { name: d.name.trim(), branchType: d.kind, description: d.description.trim(), icon: d.icon };
        setSaving(true);
        setError(null);
        try {
            if (editing) {
                const updates: Record<string, unknown> = {};
                if (all.name !== start.name.trim()) updates.name = all.name;
                if (all.branchType !== start.kind) updates.branchType = all.branchType;
                if ((touchedDescription || !unknownDescription) && all.description !== start.description.trim()) updates.description = all.description;
                if (all.icon !== start.icon) updates.icon = all.icon;
                if (Object.keys(updates).length > 0) await rpcAction('gov:update_branch', { branchId: editing.id, updates });
                addToast(`Saved ${all.name}`, null, '', { variant: 'success' });
            } else {
                await rpcAction('gov:create_branch', { branchData: all });
                addToast(`Created ${all.name}`, null, '', { variant: 'success' });
            }
            await onSaved();
        } catch (err) {
            setError(refusalWords(err, 'The branch was not saved. Try again.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={editing ? `Edit ${editing.name}` : 'New branch'}
            eyebrow={editing ? 'Branch' : undefined}
            size="standard"
            dirty={JSON.stringify(d) !== JSON.stringify(start)}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} className="max-md:min-h-11">Cancel</ActionButton>
                    <ActionButton type="submit" loading={saving} className="max-md:min-h-11" data-testid="branch-form-save">{editing ? 'Save the branch' : 'Create the branch'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="branch-form">
                <Field label="Name" required error={tried ? nameProblem : null}>
                    <TextInput value={d.name} onChange={(e) => setD((x) => ({ ...x, name: e.target.value }))} maxLength={NAME_MAX} placeholder="Senate" autoComplete="off" data-testid="branch-form-name" />
                </Field>
                <ChoiceCard
                    name="branch-kind"
                    legend="Kind"
                    legendStyle="label"
                    variant="chip"
                    chipCase="sentence"
                    options={BRANCH_KINDS.map((k) => ({ value: k.value, title: k.label }))}
                    value={d.kind}
                    onChange={(v) => setD((x) => ({ ...x, kind: v }))}
                />
                <p className="-mt-3 text-[12.5px] text-mute">{BRANCH_KINDS.find((k) => k.value === d.kind)?.hint}</p>
                <Field label="Description" hint={unknownDescription && !touchedDescription ? 'Its description couldn\'t be read. Type one to replace it.' : undefined}>
                    <TextArea value={d.description} onChange={(e) => { setTouchedDescription(true); setD((x) => ({ ...x, description: e.target.value })); }} rows={2} maxLength={1000} />
                </Field>
                <ChoiceCard
                    name="branch-glyph"
                    legend="Icon"
                    legendStyle="label"
                    variant="chip"
                    chipCase="sentence"
                    options={glyphs.map((g) => ({ ...g, title: g.icon ? <span className="sr-only">{g.title}</span> : g.title }))}
                    value={d.icon || NO_GLYPH}
                    onChange={(v) => setD((x) => ({ ...x, icon: v === NO_GLYPH ? '' : v }))}
                />
                {error && <Banner tone="risk" variant="boxed" title={error} data-testid="branch-form-error" />}
            </div>
        </Modal>
    );
}
