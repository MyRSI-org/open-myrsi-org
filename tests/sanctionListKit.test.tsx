import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import SanctionList, { type SanctionLine } from '../components/shared/ui/surface/SanctionList';
import { hrSanctionLines } from '../components/shared/ui/surface/sanctionListMeasure';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// The kit's SanctionList. Rendered behaviour: the two columns and which side each line sits on, each line's consequence
// drawn before any choice and read as its checkbox's description, native checkboxes (Tab and Space), a chosen line's
// detail, a locked line, the read-back, Finances off hiding the fine line, and the court's lines as an additive prop.
// =============================================================================

afterEach(cleanup);

const column = (split: 'applies' | 'recommends') => document.querySelector(`[data-sanction-column="${split}"]`) as HTMLElement;
const keysIn = (split: 'applies' | 'recommends') => Array.from(column(split).querySelectorAll('[data-sanction-line]')).map((n) => n.getAttribute('data-sanction-line'));

function Harness({ lines, onToggle }: { lines: SanctionLine[]; onToggle?: (k: string, next: boolean) => void }) {
    const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
    return (
        <SanctionList
            lines={lines}
            chosen={chosen}
            onToggle={(k, next) => {
                onToggle?.(k, next);
                setChosen((s) => { const n = new Set(s); if (next) n.add(k); else n.delete(k); return n; });
            }}
        />
    );
}

describe('SanctionList: the split', () => {
    it('draws "This applies" and "This recommends", each line on the side the writer puts it', () => {
        render(<Harness lines={hrSanctionLines({ rankApplies: false })} />);
        expect(within(column('applies')).getByRole('heading', { name: 'This applies' })).toBeInTheDocument();
        expect(within(column('recommends')).getByRole('heading', { name: 'This recommends' })).toBeInTheDocument();
        expect(keysIn('applies')).toEqual(['conduct', 'seat_removal', 'fine', 'suspension']);
        // Without the rank permission a demotion is owed; a transfer and removal from the org always are.
        expect(keysIn('recommends')).toEqual(['rank_demotion', 'unit_transfer', 'org_removal']);
    });

    it('a decider who holds the rank permission sees the demotion apply', () => {
        render(<Harness lines={hrSanctionLines({ rankApplies: true })} />);
        expect(keysIn('applies')).toContain('rank_demotion');
        expect(keysIn('recommends')).toEqual(['unit_transfer', 'org_removal']);
    });
});

describe('SanctionList: the consequence before the click', () => {
    it('every line shows its consequence before anything is chosen, and it is the checkbox\'s description', () => {
        render(<Harness lines={hrSanctionLines({ rankApplies: false })} />);
        for (const line of hrSanctionLines({ rankApplies: false })) {
            const box = screen.getByRole('checkbox', { name: new RegExp(line.label) });
            expect(box).not.toBeChecked();
            expect(box).toHaveAccessibleDescription(line.consequence);
            expect(screen.getByText(line.consequence)).toBeVisible();
        }
    });
});

describe('SanctionList: choosing', () => {
    it('lines are native checkboxes in the tab order; a choice reports its key, ticks the line and draws its detail', () => {
        const onToggle = vi.fn();
        const lines = hrSanctionLines({ rankApplies: false }).map((l) => (l.kind === 'suspension' ? { ...l, detail: <span data-testid="days">For 14 days</span> } : l));
        render(<Harness lines={lines} onToggle={onToggle} />);
        const box = screen.getByRole('checkbox', { name: /Suspension of a privilege/ });
        expect(box.tagName).toBe('INPUT');
        expect(box).not.toHaveAttribute('tabindex', '-1');
        expect(screen.queryByTestId('days')).toBeNull();
        fireEvent.click(box);
        expect(onToggle).toHaveBeenCalledWith('suspension', true);
        expect(box).toBeChecked();
        expect(document.querySelector('[data-sanction-line="suspension"]')).toHaveAttribute('data-chosen');
        expect(screen.getByTestId('days')).toBeInTheDocument();
        fireEvent.click(box);
        expect(onToggle).toHaveBeenLastCalledWith('suspension', false);
        expect(screen.queryByTestId('days')).toBeNull();
    });

    it('a locked line is always part of it: drawn chosen, with no control', () => {
        const lines = hrSanctionLines({ rankApplies: false }).map((l) => (l.kind === 'conduct' ? { ...l, locked: true } : l));
        render(<Harness lines={lines} />);
        expect(screen.queryByRole('checkbox', { name: /conduct record/ })).toBeNull();
        expect(document.querySelector('[data-sanction-line="conduct"]')).toHaveAttribute('data-chosen');
    });

    it('without onToggle it reads back only what was chosen, with nothing to operate', () => {
        render(<SanctionList lines={hrSanctionLines({ rankApplies: false })} chosen={new Set(['conduct', 'org_removal'])} />);
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
        expect(keysIn('applies')).toEqual(['conduct']);
        expect(keysIn('recommends')).toEqual(['org_removal']);
    });
});

