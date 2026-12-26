import type { LinkOperation } from '../../../../lib/link/types';
import { formatUserDateTime } from '../../../../lib/time';

/** Those who run operations answer for the org, and those who look after its partners (lib/link/guest.ts). */
export const answersInvites = (has: (perm: string) => boolean): boolean => has('operations:manage') || has('alliance:manage');

export const opNameOf = (op: LinkOperation): string => op.plan?.name || 'An operation they keep to themselves';
export const startWords = (op: LinkOperation): string => (op.plan?.scheduledStart ? `Starts ${formatUserDateTime(op.plan.scheduledStart)}` : 'No start time yet');

/** The statuses every server of the family sends, in the words of our own operations. */
const STATUS: Readonly<Record<string, string>> = Object.freeze({ Planning: 'Draft', Scheduled: 'Scheduled', Active: 'Live', Concluded: 'Concluded' });
export const statusWordOf = (status: string): string => STATUS[status] ?? 'Scheduled';
export const opStatusOf = (op: LinkOperation): string => statusWordOf(op.plan?.status ?? '');
