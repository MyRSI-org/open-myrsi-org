import React, { createContext, useState, useCallback, use, useMemo } from 'react';
import {
    User,
    OrganizationalUnit,
    Announcement,
    ExternalTool,
    JobPosting,
    HydratedHRApplication,
} from '../types';
import type { InterviewEdit } from '../lib/peopleOpsReads';
import { useNavActions } from './useNavActions';
import { ModalActionsContext } from './modalActionsContext';

export interface ModalRegistryContextType {
    // Modals
    isCreateModalOpen: boolean; setIsCreateModalOpen: (isOpen: boolean) => void;
    isAdHocModalOpen: boolean; setIsAdHocModalOpen: (isOpen: boolean) => void;
    isCompleteModalOpen: boolean; setIsCompleteModalOpen: (isOpen: boolean) => void;
    isAddResponderModalOpen: boolean; setIsAddResponderModalOpen: (isOpen: boolean) => void;
    isRateRequestModalOpen: boolean; setIsRateRequestModalOpen: (isOpen: boolean) => void;
    isUpdateRequestModalOpen: boolean; setIsUpdateRequestModalOpen: (isOpen: boolean) => void;
    isUnitModalOpen: boolean; setIsUnitModalOpen: (isOpen: boolean) => void;
    isNoticeModalOpen: boolean; setIsNoticeModalOpen: (isOpen: boolean) => void;
    isTriageModalOpen: boolean; setIsTriageModalOpen: (isOpen: boolean) => void;
    isDispatchModalOpen: boolean; setIsDispatchModalOpen: (isOpen: boolean) => void;
    isDeleteAccountModalOpen: boolean; setIsDeleteAccountModalOpen: (isOpen: boolean) => void;
    isAwardSingleCertModalOpen: boolean; setIsAwardSingleCertModalOpen: (isOpen: boolean) => void;
    isAwardSingleCommendModalOpen: boolean; setIsAwardSingleCommendModalOpen: (isOpen: boolean) => void;
    isAddConductEntryModalOpen: boolean; setIsAddConductEntryModalOpen: (isOpen: boolean) => void;
    isExternalToolModalOpen: boolean; setIsExternalToolModalOpen: (isOpen: boolean) => void;
    isSyncUsersModalOpen: boolean; setIsSyncUsersModalOpen: (isOpen: boolean) => void;
    isManageSpecializationsModalOpen: boolean; setIsManageSpecializationsModalOpen: (isOpen: boolean) => void;
    isIssueEamModalOpen: boolean; setIsIssueEamModalOpen: (isOpen: boolean) => void;

    // HR Modals
    isScheduleInterviewModalOpen: boolean; setIsScheduleInterviewModalOpen: (isOpen: boolean) => void;
    isCreateJobModalOpen: boolean; setIsCreateJobModalOpen: (isOpen: boolean) => void;

    // Generic + specific openers
    openModal: (setIsOpen: (isOpen: boolean) => void, data?: any) => void;

    openUnitModal: (unit?: OrganizationalUnit) => void;
    /** Edit `notice`; with `again`, a NEW notice prefilled from it (Broadcasts' Post again). Nothing: a blank new notice. */
    openNoticeModal: (notice?: Announcement, mode?: 'edit' | 'again') => void;
    /** The open composer is a new notice prefilled from `editingNotice` (Post again), not an edit of it. */
    noticeAgain: boolean;
    openExternalToolModal: (tool?: ExternalTool) => void;

    openAwardSingleCertModal: (user: User) => void;
    openAwardSingleCommendModal: (user: User) => void;
    openAddConductEntryModal: (user: User) => void;
    openDeleteAccountModal: () => void;

    openCreateJobModal: (job?: JobPosting) => void;

    openScheduleInterviewModal: (applicant?: HydratedHRApplication | null) => void;
    /** Reschedule: the v15 dialog opened on the sheet's protocol, lead, panel and slot. */
    openEditInterviewModal: (interview: InterviewEdit) => void;
    openSecurityVettingModal: (applicant: HydratedHRApplication) => void;
    openGenericCaseFileModal: (applicant: HydratedHRApplication) => void;
    openIssueEamModal: () => void;

    openWindow: (type: 'request', data: any) => void;
}

/** Every function on the registry (its setters and openers) is a mover; the open flags and `noticeAgain` are its state. */
type ModalMoverKey<T> = { [K in keyof T]-?: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T];
export type ModalActions = Pick<ModalRegistryContextType, ModalMoverKey<ModalRegistryContextType>>;

const ModalRegistryContext = createContext<ModalRegistryContextType | null>(null);

