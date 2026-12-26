import React, { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ConsoleModuleRow, ConsoleModules, DutyMode, DutyModePreview } from '../../../../../types';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNavActions } from '../../../../../contexts/useNavActions';
import { useNotification } from '../../../../../contexts/NotificationContext';
import apiService from '../../../../../services/apiService';
import { DUTY_MODES, DUTY_MODE_DEMAND, MAX_DUTY_TIMEOUT_MINUTES, MIN_DUTY_TIMEOUT_MINUTES, dutyModeOf, dutyTimeoutMinutesOf } from '../../../../../lib/duty';
import { DUTY_MODE_SETTER_PERMISSION } from '../../../../../lib/releaseNotices';
import type { ModuleSpec } from '../../../../../lib/modules';
import { canOpenView } from '../../../../../lib/viewGates';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { ActionButton, Modal, MonoLabel, Segmented, Setting, StatusChip, refusalWords } from '../../../../shared/ui';
import type { SettingConsequence, SettingLink, SettingStateNote } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import AutoField from '../../../../shared/ui/surface/AutoField';
import { useDeliberatePick } from '../../../../shared/ui/surface/useDeliberatePick';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import DebriefWindowSetting from '../../../operations/debrief/DebriefWindowSetting';
import SeatRolesSetting from '../../../operations/debrief/SeatRolesSetting';
import JusticeModeSetting from './JusticeModeSetting';
import MarketplaceSwitches from './MarketplaceSwitches';
import { MARKETPLACE_ON_WORDS } from './marketplaceSwitchesModel';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { grouped } from '../shell/consoleNav';
import {
    DUTY_MODE_ROWS, downgradeFacts, downgradeNeedsPreview, dutyConsequence, dutyControlLine, dutyFlipLabel, hasOwnSettings, moduleConsequence, moduleNow, switchPatch,
    type DutyModeRow, type FiguresState,
} from './modulesModel';

/**
 * Every row Admin Console › Modules holds, each the kit's one setting at its COMPACT density: the switch, the name and its state chip on one line, what it does, "Right
 * now:" with the door to the module, and the consequence in people, with the consequence confirm before anything flips and no save bar. Under a module that is on sit its
 * own settings, compact and nested; Duty shifts carries its quiet-after minutes.
 *
 * A consequence is counted in people wherever the server could count them: the holders of the permission that
 * shows the module (`console_modules`). Where it could not — past the holder cap, a read that failed, a module
 * everyone sees — it is said in words, never as zero. Every write is followed by the owning landing
 * (ConfigContext.updateOrgFeatures; Government's own here) and `main` follows.
 */
