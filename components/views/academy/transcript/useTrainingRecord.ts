import type { AcademyTranscript } from '../../../../lib/academyReads';
import { useAcademyRecord } from '../record/useAcademyRecord';
import { landTranscript } from './trainingRecordModel';

/**
 * A member's training record: `academy_transcript&member=<id>`, read where it is shown and kept in the screen (never a
 * context). The reader decides who opens it; anyone else gets the ONE 404 (`gone`).
 */
export function useTrainingRecord(memberId: string) {
    return useAcademyRecord<AcademyTranscript>('academy_transcript', memberId, landTranscript);
}
