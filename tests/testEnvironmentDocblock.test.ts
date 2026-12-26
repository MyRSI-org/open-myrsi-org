// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { itKeepsTheSetupGuarantees } from './helpers/setupGuarantees';

// A .test.ts file that needs the DOM says so on its first line, and gets jsdom inside the node project.
describe('a .test.ts file with the jsdom line', () => {
    it('runs in jsdom, with the jest-dom matchers', () => {
        expect(typeof document).toBe('object');
        const p = document.createElement('p');
        p.textContent = 'probe';
        document.body.appendChild(p);
        expect(p).toBeInTheDocument();
        p.remove();
    });

    itKeepsTheSetupGuarantees();
});
