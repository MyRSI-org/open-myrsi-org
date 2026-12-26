import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useNavActions } from '../../../../../contexts/useNavActions';
import { STARCOMMS_UI_ENABLED } from '../../../../../featureFlags';
import { MODULES, moduleOn, type ModuleKind, type ModuleSpec } from '../../../../../lib/modules';
import { canOpenView } from '../../../../../lib/viewGates';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { withViewTransition } from '../../../../../lib/motion';
import { ActionButton, Chip, MonoLabel, Panel, SettingFamily } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import type { SettingLink } from '../../../../shared/ui';
import ConsolePage from '../shell/ConsolePage';
import ConsoleRecord from '../shell/ConsoleRecord';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import { useConsoleRead } from '../shell/useConsoleRead';
import { useListKept } from '../shell/useListKept';
import type { ConsolePageRenderProps } from '../registry/types';
import { DutySetting, DutySummary, ModuleSetting } from './moduleSettings';
import { childConfirmNote, familyState, hasOwnSettings, landConsoleModules, moduleStateNote, parentConfirmNote, parentConsequence, parentExplainer, type FiguresState } from './modulesModel';

/**
 * Modules.
 *
 * An INDEX and a page per module. Each module's live switch with its consequence confirm (no save bar), its name and
 * state chip and one line (what it holds right now, else what it does). Settings, the way in to its own page, is offered
 * only where that page holds settings of its own (`hasOwnSettings`), a family's features or Duty shifts' modes (hidden,
 * never greyed). A parent and its features stay ONE family, one card across the grid, the features drawn only while the
 * parent is on (hidden, never greyed).
 *
 * The module's own page (`item=<key>`, `item=duty`) is a record view on the kit PageBar (Modules › the module, the crumb
 * the way back, a history step): the full compact Setting — what it does, what it holds right now with the door to it,
 * who a flip reaches in people — with its own settings nested under it while it is on; a parent's page is its family;
 * Duty shifts' page holds the four modes and the quiet-after minutes. An address naming no module this viewer is drawn on
 * the index (another's, a feature whose parent is off, a word) is corrected to the index (a replace, never a push).
 *
 * The switch reads the org's own state (the boot bundle, refreshed after every write); the figures come from
 * `console_modules`, re-read when that state moves — never counted here. If the figures could not be read, every
 * switch still works, the card says so with Try again, and each consequence is said in words.
 */
const GROUPS: ReadonlyArray<{ kind: ModuleKind; label: string }> = [
    { kind: 'fundamental', label: 'Fundamentals' },
    { kind: 'recommended', label: 'Suggested' },
    { kind: 'later', label: 'When you want them' },
];

/**
 * A parent's one line under its family (Logistics 1m's dashed note, cut to the fact the page explainer does not
 * already say): places outlive Logistics.
 */
const FAMILY_NOTES: Readonly<Record<string, string>> = {
    logistics: 'Places stay when Logistics is off.',
};

/**
 * The family as drawn: what it shows follows the org's switches through a View Transition, so a parent's flip moves
 * the family and the rows under it instead of snapping them (folded under reduced motion by withViewTransition).
 */
function ModuleFamily({ open, name, ...family }: Omit<React.ComponentProps<typeof SettingFamily>, 'transitionName'> & { name: string }) {
    const [shown, setShown] = useState(open);
    useEffect(() => {
        if (shown !== open) withViewTransition(() => setShown(open));
    }, [open, shown]);
    return <SettingFamily {...family} open={shown} transitionName={`module-family-${name}`} />;
}

/** A labelled run of cards: the group's eyebrow, the cards in a grid one, two or three across by the room it has. */
function Group({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <section aria-label={label} className="flex flex-col gap-2.5">
            <MonoLabel as="h2" size="xs" tone="accent" weight="bold">{label}</MonoLabel>
            <div className="grid grid-cols-1 gap-3 @[640px]:grid-cols-2 @[1040px]:grid-cols-3" data-modules-grid="">{children}</div>
        </section>
    );
}

/** The way in to a module's own page, by its address: offered only where that page holds settings of its own. */
function SettingsDoor({ name, onOpen }: { name: string; onOpen: () => void }) {
    return (
        <ActionButton
            variant="ghost"
            size="sm"
            onClick={onOpen}
            aria-label={`${name} settings`}
            title={`${name} settings`}
            className="flex-none max-md:min-h-11"
            trailing={<i className="fa-solid fa-chevron-right text-[10px]" aria-hidden="true" />}
        >
            Settings
        </ActionButton>
    );
}

/** One line inside a family's card (the parent, a feature), and its way in where it has one. */
function FamilyRow({ name, onOpen, children }: { name: string; onOpen?: () => void; children: React.ReactNode }) {
    return (
        <div className="flex items-center gap-1 pr-2 sm:pr-3" data-module-row="">
            <div className="min-w-0 flex-1">{children}</div>
            {onOpen && <SettingsDoor name={name} onOpen={onOpen} />}
        </div>
    );
}

