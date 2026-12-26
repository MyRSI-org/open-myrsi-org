import React from 'react';
import { ActionButton } from '../../shared/ui';
import type { NetCallCard } from '../../../types';
import { DOCK_WORDS } from '../../../lib/voiceDock';
import { eamClock } from '../../../lib/eam';

/**
 * An all-stations call, pinned on its net in the dock. It stays for two hours (the server stops listing it) or
 * until this browser says Got it.
 */
export interface CallPinProps {
    call: NetCallCard;
    /** Said when the pin is not drawn inside its net's row (the member no longer holds that net). */
    showNet?: boolean;
    timezone?: string | null;
    onGotIt: (id: string) => void;
}

const CallPin: React.FC<CallPinProps> = ({ call, showNet = false, timezone, onGotIt }) => (
    <div data-testid="call-pin" className="radio-card rounded-[8px] border border-warn/35 bg-warn/6 px-3 py-2.5 flex flex-col gap-1.5" role="status">
        <div className="flex items-center gap-2">
            <i className="fa-solid fa-bullhorn text-[11px] text-warn" aria-hidden="true" />
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-warn-soft">
                {DOCK_WORDS.call(call.senderName, eamClock(call.createdAt, timezone))}
            </span>
        </div>
        {showNet && <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">{DOCK_WORDS.callOn(call.netName)}</span>}
        <p className="text-[12.5px] leading-[1.5] text-ink whitespace-pre-wrap wrap-break-word">{call.body}</p>
        <div>
            <ActionButton variant="ghost" size="sm" onClick={() => onGotIt(call.id)}>{DOCK_WORDS.gotIt}</ActionButton>
        </div>
    </div>
);

export default CallPin;
