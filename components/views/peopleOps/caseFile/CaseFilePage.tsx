import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useHR } from '../../../../contexts/HRContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { useOpenNotificationLink } from '../../../../hooks/useOpenNotificationLink';
import { isClientTier } from '../../../../lib/clientTier';
import { moduleOn } from '../../../../lib/modules';
import { advisoriesOpen } from '../../../../lib/moduleNav';
import { tenureWords } from '../../../../lib/memberChip';
import { canOpenView } from '../../../../lib/viewGates';
import { canOpenConsolePage } from '../../../../lib/navManifest';
import { NEEDS_YOU_VIEW } from '../../../../lib/addressable';
import apiService from '../../../../services/apiService';
import { caseLink } from '../../../../lib/governmentLinks';
import { DisputeSlot, ReferToCourtSlot } from '../../government/justice/CourtSlots';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import { findSubjectRowByHandle } from '../../intel/shell/useHandleOpen';
import {
    findApplicationCard, peopleOpsAct, readCaseInterviews, readCaseOfficers, readDeclineCooldownDays, readFineAccounts, readInterviewEdit,
    readInterviewers, readInterviewSheet, readMemberCasework, readOnboardingTrack, readPeopleCase, readPriorCases, readRecruitment,
} from '../peopleOpsClient';
import type { PeopleInterviewRow } from '../../../../lib/peopleOpsReads';
import { useOptionalModalActions } from '../../../../contexts/useModalActions';
import CaseFileView, { type ApplicationSupport, type InterviewKit } from './CaseFileView';
import CaseScreening from './CaseScreening';
import type { CaseFileView as CaseFileData, CaseRead } from './caseFileModel';
import type { Picked } from './CaseDialogs';

/**
 * The case file as the app mounts it (`?view=people-ops&case=<uuid>`): the view's reads and writes, the viewer's
 * permissions, the pickers' lists from the roster contexts, the subject's card, the screening panel for an Intelligence
 * reader, the links out, and an application's own kit: its stages, its interviews held in place, the applicant's
 * background, the accept's onboarding links and the accepted member's line.
 */
/** The acts that change an application's row as the hr read holds it (the interview form opens on it): read again after them. */
const APPLICATION_ACTS: ReadonlySet<string> = new Set(['hr:resume', 'hr:hold', 'hr:move_stage', 'hr:decline_application', 'hr:accept_application']);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/**
 * `load` and `readOnly`: the console's Bans page mounts the case record of a ban appeal while People Ops is off, read
 * through the core `ban_appeal?id=` record and drawn read-only: People Ops' acts are behind its switch, and the appeal is
 * decided on the Bans page. There `bar={false}`: the console's record view carries the crumbs.
 */
