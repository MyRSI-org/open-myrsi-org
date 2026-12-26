// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { refusalWords, isTransportFailure } from '../components/shared/ui/surface/refusalWords';

// ui-lows review LOW: the wire's own diagnostic is never shown as if it were the server's refusal.
describe('refusalWords and a transport failure', () => {
    it('shows the server\'s words for a refusal', () => {
        expect(refusalWords(new Error('You already have an active service request.'), 'Fallback.')).toBe('You already have an active service request.');
    });
    it('falls back for a proxy reply, a plain-text rate limit or a dropped connection', () => {
        expect(refusalWords(new Error('RPC action request:create failed: HTTP 429 Too Many Requests: Too many requests'), 'Fallback.')).toBe('Fallback.');
        expect(refusalWords(new Error('RPC action request:create failed: HTTP 524: A timeout occurred'), 'Fallback.')).toBe('Fallback.');
        expect(refusalWords(new Error('Failed to fetch'), 'Fallback.')).toBe('Fallback.');
        expect(refusalWords(new TypeError('NetworkError when attempting to fetch resource.'), 'Fallback.')).toBe('Fallback.');
        expect(refusalWords('not an error', 'Fallback.')).toBe('Fallback.');
    });
    it('never takes a server sentence that merely mentions a status for the wire', () => {
        expect(isTransportFailure('That request failed: HTTP status is not known.')).toBe(false);
    });
});