const fail = (addToast: ReturnType<typeof useNotification>['addToast'], what: string) => (err: unknown) => {
    addToast(`${what} was not changed`, null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
    throw err;
};

/**
 * The index line of a module: what it holds right now while it is on and holds something, else what it does. One line of
 * state; the rest of the row is the module's own page.
 */
function moduleSummaryLine(on: boolean, row: ConsoleModuleRow | undefined, does: string): React.ReactNode {
    const now = moduleNow(on, row);
    return now ? <>{'Right now: '}<span className="font-semibold text-ink-2">{now}</span></> : does;
}

/** One module's switch, its own settings under it while it is on, and what rides on its row. */
export function ModuleSetting({ spec, on, row, figures, stateNote, lands, canChange, confirmNote, explainer, consequence, aside, head, summary = false, justice = false }: {
    spec: ModuleSpec;
    on: boolean;
    row: ConsoleModuleRow | undefined;
    figures: FiguresState;
    stateNote: SettingStateNote | undefined;
    lands: SettingLink[];
    canChange: boolean;
    /** What else the flip moves, said in its confirm (Logistics: the features that go or come back with it). */
    confirmNote?: string;
    /** A parent's own line in place of the registry's `does` (Logistics off names what it holds). */
    explainer?: string;
    /** A parent's own reach in place of its row's holders (Logistics: nobody, while none of its features is on). */
    consequence?: SettingConsequence;
    /** Marks after the state chip (a family's "2 of 3 on"). */
    aside?: React.ReactNode;
    /** The row heads a family: its title one step up. */
    head?: boolean;
    /** The index's line: the switch, the name, the chip and one line; its own settings are on its own page. */
    summary?: boolean;
    /** The viewer holds gov:admin, so Government's row nests the Justice mode while Government is on. */
    justice?: boolean;
}) {
    const { orgMeta, rpcAction } = useData();
    const { updateOrgFeatures, saveSetting, starCommsConfig } = useConfig();
    const { addToast } = useNotification();
    const features = (orgMeta?.features ?? {}) as Record<string, Record<string, unknown> | undefined>;

    const flip = async (next: boolean) => {
        if (spec.source === 'government') {
            // The stored value is the switch alone, exactly as sent (governmentsConfigToStore). `main` follows, never the
            // `government` subset: that one is feature-gated and refuses the moment the switch goes off.
            await saveSetting(
                'government',
                () => rpcAction('gov:update_feature_config', { config: { enabled: next } }),
                () => ({ governmentsConfig: { enabled: next } }),
            ).catch(fail(addToast, spec.name));
            return;
        }
        // Its own key only: a feature's flip never stores its parent.
        await updateOrgFeatures(switchPatch(spec, next)).catch(fail(addToast, spec.name));
    };
    const patch = (what: string, body: Record<string, unknown>) => updateOrgFeatures({ [spec.key]: body }).catch(fail(addToast, what));

    const sub = features[spec.key] ?? {};
    const does = explainer ?? (spec.key === 'marketplace' ? MARKETPLACE_ON_WORDS : spec.does);
    // A module's own settings, only while it is on (its sub-switches mean nothing while it is off), and only on its own page.
    // hasOwnSettings is the index's answer too: Settings is offered on a card only where this block is drawn.
    const nested = summary || !hasOwnSettings(spec, on, { canChange, justice }) ? null : spec.key === 'operations' ? (
        <>
            <DebriefWindowSetting />
            <SeatRolesSetting />
        </>
    ) : spec.key === 'marketplace' ? (
        // part-trade, the org trading as itself with its sales account, trade beyond this org, Clients' access.
        <MarketplaceSwitches features={features} canChange={canChange} />
    ) : spec.key === 'blueprints' ? (
        <Setting
            density="compact"
            name="Can clients see what the org crafts?"
            explainer="Clients see the item list and raise their own crafting requests. Crafters' names stay hidden."
            now=""
            consequence={{ audience: 'Every client', gains: 'what the org offers to craft' }}
            lands={[]}
            checked={sub.client_visible !== false}
            onChange={(v) => patch('Client access to blueprints', { client_visible: v })}
            disabled={!canChange}
        />
    ) : spec.key === 'government' ? (
        // Government's nested slot holds the Justice mode, for gov:admin only.
        <JusticeModeSetting />
    ) : spec.key === 'starcomms' ? (
        <div>
            <MonoLabel as="h4" size="xs" tone="accent" weight="bold">Comms provider</MonoLabel>
            <p className="mt-1.5 text-[12px] leading-[1.55] text-mute">Which voice the radio and operations use: LiveKit in the browser, or your Star Comms shard.</p>
            {starCommsConfig?.configured !== true && (
                <p className="mt-2 text-[12px] leading-[1.55] text-warn">Star Comms has no shard key yet. It is added in the Admin console, under Connections.</p>
            )}
            <Segmented
                className="mt-3"
                label="Comms provider"
                size="sm"
                value={sub.provider === 'starcomms' ? 'starcomms' : 'livekit'}
                onChange={(v) => {
                    if (v === 'starcomms' && starCommsConfig?.configured !== true) return;
                    void patch('The comms provider', { provider: v }).catch(() => undefined);
                }}
                options={[{ value: 'livekit', label: 'LiveKit' }, { value: 'starcomms', label: 'Star Comms' }]}
            />
        </div>
    ) : spec.key === 'intel' ? (
        // Where Intelligence opens for everyone, the Index or the watch board. The features record's
        // `intel.defaultView` (the allowlist takes 'index' | 'watch' for Intelligence alone); IntelView reads it.
        <div data-testid="intel-landing-setting">
            <MonoLabel as="h4" size="xs" tone="accent" weight="bold">Where Intelligence opens</MonoLabel>
            <p className="mt-1.5 text-[12px] leading-[1.55] text-mute">What everyone sees first: everyone on file, worst first, or the shift briefing.</p>
            <Segmented
                className="mt-3"
                label="Where Intelligence opens"
                size="sm"
                value={sub.defaultView === 'watch' ? 'watch' : 'index'}
                onChange={(v) => { void patch('Where Intelligence opens', { defaultView: v }).catch(() => undefined); }}
                options={[{ value: 'index', label: 'Subject index' }, { value: 'watch', label: 'Watch board' }]}
            />
        </div>
    ) : null;

    return (
        <Setting
            density="compact"
            data-module={spec.key}
            name={spec.name}
            explainer={does}
            summary={summary ? moduleSummaryLine(on, row, does) : undefined}
            now={moduleNow(on, row)}
            stateNote={stateNote}
            confirmNote={confirmNote}
            aside={aside}
            head={head}
            consequence={consequence ?? moduleConsequence(spec, row, figures)}
            lands={lands}
            checked={on}
            onChange={flip}
            disabled={!canChange}
        >
            {nested}
        </Setting>
    );
}

/**
 * Duty shifts on the Modules index: its name, its state chip, and one line (the mode and the on-duty reading, said when the
 * server could not take it, never a 0). No control here: the four modes and the minutes are on its own page.
 */
export function DutySummary() {
    const { hasPermission } = useAuth();
    const { onDutyCount, dutyMode, dutyUnknown } = useMembers();
    if (!hasPermission(DUTY_MODE_SETTER_PERMISSION)) return null;
    const runs = dutyMode !== 'off';
    const now = !runs ? '' : dutyUnknown ? 'couldn’t be counted.' : `${grouped(onDutyCount)} on duty.`;
    return (
        <section className="px-[18px] py-3" data-module="duty" data-setting-summary="" role="region" aria-label="Duty shifts">
            <div className="flex items-start gap-3">
                <span aria-hidden="true" className="w-10 flex-none" />
                <div className="min-w-0 flex-1 flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className="text-[13.5px] leading-[1.3] font-semibold text-ink">Duty shifts</span>
                        <StatusChip word={!runs ? 'Off' : !dutyUnknown && onDutyCount > 0 ? 'On · in use' : 'On'} size="sm" />
                    </div>
                    <span className="text-[12px] leading-[1.5] text-mute" data-testid="duty-summary-line">
                        {runs ? <>{`${rowOf(dutyMode).name}. Right now: `}<span className="font-semibold text-ink-2">{now}</span></> : 'Off. Nobody goes on duty.'}
                    </span>
                </div>
            </div>
        </section>
    );
}

/** The preview as it came over the wire, or null when it is not one (a failed or foreign answer reads as Unavailable). */
function asPreview(raw: unknown): DutyModePreview | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (r.unavailable === true) return { unavailable: true };
    const n = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
    return n(r.liveCrews) && n(r.crewMembers) && n(r.slotsNext7Days) && n(r.openGaps)
        ? { liveCrews: r.liveCrews as number, crewMembers: r.crewMembers as number, slotsNext7Days: r.slotsNext7Days as number, openGaps: r.openGaps as number }
        : null;
}

