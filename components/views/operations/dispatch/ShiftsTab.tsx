import React, { useMemo, useState } from 'react';
import { useMembers } from '../../../../contexts/MembersContext';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { capabilityOptions, isWireLive } from '../../../../lib/duty';
import { LEASE_TICK_MS, PageBody, TabStrip } from '../../../shared/ui';
import { useNow } from '../../../shared/ui/surface/useNow';
import RotaTab from '../../personnel/duty/RotaTab';
import CoverTab from '../../personnel/duty/CoverTab';
import { coverOffsetOf, viewerZone, weekAddressOf } from '../../personnel/duty/coverModel';
import { useWeekCover } from '../../personnel/duty/useWeekCover';

type ShiftsPage = 'rota' | 'cover';

/**
 * Dispatch's Shifts tab, Watches mode only, the keeper's (request:dispatch off the Client ROLE ID: lib/moduleNav.ts
 * `dispatchShiftsOpen`, Personnel's Rota rule). The keeper's Rota and the Cover, Personnel's own two (duty/RotaTab,
 * duty/CoverTab) wired as Personnel wires them: one week for both (this week first, the kit Pager in week words), the cover
 * read only while this tab is on screen and Take and Drop painted on it (duty/useWeekCover). Take and Drop are offered for a
 * viewer who may hold a shift (user:toggle_duty). The week and the Rota or Cover choice are this tab's own: Personnel's Cover
 * and Rota keep the week's address. The week is held as Personnel holds it (DutyRosterView): by its address (null for this
 * week, else a day in it), the offset worked out from it on each tick, so a week picked stays that week when the clock passes
 * Monday 00:00.
 */
export default function ShiftsTab() {
    const {
        dutyMode, dutyUnknown, shiftsWithheld, myShift, specializationTags,
        refreshCover, addWatches, repeatWatchWeek, removeWatch,
    } = useMembers();
    const { currentUser, hasPermission } = useAuth();
    const { serviceTypes } = useConfig();
    const fmt = useFormatDate();
    const now = useNow(LEASE_TICK_MS);
    const [page, setPage] = useState<ShiftsPage>('rota');
    const [weekAt, setWeekAt] = useState<string | null>(null);

    const zone = viewerZone(fmt.prefs.timezone);
    const offset = coverOffsetOf(weekAt, zone, now);
    const week = weekAddressOf(offset, zone, now);
    const goWeek = (next: number) => setWeekAt(weekAddressOf(next, zone, now));
    const shiftsVisible = dutyMode !== 'off' && !dutyUnknown && !shiftsWithheld;
    const onDuty = shiftsVisible && myShift !== null && isWireLive(myShift, now);
    const { read, shown, take, drop } = useWeekCover({ on: true, week, zone, now, selfId: currentUser?.id ?? null, onDuty });
    const capabilities = useMemo(() => capabilityOptions(serviceTypes, specializationTags), [serviceTypes, specializationTags]);

    return (
        <PageBody className="flex flex-col gap-3 pt-4 pb-6 md:pt-5" data-testid="dispatch-shifts">
            <TabStrip
                aria-label="Shifts"
                idPrefix="dispatch-shifts"
                items={[{ key: 'rota', label: 'Rota' }, { key: 'cover', label: 'Cover' }]}
                value={page}
                onChange={(k) => setPage(k === 'cover' ? 'cover' : 'rota')}
            />
            <div id="dispatch-shifts-panel" role="tabpanel" aria-labelledby={`dispatch-shifts-tab-${page}`}>
                {page === 'rota' ? (
                    <RotaTab
                        offset={offset}
                        zone={zone}
                        now={now}
                        prefs={fmt.prefs}
                        read={read}
                        capabilities={capabilities}
                        onAdd={addWatches}
                        onRepeat={repeatWatchWeek}
                        onRemove={(slot) => removeWatch(slot.id)}
                        onWeek={goWeek}
                        onRetry={() => { void refreshCover(); }}
                    />
                ) : (
                    <CoverTab
                        offset={offset}
                        zone={zone}
                        now={now}
                        prefs={fmt.prefs}
                        read={shown}
                        canClaim={hasPermission('user:toggle_duty')}
                        onTake={(slot, day) => { void take(slot, day); }}
                        onDrop={(slot, day) => { void drop(slot, day); }}
                        onWeek={goWeek}
                        onRetry={() => { void refreshCover(); }}
                    />
                )}
            </div>
        </PageBody>
    );
}
