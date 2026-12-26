// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { decidedLine } from '../components/views/government/shell/govTargets';

// "Recently decided" on the Overview and the home strip's "decided" line read "<title> <verb>". A motion is worded as a
// sentence ("That the quarter budget is approved."), so the verb trailed a full stop: "That the quarter budget is
// approved. passed". A sentence title now leads with its kind instead.
describe('a decision in one line', () => {
    it('a title reads before its verb', () => {
        expect(decidedLine({ kind: 'bill', title: 'Fuel Act', outcome: 'Passed' })).toBe('Fuel Act passed');
        expect(decidedLine({ kind: 'election', title: 'Speaker election', outcome: 'Concluded' })).toBe('Speaker election certified');
        expect(decidedLine({ kind: 'motion', title: 'Motion of no confidence', outcome: 'Failed' })).toBe('Motion of no confidence failed');
    });

    it('a sentence leads with its kind, its full stop gone, so no verb trails a full stop', () => {
        expect(decidedLine({ kind: 'motion', title: 'That the quarter budget is approved.', outcome: 'Passed' })).toBe('Motion passed: That the quarter budget is approved');
        expect(decidedLine({ kind: 'motion', title: 'That the Director reports on the Yela losses', outcome: 'Failed' })).toBe('Motion failed: That the Director reports on the Yela losses');
    });

    it('a question or an exclamation keeps its own mark when it leads with its kind (only a full stop goes)', () => {
        expect(decidedLine({ kind: 'order', title: 'Stand down!', outcome: 'Revoked' })).toBe('Order revoked: Stand down!');
        expect(decidedLine({ kind: 'motion', title: 'Shall the fleet disband?', outcome: 'Passed' })).toBe('Motion passed: Shall the fleet disband?');
        expect(decidedLine({ kind: 'motion', title: 'That we adjourn...', outcome: 'Failed' })).toBe('Motion failed: That we adjourn');
    });

    it('no title: the kind alone', () => {
        expect(decidedLine({ kind: 'order', title: '', outcome: 'Issued' })).toBe('Order issued');
        expect(decidedLine({ kind: 'motion', title: '  ', outcome: 'Passed' })).toBe('Motion passed');
    });
});