export default function CaseFilePage({ caseId, load, readOnly = false, bar = true }: { caseId: string; load?: (caseId: string, before: string | null) => Promise<CaseRead>; readOnly?: boolean; bar?: boolean }) {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta, fetchUserDetail } = useData();
    const { members, allUsers, securityClearances, ranks, units } = useMembers();
    const { hrApplicants, hrTemplates, refreshHR } = useHR();
    const { openPeopleOps, openConsole, viewMemberProfile, setActiveView } = useNavActions();
    const modals = useOptionalModalActions();
    const openScheduleInterviewModal = modals?.openScheduleInterviewModal;
    const openEditInterviewModal = modals?.openEditInterviewModal;
    const { addToast, confirm } = useNotification();
    const openLink = useOpenNotificationLink();
    const gate = useViewGateContext();
    const [now] = useState(() => Date.now());
    // A member who opens a case without People Ops (the case-only frame): its crumb opens nothing, and Needs you is the bell's page.
    const peopleOpsOpens = canOpenView('people-ops', gate);

    const picked = useMemo(() => ({
        members: members.filter((m) => !isClientTier(m, orgMeta)).sort((a, b) => a.name.localeCompare(b.name)),
        clearances: [...securityClearances].sort((a, b) => a.level - b.level).map((c) => ({ id: c.id, name: c.name, level: c.level })),
        ranks: ranks.map((r) => ({ id: r.id, name: r.name })),
        units: units.map((u) => ({ id: u.id, name: u.name })),
    }), [members, orgMeta, securityClearances, ranks, units]);
    const held = hrApplicants.find((a) => a.id === caseId) ?? null;

    // An application's own acts change its row in the hr read (Recruitment's lists and the interview form read it), so it is read again after each.
    const act = useCallback(async (action: string, payload: Record<string, unknown>) => {
        const answer = await peopleOpsAct(action, payload);
        if (APPLICATION_ACTS.has(action)) void refreshHR();
        return answer;
    }, [refreshHR]);

    // The Recruitment row's reads and dialogs' facts, on the application's own file (an `hr:recruiter` reader only).
    const holdsSetup = hasPermission('hr:admin');
    const [cooldownDays, setCooldownDays] = useState<number | null>(null);
    useEffect(() => {
        if (!holdsSetup) return undefined;
        let live = true;
        readDeclineCooldownDays().then((d) => { if (live) setCooldownDays(d); }, () => { if (live) setCooldownDays(null); });
        return () => { live = false; };
    }, [holdsSetup]);
    // The card is found among every application (open, held or decided) by the applicant's name or handle.
    const readPipeline = useCallback((f: CaseFileData) => findApplicationCard(f, readRecruitment), []);
    // The interviews held in place: the same kit the Interviews page lends its list.
    const nameOf = useCallback((userId: number) => members.find((x) => x.id === userId)?.name ?? 'A member', [members]);
    const protocolOf = useCallback((templateId: number | null) => {
        const t = templateId === null ? undefined : hrTemplates.find((x) => x.id === templateId);
        return t ? { name: t.name, questions: t.questions?.length ?? 0 } : null;
    }, [hrTemplates]);
    const reschedule = useCallback((row: PeopleInterviewRow) => {
        if (!openEditInterviewModal) return;
        readInterviewEdit(row.id, row.candidateName).then(openEditInterviewModal, () => addToast("That interview couldn't be read. Try again.", null, '', { variant: 'error' }));
    }, [openEditInterviewModal, addToast]);
    const interviewKit = useMemo<InterviewKit | undefined>(() => (openEditInterviewModal ? {
        loadSheet: readInterviewSheet, protocolOf, nameOf, loadInterviewers: readInterviewers, confirm, onReschedule: reschedule,
    } : undefined), [openEditInterviewModal, protocolOf, nameOf, confirm, reschedule]);
    const loadCasework = useCallback(async (memberId: number) => (await readMemberCasework(memberId, 25, null)).rows, []);
    const mayOnboarding = hasPermission('hr:recruiter') || hasPermission('hr:admin');
    const memberLine = useCallback((userId: number) => {
        const m = members.find((x) => x.id === userId) as { unit?: { name?: string } | null; rank?: { name?: string } | null } | undefined;
        const parts = [m?.unit?.name, m?.rank?.name].filter((x): x is string => typeof x === 'string' && x !== '');
        return parts.length > 0 ? parts.join(' · ') : null;
    }, [members]);
    // The screening background's link to their record: as the subject card offers it (the record opens for this viewer, never a Client's).
    const recordOpens = canOpenView('member-record', gate);
    const openRecordOf = useCallback((userId: number) => {
        const row = allUsers.find((u) => u.id === userId) ?? null;
        if (!recordOpens || (row && isClientTier(row, orgMeta))) return undefined;
        return () => viewMemberProfile(userId);
    }, [recordOpens, allUsers, orgMeta, viewMemberProfile]);
    const application = useMemo<ApplicationSupport>(() => ({
        readPipeline,
        loadInterviews: readCaseInterviews,
        onSchedule: held && openScheduleInterviewModal && hasPermission('hr:recruiter') ? () => openScheduleInterviewModal(held) : undefined,
        positionsOf: (userId: number) => ((members.find((x) => x.id === userId) as { positions?: Array<{ id: number; name: string }> } | undefined)?.positions ?? []).map((x) => ({ id: x.id, name: x.name })),
        memberCount: orgMeta?.memberCount,
        memberLimit: orgMeta?.memberLimit,
        cooldownDays,
        interviewKit,
        loadDetail: fetchUserDetail,
        loadCasework,
        loadTrack: hasPermission('hr:recruiter') ? readOnboardingTrack : undefined,
        onOpenOnboarding: mayOnboarding ? () => openPeopleOps('onboarding', { tab: 'probation' }) : undefined,
        onChangeOnboarding: holdsSetup && canOpenConsolePage('people.onboarding', gate) ? () => openConsole('people.onboarding') : undefined,
        memberLine,
        openRecordOf,
    }), [readPipeline, held, hasPermission, openScheduleInterviewModal, members, orgMeta, cooldownDays, interviewKit, fetchUserDetail, loadCasework,
        mayOnboarding, openPeopleOps, holdsSetup, gate, openConsole, memberLine, openRecordOf]);

    const readSeats = useCallback(async (memberId: number): Promise<Picked[]> => {
        if (!hasPermission('gov:view')) return [];
        const data = await apiService.getStateSubset(`gov_member_seats&id=${memberId}`);
        const seats = isObj(data) && Array.isArray(data.seats) ? data.seats : [];
        return seats.flatMap((s) => (isObj(s) && isId(s.holderId) && isObj(s.office) && typeof s.office.name === 'string'
            ? [{ id: s.holderId, name: s.office.name }] : []));
    }, [hasPermission]);
    const readAccounts = useCallback(async (): Promise<Picked[]> => (hasPermission('finance:view') ? readFineAccounts() : []), [hasPermission]);

    // The court's two verbs open the case they opened (the case-only frame for a member without gov:view).
    const openCourtCase = useCallback((id: string) => openLink(caseLink(id)), [openLink]);
    const onOpenLink = useCallback((link: { source: string; id: string }) => {
        const to = link.source === 'operation' ? `?view=operation-detail&operation=${link.id}`
            : link.source === 'intel_subject' ? `?view=intel&subject=${link.id}`
                : link.source === 'hr_case' ? `?view=people-ops&case=${link.id}` : null;
        if (to) openLink(to);
    }, [openLink]);

    return (
        <CaseFileView
            caseId={caseId}
            bar={bar}
            now={now}
            selfId={currentUser?.id ?? null}
            can={readOnly ? () => false : hasPermission}
            load={load ?? readPeopleCase}
            act={act}
            onPeopleOps={peopleOpsOpens ? () => openPeopleOps(null) : undefined}
            onCasework={() => openPeopleOps('casework', { tab: 'cases' })}
            onNeedsYou={peopleOpsOpens ? () => openPeopleOps('needs-you') : () => setActiveView(NEEDS_YOU_VIEW)}
            {...picked}
            finances={moduleOn(gate.features, 'finances')}
            government={gate.governmentsEnabled === true}
            readSeats={readSeats}
            readAccounts={readAccounts}
            readOfficers={readCaseOfficers}
            application={application}
            onOpenLink={onOpenLink}
            subject={(f) => ((f.subjectUserId ?? f.applicantUserId) !== null ? <CaseSubjectCard file={f} now={now} /> : null)}
            screening={(f) => (advisoriesOpen(gate) && f.subjectHandle ? <CaseScreening handle={f.subjectHandle} find={findSubjectRowByHandle} /> : null)}
            onToast={(words, tone) => addToast(words, null, '', { variant: tone })}
            caseRailActions={(f, canWrite) => <ReferToCourtSlot file={f} canWrite={canWrite} can={hasPermission} gate={gate} onOpened={openCourtCase} />}
            findingActions={(f) => ('view' in f && f.view === 'subject' ? <DisputeSlot finding={f} nowMs={now} gate={gate} onOpened={openCourtCase} /> : null)}
        />
    );
}

