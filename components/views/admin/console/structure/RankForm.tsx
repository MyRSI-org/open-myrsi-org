import React, { useRef, useState, type ReactNode } from 'react';
import { RANK_ABBREVIATION_MAX, RANK_NAME_MAX } from '../../../../../lib/structure/requirements';
import { Banner, Field, ImageField, Modal, TextInput } from '../../../../shared/ui';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { imageAddressRefusal } from '../../../../../lib/imageUrl';
import AddAnother from './AddAnother';
import type { NewRank } from './structureSaves';

/**
 * 2c's "New rank", on kit parts: a name, a short name and an insignia. No order field — a new rank goes to the bottom
 * of the ladder (the server puts it ten below the lowest) and is moved from there (the order is never typed). The rank
 * is on the ladder as soon as it is sent and saves behind the page; "Create and add another" keeps the form open for
 * the next one. A refused rank opens again from the page's own words, as it was (`draft`).
 */
export default function RankForm({ draft, report, onClose, onCreate }: {
    draft?: NewRank | null;
    /** How the saves are going, said in here while the form stays open over the page. */
    report: ReactNode;
    onClose: () => void;
    onCreate: (rank: NewRank, another: boolean) => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const [name, setName] = useState(draft?.name ?? '');
    const [short, setShort] = useState(draft?.abbreviation ?? '');
    const [icon, setIcon] = useState<string | null>(draft?.iconUrl ?? null);
    const [another, setAnother] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const nameRef = useRef<HTMLInputElement>(null);

    const create = (more: boolean) => {
        if (name.trim() === '') { setError('Name required.'); return; }
        const refused = imageAddressRefusal(icon);
        if (refused !== null) { setError(refused); return; }
        setError(null);
        onCreate({ name: name.trim(), abbreviation: short.trim() || null, iconUrl: icon }, more);
        if (!more) { onClose(); return; }
        setAnother(true);
        setName('');
        setShort('');
        setIcon(null);
        nameRef.current?.focus();
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="New rank"
            dirty={name !== '' || short !== '' || icon !== null}
            confirmDiscard={discardQuestion}
            consequence="Added at the bottom of the ladder."
            size="standard"
            onSubmit={(e) => { e.preventDefault(); create(another); }}
            footer={<AddAnother one="Create rank" repeating={another} onClose={onClose} onCreate={create} />}
        >
            <div className="flex flex-col gap-5" data-testid="rank-form">
                {another && report}
                {error && <Banner tone="risk" variant="boxed" title={error} />}
                <Field label="Name" required>
                    <TextInput ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} maxLength={RANK_NAME_MAX} autoComplete="off" />
                </Field>
                <Field label="Short name" hint={`Up to ${RANK_ABBREVIATION_MAX} characters, e.g. “Lt Cdr”.`}>
                    <TextInput value={short} onChange={(e) => setShort(e.target.value)} maxLength={RANK_ABBREVIATION_MAX} autoComplete="off" />
                </Field>
                <ImageField label="Insignia image" feature="rank" preview="square" fit="contain" value={icon} onChange={setIcon} />
            </div>
        </Modal>
    );
}
