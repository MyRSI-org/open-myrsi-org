import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within, act } from '@testing-library/react';
import StandingMark from '../components/shared/ui/surface/StandingMark';
import StandingScale from '../components/shared/ui/surface/StandingScale';
import SubjectChip from '../components/shared/ui/surface/SubjectChip';
import { SubjectChipGateContext } from '../components/shared/ui/surface/subjectChipGate';
import { STANDING_KEYS, standingRungs, standingScale } from '../components/shared/ui/surface/intelMeasure';
import { peekIsLive, subjectPeekView } from '../components/views/intel/subjectPeekModel';
import type { IntelPeek } from '../lib/intelReads';

// =============================================================================
// The Intelligence directions, the shared kit parts upgraded in place (additive: every prop keeps its meaning).
//   - the ladder (a StandingMark variant): the threat words climb its three rungs; Not checked is three hollow rungs; the
//     default mark is still the dot;
//   - the large word says the word in plain words at scale (the boards' peek and header), the small in mono capitals;
//   - the scale places a score it was given and never places one it was not (no 0 for "not read"); its rule is fixed, so
//     two subjects' scales compare and the labels never crowd as the score grows; a score past it is pinned and said;
//   - the peek carries the reader's marking as its band only when handed one, who each record is from, "Waiting for an
//     officer" on a record that waits, "On your watchlist" when the reader pins it, and the one pulse when asked;
//   - the peek's model reads the one peek read: waiting from the record's state, a rejected or withdrawn record named on its
//     line (only an accepted one reads as settled), the advisory in the caution hue.
// =============================================================================

vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

const ID = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const gate = { canOpen: true, open: vi.fn() };
const withGate = (ui: React.ReactElement) => render(<SubjectChipGateContext value={gate}>{ui}</SubjectChipGateContext>);

describe('StandingMark: the ladder, and the default unchanged', () => {
    it('the threat words climb the rungs; the rest fill none; Not checked is hollow', () => {
        const lit = (el: Element) => [...el.querySelectorAll('[data-rung]')].filter((r) => r.getAttribute('data-rung') === 'lit').length;
        const want: Record<string, number> = { hostile: 3, caution: 2, watch: 1, unknown: 0, clear: 0, trusted: 0 };
        for (const k of STANDING_KEYS) {
            const { container, unmount } = render(<StandingMark standing={k} mark="ladder" />);
            const ladder = container.querySelector('[data-standing-ladder]')!;
            expect(lit(ladder), k).toBe(want[k]);
            expect(container.querySelector('[data-standing-dot]'), k).toBeNull();
            expect(container.textContent).toMatch(new RegExp(k, 'i'));
            unmount();
        }
        const { container } = render(<StandingMark standing={null} mark="ladder" />);
        expect(container.querySelector('[data-standing-ladder]')?.getAttribute('data-standing-ladder')).toBe('hollow');
        expect(container.textContent).toBe('Not checked');
        expect(standingRungs('bogus')).toBeNull();
    });

    it('without `mark` a caller still gets the dot, and the ladder breathes only at Hostile when asked', () => {
        const { container, rerender } = render(<StandingMark standing="hostile" />);
        expect(container.querySelector('[data-standing-dot]')).not.toBeNull();
        expect(container.querySelector('[data-standing-ladder]')).toBeNull();
        rerender(<StandingMark standing="hostile" mark="ladder" live />);
        expect(container.querySelectorAll('.motion-safe\\:animate-pulse-live')).toHaveLength(1);
        rerender(<StandingMark standing="caution" mark="ladder" live />);
        expect(container.querySelectorAll('.motion-safe\\:animate-pulse-live')).toHaveLength(0);
    });

    it('large and extra large say the word in plain words; small says it in mono capitals', () => {
        const word = (size: 'sm' | 'lg' | 'xl') => {
            const { container, unmount } = render(<StandingMark standing="caution" size={size} />);
            const el = [...container.querySelectorAll('span')].find((s) => s.textContent === 'Caution' && s.children.length === 0)!;
            const cls = el.className;
            unmount();
            return cls;
        };
        expect(word('sm')).toMatch(/\buppercase\b/);
        expect(word('lg')).not.toMatch(/\buppercase\b/);
        expect(word('xl')).not.toMatch(/\buppercase\b/);
    });
});

