import React from 'react';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { canOpenConsolePage } from '../../../../lib/navManifest';
import { placeOf } from '../../../../lib/adminConsole/pages';
import { ActionButton } from '../../../shared/ui';

/**
 * Recruitment › Interview templates: the protocols moved to Admin Console › People › Interview protocols, on the
 * writers' own permission (hr:admin) beside the rest of People Ops' setup. The v15 tab is gone; this page says where
 * they are and opens them for a reader the console page opens for.
 */
export default function ProtocolsMoved() {
    const { openConsole } = useNavActions();
    const gate = useViewGateContext();
    const opens = canOpenConsolePage('people.protocols', gate);
    return (
        <div className="flex flex-col items-start gap-3 rounded-[13px] border border-line bg-panel p-5" data-testid="protocols-moved">
            <p className="text-[14px] leading-[1.55] text-ink-2">{`Interview protocols are set up in ${placeOf('people.protocols')}.`}</p>
            {opens && <ActionButton size="sm" onClick={() => openConsole('people.protocols')} className="max-md:min-h-11">Open Interview protocols</ActionButton>}
        </div>
    );
}
