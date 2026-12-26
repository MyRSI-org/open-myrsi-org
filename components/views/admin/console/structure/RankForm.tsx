import React, { useState } from 'react';
import { RANK_ABBREVIATION_MAX, RANK_NAME_MAX } from '../../../../../lib/structure/requirements';
import { ActionButton, Banner, Field, ImageField, Modal, TextInput } from '../../../../shared/ui';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { imageAddressRefusal } from '../../../../../lib/imageUrl';
import { refusalWords } from './structureModel';

/**
 * 2c's "New rank", on kit parts: a name, a short name and an insignia. No order field — a new rank goes to the bottom
 * of the ladder (the server puts it ten below the lowest) and is moved from there (the order is never typed).
 */
export interface NewRank { name: string; abbreviation: string | null; iconUrl: string | null }

export default function RankForm({ onClose, onCreate }: { onClose: () => void; onCreate: (rank: NewRank) => Promise<void> }) {
    const discardQuestion = useDiscardQuestion();
    const [name, setName] = useState('');
    const [short, setShort] = useState('');
    const [icon, setIcon] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const submit = async () => {
        if (name.trim() === '') { setError('A rank needs a name.'); return; }
        const refused = imageAddressRefusal(icon);
        if (refused !== null) { setError(refused); return; }
        setSaving(true);
        setError(null);
        try {
            await onCreate({ name: name.trim(), abbreviation: short.trim() || null, iconUrl: icon });
            onClose();
        } catch (err) {
            setError(refusalWords(err, 'The rank was not made. Try again.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="New rank"
            dirty={name !== '' || short !== '' || icon !== null}
            confirmDiscard={discardQuestion}
            consequence="It goes to the bottom of the ladder; move it up from there."
            size="standard"
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={saving}>Create rank</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="rank-form">
                {error && <Banner tone="risk" variant="boxed" title={error} />}
                <Field label="Name" required>
                    <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={RANK_NAME_MAX} autoComplete="off" />
                </Field>
                <Field label="Short name" hint={`Up to ${RANK_ABBREVIATION_MAX} characters, like “Lt Cdr”.`}>
                    <TextInput value={short} onChange={(e) => setShort(e.target.value)} maxLength={RANK_ABBREVIATION_MAX} autoComplete="off" />
                </Field>
                <ImageField label="Insignia image" feature="rank" preview="square" fit="contain" value={icon} onChange={setIcon} />
            </div>
        </Modal>
    );
}
