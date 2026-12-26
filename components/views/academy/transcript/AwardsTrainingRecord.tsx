import React, { useId, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { isClientTier } from '../../../../lib/clientTier';
import { moduleOn } from '../../../../lib/modules';
import { ActionButton } from '../../../shared/ui';
import { CertificateLands, TrainingRecordDocument } from './TrainingRecord';
import { useLandingKey } from './certificateLands';
import type { AcademyTranscript } from '../../../../lib/academyReads';
import { mayAskTrainingRecord, type TrainingRecordAsker } from './trainingRecordAsk';
import { useTrainingRecord } from './useTrainingRecord';

/**
 * The training record from the member record's Awards tab. The link is shown only to the readers `academy_transcript`
 * admits: the member, a Learning Manager, an instructor of a run the member is on, and the service-file readers, who need
 * no Academy permission. Whether the viewer is one is the READER's answer, never the browser's: the record is read, and the
 * link is drawn only on its answer (the ONE 404 draws nothing). A service-file reader may hold no academy:view, so cannot
 * open the Academy view: the document opens here, in place, from the read already made.
 */

/**
 * Signature touch 07: on the member's own file a certificate newly awarded to them lands here too (TrainingRecord.tsx
 * `CertificateLands`, from this read), with Open your training record when the caller passes `onOpenRecord`.
 */
export default function AwardsTrainingRecord({ memberId, onOpenRecord }: { memberId: number; onOpenRecord?: () => void }) {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const asker: TrainingRecordAsker = {
        selfId: currentUser?.id ?? null,
        permissions: currentUser?.permissions,
        has: hasPermission,
        isClient: isClientTier(currentUser, orgMeta),
        academyOn: moduleOn(orgMeta?.features as Parameters<typeof moduleOn>[0], 'academy'),
    };
    if (!currentUser || !mayAskTrainingRecord(asker, memberId)) return null;
    // Your own enrolments open in the player, which is the Academy view's (academy:view).
    const own = currentUser.id === memberId && hasPermission('academy:view');
    return <Asked memberId={memberId} own={own} self={currentUser.id === memberId} onOpenRecord={onOpenRecord} />;
}

function Asked({ memberId, own, self, onOpenRecord }: { memberId: number; own: boolean; self: boolean; onOpenRecord?: () => void }) {
    const { read, reload } = useTrainingRecord(String(memberId));
    if (read.status === 'loading' || read.status === 'gone') return null;
    if (read.status === 'error') {
        return (
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="awards-training-record-unavailable">
                <span className="text-[13px] text-mute">{"Couldn't read the training record."}</span>
                <ActionButton variant="link" size="sm" onClick={reload}>Try again</ActionButton>
            </div>
        );
    }
    return <ReadyRecord record={read.record} own={own} self={self} reload={reload} onOpenRecord={onOpenRecord} />;
}

function ReadyRecord({ record, own, self, reload, onOpenRecord }: { record: AcademyTranscript; own: boolean; self: boolean; reload: () => void; onOpenRecord?: () => void }) {
    const [open, setOpen] = useState(false);
    const panelId = useId();
    // Decided once here, as the record lands, so the document opened below lands no second moment.
    const landingKey = useLandingKey(self ? record : null);
    return (
        <div className="flex flex-col gap-3" data-testid="awards-training-record">
            {self && <CertificateLands record={record} landingKey={landingKey} reload={reload} onOpenRecord={onOpenRecord} />}
            <div>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-expanded={open} aria-controls={panelId}
                    icon={<i className="fa-solid fa-id-card" aria-hidden="true" />}
                    trailing={<i className={`fa-solid fa-chevron-down text-[10px] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />}
                    onClick={() => setOpen((o) => !o)} data-testid="awards-training-record-link">
                    Training record
                </ActionButton>
            </div>
            <div id={panelId} hidden={!open}>
                {open && <TrainingRecordDocument record={record} own={own} reload={reload} landingKey={self ? landingKey : undefined} />}
            </div>
        </div>
    );
}