/**
 * One module's card on the index: its switch, name, state chip and one line. The grid stretches every card of a row to
 * one height and the way in sits at the foot; with no way in, nothing is drawn there. `wide` spans the grid (a family).
 */
function ModuleCard({ name, onOpen, wide = false, children }: { name: string; onOpen?: () => void; wide?: boolean; children: React.ReactNode }) {
    return (
        <Panel
            padding="none"
            data-module-card=""
            className={cx('h-full flex flex-col [&>div]:flex-1 [&>div]:flex [&>div]:flex-col', wide && 'col-span-full')}
        >
            <div className="min-w-0">{children}</div>
            {onOpen && (
                <div className="mt-auto flex justify-end px-2 pb-2 sm:px-3">
                    <SettingsDoor name={name} onOpen={onOpen} />
                </div>
            )}
        </Panel>
    );
}

export default function ModulesPage({ page, item }: ConsolePageRenderProps) {
    const { setItem } = useConsoleAddress();
    const { hasPermission } = useAuth();
    const { orgMeta, governmentsFeatureConfig } = useData();
    const { setActiveView } = useNavActions();
    const ctx = useViewGateContext();
    const features = orgMeta?.features as Record<string, { enabled?: boolean }> | undefined;
    const govOn = governmentsFeatureConfig?.enabled === true;
    // Re-read the figures when the org's switches move (every write refreshes `main`, and so does another admin's).
    const refreshKey = useMemo(() => [features, govOn], [features, govOn]);
    const { read, retry } = useConsoleRead('console_modules', landConsoleModules, refreshKey);
    const rows = read.status === 'ok' ? read.data.modules : [];
    const figures: FiguresState = read.status === 'ok' ? 'ok' : read.status === 'error' ? 'error' : 'loading';
    const canChange = hasPermission('admin:config:features');
    const canDuty = canChange && hasPermission('admin:config:branding');
    // Each switch on the permission its OWN write sits on: the feature switches on admin:update_features
    // (admin:config:features), Government's on gov:update_feature_config (gov:admin). A switch whose write the
    // server would refuse is not drawn (hide, never grey); its state still shows.
    const mayFlip = (m: ModuleSpec) => (m.source === 'government' ? hasPermission('gov:admin') : canChange);

    const isOn = (m: ModuleSpec) => (m.source === 'government' ? govOn : moduleOn(features, m.key));
    // The door to the module: only while it is on, and only for a viewer the view opens for.
    const landsFor = (m: ModuleSpec, on: boolean): SettingLink[] => {
        if (!on || !m.nav) return [];
        const view = m.nav;
        return canOpenView(view, ctx) ? [{ label: m.name, onOpen: () => setActiveView(view) }] : [];
    };
    // A viewer here by gov:admin alone (no admin:config:features) sees Government's row and nothing else.
    const shown = MODULES.filter((m) => (m.key !== 'starcomms' || STARCOMMS_UI_ENABLED) && (canChange || m.source === 'government'));
    const drawnNow = (m: ModuleSpec): boolean => {
        if (!m.parent) return true;
        const parent = shown.find((p) => p.key === m.parent);
        return parent !== undefined && isOn(parent);
    };
    // The module the address names: only one this viewer is drawn on the index right now (a feature only while its parent is on).
    const opened: ModuleSpec | 'duty' | null = item === null
        ? null
        : item === 'duty' ? (canDuty ? 'duty' : null) : shown.find((m) => m.key === item && drawnNow(m)) ?? null;
    const misnamed = item !== null && opened === null;
    useEffect(() => {
        if (misnamed) setItem(null, { replace: true });
    }, [misnamed, setItem]);
    const keptRef = useListKept<HTMLDivElement>(opened !== null);
    const openModule = (key: string) => () => setItem(key);
    const justiceFor = (m: ModuleSpec) => m.source === 'government' && hasPermission('gov:admin');
    // The way in, only where the module's own page holds settings of its own for this viewer (hidden, never greyed).
    const doorFor = (m: ModuleSpec) => (hasOwnSettings(m, isOn(m), { canChange: mayFlip(m), justice: justiceFor(m) }) ? openModule(m.key) : undefined);

    const settingFor = (m: ModuleSpec, extra: Partial<React.ComponentProps<typeof ModuleSetting>> = {}) => {
        const on = isOn(m);
        const row = rows.find((r) => r.key === m.key);
        return (
            <ModuleSetting
                key={m.key}
                spec={m}
                on={on}
                row={row}
                figures={figures}
                stateNote={moduleStateNote(m, on, row, features)}
                lands={landsFor(m, on)}
                canChange={mayFlip(m)}
                justice={justiceFor(m)}
                {...extra}
            />
        );
    };
    // A parent at the head of its family: its count as a state chip on its title line, its line naming what it holds
    // while it is off, and who its flip reaches as one set (nobody while none of its features is on).
    const parentFor = (m: ModuleSpec, kids: readonly ModuleSpec[], summary: boolean) => {
        const on = isOn(m);
        const fam = familyState(features, kids);
        return settingFor(m, {
            summary,
            head: on,
            explainer: parentExplainer(m, kids, on),
            aside: on ? <Chip tone={fam.tone} size="sm" className="tabular-nums" data-setting-family-summary="">{fam.label}</Chip> : undefined,
            confirmNote: parentConfirmNote(features, m, kids),
            consequence: parentConsequence(features, m, kids, rows.find((r) => r.key === m.key), figures),
        });
    };
    // A family as one block: the parent heading the features under it (each its own line and way in on the index).
    const familyOf = (m: ModuleSpec, kids: readonly ModuleSpec[], summary: boolean) => (
        <ModuleFamily
            key={m.key}
            name={m.key}
            label={m.name}
            open={isOn(m)}
            // A parent's own page is its family, so a parent always has its way in; a feature only where it has settings.
            parent={summary ? <FamilyRow name={m.name} onOpen={openModule(m.key)}>{parentFor(m, kids, true)}</FamilyRow> : parentFor(m, kids, false)}
            note={FAMILY_NOTES[m.key]}
            members={kids.map((c) => {
                const row = settingFor(c, { confirmNote: childConfirmNote(features, c, m, kids), summary });
                return { key: c.key, content: summary ? <FamilyRow name={c.name} onOpen={doorFor(c)}>{row}</FamilyRow> : row };
            })}
        />
    );
    const unavailable = read.status === 'error' && (
        <div className="px-[18px] py-1.5 border-b border-line-2">
            <ConsoleUnavailable compact onRetry={retry} />
        </div>
    );

    if (opened !== null) {
        const spec = opened === 'duty' ? null : opened;
        const kids = spec === null ? [] : shown.filter((c) => c.parent === spec.key);
        // A feature on its own page says what its index row says: turning off the last one on takes its parent with it.
        const parent = spec?.parent ? shown.find((p) => p.key === spec.parent) : undefined;
        const lone = spec === null ? null : parent
            ? settingFor(spec, { confirmNote: childConfirmNote(features, spec, parent, shown.filter((c) => c.parent === parent.key)) })
            : settingFor(spec);
        return (
            <div ref={keptRef} className="min-h-full flex flex-col">
                <ConsoleRecord page={page} name={spec === null ? 'Duty shifts' : spec.name} onBack={() => setItem(null)} regionLabel={`${spec === null ? 'Duty shifts' : spec.name} settings`} heading>
                    {/* A settings page: reading width. */}
                    <div className="max-w-[820px]" data-module-page={spec?.key ?? 'duty'}>
                        <Panel padding="none" data-testid="modules-card">
                            {unavailable}
                            {spec === null
                                ? <DutySetting duty={read.status === 'ok' ? read.data.duty : undefined} figures={figures} />
                                : kids.length > 0 ? familyOf(spec, kids, false) : lone}
                        </Panel>
                    </div>
                </ConsoleRecord>
            </div>
        );
    }

    return (
        <div ref={keptRef} className="min-h-full flex flex-col">
            <ConsolePage
                page={page}
                title="Modules"
                explainer={(
                    <p>
                        Turning a module off hides it and stops its notifications. <b className="font-semibold text-ink">No data is deleted.</b>
                    </p>
                )}
                // Which modules are on, at a glance (the page's figure): the org's own switches, so it never waits on the figures.
                meta={canChange ? (
                    <span className="inline-flex items-baseline gap-1.5 tabular-nums" data-testid="modules-on-count">
                        <span className="text-[22px] leading-none font-semibold text-ink">{shown.filter(isOn).length}</span>
                        {' '}
                        <span className="text-[12px] text-mute">{`of ${shown.length} on`}</span>
                    </span>
                ) : undefined}
            >
                {/* A grid of cards at the console's wide cap (the index is no reading column): one, two or three across. */}
                <div className="@container flex flex-col gap-6" data-testid="modules-card">
                    {read.status === 'error' && (
                        <Panel padding="none">
                            <div className="px-[18px] py-1.5"><ConsoleUnavailable compact onRetry={retry} /></div>
                        </Panel>
                    )}
                    {canDuty && (
                        <Group label="Duty">
                            <ModuleCard name="Duty shifts" onOpen={openModule('duty')}><DutySummary /></ModuleCard>
                        </Group>
                    )}
                    {GROUPS.map((g) => {
                        const mods = shown.filter((m) => m.kind === g.kind);
                        if (mods.length === 0) return null;
                        return (
                            <Group key={g.kind} label={g.label}>
                                {mods.map((m) => {
                                    // A feature under a parent is drawn inside its parent's family, one card across the grid.
                                    if (m.parent) return null;
                                    const kids = shown.filter((c) => c.parent === m.key);
                                    if (kids.length > 0) return <ModuleCard key={m.key} name={m.name} wide>{familyOf(m, kids, true)}</ModuleCard>;
                                    return <ModuleCard key={m.key} name={m.name} onOpen={doorFor(m)}>{settingFor(m, { summary: true })}</ModuleCard>;
                                })}
                            </Group>
                        );
                    })}
                </div>
            </ConsolePage>
        </div>
    );
}
