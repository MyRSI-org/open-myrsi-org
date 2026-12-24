import type { StarCommsFailure } from '../../../types';

/** Why the shard could not be read, in words for a radio manager. The server sends only the code. */
export const STAR_COMMS_FAILURE_COPY: Record<StarCommsFailure, string> = {
    settings_unreadable: 'The saved Star Comms settings can’t be read. An Admin can check them in Admin → Optional Features.',
    address_refused: 'The shard address isn’t a public one, or it redirects somewhere else. An Admin can correct it in Admin → Optional Features.',
    unreachable: 'The shard didn’t answer. Check that it is running and that its https address works.',
    refused: 'The shard refused our key. It may have expired or been revoked, it may be missing the read:status permission, or the shard subscription may have lapsed.',
    unreadable: 'The shard answered, but not with anything we could read. It may still be starting up, or the address may not be a Star Comms shard.',
};

/** Why there are nets but no names. */
export function rosterFailureCopy(reason: StarCommsFailure | undefined): string {
    return reason === 'refused'
        ? 'Names are hidden: the Owner key doesn’t have the read:roster permission.'
        : 'Couldn’t read who is connected just now.';
}
