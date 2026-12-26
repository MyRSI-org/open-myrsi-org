import { refusalText } from '../../../lib/voiceDock';

/**
 * A refusal's own words for an Academy screen, without the support reference the RPC client appends ("... (ref: 1a2b)");
 * undefined when the error carries no words, so each screen falls back to its own.
 */
export function academyErrWords(err: unknown): string | undefined {
    return refusalText(err, '') || undefined;
}
