import React from 'react';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A person: the member chip at row density, from the roster when it holds them; the handle in mono at the right. */
export default function MemberRow(props: SearchRowProps) {
    const { hit } = props;
    const id = Number(hit.id);
    const lead = (
        <span className="col-span-2 min-w-0">
            <MemberChip
                userId={Number.isSafeInteger(id) ? id : undefined}
                person={{ id: Number.isSafeInteger(id) ? id : 0, name: hit.title }}
                density="row"
                link="none"
                peek={false}
            />
        </span>
    );
    return <SearchRow {...props} body={{ icon: 'fa-users', iconTone: 'text-ok', lead, tag: hit.mono ? { word: hit.mono, mono: true } : null, when: false }} />;
}
