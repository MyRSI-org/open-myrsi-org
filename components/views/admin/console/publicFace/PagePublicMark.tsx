import React, { useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { ActionButton } from '../../../../shared/ui';

/**
 * Branding's header row: "Page public at <host>" with its dot while the public page is on, and "Open the page" in a new tab.
 * Nothing while the page is off: the address shows the sign-in card then, and there is no page to open.
 */
export default function PagePublicMark() {
    const { publicPageConfig } = useConfig();
    const [origin] = useState(() => (typeof window !== 'undefined' ? window.location.origin : ''));
    const [host] = useState(() => (typeof window !== 'undefined' ? window.location.host : ''));
    if (publicPageConfig?.enabled !== true || !origin) return null;
    return (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="page-public-mark">
            <span className="inline-flex items-center gap-2 text-[12.5px] text-mute">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-ok" />
                {'Page public at '}<span className="font-mono text-[12px] text-ink-2">{host}</span>
            </span>
            <ActionButton
                variant="ghost"
                size="sm"
                href={`${origin}/`}
                target="_blank"
                rel="noopener noreferrer"
                className="max-md:min-h-11"
                trailing={<i className="fa-solid fa-arrow-up-right-from-square text-[10px]" aria-hidden="true" />}
            >
                Open the page
            </ActionButton>
        </span>
    );
}