/** A pick waiting on its confirm: where it goes, and (for a lowering that ends something) the preview's read. */
interface DutyAsk {
    to: DutyMode;
    preview: 'none' | 'loading' | 'failed' | DutyModePreview;
}

/** The two blob fields the duty row writes, each read back the way the page reads it. */
type DutyField = 'dutyTimeoutMinutes' | 'dutyMode';
const DUTY_FIELD_OF: Record<DutyField, (blob: { dutyTimeoutMinutes?: unknown; dutyMode?: unknown } | null | undefined) => number | DutyMode> = {
    dutyTimeoutMinutes: dutyTimeoutMinutesOf,
    dutyMode: dutyModeOf,
};
/** A field sent and not yet carried by a read: its value, and once its write landed, the blob the page held then. */
interface SentDutyField { value: number | DutyMode; landed: boolean; landedOn?: unknown }
type SentDutyFields = Partial<Record<DutyField, SentDutyField>>;

const rowOf = (mode: DutyMode): DutyModeRow => DUTY_MODE_ROWS.find((r) => r.mode === mode) ?? DUTY_MODE_ROWS[1];
const rank = (mode: DutyMode): number => DUTY_MODES.indexOf(mode);

// 2d's five columns from a 600px slot; below it the three texts stack under the name.
const DUTY_GRID = '@[600px]:grid-cols-[1.25rem_9.5rem_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.9fr)]';

