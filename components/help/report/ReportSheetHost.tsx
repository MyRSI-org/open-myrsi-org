import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSession } from '../../../contexts/SessionContext';
import { useData } from '../../../contexts/DataContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { liveNetworkLine } from '../../../lib/liveClient';
import { isClientTier } from '../../../lib/clientTier';
import { collectEnvelope, installCapture, netEnvelopeLines, setCaptureView, type EnvelopeDraft } from '../../../lib/capture/envelope';
import { buildNameNet } from '../../../lib/capture/frameNets';
import type { SupportRealtimeState } from '../../../lib/support/envelope';
import { useReportShortcut } from '../../../hooks/useReportShortcut';
import ReportSheet from './ReportSheet';
import FeatureAskSheet from './FeatureAskSheet';
import { screenLabelOf } from './screenLabel';
import type { FilingResult } from './supportClient';
import { ReportSheetContext, type ReportKind, type ReportSheetApi } from './reportSheetContext';
import { useMembers } from '../../../contexts/MembersContext';
import { notePictureSent, reviewRequired } from '../../../lib/capture/reviewCount';
import { useReportFrame, type RosterPerson } from './useReportFrame';
import { useHeldOperations } from '../../../contexts/OperationsContext';
import { useHeldBulletins } from '../../../contexts/IntelContext';
import { heldCandidates, heldClassified } from '../../../lib/capture/heldClassified';
import { classifiedTitlesOf } from './classifiedTitles';
import { frameRecordFor, relationKindOf } from '../../../lib/support/screenReach';
import { drawnRelationOf } from '../../../lib/support/drawnRelation';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import { useSubsetCurrent } from '../../../contexts/useWatchSubset';

/**
 * Where the report sheet and the feature ask live. One per tenant tree (DashboardApp, inside the surface root so the sheets
 * wear its tokens). It starts the envelope's two rings at boot, binds Alt+B (useReportShortcut), and opens a sheet for
 * whoever asks: the shortcut, the header help icon's long-press, My reports. The nine lines are taken the moment a sheet
 * opens, so nothing done inside the sheet lands in its own envelope.
 *
 * Any signed-in member opens it, a Client included; the server decides the screen, never the sheet.
 */
function realtimeNow(): SupportRealtimeState | null {
    // The tab's live stream (lib/liveClient.ts): no stream at all says nothing, never a fault.
    return liveNetworkLine();
}

/**
 * Discard asks the app's question (useDiscardQuestion): a kit Modal opened after the sheet, so it stacks above it in the top
 * layer, and AppContent draws it on every screen, the handle change and the setup wizard included. Keep holds the words, a
 * second Esc included: the kit's Modal opens again a sheet the browser closes after a keep.
 */

