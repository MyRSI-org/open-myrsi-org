import React from 'react';
import { safeExternalHref } from '../../../lib/linkUrl';
import MonoLabel from '../../shared/ui/surface/MonoLabel';

/** The host a link goes to, so the reader sees where it leads before they follow it. */
function hostOf(href: string): string {
    try { return new URL(href).hostname.replace(/^www\./, ''); } catch { return 'link'; }
}

/** A record's evidence, each link opened in its own tab with no referrer; an address that is not a web address is not a link. */
export default function EvidenceLinks({ urls, className = '' }: { urls: readonly string[]; className?: string }) {
    const links = urls.map((u) => safeExternalHref(u)).filter((h): h is string => !!h);
    if (links.length === 0) return null;
    return (
        <p className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] ${className}`} data-testid="record-evidence">
            <MonoLabel size="xs" tone="faint" className="tracking-[0.08em]">Evidence</MonoLabel>
            {links.map((href, i) => (
                <a key={href} href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline-offset-2 hover:underline focus-visible:underline">
                    {`${i + 1}. ${hostOf(href)}`}
                    <span className="sr-only"> (opens in a new tab)</span>
                </a>
            ))}
        </p>
    );
}