export const ModalRegistryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const {
        setSelectedRequest,
        setEditingUnit,
        setEditingNotice,
        setEditingExternalTool,
        setSelectedUser,
        setEditingJob,
        setEditingInterview,
        setSelectedHRApplicant,
        viewRequestDetails,
        openPeopleOps,
    } = useNavActions();

    // Modals
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [isAdHocModalOpen, setIsAdHocModalOpen] = useState(false);
    const [isCompleteModalOpen, setIsCompleteModalOpen] = useState(false);
    const [isAddResponderModalOpen, setIsAddResponderModalOpen] = useState(false);
    const [isRateRequestModalOpen, setIsRateRequestModalOpen] = useState(false);
    const [isUpdateRequestModalOpen, setIsUpdateRequestModalOpen] = useState(false);
    const [isUnitModalOpen, setIsUnitModalOpen] = useState(false);
    const [isNoticeModalOpen, setIsNoticeModalOpen] = useState(false);
    const [noticeAgain, setNoticeAgain] = useState(false);
    const [isTriageModalOpen, setIsTriageModalOpen] = useState(false);
    const [isDispatchModalOpen, setIsDispatchModalOpen] = useState(false);
    const [isDeleteAccountModalOpen, setIsDeleteAccountModalOpen] = useState(false);
    const [isAwardSingleCertModalOpen, setIsAwardSingleCertModalOpen] = useState(false);
    const [isAwardSingleCommendModalOpen, setIsAwardSingleCommendModalOpen] = useState(false);
    const [isAddConductEntryModalOpen, setIsAddConductEntryModalOpen] = useState(false);
    const [isExternalToolModalOpen, setIsExternalToolModalOpen] = useState(false);
    const [isSyncUsersModalOpen, setIsSyncUsersModalOpen] = useState(false);
    const [isManageSpecializationsModalOpen, setIsManageSpecializationsModalOpen] = useState(false);
    const [isIssueEamModalOpen, setIsIssueEamModalOpen] = useState(false);

    // HR Modals
    const [isScheduleInterviewModalOpen, setIsScheduleInterviewModalOpen] = useState(false);
    const [isCreateJobModalOpen, setIsCreateJobModalOpen] = useState(false);
    // The v15 apply, transfer, clearance, prospect and case-file modals are gone (their v16 sheets: ApplySheet, Me ›
    // Requests' RequestSheet, AddApplicantSheet, OpenCaseSheet), with the never-opened template and position flags.

    // --- HELPER FUNCTIONS ---

    const openModal = useCallback((setIsOpen: (isOpen: boolean) => void, data?: any) => {
        if (data) {
            if (setIsOpen === setIsRateRequestModalOpen || setIsOpen === setIsCompleteModalOpen || setIsOpen === setIsAddResponderModalOpen || setIsOpen === setIsUpdateRequestModalOpen || setIsOpen === setIsTriageModalOpen || setIsOpen === setIsDispatchModalOpen) {
                setSelectedRequest(data);
            }
        }
        setIsOpen(true);
    }, [setSelectedRequest]);

    const openWindow = useCallback((type: 'request', data: any) => {
        if (type === 'request') viewRequestDetails(data);
    }, [viewRequestDetails]);

    // Specific Openers

    const openUnitModal = useCallback((unit?: OrganizationalUnit) => {
        setEditingUnit(unit);
        setIsUnitModalOpen(true);
    }, [setEditingUnit]);

    const openNoticeModal = useCallback((notice?: Announcement, mode: 'edit' | 'again' = 'edit') => {
        setNoticeAgain(mode === 'again' && notice !== undefined);
        setEditingNotice(notice);
        setIsNoticeModalOpen(true);
    }, [setEditingNotice]);

    const openExternalToolModal = useCallback((tool?: ExternalTool) => {
        setEditingExternalTool(tool);
        setIsExternalToolModalOpen(true);
    }, [setEditingExternalTool]);

    // User Admin Helpers
    const openAwardSingleCertModal = useCallback((user: User) => { setSelectedUser(user); setIsAwardSingleCertModalOpen(true); }, [setSelectedUser]);
    const openAwardSingleCommendModal = useCallback((user: User) => { setSelectedUser(user); setIsAwardSingleCommendModalOpen(true); }, [setSelectedUser]);
    const openAddConductEntryModal = useCallback((user: User) => { setSelectedUser(user); setIsAddConductEntryModalOpen(true); }, [setSelectedUser]);
    const openDeleteAccountModal = useCallback(() => setIsDeleteAccountModalOpen(true), []);

    // HR Helpers
    const openCreateJobModal = useCallback((job?: JobPosting) => { setEditingJob(job); setIsCreateJobModalOpen(true); }, [setEditingJob]);

    const openScheduleInterviewModal = useCallback((applicant?: HydratedHRApplication | null) => { setEditingInterview(undefined); setSelectedHRApplicant(applicant || null); setIsScheduleInterviewModalOpen(true); }, [setEditingInterview, setSelectedHRApplicant]);
    const openEditInterviewModal = useCallback((interview: InterviewEdit) => { setEditingInterview(interview); setSelectedHRApplicant(null); setIsScheduleInterviewModalOpen(true); }, [setEditingInterview, setSelectedHRApplicant]);

    // A case opens its case file (`?view=people-ops&case=<uuid>`), whatever its kind: an application too, since the v15
    // application file retired onto it. The file reads itself (the ONE 404 for a case the viewer may not open).
    const openSecurityVettingModal = useCallback((applicant: HydratedHRApplication) => {
        openPeopleOps(null, { caseId: applicant.id });
    }, [openPeopleOps]);

    const openGenericCaseFileModal = useCallback((applicant: HydratedHRApplication) => {
        openPeopleOps(null, { caseId: applicant.id });
    }, [openPeopleOps]);

    const openIssueEamModal = useCallback(() => setIsIssueEamModalOpen(true), []);

    // The movers as one value for the tree's life (each is a state setter or a callback over stable setters), so a route
    // wrapper that opens a dialog never re-renders when one opens or closes; the whole registry changes with its flags.
    const actions = useMemo<ModalActions>(() => ({
        setIsCreateModalOpen, setIsAdHocModalOpen, setIsCompleteModalOpen, setIsAddResponderModalOpen, setIsRateRequestModalOpen,
        setIsUpdateRequestModalOpen, setIsUnitModalOpen, setIsNoticeModalOpen, setIsTriageModalOpen, setIsDispatchModalOpen,
        setIsDeleteAccountModalOpen, setIsAwardSingleCertModalOpen, setIsAwardSingleCommendModalOpen, setIsAddConductEntryModalOpen,
        setIsExternalToolModalOpen, setIsSyncUsersModalOpen, setIsManageSpecializationsModalOpen, setIsIssueEamModalOpen,
        setIsScheduleInterviewModalOpen, setIsCreateJobModalOpen,
        openModal, openUnitModal, openNoticeModal, openExternalToolModal,
        openAwardSingleCertModal, openAwardSingleCommendModal, openAddConductEntryModal, openDeleteAccountModal,
        openCreateJobModal, openScheduleInterviewModal, openEditInterviewModal, openSecurityVettingModal, openGenericCaseFileModal,
        openIssueEamModal, openWindow,
    }), [
        openModal, openUnitModal, openNoticeModal, openExternalToolModal,
        openAwardSingleCertModal, openAwardSingleCommendModal, openAddConductEntryModal, openDeleteAccountModal,
        openCreateJobModal, openScheduleInterviewModal, openEditInterviewModal, openSecurityVettingModal, openGenericCaseFileModal,
        openIssueEamModal, openWindow,
    ]);

    // Deps are every open flag (the movers are one value above). Memoized so the registry's identity holds across
    // NavigationContext-driven re-renders and its readers re-render only when a flag changes.
    const value = useMemo<ModalRegistryContextType>(() => ({
        ...actions,
        isCreateModalOpen, isAdHocModalOpen, isCompleteModalOpen, isAddResponderModalOpen, isRateRequestModalOpen,
        isUpdateRequestModalOpen, isUnitModalOpen, isNoticeModalOpen, noticeAgain, isTriageModalOpen, isDispatchModalOpen,
        isDeleteAccountModalOpen, isAwardSingleCertModalOpen, isAwardSingleCommendModalOpen, isAddConductEntryModalOpen,
        isExternalToolModalOpen, isSyncUsersModalOpen, isManageSpecializationsModalOpen, isIssueEamModalOpen,
        isScheduleInterviewModalOpen, isCreateJobModalOpen,
    }), [
        actions,
        isCreateModalOpen, isAdHocModalOpen, isCompleteModalOpen, isAddResponderModalOpen, isRateRequestModalOpen,
        isUpdateRequestModalOpen, isUnitModalOpen, isNoticeModalOpen, noticeAgain, isTriageModalOpen, isDispatchModalOpen,
        isDeleteAccountModalOpen, isAwardSingleCertModalOpen, isAwardSingleCommendModalOpen, isAddConductEntryModalOpen,
        isExternalToolModalOpen, isSyncUsersModalOpen, isManageSpecializationsModalOpen, isIssueEamModalOpen,
        isScheduleInterviewModalOpen, isCreateJobModalOpen,
    ]);

    return (
        <ModalActionsContext value={actions}>
            <ModalRegistryContext value={value}>{children}</ModalRegistryContext>
        </ModalActionsContext>
    );
};

/** The registry where one is mounted, else null: for a screen that offers a modal only when it can open (never throws). */
export const useOptionalModalRegistry = () => use(ModalRegistryContext);

export const useModalRegistry = () => {
    const context = use(ModalRegistryContext);
    if (!context) {
        throw new Error('useModalRegistry must be used within a ModalRegistryProvider');
    }
    return context;
};