describe('StandingScale', () => {
    it('places a score it was given, at its share of the rule', () => {
        const m = standingScale(7, { watch: 2, caution: 4, hostile: 6 });
        expect(m.max).toBe(8);
        expect(m.scorePct).toBeCloseTo(87.5);
        expect(m.bands.map((b) => b.from)).toEqual([0, 2, 4, 6]);
        const { container } = render(<StandingScale score={7} />);
        expect(container.querySelector('[data-scale-score]')).not.toBeNull();
        expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/^Score 7 on a scale/);
    });

    it('a fixed rule: the bands stand where they stood whatever the score; a score past the top is pinned and said', () => {
        const t = { watch: 2, caution: 4, hostile: 6 };
        for (const score of [0, 7, 9, 12, 16, null]) {
            const m = standingScale(score, t);
            expect(m.max).toBe(8);
            expect(m.bands.map((b) => b.fromPct)).toEqual([0, 25, 50, 75]);
        }
        expect(standingScale(16, t).scorePct).toBe(100);
        expect(standingScale(16, t).over).toBe(true);
        expect(standingScale(8, t).over).toBe(false);
        expect(standingScale(null, t).over).toBe(false);
        const { container } = render(<StandingScale score={16} />);
        expect(container.querySelector('[data-scale-over]')?.textContent).toBe('Score 16');
        expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/^Score 16 on a scale/);
    });

    it("each label sits in its band's own cell, never at an absolute place it can overlap from", () => {
        const { container } = render(<StandingScale score={12} />);
        const bands = standingScale(12, { watch: 2, caution: 4, hostile: 6 }).bands;
        const labels = [...container.querySelectorAll<HTMLElement>('[data-scale-label]')];
        expect(labels.map((l) => l.textContent)).toEqual(['0Unknown', '2Watch', '4Caution', '6Hostile']);
        labels.forEach((l, i) => {
            expect(l.style.width).toBe(`${bands[i].widthPct}%`);
            expect(l.style.left).toBe('');
            expect(l.className).not.toMatch(/\babsolute\b/);
        });
        expect(container.querySelector('[data-scale-over]')?.textContent).toBe('Score 12');
        // A score on the scale is not said again under it.
        const { container: within7 } = render(<StandingScale score={7} />);
        expect(within7.querySelector('[data-scale-over]')).toBeNull();
    });

    it('never places a score it was not given (no 0 for "not read")', () => {
        expect(standingScale(null, { watch: 2, caution: 4, hostile: 6 }).scorePct).toBeNull();
        expect(standingScale(Number.NaN, { watch: 2, caution: 4, hostile: 6 }).scorePct).toBeNull();
        const { container } = render(<StandingScale score={null} />);
        expect(container.querySelector('[data-scale-score]')).toBeNull();
        expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/^Score not read/);
    });
});

describe('the peek: what it carries when handed it', () => {
    const subject = { id: ID, handle: 'VANTAREACH', kind: 'org' as const, standing: 'hostile' as const, confidence: 'confirmed' as const };

    it('the marking band, who each record is from, the waiting one said, the watchlist line', async () => {
        withGate(
            <SubjectChip
                density="inline"
                subject={{ ...subject, watching: true }}
                peek={{
                    marking: 'SECRET (MED)',
                    recent: [
                        { key: 'a', text: 'Carrier back on the pad.', meta: 'Sighting · 2 h ago', by: 'Arden', waiting: true },
                        { key: 'b', text: 'Shots fired near Yela.', meta: 'Encounter · 3 h ago', by: 'Tal' },
                    ],
                }}
            />,
        );
        await act(async () => { screen.getByRole('link').focus(); });
        const peek = screen.getByRole('group', { name: 'VANTAREACH at a glance' });
        expect(peek.querySelector('[data-peek-marking]')?.textContent).toBe('Reading atSECRET (MED)');
        expect([...peek.querySelectorAll('[data-peek-record-by]')].map((e) => e.textContent)).toEqual(['Arden', 'Tal']);
        // Only the record that waits says so.
        expect(peek.querySelectorAll('[data-peek-record-waiting]')).toHaveLength(1);
        expect(within(peek).getByText('Waiting for an officer')).toBeInTheDocument();
        expect(within(peek).getByText((_c, el) => el?.getAttribute('data-subject-line') === '' && el.textContent === 'Organisation · On your watchlist')).toBeInTheDocument();
    });

    it('no marking handed, no band; no `watching`, no watchlist line', async () => {
        withGate(<SubjectChip density="inline" subject={subject} peek={{ recent: [{ key: 'a', text: 'One.', meta: 'Sighting · 1 h ago' }] }} />);
        await act(async () => { screen.getByRole('link').focus(); });
        const peek = screen.getByRole('group', { name: 'VANTAREACH at a glance' });
        expect(peek.querySelector('[data-peek-marking]')).toBeNull();
        expect(peek.querySelector('[data-peek-record-waiting]')).toBeNull();
        expect(peek.textContent).not.toMatch(/watchlist/i);
    });

    it('`live` breathes on the chip\'s Hostile dot, and only when asked', () => {
        const { container, rerender } = withGate(<SubjectChip density="inline" subject={{ ...subject, live: true }} />);
        expect(container.querySelector('[data-live]')).not.toBeNull();
        rerender(<SubjectChipGateContext value={gate}><SubjectChip density="inline" subject={subject} /></SubjectChipGateContext>);
        expect(container.querySelector('[data-live]')).toBeNull();
    });
});

