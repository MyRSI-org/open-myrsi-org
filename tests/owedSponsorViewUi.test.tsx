import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// A sponsor the applicant named, often a plain member with no hr:view, is asked and must be able to answer. The case file
// over `people_case`'s `sponsor` answer (SponsorAskFile): the applicant (MemberChip only for a member), what they applied to,
// the ask, and Accept and Decline (hr:answer_sponsorship); after an answer the line says what they answered; a re-read that
// finds it no longer theirs says so in words. The frame: `?view=people-ops&case=<id>` opens for a member without hr:view (the
// server's read decides, the ONE 404 as before), never for a Client or with People Ops off; and the bell's sponsor and
// transfer rows open their case, never a page they cannot.
// =============================================================================

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { SPONSOR_ENDED_WORDS } from '../components/views/peopleOps/caseFile/SponsorAskFile';
import { CLEARANCE_ABOVE_YOURS, CLEARANCE_LEVEL_UNKNOWN, SPONSOR_ANSWERED_WORDS, owedRowLink } from '../components/views/peopleOps/needsYou/needsYouModel';
import NeedsYouPage, { OWED_CLEARANCE_ACTION, type NeedsYouPageProps } from '../components/views/peopleOps/needsYou/NeedsYouPage';
import { landNeedsYou, type NeedsYouRead } from '../components/views/peopleOps/peopleOpsClient';
import { canOpenPeopleOpsAddress, type ViewGateContext } from '../lib/navManifest';
import { INBOX_REFRESH_EVENT } from '../lib/inboxRefresh';
import { PEOPLE_OPS_UPDATE_EVENT } from '../lib/peopleOpsRealtime';

const NOW = Date.parse('2026-12-12T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-0000000000d1';

const sponsorRaw = (o: Record<string, unknown> = {}) => ({
    peopleCase: {
        view: 'sponsor',
        sponsor: { caseId: CASE_ID, applicant: { name: 'Kit Arden', handle: 'kitarden', memberId: null }, opening: { title: 'Medic', department: 'Rescue' }, internal: false, ...o },
    },
});

function show(read: CaseRead, over: Partial<CaseFileProps> = {}) {
    const load = vi.fn(async () => read);
    const act = vi.fn(async (..._a: unknown[]) => ({ success: true, data: { answer: 'accept' } }));
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 60, can: () => false, load, act, onCasework: vi.fn(), onNeedsYou: vi.fn(),
        members: [], clearances: [], ranks: [], units: [], finances: false, government: false, ...over,
    };
    render(<CaseFileView {...props} />);
    return { load, act };
}
const ready = () => waitFor(() => expect(screen.getByTestId('case-sponsor-view')).toBeInTheDocument());

afterEach(cleanup);

describe('the sponsor view: its own keys, each checked', () => {
    it('lands what it carries and nothing else', () => {
        const read = landPeopleCase(sponsorRaw({ ownerId: 10, notes: 'Background: flagged', sensitivity: 'restricted', entries: [{ id: 'e' }] }));
        expect(read.view).toBe('sponsor');
        if (read.view !== 'sponsor') return;
        expect(Object.keys(read.sponsor).sort()).toEqual(['applicant', 'caseId', 'internal', 'opening']);
        const text = JSON.stringify(read);
        for (const never of ['ownerId', 'Background', 'restricted', 'entries']) expect(text, never).not.toContain(never);
    });

    it('an applicant or an id it does not know is no sponsor view: unreadable, never drawn half', () => {
        expect(() => landPeopleCase(sponsorRaw({ caseId: 7 }))).toThrow();
        expect(() => landPeopleCase(sponsorRaw({ applicant: { name: 3 } }))).toThrow();
    });
});

