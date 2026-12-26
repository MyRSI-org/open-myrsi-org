import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SECRECY_LINE } from '../components/views/government/elections/electionRecordModel';

// =============================================================================
// The honest secrecy line, word for word, where a secret vote is offered
// =============================================================================
// The booth's line is pinned in tests/electionRecord.test.tsx (mounted). The motion's "secret ballot" choice said
// "votes are anonymous"; it now says the same honest line, and only once a secret ballot is chosen (the raise dialog,
// motions/MotionEditor.tsx, which the Motions header's verb and the chooser open).

vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => iso ?? '', { prefs: {} });
    return {
        useAuth: () => ({ currentUser: { id: 5, name: 'Ada' }, hasPermission: (p: string) => p === 'gov:manage' }),
        useFormatDate: () => fmt,
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: async () => null }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentPositions: [], governmentPositionHolders: [], refreshGovernment: async () => undefined }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => {}, confirm: async () => true }) }));
vi.mock('../components/views/wiki/WikiEditor', () => ({ default: () => null }));

const { default: MotionEditor } = await import('../components/views/government/motions/MotionEditor');

describe('the secrecy line', () => {
    it('is exactly item 5\'s words', () => {
        expect(SECRECY_LINE).toBe("Nobody in the app can see how you voted. Whoever runs the database could still read it.");
    });

    it('the motion form never says "anonymous"; choosing a secret ballot shows the honest line', () => {
        render(<MotionEditor onClose={() => {}} onSaved={() => {}} />);
        expect(screen.getByTestId('motion-editor')).not.toHaveTextContent(/anonymous|cannot be traced|nobody sees/i);
        expect(screen.queryByTestId('motion-secrecy')).toBeNull();
        fireEvent.click(screen.getByRole('switch', { name: 'Secret ballot' }));
        expect(screen.getByTestId('motion-secrecy')).toHaveTextContent(SECRECY_LINE);
    });
});
