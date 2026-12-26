import React from 'react';
import { CONSOLE_AREA_IDS, consolePage, type ConsoleAreaId, type ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { consoleIntent } from '../../../../../lib/screenPreload';
import { MonoLabel } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { ANALYTICS_ICON, AREA_DRESS, HOME_ICON, PAGE_DRESS, areaLabel, areaLanding, grouped } from './consoleNav';

/**
 * The console's rail. Home first, the areas the viewer opens in their fixed order, a gap, then Analytics. AREAS ONLY:
 * an area's pages are its tabs, drawn by ConsolePage on the kit ModuleHeader, never a nested list here. The row of
 * the area on screen carries the accent and `aria-current`.
 *
 * The badge is an area's waiting work, from the home read (People: ban appeals waiting); nothing else is
 * counted here. The foot says who is signed in, with which permission set and how many permissions —
 * never a tier and never "Owner".
 *
 * Pure presentation: the frame hands it what the viewer opens (`canOpen`) and where to go (`onOpen`), so
 * the narrow screen's area sheet draws the same list (`variant="sheet"`, 44px rows).
 */
export interface RailIdentity {
    name: string;
    setName: string | null;
    permissions: number;
    /** How many of them reach the viewer only through an office (their own `officePermissions`): said apart. */
    fromOffices?: number;
}

export interface ConsoleRailProps {
    page: ConsolePageId;
    canOpen: (page: ConsolePageId) => boolean;
    onOpen: (page: ConsolePageId) => void;
    badges?: Partial<Record<ConsoleAreaId, number>>;
    identity?: RailIdentity | null;
    variant?: 'rail' | 'sheet';
    /** The row where the viewer is (the sheet opens with it focused). */
    currentRef?: React.Ref<HTMLButtonElement>;
}

// The rows arrive with a short slide (@starting-style); the global reduced-motion rule folds it to nothing.
const ROW = 'group w-full flex items-center gap-3 rounded-[9px] border text-left transition-[opacity,translate,background-color,border-color,color] duration-200 starting:opacity-0 starting:-translate-x-1 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line';
const ROW_ON = 'border-accent-line bg-accent-soft text-accent';
const ROW_OFF = 'border-transparent text-ink-2 hover:bg-ghost hover:text-ink';
// The rail is a list of a few words, so its rows breathe (32px on a desktop); the sheet (a phone) keeps 44px targets.
const SIZE = {
    rail: 'min-h-8 px-3 text-[13px]',
    sheet: 'min-h-11 px-3 text-[14px]',
} as const;

function RailButton({ opens, icon, label, current, onClick, badge, sheet, purpose, buttonRef }: {
    /** The page this row opens: its code starts when the row is about to be pressed (lib/screenPreload.ts). */
    opens: ConsolePageId;
    icon: string;
    label: string;
    /**
     * This row is where the viewer is (the accent): `page` for Home and Analytics, the page on screen; `location` for
     * the area the page sits in, whose page tab is the one `aria-current="page"` on the screen.
     */
    current: false | 'page' | 'location';
    onClick: () => void;
    badge?: number;
    sheet: boolean;
    /** The sheet's second line: what the area is for. */
    purpose?: string;
    buttonRef?: React.Ref<HTMLButtonElement>;
}) {
    return (
        <button
            ref={current ? buttonRef : undefined}
            type="button"
            onClick={onClick}
            {...consoleIntent(opens)}
            aria-current={current || undefined}
            className={cx(ROW, current ? ROW_ON : ROW_OFF, SIZE[sheet ? 'sheet' : 'rail'], sheet && purpose && 'py-2')}
        >
            <i className={cx('fa-solid w-4 text-center text-[12px]', icon, current ? 'text-accent' : 'text-dim group-hover:text-ink-2')} aria-hidden="true" />
            <span className="flex-1 min-w-0">
                <span className={cx('block truncate', current ? 'font-semibold' : 'font-medium')}>{label}</span>
                {sheet && purpose && <span className="mt-0.5 block truncate text-[12px] font-normal text-mute">{purpose}</span>}
            </span>
            {badge !== undefined && badge > 0 && (
                <span className="flex-none inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-accent px-1.5 font-mono text-[10.5px] font-bold text-on-accent tabular-nums">
                    {grouped(badge)}
                </span>
            )}
        </button>
    );
}

export default function ConsoleRail({ page, canOpen, onOpen, badges = {}, identity = null, variant = 'rail', currentRef }: ConsoleRailProps) {
    const sheet = variant === 'sheet';
    const current = consolePage(page);
    const areas = CONSOLE_AREA_IDS.filter((a) => areaLanding(a, canOpen) !== null);
    return (
        <nav aria-label="Admin console" className={cx('flex flex-col', sheet ? 'gap-1' : 'gap-0.5 h-full')}>
            <ul className="flex flex-col gap-0.5">
                <li>
                    <RailButton opens="home" icon={HOME_ICON} label="Home" current={page === 'home' && 'page'} onClick={() => onOpen('home')} sheet={sheet} purpose={PAGE_DRESS.home.sentence} buttonRef={currentRef} />
                </li>
            </ul>
            <ul className={cx('flex flex-col gap-0.5', sheet ? 'mt-2' : 'mt-3')}>
                {areas.map((area) => {
                    const landing = areaLanding(area, canOpen) as ConsolePageId;
                    return (
                        <li key={area}>
                            <RailButton
                                opens={landing}
                                icon={AREA_DRESS[area].icon}
                                label={areaLabel(area)}
                                current={current.area === area && 'location'}
                                onClick={() => onOpen(landing)}
                                badge={badges[area]}
                                sheet={sheet}
                                purpose={AREA_DRESS[area].purpose}
                                buttonRef={currentRef}
                            />
                        </li>
                    );
                })}
            </ul>
            {canOpen('analytics') && (
                <ul className={cx('flex flex-col gap-0.5', sheet ? 'mt-2' : 'mt-3')}>
                    <li>
                        <RailButton opens="analytics" icon={ANALYTICS_ICON} label="Analytics" current={page === 'analytics' && 'page'} onClick={() => onOpen('analytics')} sheet={sheet} purpose={PAGE_DRESS.analytics.sentence} buttonRef={currentRef} />
                    </li>
                </ul>
            )}
            {identity !== null && !sheet && (
                <div className="mt-auto pt-5 border-t border-line-2" data-testid="console-signed-in">
                    <MonoLabel as="div" size="xs" tone="faint">Signed in as</MonoLabel>
                    <div className="mt-1.5 text-[12.5px] leading-[1.35] text-ink-2 truncate">
                        {identity.setName ? `${identity.name} · ${identity.setName}` : identity.name}
                    </div>
                    <div className="mt-1 font-mono text-[10.5px] text-faint">
                        {identity.permissions === 1 ? '1 permission' : `${grouped(identity.permissions)} permissions`}
                        {(identity.fromOffices ?? 0) > 0 && <span data-testid="console-signed-in-offices">{` · ${grouped(identity.fromOffices ?? 0)} from ${identity.fromOffices === 1 ? 'an office' : 'offices'}`}</span>}
                    </div>
                </div>
            )}
        </nav>
    );
}
