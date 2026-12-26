import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../../../contexts/AuthContext';
import { useGovernment } from '../../../../../../contexts/GovernmentContext';
import { useWatchSubset } from '../../../../../../contexts/useWatchSubset';
import { useViewGateContext } from '../../../../../../hooks/useJumpTo';
import { useOpenNotificationLink } from '../../../../../../hooks/useOpenNotificationLink';
import { canOpenConsolePage } from '../../../../../../lib/navManifest';
import { canOpenView } from '../../../../../../lib/viewGates';
import { governmentTypeLabel } from '../../../../../../lib/governmentTemplates';
import type { GovOverview } from '../../../../../../lib/governmentReads';
import { ActionButton, Banner, TabStrip } from '../../../../../shared/ui';
import GovernmentSetupWizard from '../../../../government/GovernmentSetupWizard';
import ConstitutionTab from '../../../../government/ConstitutionTab';
import { landOverview } from '../../../../government/overview/overviewModel';
import { useGovRead } from '../../../../government/shell/useGovRead';
import ConsolePage from '../../shell/ConsolePage';
import ConsoleSkeleton from '../../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../../shell/useConsoleAddress';
import { useNow } from '../../shell/useNow';
import { useUnsavedPages } from '../../publicFace/draftStore';
import type { ConsolePageRenderProps } from '../../registry/types';
import OfficesSection from './OfficesSection';
import ChambersSection from './ChambersSection';
import SetupSection, { SETUP_DRAFT_KEY, type SetupServer } from './SetupSection';
import { GOV_CONSOLE_TABS, UNNAMED_SETUP, allOffices, itemOfTab, sectionsOn, structureFact, tabOfItem, type GovConsoleTab } from './governmentConsoleModel';

/**
 * Admin console › Structure › Government. Off LegacyMount: the v15 settings tab is gone and everything it did lives here or
 * one click away.
 *
 *   Government off   the page says so and links to Modules, the one switch (the page leaves the console with the module,
 *                    so a switch here could turn it off and never back on); nothing else is drawn;
 *   no government    the one founding flow (GovernmentSetupWizard), opened only when the strict structure read SUCCEEDED
 *                    and found no government and no office;
 *   a government     three page tabs on ConsolePage, addressed by the console's `item`: Setup (name, type, description,
 *                    the sections members see), Offices (branches and offices, their order, appoint and remove; New office
 *                    and New branch are its header's), and the Constitution (the wiki editor and its printable page).
 *                    Restructure is the header's other act and opens the same founding flow, in its dialog frame.
 *   offices, never   an org whose v15 offices were built without ever saving a government: it manages them here as v15
 *   named            let it (Setup names it, which sets it up and changes nothing else; Offices as above). Its Constitution
 *                    waits for the name (there is no government row to write it to). Restructure there is a founding over
 *                    those offices, and the flow says what it ends.
 *
 * Setup and the Constitution are drawn from the government bundle, and ONLY from an answer it gave: while it reads, a
 * skeleton; once it settled without one, "Couldn't read" (never an empty form or "No constitution has been drafted yet",
 * whose Draft would write over the real one). The empty Setup is drawn only when the STRICT read said there is no
 * government. Every read that failed says so in its place; an empty government is said only when the read succeeded. A
 * viewer whose permission set changes the government (gov:admin) but cannot read it (gov:view) is told so, never left on
 * "Couldn't read".
 */
