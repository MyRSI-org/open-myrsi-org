import React, { useEffect, useState } from 'react';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useAskPeopleNeeds } from '../../../../hooks/usePeopleNeeds';
import apiService from '../../../../services/apiService';
import { needsYouModel } from '../../peopleOps/needsYou/needsYouModel';
import { SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { WidgetEmpty, WidgetRow } from '../widgetKit';
import type { HomeWidgetBodyProps } from '../widgetRegistry';
import { HOME_ROW_CAP, statusChip } from './rowHelpers';

/**
 * PEOPLE OPS on the member home: your count, then the openings. The count is what waits on YOU in People Ops
 * (`people_needs_you`: owed work, your interviews, the cases you hold, every band your own, a floor where a band ran past its
 * page), opening Needs you; the openings are the org's open vacancies as a member reads them (`people_openings`, internal and
 * external), each opening Openings. The registry gates it on hr:view and the People Ops switch, and a Client never reaches
 * the member home. The count is the read this opening of Home asked, which the rail and the bell say too
 * (hooks/usePeopleNeeds.ts); Try again reads for all of them. A read that failed says so in one line, never a zero and never
 * an older count.
 */
interface Opening { id: string; title: string; department: string | null }
type State = { status: 'loading' } | { status: 'error' } | { status: 'ok'; yours: number; floor: boolean; overdue: number; openings: Opening[] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The member's openings, landed; null when the answer is not that shape. */
function landOpenings(raw: unknown): Opening[] | null {
    const rows = isObj(raw) ? raw.peopleOpenings : null;
    if (!Array.isArray(rows)) return null;
    return rows.flatMap((r) => (isObj(r) && typeof r.id === 'string' && typeof r.title === 'string'
        ? [{ id: r.id, title: r.title, department: typeof r.department === 'string' && r.department ? r.department : null }] : []));
}

export default function PeopleOpsWidget({ now }: HomeWidgetBodyProps) {
    const { openPeopleOps } = useNavActions();
    const askNeeds = useAskPeopleNeeds();
    const [state, setState] = useState<State>({ status: 'loading' });
    const [tick, setTick] = useState(0);

    useEffect(() => {
        let live = true;
        void (async () => {
            try {
                const [needs, rawOpenings] = await Promise.all([askNeeds(tick > 0), apiService.getStateSubset('people_openings')]);
                const openings = landOpenings(rawOpenings);
                if (!live) return;
                if (openings === null) { setState({ status: 'error' }); return; }
                const m = needsYouModel(needs, now, false);
                setState({ status: 'ok', yours: m.waiting, floor: m.yoursFloor, overdue: m.overdue, openings });
            } catch {
                if (live) setState({ status: 'error' });
            }
        })();
        return () => { live = false; };
        // The clock is read once per load: a moving `now` never re-reads.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tick, askNeeds]);

    if (state.status === 'loading') return <SkeletonRows rows={3} bar="h-9" label="Fetching People Ops" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
    if (state.status === 'error') {
        return (
            <div className="flex flex-col">
                <WidgetRow data-testid="widget-row" rail="mute" icon="fa-circle-exclamation" iconTone="warn" title="Couldn't read People Ops. Try again." onOpen={() => setTick((t) => t + 1)} />
            </div>
        );
    }
    if (state.yours === 0 && state.openings.length === 0) return <WidgetEmpty>Nothing in People Ops waits on you, and no seat is open.</WidgetEmpty>;
    // Five rows in all (1a): the count takes one of them.
    const shown = state.openings.slice(0, state.yours > 0 ? HOME_ROW_CAP - 1 : HOME_ROW_CAP);
    return (
        <div className="flex flex-col">
            {state.yours > 0 && (
                <WidgetRow
                    data-testid="widget-row"
                    rail={state.overdue > 0 ? 'risk' : 'warn'}
                    icon="fa-inbox"
                    iconTone={state.overdue > 0 ? 'risk' : 'warn'}
                    title={`${state.yours.toLocaleString('en-GB')}${state.floor ? '+' : ''} waiting on you`}
                    meta={state.overdue > 0 ? `${state.overdue.toLocaleString('en-GB')} OVERDUE` : 'NEEDS YOU'}
                    onOpen={() => openPeopleOps('needs-you')}
                />
            )}
            {shown.map((o) => {
                const open = statusChip('Open');
                return (
                    <WidgetRow
                        key={o.id}
                        data-testid="widget-row"
                        rail={open.tone}
                        icon="fa-briefcase"
                        iconTone="accent"
                        title={o.title}
                        meta={`OPENING${o.department ? ` · ${o.department.toUpperCase()}` : ''}`}
                        chips={[open]}
                        onOpen={() => openPeopleOps('openings')}
                    />
                );
            })}
        </div>
    );
}
