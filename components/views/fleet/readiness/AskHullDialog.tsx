import React, { useEffect, useState } from 'react';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { Field, Modal, Reach, Select, ActionButton } from '../../../shared/ui';
import { CAPABILITY_GROUPS, CAPABILITY_WORDS, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { useData } from '../../../../contexts/DataContext';
import { BlockSkeleton, Unavailable } from '../shell/states';

/**
 * 1g's "Ask for a medical hull"; ask every owner of a private or Visible hull of one capability to pledge one
 * (`fleet:ask_claim` by capability). The reach is read first (`preview: true` sends nothing) and shown as a count of
 * people, then the ask goes with one press. The owners are never named here: the server answers a count, and the ask
 * reaches them without anyone learning who they are. An owner asked in the last day is not asked again (the server
 * leaves them out of the count).
 */
export default function AskHullDialog({ initial, busy, onClose, onSend }: {
    initial: CapabilityGroup | null;
    busy: boolean;
    onClose: () => void;
    /** Sends the ask; resolves true when it went through. */
    onSend: (capability: CapabilityGroup) => Promise<boolean>;
}) {
    const { rpcAction } = useData();
    const [cap, setCap] = useState<CapabilityGroup>(initial ?? 'medical');
    const [reach, setReach] = useState<{ cap: CapabilityGroup; n: number | 'unavailable' } | null>(null);
    const [tick, setTick] = useState(0);
    const discardQuestion = useDiscardQuestion();

    useEffect(() => {
        let live = true;
        void (async () => {
            try {
                const res = await rpcAction('fleet:ask_claim', { capability: cap, preview: true }) as { reach?: unknown } | null;
                if (live) setReach({ cap, n: typeof res?.reach === 'number' && res.reach >= 0 ? res.reach : 'unavailable' });
            } catch {
                if (live) setReach({ cap, n: 'unavailable' });
            }
        })();
        return () => { live = false; };
    }, [cap, rpcAction, tick]);

    const shown = reach && reach.cap === cap ? reach.n : null;
    const word = CAPABILITY_WORDS[cap].toLowerCase();
    return (
        <Modal open onClose={onClose} title={`Ask for ${cap === 'other' ? 'a hull' : `a ${word} hull`}`} size="standard" dirty={cap !== (initial ?? 'medical') && !busy} confirmDiscard={discardQuestion}
            footer={<ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>}>
            <div className="flex flex-col gap-4" data-testid="ask-hull">
                <Field label="Capability">
                    <Select value={cap} onChange={(e) => setCap(e.target.value as CapabilityGroup)}>
                        {CAPABILITY_GROUPS.map((g) => <option key={g} value={g}>{CAPABILITY_WORDS[g]}</option>)}
                    </Select>
                </Field>
                {shown === null ? <BlockSkeleton rows={2} label="Counting the owners" />
                    : shown === 'unavailable' ? <Unavailable what="who it would reach" onRetry={() => { setReach(null); setTick((t) => t + 1); }} />
                        : shown === 0 ? <p className="text-[13px] text-mute" data-testid="ask-hull-none">No owner to ask today.</p>
                            : (
                                <Reach
                                    total={shown}
                                    audience={`Owners of private and visible ${word} hulls`}
                                    channels={[{ key: 'app', label: 'In the app', count: shown }]}
                                    unreachable={{ count: 0 }}
                                    send={{ label: `Ask ${shown}`, onSend: () => { void onSend(cap).then((ok) => ok && onClose()); } }}
                                    busy={busy}
                                />
                            )}
            </div>
        </Modal>
    );
}
