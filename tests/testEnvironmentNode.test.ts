import { describe, expect, it } from 'vitest';
import { itKeepsTheSetupGuarantees } from './helpers/setupGuarantees';

// A .test.ts file with no environment line runs in node: no jsdom is built for it (vite.config.ts, the node project).
describe('a server test file', () => {
    it('runs in node, with no DOM', () => {
        expect(typeof window).toBe('undefined');
        expect(typeof document).toBe('undefined');
    });

    it('skips the DOM half of the setup: no jest-dom matchers', () => {
        // With jest-dom loaded, `not.toBeInTheDocument()` on null passes; without it the matcher does not exist.
        expect(() => expect(null).not.toBeInTheDocument()).toThrow(/toBeInTheDocument/);
    });

    itKeepsTheSetupGuarantees();
});
