import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { ALLIANCES_VIEW, ALLIANCE_RECORD_PAGE, formatAddress, type AlliancePage } from '../../../../lib/addressable';
import { ALLIANCES_NAV, alliancePageOfDef, alliancesLanding, visibleSections, type AllianceAct } from '../../../../lib/moduleNav';
import type { LinkPartnersAnswer } from '../../../../lib/link/types';
import { ActionButton, ModuleHeader, PageBar, refusalWords, type ModuleSection } from '../../../shared/ui';
import { MetaFacts } from '../../../shared/nav/TabModuleNav';
import PartnersPage from '../partners/PartnersPage';
import PartnerPage from '../partners/PartnerPage';
import PairDialog from '../partners/PairDialog';
import PartnerOperationsPage from '../operations/PartnerOperationsPage';
import { PartnerOperationPage } from '../operations/PartnerOperationView';
import OurCardPage from '../card/OurCardPage';
import { useLinkRead } from '../shared/useLinkRead';
import { many } from '../shared/linkWords';

/**
 * Alliances: orgs on myrsi.org and on servers of their own. Three pages with an address each, and two records. A page this viewer cannot open, or a
 * word of an earlier version, is corrected in place.
 */
const AlliancesShell: React.FC = () => {
    const { alliancePage, allianceRecord, allianceAct, openAlliances, replaceAlliances, clearAllianceAct } = useNavigation();
    const { hasPermission } = useAuth();
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const gate = useViewGateContext();
    const sections = useMemo(() => visibleSections(ALLIANCES_NAV, gate), [gate]);
    const pages = useMemo(() => sections.map((s) => alliancePageOfDef(s.pages[0])).filter((p): p is AlliancePage => p !== null), [sections]);
    const named = allianceRecord !== null ? ALLIANCE_RECORD_PAGE[allianceRecord.kind] : alliancePage;
    const page = named !== null && pages.includes(named) ? named : alliancesLanding(sections);
    const record = allianceRecord !== null && ALLIANCE_RECORD_PAGE[allianceRecord.kind] === page ? allianceRecord : null;
    useEffect(() => {
        if (page !== null && (page !== alliancePage || (allianceRecord !== null && record === null))) replaceAlliances(page);
    }, [page, alliancePage, allianceRecord, record, replaceAlliances]);

    const signs = hasPermission('alliance:sign');
    const [pairing, setPairing] = useState<{ address: string; partnerId?: string } | null>(null);
    const [seenAct, setSeenAct] = useState<AllianceAct | null>(null);
    if (allianceAct !== seenAct) {
        setSeenAct(allianceAct);
        if (allianceAct === 'pair' && signs) setPairing({ address: '' });
    }
    useEffect(() => { if (allianceAct !== null) clearAllianceAct(); }, [allianceAct, clearAllianceAct]);

    const read = useLinkRead<LinkPartnersAnswer>(page === 'partners' || page === 'card' ? 'link_partners' : null, 'linkPartners');
    const [resuming, setResuming] = useState(false);
    const resumeAll = async () => {
        if (!(await confirm({ title: 'Resume all alliances?', message: 'Each one shares again what it shared before.', confirmText: 'Resume all' }))) return;
        setResuming(true);
        try {
            await rpcAction('alliance:resume_orgs', {});
        } catch (e) {
            addToast('Not resumed', null, '', { variant: 'error', description: refusalWords(e, 'Try again in a moment.') });
        } finally {
            setResuming(false);
            read.reload();
        }
    };
    const paired = read.data ? (read.data.partners as ReadonlyArray<{ status: string }>).filter((p) => p.status === 'Active').length : null;

    if (page === null) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="alliances-view">
                <PageBar icon={ALLIANCES_NAV.icon} crumbs={[{ label: ALLIANCES_NAV.label }]} />
                <p className="px-4 py-14 sm:px-6 text-[15px] font-semibold text-ink" data-testid="alliances-refused">{"You don't have access to Alliances."}</p>
            </div>
        );
    }
    const dialog = signs && pairing !== null && (
        <PairDialog open desk={read.data?.managed ? read.data.desk : null} address={pairing.address} partnerId={pairing.partnerId} onClose={() => setPairing(null)} onAdded={(id) => { setPairing(null); read.reload(); openAlliances('partners', { record: { kind: 'partner', id } }); }} />
    );
    if (record !== null) {
        return (
            <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="alliances-view" data-alliance-page={page} data-alliance-record={record.kind}>
                {record.kind === 'partner'
                    ? <PartnerPage key={record.id} id={record.id} read={read} onPairAgain={(address) => setPairing({ address, partnerId: record.id })} onAskAgain={() => setPairing({ address: '' })} />
                    : <PartnerOperationPage key={record.id} id={record.id} onBack={() => openAlliances('operations')} />}
                {dialog}
            </div>
        );
    }
    const items: ModuleSection[] = sections.map((s) => {
        const first = alliancePageOfDef(s.pages[0]) ?? 'partners';
        return { key: s.key, label: s.label, icon: s.icon, purpose: s.purpose, current: first === page, onSelect: () => openAlliances(first), href: formatAddress('/', { view: ALLIANCES_VIEW, alliancePage: first }) };
    });
    const pairButton = (
        <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11" onClick={() => setPairing({ address: '' })} data-act="pair">Add a partner</ActionButton>
    );
    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="alliances-view" data-alliance-page={page}>
            <ModuleHeader
                icon={ALLIANCES_NAV.icon}
                title={ALLIANCES_NAV.label}
                sectionsLabel={ALLIANCES_NAV.label}
                sections={items}
                actions={page === 'partners' && signs && read.status === 'ready' && (read.data?.partners.length ?? 0) > 0 ? pairButton : undefined}
                meta={<MetaFacts parts={[paired !== null && paired > 0 && many(paired, 'partner')]} />}
            />
            <div className="flex-1 min-h-0 min-w-0 flex flex-col">
                {page === 'partners' && <PartnersPage read={read} onOpen={(id) => openAlliances('partners', { record: { kind: 'partner', id } })} pair={signs ? pairButton : undefined} onResumeAll={signs ? () => { void resumeAll(); } : undefined} resuming={resuming} />}
                {page === 'operations' && <PartnerOperationsPage onOpen={(id) => openAlliances('operations', { record: { kind: 'operation', id } })} />}
                {page === 'card' && <OurCardPage read={read} />}
            </div>
            {dialog}
        </div>
    );
};

export default AlliancesShell;
