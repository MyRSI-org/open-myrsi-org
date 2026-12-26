import React, { useMemo, useState } from 'react';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { conversionWords, urlConversions } from './wikiAuthoringModel';

/**
 * The conversion offer. Web links in the words that point at one of this app's records (`parseAddress` on a same-origin
 * address naming a page, an operation, a member, a unit, a hull, a subject or a request) are offered as link nodes: "3
 * links here point at records. Convert them?". Offered, never automatic: nothing changes until the writer taps Convert,
 * and Not now keeps the web links for this editing session.
 */
export interface WikiUrlConversionProps {
    doc: unknown;
    origin: string;
    onConvert: () => void;
}

export default function WikiUrlConversion({ doc, origin, onConvert }: WikiUrlConversionProps) {
    const [dismissed, setDismissed] = useState(false);
    const found = useMemo(() => urlConversions(doc, origin), [doc, origin]);
    if (dismissed || found.length === 0) return null;
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line-2 bg-well px-3 py-2 text-[12.5px] text-ink-2" data-wiki-conversion={found.length}>
            <i className="fa-solid fa-link text-accent" aria-hidden="true" />
            <span>{conversionWords(found.length)}</span>
            <span className="flex items-center gap-2">
                <ActionButton variant="ghost" size="sm" onClick={onConvert}>Convert</ActionButton>
                <ActionButton variant="ghost" size="sm" onClick={() => setDismissed(true)}>Not now</ActionButton>
            </span>
        </div>
    );
}
