import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

// =============================================================================
// Build's publish checks card: the same five checks the server's publishChecks runs on Submit and on Publish, in the
// card's order, each with what it counted; a failing one in the refusal's words (the unlinked lessons named); an
// assessment's two "not needed", which pass. The card draws what the reader sent, so the card and both buttons can never
// disagree.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => iso, { date: (iso: string) => iso.slice(0, 10), time: (iso: string) => iso.slice(11, 16) }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => ({}) } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 55 }, hasPermission: () => false }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ person }: { person?: { name: string } }) => <span>{person?.name}</span>, MemberAvatar: () => null }));

import BuildPhase from '../components/views/academy/workspace/BuildPhase';
import type { CourseStaff, WorkspaceRecord } from '../components/views/academy/workspace/workspaceModel';
import { NOT_NEEDED_WORDS, PUBLISH_CHECK_KEYS, PUBLISH_CHECK_LABELS, publishChecks, type PublishCheck } from '../lib/academy';

const ok = <T,>(data: T) => ({ state: 'ok' as const, data });
const meta = { cap: 20, returned: 0, saturated: false, oldestIncludedAt: null };
const people = [{ id: 55, name: 'Kell Varen', avatarUrl: null }, { id: 56, name: 'Tess Aldren', avatarUrl: null }];

function draw(checks: PublishCheck[], more: Record<string, unknown> = {}) {
    const staff = {
        build: { links: [], checks, settings: { unitId: null, minRankId: null, certificationId: 9, instructors: people }, reviews: { rows: [], meta, next: null } },
        runs: { rows: [], meta, next: null }, record: ok({ inFlight: 0, completed: 0, notAwarded: 0, withdrawn: 0 }),
    } as unknown as CourseStaff;
    const record = {
        id: 'c1', title: 'Medic I', description: null, icon: null, imageUrl: null, status: 'pending_approval', delivery: 'cohort', access: 'open',
        duration: { kind: 'summed', minutes: 45 }, award: ok({ certificate: { id: 9, name: 'Field Medic' }, holders: 3, positions: [] }),
        requirements: { unit: null, minRank: null, items: [], remedies: [] }, intakes: [], intakesOpen: 0,
        outline: [{ id: 1, title: 'Triage under fire', lessons: [{ id: 11, title: 'Reading the scene', minutes: 12 }, { id: 12, title: 'Sorting', minutes: 18 }, { id: 13, title: 'When to stop', minutes: 15 }] }],
        competencies: [{ id: 31, title: 'A', description: null, required: true }, { id: 32, title: 'B', description: null, required: true }, { id: 33, title: 'C', description: null, required: false }],
        taughtBy: ok([]), you: ok({ enrolment: null, asked: [], watching: false, selfPaced: null }), staffSide: staff, ...more,
    } as unknown as WorkspaceRecord;
    render(<BuildPhase record={record} staff={staff} editable={false} canManage={false} reload={() => undefined} />);
    return screen.getByTestId('checks-card');
}
const rows = (card: HTMLElement) => within(card).getAllByTestId('publish-check');
const PASS: PublishCheck[] = PUBLISH_CHECK_KEYS.map((key) => ({ key, state: 'pass' }));

describe('the publish checks card', () => {
    it('the five checks in the card\'s order, by their labels, each with what it counted', () => {
        const card = draw(PASS);
        expect(rows(card).map((r) => r.getAttribute('data-check'))).toEqual(['lessons', 'competency', 'instructor', 'linked', 'certificate']);
        rows(card).forEach((r, i) => expect(r).toHaveTextContent(PUBLISH_CHECK_LABELS[PUBLISH_CHECK_KEYS[i]]));
        expect(within(card).getByRole('heading', { level: 2 })).toHaveTextContent('Ready to publish');
        expect(card).toHaveTextContent('5 of 5 checks pass');
        expect(rows(card)[0]).toHaveTextContent('1 module · 3 lessons');
        expect(rows(card)[1]).toHaveTextContent('3 · 2 required');
        expect(rows(card)[2]).toHaveTextContent('2 assigned');
        expect(rows(card)[4]).toHaveTextContent('Field Medic');
    });

    it('a failing check says the refusal\'s words, naming the lessons that teach nothing; the header counts what passes', () => {
        const card = draw([PASS[0], PASS[1], { key: 'instructor', state: 'fail' }, { key: 'linked', state: 'fail', unlinked: ['Sorting', 'When to stop'] }, PASS[4]]);
        expect(within(card).getByRole('heading', { level: 2 })).toHaveTextContent('Before it can be published');
        expect(card).toHaveTextContent('3 of 5 checks pass');
        expect(rows(card)[2]).toHaveAttribute('data-state', 'fail');
        expect(rows(card)[2]).toHaveTextContent('It needs an instructor who can run it');
        expect(rows(card)[3]).toHaveTextContent('Every lesson must teach a competency (Sorting, When to stop)');
        // Sweep: each failing line is a line of its own, so it starts with a capital (the clause sits lower case in the refusal).
        for (const r of [rows(card)[2], rows(card)[3]]) expect(within(r).getByTestId('publish-check-fails').textContent).toMatch(/^[A-Z]/);
        expect(within(rows(card)[3]).getByText('Fails', { selector: '.sr-only' })).toBeInTheDocument();
    });

    it('an assessment: lessons and links are "not needed", with no count beside them, and they pass', () => {
        const checks = publishChecks({
            delivery: 'assessment', modules: [], outcomes: [{ id: 31, required: true }], instructors: [{ qualified: true }], certificate: { exists: true },
        });
        const card = draw(checks, { delivery: 'assessment', outline: [] });
        expect(rows(card).map((r) => r.getAttribute('data-state'))).toEqual(['not_needed', 'pass', 'pass', 'not_needed', 'pass']);
        for (const i of [0, 3]) {
            expect(rows(card)[i]).toHaveTextContent(NOT_NEEDED_WORDS);
            expect(rows(card)[i]).not.toHaveTextContent('0 modules');
        }
        expect(card).toHaveTextContent('5 of 5 checks pass');
    });

    it('it draws the very checks the server runs: what publishChecks decides for a course is what each row says', () => {
        const checks = publishChecks({
            delivery: 'cohort',
            modules: [{ lessons: [{ id: 11, title: 'Reading the scene', outcomeIds: [31] }, { id: 12, title: 'Sorting', outcomeIds: [] }] }],
            outcomes: [{ id: 31, required: false }], instructors: [{ qualified: false }], certificate: { exists: false },
        });
        const card = draw(checks);
        expect(rows(card).map((r) => r.getAttribute('data-state'))).toEqual(checks.map((k) => k.state));
        expect(rows(card)[3]).toHaveTextContent('(Sorting)');
        expect(rows(card)[4]).toHaveTextContent('The certification it awards no longer exists');
        expect(card).toHaveTextContent('1 of 5 checks pass');
    });
});