describe('the sponsor answers from the case file', () => {
    it('the applicant, what they applied to, and Accept sends the answer; the line then says it', async () => {
        const answered = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, answered);
        const { act } = show(landPeopleCase(sponsorRaw()));
        await ready();
        expect(screen.getByTestId('case-sponsor-applicant').textContent).toContain('Kit Arden');
        expect(screen.getByTestId('case-sponsor-applied-to').textContent).toContain('Medic');
        // Nothing of the casework: no history, owner or access list.
        for (const id of ['case-history', 'case-owner', 'case-access']) expect(screen.queryByTestId(id)).toBeNull();
        fireEvent.click(document.querySelector('[data-sponsor-act="accept"]') as HTMLElement);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:answer_sponsorship', { caseId: CASE_ID, answer: 'accept' }));
        await waitFor(() => expect(screen.getByText(SPONSOR_ANSWERED_WORDS.accept)).toBeInTheDocument());
        expect(document.querySelector('[data-sponsor-act]')).toBeNull();
        expect(answered).toHaveBeenCalled();
        window.removeEventListener(INBOX_REFRESH_EVENT, answered);
    });

    it('a refusal is said in words, and the answer stays offered', async () => {
        const { act } = show(landPeopleCase(sponsorRaw()));
        act.mockRejectedValueOnce(new Error('This application is no longer asking.'));
        await ready();
        fireEvent.click(document.querySelector('[data-sponsor-act="decline"]') as HTMLElement);
        await waitFor(() => expect(document.querySelector('[data-sponsor-refusal]')?.textContent).toBe('This application is no longer asking.'));
        expect(document.querySelector('[data-sponsor-act="accept"]')).not.toBeNull();
    });

    it('a re-read that finds it no longer theirs says so in words (the ONE 404, kept)', async () => {
        const first = landPeopleCase(sponsorRaw());
        let n = 0;
        const load = vi.fn(async () => {
            n += 1;
            if (n === 1) return first;
            throw Object.assign(new Error('gone'), { status: 404 });
        });
        show(first, { load });
        await ready();
        // A case signal: the next read is the ONE 404.
        window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case', id: CASE_ID } }));
        await waitFor(() => expect(screen.getByTestId('case-sponsor-ended').textContent).toBe(SPONSOR_ENDED_WORDS));
        expect(document.querySelector('[data-sponsor-act]')).toBeNull();
    });

    it('a member applicant is drawn through their MemberChip', async () => {
        show(landPeopleCase(sponsorRaw({ applicant: { name: 'Sam Subject', handle: 'samsub', memberId: 20 } })));
        await ready();
        expect(screen.getByTestId('case-sponsor-applicant').querySelector('[data-member-chip]')).not.toBeNull();
    });
});

describe('the case-only frame and the bell row', () => {
    const gate = (o: Partial<ViewGateContext> = {}): ViewGateContext => ({
        hasPermission: () => false, isClient: false, features: { hr: { enabled: true } }, governmentsEnabled: false, ...o,
    });
    it('a member without hr:view opens a case address; never a Client, never with People Ops off, never without a case', () => {
        expect(canOpenPeopleOpsAddress(CASE_ID, gate())).toBe(true);
        expect(canOpenPeopleOpsAddress(null, gate())).toBe(false);
        expect(canOpenPeopleOpsAddress(CASE_ID, gate({ isClient: true }))).toBe(false);
        expect(canOpenPeopleOpsAddress(CASE_ID, gate({ features: { hr: { enabled: false } } }))).toBe(false);
        expect(canOpenPeopleOpsAddress(null, gate({ hasPermission: (p) => p === 'hr:view' }))).toBe(true);
    });
    it("a sponsor's or a lead's bell row opens its case; any other row keeps its link", () => {
        const needs = '?view=people-ops&page=needs-you';
        expect(owedRowLink({ source: 'hr_sponsor', sourceId: CASE_ID, link: needs })).toBe(`?view=people-ops&case=${CASE_ID}`);
        expect(owedRowLink({ source: 'hr_transfer_stage', sourceId: CASE_ID, link: needs })).toBe(`?view=people-ops&case=${CASE_ID}`);
        expect(owedRowLink({ source: 'hr_sponsor_needed', sourceId: CASE_ID, link: needs })).toBe(needs);
        expect(owedRowLink({ source: 'hr_sponsor', sourceId: 'not-a-case', link: needs })).toBe(needs);
        expect(owedRowLink({ source: 'hr_sponsor', sourceId: CASE_ID, link: '?view=me' })).toBe('?view=me');
    });
    it("a People Ops row owed to a holder who must override a recusal first opens Needs you, where the Override is", () => {
        const needs = '?view=people-ops&page=needs-you';
        const caseLink = `?view=people-ops&case=${CASE_ID}`;
        const mark = { owedTier: 'override', recipients: 1 };
        expect(owedRowLink({ source: 'hr_transfer_stage', sourceId: CASE_ID, link: caseLink, metadata: mark })).toBe(needs);
        expect(owedRowLink({ source: 'ban', sourceId: '41', link: 'admin', metadata: { appealId: 41, ...mark } })).toBe(needs);
        // Unmarked, they keep their own link; a mark on a row that is not People Ops work is no mark.
        expect(owedRowLink({ source: 'hr_transfer_stage', sourceId: CASE_ID, link: caseLink, metadata: { recipients: 2 } })).toBe(caseLink);
        expect(owedRowLink({ source: 'ban', sourceId: '41', link: 'admin', metadata: { owedTier: 'now' } })).toBe('admin');
        expect(owedRowLink({ source: 'finance', sourceId: '41', link: 'finances', metadata: mark })).toBe('finances');
    });
    it("an owed clearance grant opens its member's record on Manage, where the Clearance block shows the level and sets it", () => {
        const record = '?view=member-record&member=12';
        expect(owedRowLink({ source: 'clearance_grant', sourceId: '12', link: record })).toBe(`${record}&tab=manage`);
        // Only its own member's record: another link, or another source on the record, keeps its link.
        expect(owedRowLink({ source: 'clearance_grant', sourceId: '13', link: record })).toBe(record);
        expect(owedRowLink({ source: 'clearance_review', sourceId: '12', link: record })).toBe(record);
        expect(owedRowLink({ source: 'clearance_grant', sourceId: '12', link: `${record}&tab=service` })).toBe(`${record}&tab=service`);
    });
});

