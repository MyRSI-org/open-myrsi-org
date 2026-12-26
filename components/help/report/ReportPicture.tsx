import React from 'react';
import type { ReportFrameView } from '../../../lib/support/frames';

/**
 * A report's picture where it is read (My reports, Member reports). Shown: the redacted picture, opening full size in a new
 * tab (its URL lives 15 minutes). Otherwise the server's words for why not: a screen this reader can't open, deleted 90 days
 * after the report closed, or couldn't load. No URL ever reaches a reader the server withheld it from.
 */
export default function ReportPicture({ frame }: { frame: ReportFrameView }) {
    if (frame.state === 'shown') {
        return (
            <a href={frame.url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-md border border-line bg-well" data-report-picture="">
                <img src={frame.url} alt="The redacted picture sent with this report" className="block h-auto max-h-[360px] w-full object-contain" />
            </a>
        );
    }
    return <p className="m-0 text-[11.5px] leading-[1.45] text-mute" data-report-picture-words={frame.state}>{frame.words}</p>;
}
