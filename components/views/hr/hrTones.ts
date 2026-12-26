import { ApplicationStatus, JobPostingStatus, TransferRequestStatus } from '../../../types';
import type { ChipTone } from '../../shared/ui/surface/Chip';

/** An application's word in its hue: how it ended, where it waits, or that it is moving. */
export const applicationTone = (status: ApplicationStatus): ChipTone => {
    switch (status) {
        case ApplicationStatus.Hired:
        case ApplicationStatus.Accepted: return 'ok';
        case ApplicationStatus.Rejected: return 'risk';
        case ApplicationStatus.Screening: return 'warn';
        case ApplicationStatus.Interviewing:
        case ApplicationStatus.Offered: return 'info';
        case ApplicationStatus.OnHold:
        case ApplicationStatus.Withdrawn: return 'neutral';
        default: return 'accent';
    }
};

export const transferTone = (status: TransferRequestStatus): ChipTone => {
    switch (status) {
        case TransferRequestStatus.Approved: return 'ok';
        case TransferRequestStatus.Denied: return 'risk';
        case TransferRequestStatus.Cancelled: return 'neutral';
        default: return 'warn';
    }
};

export const postingTone = (status: JobPostingStatus): ChipTone => {
    switch (status) {
        case JobPostingStatus.Open: return 'ok';
        case JobPostingStatus.Closed: return 'risk';
        case JobPostingStatus.Filled: return 'info';
        default: return 'neutral';
    }
};
