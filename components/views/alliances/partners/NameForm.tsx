import React, { useState } from 'react';
import { ActionButton, Field, Select, TextInput } from '../../../shared/ui';
import { LINK_KINDS, type LinkPartner } from '../../../../lib/link/types';
import { KIND_WORDS } from '../shared/linkWords';
import type { Act } from './AllyCards';

/** What a partner is called here, and what it is to us. Neither leaves this server. */
export default function NameForm({ p, act }: { p: LinkPartner; act: Act }) {
    const [label, setLabel] = useState(p.label);
    const [type, setType] = useState(p.type);
    const changed = label.trim() !== p.label || type !== p.type;
    return (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void act.act('save', 'alliance:change_partner', { partnerId: p.id, label, type }, 'Saved.'); }}>
            <Field label="Display name"><TextInput value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} /></Field>
            <Field label="Relation">
                <Select value={type} onChange={(e) => setType(e.target.value)}>{LINK_KINDS.map((k) => <option key={k} value={k}>{KIND_WORDS[k]}</option>)}</Select>
            </Field>
            {changed && <ActionButton variant="primary" size="sm" type="submit" className="self-start max-md:min-h-11" loading={act.busy === 'save'} disabled={act.busy !== null || label.trim() === ''}>Save</ActionButton>}
        </form>
    );
}