describe('SanctionList: modules and the court', () => {
    it('Finances off hides the fine line (hidden, never greyed); Government off hides removal from office', () => {
        render(<SanctionList lines={hrSanctionLines({ rankApplies: false })} chosen={new Set()} onToggle={() => undefined} finances={false} government={false} />);
        expect(document.querySelector('[data-sanction-line="fine"]')).toBeNull();
        expect(document.querySelector('[data-sanction-line="seat_removal"]')).toBeNull();
        expect(screen.queryByText(/treasury/)).toBeNull();
        expect(keysIn('applies')).toEqual(['conduct', 'suspension']);
    });

    it('the court\'s lines are additive: drawn in their column after the finding\'s, marked as the court\'s', () => {
        const court: SanctionLine[] = [
            { key: 'ban_review', kind: 'ban_review', split: 'recommends', label: 'A ban reviewed', consequence: 'Lands on the ban desk as owed work.' },
            { key: 'fine_refund', kind: 'fine_refund', split: 'applies', label: 'A fine refunded', consequence: 'The treasury owes it back.' },
        ];
        const { rerender } = render(<SanctionList lines={hrSanctionLines({ rankApplies: true })} courtLines={court} chosen={new Set()} onToggle={() => undefined} />);
        expect(keysIn('recommends')).toEqual(['unit_transfer', 'org_removal', 'ban_review']);
        expect(document.querySelector('[data-sanction-line="ban_review"]')).toHaveAttribute('data-source', 'court');
        expect(document.querySelector('[data-sanction-line="conduct"]')).toHaveAttribute('data-source', 'finding');
        expect(keysIn('applies').at(-1)).toBe('fine_refund');
        // The court's refund of a fine is a fine line too: Finances off takes it with it.
        rerender(<SanctionList lines={hrSanctionLines({ rankApplies: true })} courtLines={court} chosen={new Set()} onToggle={() => undefined} finances={false} />);
        expect(document.querySelector('[data-sanction-line="fine_refund"]')).toBeNull();
    });
});

// =============================================================================
// The finding dialog over the list (the case file's "Record a finding"): the sanctions appear only for an upheld finding
// and an hr:manager decider (the writer checks again); the conduct entry is locked into an upheld finding; each chosen
// line's detail is what the writer reads; Finances off and a seat the decider cannot read take their lines away.
// =============================================================================

