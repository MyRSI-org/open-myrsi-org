import type { ComponentType } from 'react';
import type { HomeWidgetKey, HomeWidgetSize } from '../../../lib/homeLayout';
import type { ViewGateContext } from '../../../lib/navManifest';
import type { WidgetTone } from './widgetKit';
import AssignedWorkWidget from './widgets/AssignedWorkWidget';
import OnDutyNowWidget from './widgets/OnDutyNowWidget';
import OperationsWidget from './widgets/OperationsWidget';
import OpenQueueWidget from './widgets/OpenQueueWidget';
import IntelWidget from './widgets/IntelWidget';
import { moduleOn } from '../../../lib/modules';
import PeopleOpsWidget from './widgets/PeopleOpsWidget';
import MarketplaceWidget from './widgets/MarketplaceWidget';
import GovernmentWidget from './widgets/GovernmentWidget';
import MyCoursesWidget from './widgets/MyCoursesWidget';
import ExternalToolsWidget, { ExternalToolsAllLink, ExternalToolsSourceWord } from './widgets/ExternalToolsWidget';

/**
 * The widget registry. One entry per `HomeWidgetKey` (lib/homeLayout.ts), each naming the
 * permission it needs and the module switch it rides, so the page and the tray answer the same
 * question the same way: `widgetAvailability(spec, ctx)`.
 *
 * Absence and permission are different sentences: `feature` means the ORG turned the module off
 * (the tray's fourth group, with a link to the switch for whoever holds it); `permission` means
 * the member lacks it (the third group). `heldBy` is the plain group word a Client sees in its
 * place, with no name and no ask.
 *
 * Design 1a: a widget is WIDE (7 of 12 columns) or NARROW (5) by its spec, never by a member's
 * size control — the stored `size` is ignored by the page (kept in the shape for forward
 * compatibility). The mono `source` word after the title says where the rows come from; `LIVE`
 * for a slice the contexts hold live, `FETCHED` for a slice the body reads when the page opens
 * (marketplace, government, my courses); a snapshot's time is the body's to print.
 */
export interface HomeWidgetBodyProps {
    /** Ignored since the 1a re-cut (the spec's `width` sets the span); kept so the stored shape still types. */
    size: HomeWidgetSize;
    /** The page's one clock (react-hooks/purity: never Date.now() in a body's render). */
    now: number;
}

export type HomeWidgetWidth = 'wide' | 'narrow';

export interface HomeWidgetSpec {
    key: HomeWidgetKey;
    /** The mono uppercase header word(s) — the canvas's `MY ASSIGNED WORK`, `ON DUTY NOW`, … */
    title: string;
    icon: string;
    tint: WidgetTone;
    /** 1a: `wide` is 7 of the 12 columns on lg, `narrow` 5; one column below lg. */
    width: HomeWidgetWidth;
    /** The mono source word after the title (every count names its source). */
    source: string;
    /** ANY of these opens the widget; empty = every member. Mirrors the sidebar gate for the same view. */
    permissions: readonly string[];
    /** The `organizations.features` module the widget rides, if any (read through `moduleOn`: Intelligence is default-on). */
    feature?: 'operations' | 'marketplace' | 'academy' | 'intel' | 'hr' | 'alliances' | 'externalTools';
    /** Government is gated outside `features` (settings.governmentsConfig.enabled). */
    government?: boolean;
    /** Who holds the permission, as a group word: what a Client sees in the tray's third group. */
    heldBy: string;
    /**
     * The header's right-hand affordance in view mode: a view to open ("ALL →"). Rendered only
     * when the viewer can open that view (`canOpenView`, the sidebar's own gate). ON DUTY NOW
     * has none: its affordance is the on-duty count, which the frame draws from `useMembers()`.
     */
    link?: { label: string; view: string };
    /** A header affordance the body's data words, in place of a fixed `link`, with its own gate. */
    affordance?: ComponentType;
    /** The source word when it hangs on the read (never LIVE for "could not tell"); it draws the word. Absent, `source` as written. */
    sourceWord?: ComponentType<{ source: string }>;
    body: ComponentType<HomeWidgetBodyProps>;
}

export type WidgetAvailability = 'ok' | 'permission' | 'feature';

/** The one answer the page, the tray and the tests share. Feature is checked first: an org that turned a module off has nothing for anyone to hold. */
export function widgetAvailability(spec: HomeWidgetSpec, ctx: ViewGateContext): WidgetAvailability {
    if (spec.feature && !moduleOn(ctx.features, spec.feature)) return 'feature';
    if (spec.government && !ctx.governmentsEnabled) return 'feature';
    if (spec.permissions.length > 0 && !spec.permissions.some((p) => ctx.hasPermission(p))) return 'permission';
    return 'ok';
}