type Prior = { state: 'loading' } | { state: 'ready'; count: number; more: boolean } | { state: 'failed' };

/**
 * The subject's card beside the allegation (1i): how long they have served (an applicant on the Client role has no
 * service), their prior cases for a caseworker (cases this viewer may read, opened before this one; a floor past the
 * page, "Couldn't read" when it failed), and Open record where the member's record opens for this viewer.
 */
export function CaseSubjectCard({ file, now }: { file: CaseFileData; now: number }) {
    const { allUsers } = useMembers();
    const { orgMeta } = useData();
    const { hasPermission } = useAuth();
    const { viewMemberProfile } = useNavActions();
    const recordOpens = canOpenView('member-record', useViewGateContext());
    const id = file.subjectUserId ?? file.applicantUserId;
    const row = id === null ? null : allUsers.find((u) => u.id === id) ?? null;
    const client = !!row && isClientTier(row, orgMeta);
    const caseworker = hasPermission('hr:recruiter');
    const [prior, setPrior] = useState<Prior>({ state: 'loading' });
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        if (id === null || !caseworker) return undefined;
        let live = true;
        readPriorCases(id, file.id, file.createdAt).then(
            (p) => { if (live) setPrior({ state: 'ready', ...p }); },
            () => { if (live) setPrior({ state: 'failed' }); },
        );
        return () => { live = false; };
    }, [id, caseworker, file.id, file.createdAt, nonce]);
    if (id === null) return null;
    const service = client ? 'Applicant' : row ? (tenureWords(row.tenureStartDate ?? row.createdAt, now) ?? 'Not recorded') : 'Not recorded';
    return (
        <section aria-labelledby="case-subject-card" className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-panel p-4" data-capture="classified" data-testid="case-subject-card">
            <h2 id="case-subject-card" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">Subject's record</h2>
            <dl className="flex flex-col gap-1.5 text-[12.5px]">
                <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-mute">Service</dt>
                    <dd className="font-mono font-semibold uppercase text-ink" data-testid="case-subject-service">{service}</dd>
                </div>
                {caseworker && (
                    <div className="flex items-baseline justify-between gap-3">
                        <dt className="text-mute">Prior cases</dt>
                        <dd className="font-mono font-semibold text-ink" data-testid="case-subject-prior">
                            {prior.state === 'ready' ? `${prior.count.toLocaleString('en-GB')}${prior.more ? '+' : ''}`
                                : prior.state === 'failed' ? <ActionButton variant="link" size="sm" onClick={() => { setPrior({ state: 'loading' }); setNonce((n) => n + 1); }}>Couldn't read. Try again</ActionButton>
                                    : <span className="text-faint">·</span>}
                        </dd>
                    </div>
                )}
            </dl>
            {!client && recordOpens && (
                <span>
                    <ActionButton variant="link" size="sm" onClick={() => viewMemberProfile(id)} data-testid="case-subject-open-record">
                        <MonoLabel size="xs" tone="ok" weight="bold">Open record</MonoLabel>
                        <i className="fa-solid fa-arrow-right ml-1.5 text-[10px]" aria-hidden="true" />
                    </ActionButton>
                </span>
            )}
        </section>
    );
}
