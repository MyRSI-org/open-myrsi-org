// v16 Events EB: the screens' fixtures (lib/events.ts shapes), beside tests/helpers/eventsHarness.tsx.
import type { AlliedEventRow, OrgEventDetail, OrgEventRow } from '../../lib/events';

export const EV_A = 'aaaaaaaa-0000-4000-8000-000000000001';
export const EV_B = 'bbbbbbbb-0000-4000-8000-000000000002';

export const evRow = (p: Partial<OrgEventRow> = {}): OrgEventRow => ({
    id: EV_A, kind: 'event', title: 'Friday pub night', startsAt: '2026-11-20T19:00:00.000Z', placeLabel: 'Area18, ArcCorp',
    audience: 'org', unitId: null, onPublicPage: false, postedBy: 7, postedAt: '2026-11-15T10:00:00.000Z',
    updatedAt: '2026-11-15T10:00:00.000Z', cancelledAt: null, patchLabel: null, myAnswer: null, ...p,
});

export const evDetail = (p: Partial<OrgEventDetail> = {}, row: Partial<OrgEventRow> = {}): OrgEventDetail => ({
    event: evRow(row), going: 3, maybe: 1, goingIds: [7, 8], goingNext: null, mayChange: false, answersOpen: true, ...p,
});

export const evList = (rows: OrgEventRow[], next: string | null = null, allied?: AlliedEventRow[] | null) => ({
    rows, meta: { complete: next === null }, next, ...(allied !== undefined ? { allied } : {}),
});

