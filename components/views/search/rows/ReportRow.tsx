import React from 'react';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import { parseAddress } from '../../../../lib/addressable';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A report: its subject through the subject chip, the words of its summary; a partner's report marked EXT. */
export default function ReportRow(props: SearchRowProps) {
    const { hit } = props;
    const address = parseAddress(hit.link);
    const subjectId = address.entity?.kind === 'subject' ? address.entity.id : null;
    const kind = /\borg/i.test(hit.sub) ? 'org' : 'person';
    const title = <SubjectChip subject={{ id: subjectId, handle: hit.title, kind }} density="inline" link="none" peek={false} />;
    // The summary's words are Intelligence: the report's picture leaves them out.
    const words = [hit.sub, hit.snippet ?? ''].filter((s) => s !== '').join(' · ');
    const line = words === '' ? '' : <span {...CLASSIFIED_MARK}>{words}</span>;
    return <SearchRow {...props} body={{ icon: 'fa-file-shield', iconTone: 'text-alert', title, line, tag: { word: hit.ext ? 'Report · EXT' : 'Report' } }} />;
}