describe('the peek model (the one peek read)', () => {
    const base: IntelPeek = {
        subject: { id: ID, handle: 'VANTAREACH', kind: 'org' } as IntelPeek['subject'],
        word: 'hostile', confidence: 'confirmed', records: 27, lastAt: '2026-12-01T08:00:00Z',
        advisory: { severity: 'high', instruction: 'Travel in pairs near Yela.' },
        latest: [
            { id: 'r1', kind: 'sighting', summary: 'Carrier on the pad.', at: '2026-12-01T08:00:00Z', state: 'unverified', by: 'Arden' },
            { id: 'r2', kind: 'encounter', summary: 'Shots fired.', at: '2026-12-01T07:00:00Z', state: 'accepted', by: null },
        ],
    } as IntelPeek;

    it('waiting is the record\'s own state; the advisory wears the caution hue; the marking rides only when given', () => {
        const v = subjectPeekView(base, () => '2 h ago', 'SECRET (MED)');
        expect(v.recent?.map((r) => r.waiting)).toEqual([true, false]);
        expect(v.recent?.map((r) => r.by)).toEqual(['Arden', null]);
        expect(v.advisory?.tone).toBe('caution');
        expect(v.advisory?.instruction).toBe('Travel in pairs near Yela.');
        expect(v.marking).toBe('SECRET (MED)');
        expect(v.more).toBe('25 more in the file');
        expect('marking' in subjectPeekView(base, () => '', null)).toBe(false);
    });

    it('a rejected or withdrawn record says so on its line; an accepted one does not, and only a waiting one is marked', () => {
        const latest: IntelPeek['latest'] = [
            { id: 'r1', kind: 'report', summary: 'Seen at the pad.', at: '2026-12-01T08:00:00Z', state: 'rejected', by: 'Arden' },
            { id: 'r2', kind: 'report', summary: 'Shots fired.', at: '2026-12-01T07:00:00Z', state: 'accepted', by: 'Tal' },
        ];
        const v = subjectPeekView({ ...base, latest }, () => '2 h ago');
        expect(v.recent?.map((r) => r.meta)).toEqual(['Report · 2 h ago · Rejected', 'Report · 2 h ago']);
        expect(v.recent?.map((r) => r.waiting)).toEqual([false, false]);
        const w = subjectPeekView({ ...base, latest: [{ ...latest[0], state: 'withdrawn' }, { ...latest[1], state: 'unverified' }] }, () => '1 h ago');
        expect(w.recent?.map((r) => r.meta)).toEqual(['Report · 1 h ago · Withdrawn', 'Report · 1 h ago']);
        expect(w.recent?.map((r) => r.waiting)).toEqual([false, true]);
    });

    it('the pulse: Hostile and seen within the day, nothing else', () => {
        const now = Date.parse('2026-12-01T10:00:00Z');
        expect(peekIsLive(base, now)).toBe(true);
        expect(peekIsLive({ ...base, lastAt: '2026-11-29T10:00:00Z' }, now)).toBe(false);
        expect(peekIsLive({ ...base, word: 'caution' }, now)).toBe(false);
        expect(peekIsLive({ ...base, lastAt: null }, now)).toBe(false);
    });
});
