import React, { useState } from 'react';
import { Commendation } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useNotification } from '../../contexts/NotificationContext';
import { citationProblem } from '../../lib/commendations';
import { toChipData } from '../../lib/memberChip';
import { ActionButton, MemberChip, Modal } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import CitationField from './CitationField';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface AwardCommendationModalProps {
    isOpen: boolean;
    onClose: () => void;
    commendation: Commendation;
}

/** The server's per-call cap on `admin:bulk_grant_commendation` (lib/db/system.ts bulkAwardCommendation). */
const BULK_AWARD_MAX = 100;

/** How many a bulk call awarded, read from its `{ updated, total, skipped }`; anything else counts as none. */
const awardedIn = (res: unknown): number => {
    const n = (res as { updated?: unknown } | null)?.updated;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0;
};

const reasonOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Try again.');

/**
 * Award one commendation to the members picked here, with one shared citation. One member is one
 * `admin:award_commendation`; more than one is `admin:bulk_grant_commendation`, in calls of at
 * most the server's 100. It says what it did: all of them, some of them (the rest were not found
 * in the org, or a later call failed), or none.
 */
const AwardCommendationModal: React.FC<AwardCommendationModalProps> = ({ isOpen, onClose, commendation }) => {
    const { members, awardCommendation, refreshRosterSoon } = useMembers();
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [selectedUserIds, setSelectedUserIds] = useState<Set<number>>(() => new Set());
    const [reason, setReason] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    const handleToggleUser = (userId: number) => {
        setSelectedUserIds(prev => {
            const newSet = new Set(prev);
            if (newSet.has(userId)) {
                newSet.delete(userId);
            } else {
                newSet.add(userId);
            }
            return newSet;
        });
    };

    const citationRefused = citationProblem(reason) !== null;

    const handleSave = async () => {
        if (selectedUserIds.size === 0 || citationRefused || isLoading) return;
        const ids = Array.from(selectedUserIds);
        const citation = reason.trim();
        setIsLoading(true);
        setRefusal(null);
        if (ids.length === 1) {
            try {
                await awardCommendation(ids[0], commendation.id, citation);
                onClose();
            } catch (e) {
                setRefusal(`Not awarded. ${reasonOf(e)}`);
            } finally {
                setIsLoading(false);
            }
            return;
        }

        // Several members: the bulk path, a call per 100, in order. A call that fails stops the
        // rest; the members of the calls that went through leave the selection, so Award selected
        // again awards only the ones still owed and never anyone twice.
        let awarded = 0;
        const sent: number[] = [];
        let failure: unknown = null;
        for (let i = 0; i < ids.length; i += BULK_AWARD_MAX) {
            const chunk = ids.slice(i, i + BULK_AWARD_MAX);
            try {
                const res = await rpcAction('admin:bulk_grant_commendation', {
                    targetUserIds: chunk,
                    commendationId: commendation.id,
                    reason: citation,
                });
                awarded += awardedIn(res);
                sent.push(...chunk);
            } catch (e) {
                failure = e;
                break;
            }
        }
        if (sent.length > 0) refreshRosterSoon();
        setIsLoading(false);

        if (failure !== null) {
            if (sent.length > 0) {
                setSelectedUserIds((prev) => new Set([...prev].filter((id) => !sent.includes(id))));
                setRefusal(`Awarded to ${awarded} of ${ids.length}. ${reasonOf(failure)}`);
            } else {
                setRefusal(`Not awarded. ${reasonOf(failure)}`);
            }
            return;
        }
        if (awarded < ids.length) {
            addToast(`Awarded to ${awarded} of ${ids.length}`, null, '', { variant: 'warning', description: 'The rest are not in the org.' });
        }
        onClose();
    };

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = selectedUserIds.size > 0 || reason.trim() !== '';

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={isLoading}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Commendation"
            title={`Award ${commendation.name}`}
            footer={(
                <>
                    <p className="mr-auto self-center font-mono text-[11px] uppercase tracking-[0.12em] text-mute" aria-live="polite">
                        {selectedUserIds.size} selected
                    </p>
                    <ActionButton variant="ghost" onClick={onClose} disabled={isLoading}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void handleSave(); }} loading={isLoading} disabled={isLoading || selectedUserIds.size === 0 || citationRefused}>Award selected</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <CitationField value={reason} onChange={setReason} disabled={isLoading} />
                <div className="flex flex-col gap-2">
                    <p className="text-[12.5px] text-mute">Select members to award this commendation to.</p>
                    {/* Never the presser: the server refuses a commendation to yourself, and with it the whole call. */}
                    <ul className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Members">
                        {members.filter((member) => member.id !== currentUser?.id).map(member => {
                            const isChecked = selectedUserIds.has(member.id);
                            return (
                                <li key={member.id} className="border-b border-line-2 last:border-b-0">
                                    <label className={cx('flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2', isChecked ? 'bg-accent-soft' : 'hover:bg-ghost')}>
                                        <input
                                            type="checkbox"
                                            checked={isChecked}
                                            onChange={() => handleToggleUser(member.id)}
                                            className="size-4 accent-accent"
                                            aria-label={`Award to ${member.name}`}
                                        />
                                        <MemberChip userId={member.id} person={toChipData(member)} density="row" link="none" className="min-w-0" />
                                    </label>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            </div>
        </Modal>
    );
};

export default AwardCommendationModal;