export const HOME_WIDGETS: Record<HomeWidgetKey, HomeWidgetSpec> = {
    assigned_work: {
        key: 'assigned_work', title: 'MY ASSIGNED WORK', icon: 'fa-briefcase', tint: 'accent',
        width: 'wide', source: 'LIVE',
        permissions: [], heldBy: 'every member',
        link: { label: 'ALL →', view: 'requests' },
        body: AssignedWorkWidget,
    },
    on_duty_now: {
        key: 'on_duty_now', title: 'ON DUTY NOW', icon: 'fa-user-shield', tint: 'ok',
        width: 'narrow', source: 'LIVE',
        permissions: [], heldBy: 'every member',
        body: OnDutyNowWidget,
    },
    operations: {
        key: 'operations', title: 'OPERATIONS', icon: 'fa-crosshairs', tint: 'accent',
        width: 'wide', source: 'LIVE',
        permissions: ['operations:view'], feature: 'operations', heldBy: 'operations viewers',
        link: { label: 'ALL →', view: 'operations' },
        body: OperationsWidget,
    },
    open_queue: {
        key: 'open_queue', title: 'OPEN QUEUE', icon: 'fa-list-ul', tint: 'warn',
        width: 'wide', source: 'LIVE',
        permissions: ['request:triage', 'request:dispatch', 'request:manage_responders'], heldBy: 'dispatchers and triage',
        link: { label: 'QUEUE →', view: 'requests' },
        body: OpenQueueWidget,
    },
    intel: {
        key: 'intel', title: 'INTEL & CAUTIONS', icon: 'fa-satellite-dish', tint: 'risk',
        width: 'narrow', source: 'LIVE',
        // Its two reads are intel:view's (a filer who may only file reads none), behind the Intelligence switch.
        permissions: ['intel:view'], feature: 'intel', heldBy: 'intelligence viewers',
        link: { label: 'HUB →', view: 'intel' },
        body: IntelWidget,
    },
    // PEOPLE OPS replaced RECRUITMENT (the stored key stays, so a member's layout keeps its place): your count and the
    // openings, both People Ops reads, so it rides the People Ops switch.
    recruitment: {
        key: 'recruitment', title: 'PEOPLE OPS', icon: 'fa-people-group', tint: 'accent',
        width: 'narrow', source: 'FETCHED',
        permissions: ['hr:view'], feature: 'hr', heldBy: 'members of People Ops',
        link: { label: 'OPEN →', view: 'people-ops' },
        body: PeopleOpsWidget,
    },
    marketplace: {
        key: 'marketplace', title: 'MARKETPLACE', icon: 'fa-store', tint: 'accent',
        width: 'narrow', source: 'FETCHED',
        permissions: ['marketplace:view'], feature: 'marketplace', heldBy: 'marketplace viewers',
        link: { label: 'MARKET →', view: 'marketplace' },
        body: MarketplaceWidget,
    },
    government: {
        key: 'government', title: 'GOVERNMENT', icon: 'fa-landmark', tint: 'accent',
        width: 'narrow', source: 'FETCHED',
        permissions: ['gov:view'], government: true, heldBy: 'government viewers',
        link: { label: 'OVERVIEW →', view: 'government' },
        body: GovernmentWidget,
    },
    my_courses: {
        key: 'my_courses', title: 'MY COURSES', icon: 'fa-graduation-cap', tint: 'accent',
        width: 'narrow', source: 'FETCHED',
        permissions: ['academy:view'], feature: 'academy', heldBy: 'academy members',
        link: { label: 'ACADEMY →', view: 'academy' },
        body: MyCoursesWidget,
    },
    // The org's outside links, every member's, each link's own audience filtered on the server. Rides the External Tools
    // switch; hideable like any widget.
    external_tools: {
        key: 'external_tools', title: 'WE ALSO USE', icon: 'fa-arrow-up-right-from-square', tint: 'accent',
        width: 'narrow', source: 'LIVE',
        permissions: [], feature: 'externalTools', heldBy: 'every member',
        affordance: ExternalToolsAllLink,
        sourceWord: ExternalToolsSourceWord,
        body: ExternalToolsWidget,
    },
};

/** Registry order — the tray lists widgets in it. */
export const HOME_WIDGET_LIST: readonly HomeWidgetSpec[] = Object.values(HOME_WIDGETS);