describe('the finding dialog over SanctionList', () => {
    const file = {
        id: '0181aaaa-0000-4000-8000-000000000001', kind: 'conduct' as const, tier: 'routine' as const, subjectName: 'A', subjectHandle: null,
        subjectUserId: 20, applicantUserId: null, complainantUserId: null, complainantWithheld: false, ownerId: 10, ladderStage: 'statement_taken',
        courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null, allegation: 'x', createdAt: '2026-10-01T00:00:00Z', stageDueAt: null,
    };
    const open = async (held: string[], over: Record<string, unknown> = {}) => {
        const { FindingDialog } = await import('../components/views/peopleOps/caseFile/CaseDialogs');
        const act = vi.fn(async () => ({}));
        render(<FindingDialog open file={file} baseStage="statement_taken" can={(p) => held.includes(p)} finances government ranks={[{ id: 5, name: 'Ensign' }]} units={[{ id: 7, name: 'Wing' }]}
            readSeats={async () => []} readAccounts={async () => [{ id: 3, name: 'Treasury' }]} act={act} onDone={vi.fn()} onClose={vi.fn()} {...over} />);
        return act;
    };

    it('an hr:manager upholding: the split list, the conduct entry locked in, a suspension with its days; one write', async () => {
        const act = await open(['hr:recruiter', 'hr:manager']);
        expect(await screen.findByText('Writes an entry on their conduct record. Sanctions may go with it.')).toBeInTheDocument();
        expect(document.querySelector('[data-sanction-line="conduct"]')).toHaveAttribute('data-chosen');
        // A seat the subject does not hold (the read found none) is not offered.
        expect(document.querySelector('[data-sanction-line="seat_removal"]')).toBeNull();
        const suspension = document.querySelector('[data-sanction-line="suspension"]') as HTMLElement;
        fireEvent.click(within(suspension).getByRole('checkbox'));
        fireEvent.change(screen.getByTestId('finding-suspension-days'), { target: { value: '14' } });
        fireEvent.change(screen.getByTestId('case-finding-reason'), { target: { value: 'Two witnesses agree.' } });
        fireEvent.click(screen.getByTestId('case-finding-submit'));
        await vi.waitFor(() => expect(act).toHaveBeenCalledWith('hr:record_finding', {
            caseId: file.id, outcome: 'upheld', reason: 'Two witnesses agree.', shown: '', baseStage: 'statement_taken',
            sanctions: [{ kind: 'conduct', params: { type: 'Warning' } }, { kind: 'suspension', params: { privilege: 'kit', days: 14 } }],
        }));
    });

    it('A suspension names hull loans: the sentence before the click, the privilege, sent as hull_loan', async () => {
        const act = await open(['hr:recruiter', 'hr:manager']);
        await screen.findByText('Writes an entry on their conduct record. Sanctions may go with it.');
        const suspension = document.querySelector('[data-sanction-line="suspension"]') as HTMLElement;
        expect(suspension).toHaveTextContent('Kit issue, marketplace listing or hull loans, for 1 to 90 days.');
        fireEvent.click(within(suspension).getByRole('checkbox'));
        const privilege = screen.getByRole('combobox', { name: 'Privilege' });
        expect(within(privilege).getAllByRole('option').map((o) => o.textContent)).toEqual(['Kit issue', 'Marketplace listing', 'Hull loans']);
        fireEvent.change(privilege, { target: { value: 'hull_loan' } });
        fireEvent.change(screen.getByTestId('finding-suspension-days'), { target: { value: '14' } });
        fireEvent.change(screen.getByTestId('case-finding-reason'), { target: { value: 'Two witnesses agree.' } });
        fireEvent.click(screen.getByTestId('case-finding-submit'));
        await vi.waitFor(() => expect(act).toHaveBeenCalledWith('hr:record_finding', expect.objectContaining({
            sanctions: [{ kind: 'conduct', params: { type: 'Warning' } }, { kind: 'suspension', params: { privilege: 'hull_loan', days: 14 } }],
        })));
    });

    it('not upheld, or a decider without hr:manager: no sanctions are offered and none are sent', async () => {
        const act = await open(['hr:recruiter']);
        expect(document.querySelector('[data-sanction-column]')).toBeNull();
        fireEvent.change(screen.getByTestId('case-finding-reason'), { target: { value: 'It happened.' } });
        fireEvent.click(screen.getByTestId('case-finding-submit'));
        await vi.waitFor(() => expect(act).toHaveBeenCalledWith('hr:record_finding', expect.not.objectContaining({ sanctions: expect.anything() })));
        cleanup();
        await open(['hr:recruiter', 'hr:manager']);
        fireEvent.click(screen.getByRole('radio', { name: 'Not upheld' }));
        expect(document.querySelector('[data-sanction-column]')).toBeNull();
        expect(screen.getByTestId('case-finding-consequence')).toHaveTextContent('Nothing is written to their record.');
    });

    it('Finances off takes the fine line away (hidden, never greyed)', async () => {
        await open(['hr:recruiter', 'hr:manager'], { finances: false });
        await screen.findByTestId('case-finding');
        expect(document.querySelector('[data-sanction-line="fine"]')).toBeNull();
        expect(document.querySelector('[data-sanction-line="unit_transfer"]')).not.toBeNull();
    });
});
