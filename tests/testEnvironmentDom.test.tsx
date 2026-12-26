import { describe, expect, it } from 'vitest';
import { itKeepsTheSetupGuarantees } from './helpers/setupGuarantees';

// A .test.tsx file runs in jsdom (vite.config.ts, the dom project, on vmThreads), with the setup's <dialog> stub and the
// jest-dom matchers. The files in SCREEN_TESTS_ON_FORKS keep a jsdom of their own, whose location a test can redefine.
describe('a screen test file', () => {
    it('runs in jsdom, with the dialog stub and the jest-dom matchers', () => {
        expect(typeof document).toBe('object');
        const dialog = document.createElement('dialog');
        document.body.appendChild(dialog);
        dialog.showModal();
        expect(dialog).toHaveAttribute('open');
        dialog.close();
        expect(dialog).not.toHaveAttribute('open');
        dialog.remove();
    });

    it("shares its worker's jsdom build (vmThreads): the window is the global, so its location stays the window's own", () => {
        expect(Object.getOwnPropertyDescriptor(window, 'location')?.configurable).toBe(false);
    });

    itKeepsTheSetupGuarantees();
});
