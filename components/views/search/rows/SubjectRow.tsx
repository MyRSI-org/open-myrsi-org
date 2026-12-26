import React from 'react';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A subject on file: the subject chip, never a handle drawn by hand; an open advisory in its own colour. */
export default function SubjectRow(props: SearchRowProps) {
    const { hit } = props;
    const kind = /^org\b/i.test(hit.sub) ? 'org' : 'person';
    const lead = (
        <span className="col-span-2 min-w-0">
            <SubjectChip subject={{ id: hit.id, handle: hit.title, kind, meta: hit.sub || null }} density="row" link="none" peek={false} />
        </span>
    );
    const advisory = hit.marks?.includes('advisory') === true;
    return <SearchRow {...props} body={{ icon: 'fa-eye', iconTone: 'text-alert', lead, tag: advisory ? { word: 'Advisory', status: true } : { word: 'Subject' } }} />;
}
