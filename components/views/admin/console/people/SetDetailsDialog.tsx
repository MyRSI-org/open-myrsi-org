import React, { useState } from 'react';
import type { Role } from '../../../../../types';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { ActionButton, Field, Modal, TextArea, TextInput } from '../../../../shared/ui';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { refusalWords } from './refusal';

/**
 * A permission set's name and one-line description (1h's Create · the pencil). A system set keeps its name — the
 * four are proper nouns and the server refuses a rename — so only its description is offered. The words are the
 * console's: a permission SET, never a role.
 */
export default function SetDetailsDialog({ set, onClose }: { set: Pick<Role, 'id' | 'name' | 'description' | 'is_system'> | null; onClose: () => void }) {
    const { addRole, updateRole } = useMembers();
    const { addToast } = useNotification();
    const discardQuestion = useDiscardQuestion();
    const [name, setName] = useState(set?.name ?? '');
    const [description, setDescription] = useState(set?.description ?? '');
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);
    const creating = set === null;
    const system = set?.is_system === true;

    const save = async () => {
        if (!name.trim()) return;
        setBusy(true);
        setRefused(null);
        try {
            if (creating) await addRole({ name: name.trim(), description: description.trim() });
            else await updateRole({ id: set.id, name: system ? set.name : name.trim(), description: description.trim() });
            addToast(creating ? 'Permission set created' : 'Saved', null, '', { variant: 'success' });
            onClose();
        } catch (e) {
            setRefused(refusalWords(e, 'Not saved. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={creating ? 'New permission set' : `${set.name} · details`}
            dirty={name !== (set?.name ?? '') || description !== (set?.description ?? '')}
            confirmDiscard={discardQuestion}
            consequence={creating ? 'It starts with no permissions. Give it some in the editor.' : undefined}
            size="standard"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy} disabled={!name.trim()}>{creating ? 'Create' : 'Save'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                {system ? (
                    <p className="text-[13px] text-mute">{`${set?.name} is a system set: its name stays.`}</p>
                ) : (
                    <Field label="Name">
                        <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
                    </Field>
                )}
                <Field label="What it is for" hint="One line, shown under its name in the list.">
                    <TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
                </Field>
                {refused !== null && <p role="alert" className="text-[12.5px] text-risk">{refused}</p>}
            </div>
        </Modal>
    );
}