function OpenSheet({ kind, onClose, onSwitch, onFiled }: { kind: ReportKind; onClose: () => void; onSwitch: (kind: ReportKind) => void; onFiled: () => void }) {
    const { currentUser } = useSession();
    const { roles, orgMeta, wikiPages } = useData();
    const { brandingConfig } = useConfig();
    const { activeView, selectedOperation, selectedUnitDetailId, wikiPageId, fleetHull, selectedEventId, marketplaceRecord, academyRecord } = useNavigation();
    const { addToast } = useNotification();
    const isClient = isClientTier(currentUser, orgMeta);
    // On a page of one record whose picture follows a relation, that record's id as the address holds it, taken when the
    // sheet opened (none for a PIN operation's stub: its address draws the Operations board). The server reads the relation
    // itself and ignores an id that is not the reporter's to read; the page as drawn rides with it, only to narrow.
    const [frameRecord] = useState<string | null>(() => frameRecordFor(activeView, {
        operationId: selectedOperation?.id ?? null,
        operationStub: (selectedOperation as { withheld?: unknown } | null)?.withheld === 'code',
        unitId: selectedUnitDetailId,
        wikiPageId,
        fleetHull,
        eventId: selectedEventId,
        marketplaceListing: marketplaceRecord?.kind === 'listing' ? marketplaceRecord.id : null,
        academyCourse: academyRecord?.kind === 'course' && academyRecord.phase === undefined ? academyRecord.id : null,
    }));
    const [frameDrawn] = useState(() => drawnRelationOf(relationKindOf(activeView), frameRecord));
    const screenLabel = useCallback((view: string) => screenLabelOf(view, isClient), [isClient]);
    const discard = useDiscardQuestion();
    // The picture, for a bug only. Every name the browser holds is the roster net; the reveal covers the reporter and the
    // crew their shift sits in (the board's element, when this viewer is sent it). Every classified title the browser holds
    // (classifiedTitles.ts) is the classified net, taken at the same moment.
    const { allUsers, shifts, myElement } = useMembers();
    const operations = useHeldOperations();
    const bulletins = useHeldBulletins();
    const wikiCurrent = useSubsetCurrent('wiki');
    const [frameInputs] = useState(() => {
        const roster: RosterPerson[] = allUsers.map((u) => ({ id: u.id, names: [u.name, u.displayName, u.discordName, u.rsiHandle, u.callsign] }));
        const crew = myElement?.kind === 'crew'
            ? myElement.members.map((m) => shifts.find((s) => s.id === m.shiftId)?.userId).filter((id): id is number => typeof id === 'number')
            : [];
        const classified = classifiedTitlesOf({ operations, wikiPages, wikiCurrent, bulletins, held: heldClassified(), candidates: heldCandidates() });
        return { roster, revealIds: currentUser ? [currentUser.id, ...crew] : [], classified };
    });
    // The nine lines, taken the moment the sheet opens. The clicks and the console lines go through the picture's own nets
    // (every classified title and every name the browser holds, taken at the same moment), so the words carry nothing the
    // picture would block; the reveal is the picture's alone, so a name here is always its kind.
    const [draft] = useState<EnvelopeDraft>(() => {
        const taken = collectEnvelope({
            view: activeView,
            role: currentUser ? {
                name: roles.find((r) => r.id === currentUser.roleId)?.name ?? null,
                clearance: currentUser.clearanceLevel ? { level: currentUser.clearanceLevel.level, name: currentUser.clearanceLevel.name } : null,
                onDuty: currentUser.isDuty === true,
            } : null,
            realtime: realtimeNow(),
        });
        const net = buildNameNet(frameInputs.roster, new Set(), frameInputs.classified);
        return {
            ...taken,
            clicks: taken.clicks ? netEnvelopeLines(taken.clicks, net) : taken.clicks,
            console: taken.console ? netEnvelopeLines(taken.console, net) : taken.console,
        };
    });
    const frame = useReportFrame({
        enabled: kind === 'bug', view: activeView, roster: frameInputs.roster, revealIds: frameInputs.revealIds, classified: frameInputs.classified,
    });
    const host = typeof window !== 'undefined' ? window.location.host : null;
    const [reviewFirst] = useState(() => reviewRequired(host, currentUser?.id));
    const sent = (result: FilingResult) => {
        onClose();
        onFiled();
        // A picture that did not go says why; the report itself went.
        if (result.frameWords) addToast(result.frameWords, null, '', { variant: 'warning' });
        else addToast(result.witnessed ? 'Added to the report you just sent' : "Sent to your org's admins", null, '', { variant: 'success' });
    };
    if (kind === 'ask') {
        return <FeatureAskSheet open onClose={onClose} draft={draft} screenLabel={screenLabel} onSent={sent} confirmDiscard={discard} />;
    }
    return (
        <ReportSheet
            open
            onClose={onClose}
            draft={draft}
            screenLabel={screenLabel}
            orgName={brandingConfig.name || 'Your org'}
            onSent={sent}
            onAsk={() => onSwitch('ask')}
            confirmDiscard={discard}
            frame={frame}
            reviewFirst={reviewFirst}
            onPictureSent={() => notePictureSent(host, currentUser?.id)}
            frameRecord={frameRecord}
            frameDrawn={frameDrawn}
        />
    );
}

export function ReportSheetProvider({ children }: { children: React.ReactNode }) {
    const { currentUser } = useSession();
    const [open, setOpen] = useState<{ kind: ReportKind; n: number } | null>(null);
    const [filed, setFiled] = useState(0);
    const signedIn = currentUser != null;

    useEffect(() => installCapture(), []);
    // The view on screen, for the click ring: a click on a classified view is kept as `[classified]` (lib/capture/envelope.ts).
    const { activeView } = useNavigation();
    useEffect(() => { setCaptureView(activeView); }, [activeView]);

    const openReport = useCallback((kind: ReportKind) => {
        if (!signedIn) return;
        setOpen((o) => (o ? o : { kind, n: Date.now() }));
    }, [signedIn]);
    useReportShortcut(() => openReport('bug'), signedIn && open === null);

    const api = useMemo<ReportSheetApi>(() => ({ openReport, filed }), [openReport, filed]);
    const close = useCallback(() => setOpen(null), []);
    const switchTo = useCallback((kind: ReportKind) => setOpen({ kind, n: Date.now() }), []);
    const onFiled = useCallback(() => setFiled((n) => n + 1), []);

    return (
        <ReportSheetContext value={api}>
            {children}
            {open && signedIn && <OpenSheet key={`${open.kind}-${open.n}`} kind={open.kind} onClose={close} onSwitch={switchTo} onFiled={onFiled} />}
        </ReportSheetContext>
    );
}