export default function GovernmentConsolePage({ page, item }: ConsolePageRenderProps) {
    const { currentUser, hasPermission } = useAuth();
    const { governmentConfig, governmentsFeatureConfig, governmentBranches, governmentChamberLayouts, refreshGovernment } = useGovernment();
    const ctx = useViewGateContext();
    const openLink = useOpenNotificationLink();
    const { open, setItem } = useConsoleAddress();
    const nowMs = useNow();
    const unsaved = useUnsavedPages();
    const govOn = governmentsFeatureConfig?.enabled === true;
    const canRead = hasPermission('gov:view');
    useWatchSubset('government', govOn && canRead);
    const [restructuring, setRestructuring] = useState(false);
    const [adding, setAdding] = useState<'office' | 'branch' | null>(null);

    // The bundle read this page asked for: reading until it settles (the context swallows a failure, so "settled with no
    // config" is the failure). Only the newest read decides.
    const [bundle, setBundle] = useState<'reading' | 'settled'>('reading');
    const bundleSeqRef = useRef(0);
    const readBundle = useCallback(async () => {
        const seq = ++bundleSeqRef.current;
        setBundle('reading');
        try { await refreshGovernment(); } catch { /* the context reports nothing more; the page says Couldn't read */ }
        if (seq === bundleSeqRef.current) setBundle('settled');
    }, [refreshGovernment]);
    // The page's own read as it opens (the state starts at reading; only its settling is set, from the answer).
    useEffect(() => {
        if (!govOn || !canRead) return;
        const seq = ++bundleSeqRef.current;
        void Promise.resolve(refreshGovernment()).catch(() => undefined).then(() => { if (seq === bundleSeqRef.current) setBundle('settled'); });
    }, [govOn, canRead, refreshGovernment]);
    const overview = useGovRead<GovOverview>(govOn && canRead ? 'gov_overview' : null, landOverview);
    const reload = useCallback(async () => {
        await Promise.all([overview.reload(), readBundle()]);
    }, [overview, readBundle]);

    const data = overview.state.status === 'ok' ? overview.state.data : null;
    const structure = data && data.structure.state === 'ok' ? data.structure.data : null;
    // The strict read's answer: a government row (named), offices that stand without one, or neither (founding).
    const named = structure !== null && structure.government !== null;
    const standing = structure !== null && (structure.branches.length > 0 || structure.unbranched.length > 0);
    const exists = named || standing;
    // Offices that stand with no government row: Setup draws the empty form (the strict read said so) and the Constitution
    // waits for the name. A config the bundle has (written since the strict read) wins.
    const unnamed = exists && !named && !governmentConfig;

    const where = tabOfItem(item);
    // Chambers is the switch's own write (gov:admin): hidden, and its address corrected, for anyone else.
    const wrongTab = where !== null && ((where.tab === 'constitution' && unnamed) || (where.tab === 'chambers' && !hasPermission('gov:admin')));
    // The address names something this page does not draw: corrected in place (a replace, never a new entry).
    useEffect(() => { if (where === null || wrongTab) setItem(null, { replace: true }); }, [where, wrongTab, setItem]);
    const tab: GovConsoleTab = wrongTab ? 'setup' : where?.tab ?? 'setup';
    const focusOfficeId = where?.officeId ?? null;

    // The office the address names (the office record's "Edit the office"): its form is open while the structure has it; one
    // it does not have leaves Offices open with a notice, judged once the structure is read.
    const known = structure !== null && focusOfficeId !== null && allOffices(structure).some((o) => o.id === focusOfficeId);
    const officeMissing = structure !== null && focusOfficeId !== null && !known;
    const editOffice = useCallback((id: number | null) => setItem(id === null ? 'offices' : String(id), { replace: true }), [setItem]);

    const setupServer = useMemo<SetupServer | null>(() => (governmentConfig
        ? {
            name: governmentConfig.name ?? '',
            governmentType: String(governmentConfig.governmentType ?? 'custom'),
            description: governmentConfig.description ?? '',
            sections: sectionsOn(governmentConfig.tabs ?? null).join(','),
        }
        : null), [governmentConfig]);

    const canModules = canOpenConsolePage('modules', ctx);
    const openModules = canModules ? () => open('modules') : null;
    const can = { manage: hasPermission('gov:manage'), admin: hasPermission('gov:admin') };
    const openOffice = canOpenView('government', ctx)
        ? (id: number) => openLink(`?view=government&page=overview&office=${id}`)
        : null;

    if (!govOn) {
        return (
            <ConsolePage page={page} width="narrow">
                <Banner
                    tone="warn"
                    variant="boxed"
                    title="Government is off"
                    action={openModules
                        ? <ActionButton variant="link" size="sm" onClick={openModules} className="max-md:min-h-11">Open Modules</ActionButton>
                        : undefined}
                    data-testid="gov-console-off"
                >
                    {openModules
                        ? 'Members can\'t see it and nothing in it can change. It is switched on in Modules.'
                        : 'Members can\'t see it and nothing in it can change. It is switched on in Admin console › Modules, by someone who can open that page.'}
                </Banner>
            </ConsolePage>
        );
    }

    if (!canRead) {
        return (
            <ConsolePage page={page} width="narrow">
                <Banner tone="warn" variant="boxed" title="You can change the government but not read it" data-testid="gov-console-no-view">
                    {'This page reads the government with gov:view, which your permission set doesn\'t hold. Whoever manages permission sets can add it beside gov:admin.'}
                </Banner>
            </ConsolePage>
        );
    }

    // What the bundle gave, or why it gave nothing: a skeleton while it reads, Couldn't read once it settled without it.
    const fromBundle = (draw: () => React.ReactNode) => {
        if (governmentConfig) return draw();
        if (bundle === 'reading') return <ConsoleSkeleton rows={5} />;
        return <ConsoleUnavailable onRetry={() => void readBundle()} />;
    };

    const landOnOffices = () => setItem(itemOfTab('offices'), { replace: true });

    const body = () => {
        if (overview.state.status === 'loading') return <ConsoleSkeleton rows={6} />;
        if (!data || !structure) return <ConsoleUnavailable onRetry={() => void reload()} />;
        if (!exists) {
            return (
                <div className="max-w-[1080px]">
                    {/* Founded: the next job is filling its chairs, so the page opens on Offices. */}
                    <GovernmentSetupWizard founding onComplete={() => { landOnOffices(); void reload(); }} />
                </div>
            );
        }
        if (tab === 'setup') {
            const setup = (server: SetupServer, key: string) => (
                <SetupSection key={key} server={server} unnamed={key === 'setup-unnamed'} onSaved={reload} onOpenModules={openModules} />
            );
            if (unnamed) return setup(UNNAMED_SETUP, 'setup-unnamed');
            return fromBundle(() => setupServer && setup(setupServer, 'setup'));
        }
        if (tab === 'constitution') {
            return fromBundle(() => <ConstitutionTab governmentConfig={governmentConfig} canAdmin={can.admin} inConsole />);
        }
        if (tab === 'chambers') {
            // Drawn from a landed read only (the layouts are unread until one lands, never "none chosen"): a skeleton while
            // the bundle reads, Couldn't read once it settled without them.
            if (governmentChamberLayouts) return <ChambersSection structure={structure} layouts={governmentChamberLayouts} onSaved={reload} />;
            if (bundle === 'reading') return <ConsoleSkeleton rows={5} />;
            return <ConsoleUnavailable onRetry={() => void readBundle()} />;
        }
        return (
            <>
                {officeMissing && <Banner tone="warn" title="That office isn't in the government any more." className="mb-4" data-testid="gov-office-gone" />}
                <OfficesSection
                    structure={structure}
                    vacancies={data.vacancies}
                    bundleBranches={governmentBranches}
                    adding={adding}
                    onAddClosed={() => setAdding(null)}
                    onOpenOffice={openOffice}
                    nowMs={nowMs}
                    can={can}
                    meId={currentUser?.id ?? null}
                    editingId={known ? focusOfficeId : null}
                    onEdit={editOffice}
                    onChanged={reload}
                    onRestructure={() => setRestructuring(true)}
                />
            </>
        );
    };

    const tabs = exists ? (
        <TabStrip
            ruled={false}
            value={tab}
            onChange={(k) => setItem(itemOfTab(k as GovConsoleTab))}
            items={GOV_CONSOLE_TABS.filter((t) => !(unnamed && t.key === 'constitution') && !(t.key === 'chambers' && !can.admin)).map((t) => ({
                key: t.key,
                label: t.label,
                ...(t.key === 'setup' && unsaved.has(SETUP_DRAFT_KEY)
                    ? { badge: <span className="inline-flex items-center gap-1 text-[11px] text-warn"><span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />Unsaved</span> }
                    : {}),
            }))}
            data-testid="gov-console-tabs"
        />
    ) : undefined;

    const government = structure?.government ?? null;
    // Offices' own verbs are its header's (as Units, Ranks and Positions keep theirs): New office the primary, New branch beside it.
    const officeVerbs = exists && tab === 'offices' ? (
        <>
            <ActionButton size="sm" variant="ghost" onClick={() => setAdding('branch')} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} className="max-md:min-h-11" data-testid="gov-new-branch">
                New branch
            </ActionButton>
            <ActionButton size="sm" onClick={() => setAdding('office')} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} className="max-md:min-h-11" data-testid="gov-new-office">
                New office
            </ActionButton>
        </>
    ) : undefined;
    return (
        <ConsolePage
            page={page}
            tabs={tabs}
            // Setup and the Constitution are one reading column; Offices uses the page's width.
            width={exists && tab !== 'offices' && tab !== 'chambers' ? 'narrow' : 'full'}
            explainer={government
                ? <span><strong className="font-semibold text-ink">{government.name || 'The government'}</strong>{government.type ? ` · ${governmentTypeLabel(government.type)}` : ''}</span>
                : undefined}
            meta={structure && exists ? structureFact(structure) : undefined}
            barActions={officeVerbs}
            more={exists ? [{ key: 'restructure', label: 'Restructure', icon: 'fa-shuffle', onSelect: () => setRestructuring(true), testId: 'gov-console-restructure' }] : undefined}
            refreshKey={governmentConfig}
        >
            {overview.stale && <p className="mb-3 text-[12.5px] text-mute" role="status">Couldn't refresh. This is the last answer.</p>}
            {body()}
            {restructuring && (
                <GovernmentSetupWizard
                    frame="dialog"
                    founding={false}
                    titled={false}
                    onCancel={() => setRestructuring(false)}
                    onComplete={() => { setRestructuring(false); landOnOffices(); void reload(); }}
                />
            )}
        </ConsolePage>
    );
}
