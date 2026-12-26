import React from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { academyPageLink } from '../../../../lib/academyLinks';
import { ActionButton } from '../../../shared/ui';
import { placeClick } from '../record/useRecordAct';
import { TrainingRecordOf } from './TrainingRecord';

/**
 * `Me › Learning`: the member's own training record, read through `academy_transcript` with their own id, in place of
 * the v15 My learning tab (which read `academy_my`). What that tab did stays here or one click away: every enrolment
 * with its state, each one opening in the player (lesson ticks, verdicts, withdraw), and the way to the Catalogue; the
 * resume line, the dates and the asks are Learning's.
 */
export default function MeLearning() {
    const { currentUser } = useAuth();
    const { openAcademy } = useNavActions();
    if (!currentUser) return null;
    return (
        <div className="flex flex-col gap-4" data-testid="me-learning">
            <div className="flex flex-wrap items-center gap-2" data-print-hide="">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" href={academyPageLink('learning')}
                    icon={<i className="fa-solid fa-graduation-cap" aria-hidden="true" />}
                    onClick={placeClick(() => openAcademy('learning'))} data-testid="me-learning-open">
                    Open Learning
                </ActionButton>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" href={academyPageLink('catalogue')}
                    icon={<i className="fa-solid fa-book-open-reader" aria-hidden="true" />}
                    onClick={placeClick(() => openAcademy('catalogue'))} data-testid="me-learning-catalogue">
                    Browse the catalogue
                </ActionButton>
            </div>
            <TrainingRecordOf memberId={currentUser.id} own />
        </div>
    );
}
