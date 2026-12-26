import React, { useMemo } from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { canOpenConsolePage } from '../../../lib/navManifest';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import type { HomeWidgetKey } from '../../../lib/homeLayout';
import { askTargetOf, type AskTarget } from '../../../lib/accessAsks';
import { MODULES } from '../../../lib/modules';
import { ActionButton, MonoLabel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import type { HomeTrayGroups } from './useHomeLayout';
import type { HomeWidgetSpec } from './widgetRegistry';
import HeldAsk from './HeldAsk';
import { heldRowModel } from './heldRowModel';
import { useHeldAccess } from './useHeldAccess';
import { proseTitle } from './widgetTitle';

/**
 * The edit tray (design 1a: ONE dashed, accent-washed panel between needs-you and the grid,
 * rendered only in edit mode). The header: the grid glyph, the mono YOUR LAYOUT, and the one
 * sentence. Absence and permission are different sentences and never share a word; a widget
 * the viewer can open and has not placed; a `+ icon label` chip, click adds.
 *         Every one placed ⇒ the row reads EVERY WIDGET IS ON YOUR DASHBOARD. ON YOUR HOME — placed: a muted
 *         chip, no action (hide is the widget's own button). SOMEBODY ELSE HOLDS THESE — a permission the
 *         viewer lacks: the chip, "Held by" and up to five MemberChips ("and others" past them; "Could not
 *         read who holds this." on a failed read, "Nobody holds this yet." only on a whole empty answer), and
 *         the member's ask on the same row (heldRowModel.ts, HeldAsk.tsx): Ask for access opens a required
 *         reason in place, an open ask reads "Asked 3 Nov." with Withdraw, a decline its words with Ask again
 *         or the day it may be asked again. A permission, never a plan. A Client sends no read and sees the
 *         registry's group word alone (`heldBy`), no name and no button. YOUR ORG HASN'T TURNED THESE ON —
 *         the org's own switch is off: the chip, "<Module> is off", and for a viewer Modules draws that
 *         module's switch, "Turn it on →", which opens that page. A row with nothing in it is not rendered
 *         (the ADD row always is — it is the tray's job).
 */

interface WidgetTrayProps {
    groups: HomeTrayGroups;
    onAdd: (key: HomeWidgetKey) => void;
    /** The page's one clock: whether a decline's wait has passed. */
    now: number;
}


/** The org's switch a widget rides, in the word the Admin console uses (its module list, lib/modules.ts); "That module" only for a
 *  switch it does not name. */
const moduleWord = (spec: HomeWidgetSpec): string => {
    if (spec.government) return 'Government';
    return MODULES.find((m) => m.key === spec.feature)?.name ?? 'That module';
};

/** The 1a chip: a bordered tile carrying the widget's icon and its prose title. */
const CHIP = 'inline-flex items-center gap-[9px] rounded-[9px] border px-[13px] py-[10px] text-[12.5px] leading-none font-medium';

function Row({ tag, tone, children }: { tag: string; tone: 'accent' | 'ok' | 'info' | 'faint'; children: React.ReactNode }) {
    return (
        <div role="group" aria-label={tag} className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <MonoLabel as="h3" size="xs" tone={tone} className="leading-[1.4] whitespace-nowrap">{tag}</MonoLabel>
            {children}
        </div>
    );
}

export default function WidgetTray({ groups, onAdd, now }: WidgetTrayProps) {
    const { openConsole } = useNavActions();
    const gate = useViewGateContext();
    const fmt = useFormatDate();
    // The held widgets' ask targets. Two reads for all of them when the tray opens; none for a Client.
    const heldTargets = useMemo(() => groups.held.map((spec) => askTargetOf(spec.key)).filter((t): t is AskTarget => t !== null), [groups.held]);
    const held = useHeldAccess(heldTargets, !gate.isClient && heldTargets.length > 0);
    const canOpenModules = canOpenConsolePage('modules', gate);
    // Only where Modules draws this viewer the module's own switch: Government's on gov:admin, every other on
    // admin:config:features. A gov:admin there alone is drawn Government's row and nothing else.
    const mayTurnOn = (spec: HomeWidgetSpec) => canOpenModules && gate.hasPermission(spec.government ? 'gov:admin' : 'admin:config:features');

    return (
        <section aria-label="Your layout" className="rounded-xl border border-dashed border-accent-line bg-accent-soft/40 px-[18px] py-[15px] flex flex-col gap-[14px]">
            <div className="flex flex-wrap items-center gap-[11px]">
                <i aria-hidden="true" className="fa-solid fa-table-cells-large text-[12px] text-accent" />
                <MonoLabel as="h2" size="sm" tone="accent" weight="bold">YOUR LAYOUT</MonoLabel>
                <span className="text-[12px] leading-[1.4] text-ink-2">Reorder or hide the widgets below. The duty strip and Needs you stay put.</span>
            </div>

            <Row tag="ADD" tone="accent">
                {groups.available.length === 0 ? (
                    <MonoLabel size="sm" tone="faint" className="py-[11px]">EVERY WIDGET IS ON YOUR DASHBOARD</MonoLabel>
                ) : groups.available.map((spec) => (
                    <button
                        key={spec.key}
                        type="button"
                        aria-label={`Add ${proseTitle(spec.title)}`}
                        data-tray-item={spec.key}
                        onClick={() => onAdd(spec.key)}
                        className={cx(CHIP, 'border-line-strong bg-panel-2 text-ink-2 hover:border-accent-line transition-colors motion-reduce:transition-none')}
                    >
                        <i aria-hidden="true" className="fa-solid fa-plus text-[10px] text-accent" />
                        <i aria-hidden="true" className={cx('fa-solid text-[11px] text-mute', spec.icon)} />
                        <span>{proseTitle(spec.title)}</span>
                    </button>
                ))}
            </Row>

            {groups.shown.length > 0 && (
                <Row tag="ON YOUR HOME" tone="ok">
                    {groups.shown.map((spec) => (
                        <span key={spec.key} data-tray-item={spec.key} className={cx(CHIP, 'border-line-2 bg-transparent text-mute')}>
                            <i aria-hidden="true" className={cx('fa-solid text-[11px] text-faint', spec.icon)} />
                            <span>{proseTitle(spec.title)}</span>
                        </span>
                    ))}
                </Row>
            )}

            {groups.held.length > 0 && (
                <Row tag="SOMEBODY ELSE HOLDS THESE" tone="info">
                    {groups.held.map((spec) => {
                        const target = gate.isClient ? null : askTargetOf(spec.key);
                        return (
                            <div key={spec.key} data-tray-item={spec.key} className="flex w-full min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
                                <span className={cx(CHIP, 'border-line-2 bg-transparent text-mute')}>
                                    <i aria-hidden="true" className={cx('fa-solid text-[11px] text-faint', spec.icon)} />
                                    <span>{proseTitle(spec.title)}</span>
                                </span>
                                {target ? (
                                    <div className="min-w-0 flex-1 basis-[260px] self-center">
                                        <HeldAsk target={target} model={heldRowModel(target, held.holders, held.asks, now)} onMoved={held.reread} timeZone={fmt.prefs.timezone} />
                                    </div>
                                ) : (
                                    <span className="self-center text-[12px] leading-[1.35] text-mute">{`Held by ${spec.heldBy}.`}</span>
                                )}
                            </div>
                        );
                    })}
                </Row>
            )}

            {/* Faint on purpose: the modules the org has turned off, a disabled state; a tray row's tag, not a card's header. */}
            {groups.off.length > 0 && (
                <Row tag="YOUR ORG HASN'T TURNED THESE ON" tone="faint">
                    {groups.off.map((spec) => (
                        <span key={spec.key} data-tray-item={spec.key} className="inline-flex flex-wrap items-center gap-2">
                            <span className={cx(CHIP, 'border-line-2 bg-transparent text-mute')}>
                                <i aria-hidden="true" className={cx('fa-solid text-[11px] text-faint', spec.icon)} />
                                <span>{proseTitle(spec.title)}</span>
                            </span>
                            <span className="text-[12px] leading-[1.35] text-mute">{`${moduleWord(spec)} is off`}</span>
                            {mayTurnOn(spec) && (
                                <ActionButton variant="link" size="sm" onClick={() => openConsole('modules')} aria-label={`Turn ${moduleWord(spec)} on in the Admin console`}>
                                    Turn it on →
                                </ActionButton>
                            )}
                        </span>
                    ))}
                </Row>
            )}
        </section>
    );
}