/**
 * Duty shifts: how the org uses duty, ONE native radio group of the four modes, each row the mode, what a member does,
 * what the org gets and what it demands (Watches' in the bad tone), a table from a 600px slot and stacked under it.
 * Every pick confirms before it writes (the Modules page's rule); a pick that LOWERS the mode says what it ends first,
 * in `duty_mode_preview`'s facts (the server's counts: crews stand down, the next week's watches are hidden, their gaps
 * close; nothing is deleted), Unavailable in words when that read fails, and the admin may still go ahead (a downgrade
 * only ever hides). A raise says what the org gets and what it demands. The write is `admin:update_branding_config` with
 * `dutyMode` over the server's blob (the server reconciles crews and gaps); the quiet-after minutes stay beside it.
 * Drawn only for a holder of admin:config:branding (the write's and the preview's permission); the page gates it too.
 *
 * Every number is the server's: what it is doing now is the one on-duty reading, said when the server could not take it
 * (`dutyUnknown`), never "0 on duty"; who Off takes the duty control from is `console_modules`' count of its holders,
 * never the roster this browser holds.
 */
export function DutySetting({ duty, figures }: { duty: ConsoleModules['duty']; figures: FiguresState }) {
    const { hasPermission } = useAuth();
    const { brandingConfig, updateBrandingConfig } = useConfig();
    const { onDutyCount, dutyMode, dutyUnknown } = useMembers();
    const { setActiveView } = useNavActions();
    const gate = useViewGateContext();
    const baseId = useId();
    const { group: pickGroup, deliberate } = useDeliberatePick();
    const stored = dutyTimeoutMinutesOf(brandingConfig);
    const [ask, setAsk] = useState<DutyAsk | null>(null);
    const [busy, setBusy] = useState(false);
    // Why the last confirm did not go through, said in the question (a toast is under its backdrop); a new pick clears it.
    const [refusal, setRefusal] = useState<string | null>(null);
    const runs = dutyMode !== 'off';
    // Quiet after is judged on the blob as it stands when it is sent, never the blob read at the keystroke (a box that
    // unmounts sends what it holds). A value held when shifts went off elsewhere goes with its box, unsent: sending it would put the
    // other admin's mode back, and the minutes mean nothing while shifts are off.
    const currentRef = useRef({ blob: brandingConfig, runs });
    // The server merges the keys it is sent. A field this row has sent and no read has carried yet still goes with the
    // row's next write. A field stops going once a read carries it or a read lands after its write did; a refused write
    // sends nothing on.
    const sentRef = useRef<SentDutyFields>({});
    useLayoutEffect(() => {
        currentRef.current = { blob: brandingConfig, runs };
        const sent = sentRef.current;
        for (const key of Object.keys(sent) as DutyField[]) {
            const s = sent[key];
            if (s && (DUTY_FIELD_OF[key](brandingConfig) === s.value || (s.landed && s.landedOn !== brandingConfig))) delete sent[key];
        }
    });
    const write = useCallback((key: DutyField, value: number | DutyMode): Promise<unknown> => {
        const over = Object.fromEntries(Object.entries(sentRef.current).map(([k, s]) => [k, s?.value]));
        const entry: SentDutyField = { value, landed: false };
        sentRef.current[key] = entry;
        const sending = updateBrandingConfig({ ...over, [key]: value });
        Promise.resolve(sending).then(
            () => { if (sentRef.current[key] === entry) { entry.landed = true; entry.landedOn = currentRef.current.blob; } },
            () => { if (sentRef.current[key] === entry) delete sentRef.current[key]; },
        );
        return sending;
    }, [updateBrandingConfig]);
    const sendMinutes = useCallback((minutes: number): Promise<unknown> => (currentRef.current.runs
        ? write('dutyTimeoutMinutes', minutes)
        : Promise.resolve()), [write]);

    // A question the reading has already answered (another admin's change landed) is dropped, never confirmed stale.
    if (ask !== null && ask.to === dutyMode) setAsk(null);

    if (!hasPermission(DUTY_MODE_SETTER_PERMISSION)) return null;

    const consequence = dutyConsequence(duty, figures);
    // The line warns while Off would take the control from somebody (a counted zero takes nothing).
    const takes = runs && !('count' in consequence && consequence.count === 0);

    const pick = (to: DutyMode) => {
        if (busy || to === dutyMode) return;
        const needs = rank(to) < rank(dutyMode) && downgradeNeedsPreview(dutyMode, to);
        setRefusal(null);
        setAsk({ to, preview: needs ? 'loading' : 'none' });
        if (!needs) return;
        // Read on demand, only for the lowering that ends something (never fetched while the page is merely open).
        apiService.getStateSubset('duty_mode_preview')
            .then((raw: unknown) => asPreview(raw) ?? 'failed' as const, () => 'failed' as const)
            .then((preview) => setAsk((a) => (a && a.to === to && a.preview === 'loading' ? { to, preview } : a)));
    };

    const confirm = async () => {
        if (!ask || busy || ask.preview === 'loading') return;
        setBusy(true);
        setRefusal(null);
        try {
            // Only the mode, over the server's blob and any minutes still on their way: nothing else is touched by this pick.
            await write('dutyMode', ask.to);
            setAsk(null);
        } catch (err) {
            // The question stays open with the server's words: Keep closes it, or confirm again.
            setRefusal(refusalWords(err, 'Duty shifts was not changed. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    const nameId = `${baseId}-name`;
    // While shifts are off nobody can be on duty. A reading the server could not take is said, never a 0.
    const now = !runs ? '' : dutyUnknown ? 'couldn’t be counted.' : `${grouped(onDutyCount)} on duty.`;
    // A door only for a viewer the roster opens for.
    const openRoster = canOpenView('roster', gate) ? () => setActiveView('roster') : undefined;

    const target = ask ? rowOf(ask.to) : null;
    const lowering = ask !== null && rank(ask.to) < rank(dutyMode);
    const facts = ask && lowering && ask.preview !== 'loading'
        ? downgradeFacts(dutyMode, ask.to, ask.preview === 'none' ? null : ask.preview === 'failed' ? { unavailable: true } : ask.preview)
        : null;
    const confirmDialog = ask && target && (
        <Modal
            open
            onClose={() => { if (!busy) setAsk(null); }}
            tone="warn"
            size="confirm"
            eyebrow="Takes effect now"
            title={ask.to === 'off' ? 'Turn off: Duty shifts' : `Change to ${target.name}: Duty shifts`}
            persistent
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={() => setAsk(null)} disabled={busy}>{`Keep ${rowOf(dutyMode).name}`}</ActionButton>
                    <ActionButton variant="primary" onClick={() => { void confirm(); }} loading={busy} disabled={ask.preview === 'loading'}>
                        {ask.to === 'off' ? dutyFlipLabel(consequence, 'off') : dutyMode === 'off' ? dutyFlipLabel(consequence, 'on') : `Change to ${target.name}`}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-1.5" data-testid="duty-mode-confirm">
                {(ask.to === 'off' || dutyMode === 'off') && <p>{dutyControlLine(consequence, ask.to === 'off', 'confirm')}</p>}
                {!lowering && (
                    <>
                        <p>{target.gets}</p>
                        <p className={DUTY_MODE_DEMAND[target.mode] === 'bad' ? 'text-risk' : 'text-mute'}>{[target.demandLead, target.demand].filter(Boolean).join(' ')}</p>
                    </>
                )}
                {lowering && ask.preview === 'loading' && <ConsoleSkeleton rows={2} label="Checking what this ends" delay={SKELETON_DELAY_MS} />}
                {lowering && ask.preview !== 'loading' && facts === null && (
                    <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <StatusChip word="Unavailable" size="sm" className="shrink-0" />
                        <span>What this ends couldn’t be counted. Nothing is deleted.</span>
                    </p>
                )}
                {lowering && facts !== null && facts.map((f) => <p key={f}>{f}</p>)}
            </div>
        </Modal>
    );

    return (
        // Moving or renaming this Setting? Change DUTY_SETTING_PLACE / DUTY_SETTING_NAME (lib/db/uplift/steps/duty.ts) in the
        // same commit — the uplift freezes that path into every org's notice (tests/upliftDutyPlace.test.ts walks it).
        <section
            className="px-[18px] py-[14px]"
            data-module="duty"
            data-setting-density="compact"
            role="region"
            aria-label="Duty shifts"
            aria-busy={busy || undefined}
        >
            {/* The compact row's head (1m): the name and its state chip; "in use" only while somebody is on duty by the reading. */}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 id={nameId} className="text-[13.5px] font-semibold leading-[1.3] text-ink">Duty shifts</h3>
                <StatusChip word={!runs ? 'Off' : !dutyUnknown && onDutyCount > 0 ? 'On · in use' : 'On'} size="sm" />
            </div>
            {(now || openRoster) && (
                <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] leading-[1.4] text-faint" data-setting-now="">
                    {now && <span>{'Right now: '}<span className="font-semibold text-ink-2">{now}</span></span>}
                    {openRoster && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={openRoster}>Open the duty roster</ActionButton>}
                </p>
            )}
            {/* Who Off takes the duty control from (or who leaving Off gives it to), the server's count. */}
            <p
                className={cx('mt-1.5 text-[12px] leading-[1.4]', takes ? 'border-l-2 border-line-strong pl-2.5 text-mute' : 'text-faint')}
                data-setting-consequence={takes ? 'warn' : 'quiet'}
            >
                {dutyControlLine(consequence, runs, 'row')}
            </p>

            <div role="radiogroup" aria-labelledby={nameId} className="@container mt-3" data-testid="duty-mode-group" {...pickGroup}>
                <div aria-hidden="true" className={cx('hidden @[600px]:grid gap-x-3 px-3 pb-2 border-b border-line-2', DUTY_GRID)}>
                    <span />
                    <MonoLabel size="xs" tone="dim" weight="bold">Mode</MonoLabel>
                    <MonoLabel size="xs" tone="dim" weight="bold">What a member does</MonoLabel>
                    <MonoLabel size="xs" tone="dim" weight="bold">What the org gets</MonoLabel>
                    <MonoLabel size="xs" tone="risk" weight="bold">What it demands</MonoLabel>
                </div>
                <div className="flex flex-col divide-y divide-line-2">
                    {DUTY_MODE_ROWS.map((row) => {
                        const on = dutyMode === row.mode;
                        const rid = `${baseId}-${row.mode}`;
                        const bad = DUTY_MODE_DEMAND[row.mode] === 'bad';
                        return (
                            <label
                                key={row.mode}
                                data-duty-mode={row.mode}
                                data-checked={on || undefined}
                                className={cx(
                                    'relative grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 items-start px-3 py-3 cursor-pointer transition-colors duration-(--dur-fast)',
                                    DUTY_GRID, '@[600px]:items-center',
                                    on ? 'bg-accent-soft' : 'hover:bg-ghost',
                                    'has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent-line',
                                )}
                            >
                                {/* The 2d / 10a ring, drawn as JusticeModeSetting draws it: a native radio fills grey on the dark console and reads disabled. */}
                                <input
                                    type="radio"
                                    name={`${baseId}-mode`}
                                    value={row.mode}
                                    checked={on}
                                    onChange={() => { if (deliberate()) pick(row.mode); }}
                                    aria-labelledby={`${rid}-name`}
                                    aria-describedby={`${rid}-member ${rid}-gets ${rid}-demand`}
                                    className="sr-only"
                                />
                                <span
                                    aria-hidden="true"
                                    className={cx('mt-0.5 inline-flex size-4 flex-none rounded-full border transition-[border-width,border-color] duration-(--dur-fast)', on ? 'border-[5px] border-accent' : 'border-line-strong')}
                                />
                                <div className="min-w-0">
                                    <div id={`${rid}-name`} className={cx('text-[12.5px] font-semibold leading-[1.2]', on ? 'text-ink' : 'text-ink-2')}>
                                        {row.plus && <span aria-hidden="true">{'+ '}</span>}{row.name}
                                    </div>
                                    <MonoLabel as="div" size="xs" tone={on ? 'accent' : 'faint'} weight="normal" className="mt-1 tracking-[0.06em]">{row.who}</MonoLabel>
                                </div>
                                {([['member', 'What a member does', row.member], ['gets', 'What the org gets', row.gets]] as const).map(([key, caption, text]) => (
                                    <div key={key} className="col-start-2 @[600px]:col-start-auto min-w-0">
                                        <MonoLabel as="div" size="xs" tone="dim" className="@[600px]:hidden mb-0.5">{caption}</MonoLabel>
                                        <p id={`${rid}-${key}`} className="text-[12px] leading-[1.5] text-ink-2">{text}</p>
                                    </div>
                                ))}
                                <div className="col-start-2 @[600px]:col-start-auto min-w-0">
                                    <MonoLabel as="div" size="xs" tone="risk" className="@[600px]:hidden mb-0.5">What it demands</MonoLabel>
                                    <p id={`${rid}-demand`} className={cx('text-[12px] leading-[1.5]', bad ? 'text-risk-soft' : 'text-mute')} data-demand-tone={DUTY_MODE_DEMAND[row.mode]}>
                                        {row.demandLead && <b className="font-semibold text-risk">{`${row.demandLead} `}</b>}
                                        {row.demand}
                                    </p>
                                </div>
                            </label>
                        );
                    })}
                </div>
            </div>

            {runs && (
                <div role="group" aria-label="Quiet time" className="mt-4 border-t border-line-2 pt-4">
                    {/* Saves itself: Enter or leaving the box, once it is a whole number in range.
                           the line under it says where the save stands. Only the minutes, over the server's blob.  */}
                    <AutoField
                        kind="number"
                        integer
                        min={MIN_DUTY_TIMEOUT_MINUTES}
                        max={MAX_DUTY_TIMEOUT_MINUTES}
                        label="Quiet after (minutes)"
                        id="dutyTimeoutMinutes"
                        record="duty-timeout"
                        value={stored}
                        hint={`${MIN_DUTY_TIMEOUT_MINUTES} to ${MAX_DUTY_TIMEOUT_MINUTES}. A member on duty who has not used the app for this long reads as quiet to dispatch. Nobody is taken off duty by it.`}
                        send={sendMinutes}
                        className="max-w-[460px] [&_input]:w-24 [&_input]:tabular-nums"
                    />
                </div>
            )}
            {confirmDialog}
        </section>
    );
}
