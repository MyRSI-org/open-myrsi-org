import React from 'react';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import { parseAddress } from '../../../../lib/addressable';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** An advisory: its subject through the subject chip, its severity and instruction; a partner's marked EXT. */
export default function AdvisoryRow(props: SearchRowProps) {
    const { hit } = props;
    const address = parseAddress(hit.link);
    const subjectId = address.entity?.kind === 'subject' ? address.entity.id : null;
    const kind = hit.sub.startsWith('Org') ? 'org' : 'person';
    const title = <SubjectChip subject={{ id: subjectId, handle: hit.title, kind }} density="inline" link="none" peek={false} />;
    // The severity and the instruction or reason are Intelligence (an advisory may be classified): the report's picture
    // leaves them out, as a report row's summary.
    const words = [hit.sub, hit.snippet ?? ''].filter((s) => s !== '').join(' · ');
    const line = words === '' ? '' : <span {...CLASSIFIED_MARK}>{words}</span>;
    return <SearchRow {...props} body={{ icon: 'fa-triangle-exclamation', iconTone: 'text-alert', title, line, tag: { word: hit.ext ? 'Advisory · EXT' : 'Advisory' } }} />;
}