describe("People Ops' Needs you: the sponsor's ask and the owed grant answered on their rows", () => {
    const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
    const readOf = (...owed: unknown[]) => landNeedsYou({ peopleNeedsYou: { owed: band(owed), interviews: band([]), owned: null, unclaimed: null, month: null } });
    const at = new Date(NOW - 86_400_000).toISOString();
    const sponsorRow = (o: Record<string, unknown> = {}) => ({
        id: 5, type: 'hr_sponsor', source: 'hr_sponsor', sourceId: CASE_ID, title: 'Sponsor an applicant', link: '?view=people-ops&page=needs-you',
        createdAt: at, sponsor: sponsorRaw().peopleCase.sponsor, opensCase: true, ...o,
    });
    const grantRow = (facts: Record<string, unknown> = {}) => ({
        id: 6, type: 'clearance_grant', source: 'clearance_grant', sourceId: '30', title: 'Set a clearance', link: '?view=member&id=30', createdAt: at,
        clearanceGrant: { member: { userId: 30, name: 'Ria Vance' }, level: { id: 5, name: 'L5 · Top Secret' }, held: false, mayGrant: true, ...facts },
    });
    const acts = () => ({ act: vi.fn(async (..._a: unknown[]) => ({ success: true, data: { wrote: 'set', changed: 1 } })), onAnswered: vi.fn(), onToast: vi.fn() });
    const page = (read: NeedsYouRead, o: Partial<NeedsYouPageProps> = {}) => render(<NeedsYouPage {...{
        status: 'ready', read, now: NOW, canClaim: false, officers: 3, onOpenLink: vi.fn(), onOpenCase: vi.fn(), onOpenInterviews: vi.fn(),
        onClaim: vi.fn(async () => undefined), onRetry: vi.fn(), ...o,
    } as NeedsYouPageProps} />);

    it('lands the facts only on their own rows: a sponsor view for another case, or grant facts on another source, are dropped', () => {
        expect(readOf(sponsorRow()).owed.rows[0]).toMatchObject({ sponsor: { caseId: CASE_ID }, opensCase: true });
        const other = readOf(sponsorRow({ sourceId: '0181aaaa-0000-4000-8000-0000000000d2' })).owed.rows[0];
        expect(other).not.toHaveProperty('sponsor');
        expect(other).not.toHaveProperty('opensCase');
        expect(readOf({ ...grantRow(), source: 'hr_sponsor_needed' }).owed.rows[0]).not.toHaveProperty('clearanceGrant');
    });

    it('a sponsor answers on the row (Accept sends the answer, then Needs you reads again), and Open opens the application', async () => {
        const a = acts();
        const onOpenCase = vi.fn();
        page(readOf(sponsorRow()), { owedActs: a, onOpenCase });
        const row = document.querySelector('[data-sponsor-ask]') as HTMLElement;
        expect(row.textContent).toContain('Kit Arden');
        expect(row.textContent).toContain('Medic');
        fireEvent.click(row.querySelector('[data-sponsor-act="open"]') as HTMLElement);
        expect(onOpenCase).toHaveBeenCalledWith(CASE_ID);
        fireEvent.click(row.querySelector('[data-sponsor-act="accept"]') as HTMLElement);
        await waitFor(() => expect(a.act).toHaveBeenCalledWith('hr:answer_sponsorship', { caseId: CASE_ID, answer: 'accept' }));
        await waitFor(() => expect(a.onAnswered).toHaveBeenCalled());
    });

    it('no Open where the case does not open for them', () => {
        page(readOf(sponsorRow()), { owedActs: acts(), canOpenCase: () => false });
        expect(document.querySelector('[data-sponsor-act="open"]')).toBeNull();
        expect(document.querySelector('[data-sponsor-act="accept"]')).not.toBeNull();
    });

    it('the owed grant: Set clearance sends the member and the level shown; Review stays beside it', async () => {
        const a = acts();
        page(readOf(grantRow()), { owedActs: a });
        const row = document.querySelector('[data-clearance-grant]') as HTMLElement;
        expect(row.querySelector('[data-clearance-line]')?.textContent).toContain('L5 · Top Secret');
        expect(row.querySelector('[data-verb="link"]')).not.toBeNull();
        fireEvent.click(row.querySelector('[data-clearance-act="set"]') as HTMLElement);
        await waitFor(() => expect(a.act).toHaveBeenCalledWith(OWED_CLEARANCE_ACTION, { targetUserId: 30, levelId: 5 }));
        await waitFor(() => expect(row.querySelector('[data-clearance-done="set"]')).not.toBeNull());
        expect(a.onAnswered).toHaveBeenCalled();
    });

    it('already held: the row says so and offers Close; no level found: no Set, and the words say why', () => {
        page(readOf(grantRow({ held: true })), { owedActs: acts() });
        expect(document.querySelector('[data-clearance-line]')?.textContent).toContain('They already hold L5 · Top Secret.');
        expect(document.querySelector('[data-clearance-act="close"]')).not.toBeNull();
        cleanup();
        page(readOf(grantRow({ level: null })), { owedActs: acts() });
        expect(document.querySelector('[data-clearance-line]')?.textContent).toContain(CLEARANCE_LEVEL_UNKNOWN);
        expect(document.querySelector('[data-clearance-act]')).toBeNull();
    });

    it('a level above the viewer\'s own clearance (mayGrant false): no Set and no Close, the words say why, Review stays', () => {
        page(readOf(grantRow({ mayGrant: false })), { owedActs: acts() });
        const row = document.querySelector('[data-clearance-grant]') as HTMLElement;
        expect(row.querySelector('[data-clearance-line]')?.textContent).toContain(`Their vetting granted L5 · Top Secret. ${CLEARANCE_ABOVE_YOURS}`);
        expect(row.querySelector('[data-clearance-act]')).toBeNull();
        expect(row.querySelector('[data-verb="link"]')).not.toBeNull();
        cleanup();
        page(readOf(grantRow({ held: true, mayGrant: false })), { owedActs: acts() });
        expect(document.querySelector('[data-clearance-act]')).toBeNull();
        cleanup();
        // A server that sent no mayGrant: the lander reads it as false (hidden, never a Set the clamp refuses).
        const older: Record<string, unknown> = { ...grantRow().clearanceGrant };
        delete older.mayGrant;
        page(readOf({ ...grantRow(), clearanceGrant: older }), { owedActs: acts() });
        expect(document.querySelector('[data-clearance-act]')).toBeNull();
    });

    it('a refusal is said on the row, and the Set stays', async () => {
        const a = acts();
        a.act.mockRejectedValueOnce(new Error('The level owed has changed. Look again.'));
        page(readOf(grantRow()), { owedActs: a });
        fireEvent.click(document.querySelector('[data-clearance-act="set"]') as HTMLElement);
        await waitFor(() => expect(document.querySelector('[data-clearance-refusal]')?.textContent).toBe('The level owed has changed. Look again.'));
        expect(document.querySelector('[data-clearance-act="set"]')).not.toBeNull();
        expect(a.onAnswered).not.toHaveBeenCalled();
    });
});
