import React, { useEffect, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useModalActions } from '../../../../../contexts/useModalActions';
import { EAM_SEND_PERMISSION } from '../../../../../lib/eam';
import { CONSOLE_AREA_IDS, areaPages, type ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { ActionButton } from '../../../../shared/ui';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import ConsoleSkeleton, { SkeletonBar } from '../shell/ConsoleSkeleton';
import { useConsoleHome } from '../shell/ConsoleHomeContext';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import { useNow } from '../shell/useNow';
import { areaLanding, firstName, inWords, pageLabel, partOfDay, scopedHeadline } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';
import AreaCards from './AreaCards';
import UpgradeNotes from '../../../../open/UpgradeNotes';
import HealthCheck from './HealthCheck';
import NeedsHuman from './NeedsHuman';
import SetupList from './SetupList';
import { countsLine } from './homeModel';

/**
 * The console's Home (1b for an owner, 1c for someone who holds part of it). Built from the viewer's
 * permissions: the greeting, the work waiting on a human (first, always), then one card per area the viewer
 * opens — nothing about the areas they do not (no padlock, no "rest of the console" band, no holder names,
 * no access requests). Issue EAM is drawn only for a sender; Health check only for admin:config:roles.
 * `?view=admin&page=home&item=setup` is the set-up list (Broadcasts 1j).
 */
export default function HomePage({ item }: ConsolePageRenderProps) {
    const { currentUser, hasPermission } = useAuth();
    const { brandingConfig } = useConfig();
    const { openIssueEamModal } = useModalActions();
    const ctx = useViewGateContext();
    const { open, setItem } = useConsoleAddress();
    const { read, retry } = useConsoleHome();
    const nowMs = useNow();
    const [checking, setChecking] = useState(false);

    const canOpen = (page: ConsolePageId) => canOpenConsolePage(page, ctx);
    const home = read.status === 'ok' ? read.data : null;
    const orgName = brandingConfig?.name ?? '';

    // The set-up list is the module switches' holders' (the server sends it to them alone). Theirs is drawn from the
    // first paint — its own skeleton while the home is read, "Couldn't read this." if the read failed — never Home's for
    // a moment first.
    const drawsList = item === 'setup' && canOpen('modules') && hasPermission('admin:config:features') && (home === null || home.setup !== undefined);
    // Home draws no item of its own, so an item the list does not take (a viewer the list is not for, a home that came
    // back without it, a word Home does not know) leaves the address: replaced, never pushed.
    const strayItem = item !== null && !drawsList;
    useEffect(() => {
        if (strayItem) setItem(null, { replace: true });
    }, [strayItem, setItem]);

    if (drawsList) {
        return (
            <SetupList
                setup={home?.setup ?? (read.status === 'error' ? { state: 'unavailable' } : undefined)}
                orgName={orgName}
                canOpen={canOpen}
                onOpen={(page, it) => open(page, it ?? null)}
                onBack={() => setItem(null)}
                onRetry={retry}
            />
        );
    }

    const areas = CONSOLE_AREA_IDS.filter((a) => areaLanding(a, canOpen) !== null);
    const name = firstName(currentUser?.name);
    const timeZone = currentUser?.timezone || undefined;
    const hour = (() => {
        try {
            return Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(new Date(nowMs)));
        } catch {
            return new Date(nowMs).getHours();
        }
    })();
    const whole = areas.length === CONSOLE_AREA_IDS.length;
    const headline = whole ? `Good ${partOfDay(hour)}, ${name}` : scopedHeadline(areas.length, name);

    const canSendEam = !ctx.isClient && hasPermission(EAM_SEND_PERMISSION);
    const canCheck = hasPermission('admin:config:roles');

    const subline = (() => {
        if (home?.counts?.state === 'ok') return countsLine(home.counts.data);
        if (home?.counts?.state === 'unavailable') return null;
        if (whole) return null;
        // 1c: "Discord, Radio and emergency messages." — the pages this viewer opens, then the emergency message for a
        // sender (it is a home action, Issue EAM, never a page: OPERATE › Broadcasts is where it is read).
        const labels = areas.flatMap((a) => areaPages(a).filter((p) => canOpen(p.id)).map((p) => pageLabel(p.id)));
        if (canSendEam) labels.push('emergency messages');
        const shown = labels.length > 4 ? [...labels.slice(0, 3), `${labels.length - 3} more`] : labels;
        return shown.length > 0 ? `${inWords(shown)}.` : null;
    })();

    return (
        <ConsolePage
            page="home"
            title={headline}
            explainer={home?.counts?.state === 'unavailable'
                ? <ConsoleUnavailable compact onRetry={retry} className="-my-1" />
                : read.status === 'loading' ? <SkeletonBar className="h-4 w-56 mt-1" /> : subline}
            actions={(canCheck || canSendEam) ? (
                <>
                    {canCheck && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setChecking(true)} icon={<i className="fa-solid fa-clipboard-check text-[11px]" aria-hidden="true" />}>
                            Health check
                        </ActionButton>
                    )}
                    {canSendEam && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={openIssueEamModal} icon={<i className="fa-solid fa-tower-broadcast text-[11px]" aria-hidden="true" />}>
                            Issue EAM
                        </ActionButton>
                    )}
                </>
            ) : undefined}
            footnote={false}
            breadcrumb={false}
        >
            <div className="flex flex-col gap-6">
                <UpgradeNotes />
                {read.status === 'error' ? (
                    <ConsoleUnavailable onRetry={retry} />
                ) : home === null ? (
                    <ConsoleSkeleton rows={3} />
                ) : (
                    <NeedsHuman
                        needs={home.needsHuman}
                        nowMs={nowMs}
                        timeZone={timeZone}
                        canOpen={canOpen}
                        onOpen={(page, it) => open(page, it ?? null)}
                        onRetry={retry}
                    />
                )}
                {read.status !== 'error' && (
                    <AreaCards areas={areas} home={home} nowMs={nowMs} canOpen={canOpen} onOpen={(page) => open(page)} onRetry={retry} />
                )}
            </div>
            {checking && <HealthCheck onClose={() => setChecking(false)} />}
        </ConsolePage>
    );
}
