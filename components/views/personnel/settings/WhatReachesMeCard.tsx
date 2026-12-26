import React, { useId, useMemo } from 'react';
import { useSession } from '../../../../contexts/SessionContext';
import { useData } from '../../../../contexts/DataContext';
import { ActionButton, CarrierUnavailable, MonoLabel, Select, Switch } from '../../../shared/ui';
import { isClientTier } from '../../../../lib/clientTier';
import { detectBrowserTimezone } from '../../../../lib/time';
import type { KindSetting, NotificationSettings, QuietWindow } from '../../../../lib/notificationPrefs';
import { SkeletonLine } from '../record/RecordSection';
import SettingsCard from './SettingsCard';
import { switchTarget, useNotificationSettings, type NotificationSettingsApi } from './useNotificationSettings';
import {
    BELL_WORD, DEFAULT_QUIET_WINDOW, DISCORD_NOT_CONNECTED, DISCORD_REFUSED, DISCORD_SOME_NEVER, EMERGENCY_DISCORD_WORDS,
    EMERGENCY_WORDS, KIND_WORDS, KINDS_UNAVAILABLE, ORG_CONTROLS, QUIET_DISCORD, QUIET_EMERGENCY, QUIET_UNAVAILABLE,
    SETTINGS_UNAVAILABLE, CHANNEL_WORD, discordColumnShown, discordNotConnected, minuteLabel, quietOptions, zoneWords,
    type KindChannel, type KindWords,
} from './whatReachesMeModel';

/**
 * What reaches me: after Alerts on Settings, for members and Clients alike (a member's own record). Six kinds a member
 * recognises: the bell reads Always for every one; push is the kit's switch, saving on change; the Discord column waits for
 * the read to say Discord can reach this member. The emergency row is only for members who receive emergency messages and
 * reads Always, with no switch: nothing here mutes it. Then quiet hours, in the member's own zone, and the one thing the org
 * controls.
 *
 * From 640 px the kinds are 29f's table; under it each kind is a block with its labelled switches (one DOM: the column
 * heads and the cells' own labels trade places by width). The read is the card's own (`useNotificationSettings`), made
 * only while it is on screen.
 */

// The grid's columns: the kind, then one per way a notice reaches the member (static, so the build sees them).
const GRID_BELL_PUSH = 'sm:grid-cols-[minmax(0,1fr)_96px_96px]';
const GRID_BELL_PUSH_DISCORD = 'sm:grid-cols-[minmax(0,1fr)_96px_96px_96px]';
const ROW = 'border-b border-line-2 py-3 sm:grid sm:items-center sm:gap-3';
// Under 640 px a kind's cells sit in a wrapping row under its words; from 640 px they are the grid's own cells.
const CELLS = 'mt-2 flex flex-wrap items-center gap-x-6 gap-y-1 sm:mt-0 sm:contents';
// A cell's own label shows under 640 px only: from there the column head names it.
const CELL_LABEL = 'text-[13px] text-ink sm:sr-only';
// The kit's switch with its label kept for the narrow block and read out wide (the head names the column there).
const SWITCH_IN_GRID = 'sm:justify-center sm:[&>span]:sr-only';

function KindText({ words, id, tone = 'default' }: { words: KindWords; id: string; tone?: 'default' | 'emergency' }) {
    return (
        <div className="min-w-0">
            <p id={id} className="text-[13px] font-semibold leading-[1.25] text-ink">{words.title}</p>
            <p className={`mt-1 text-[12px] leading-[1.4] ${tone === 'emergency' ? 'text-risk' : 'text-mute'}`}>{words.line}</p>
        </div>
    );
}

/** A cell that is a word, never a control: Always on the bell, the emergency row's answers. */
function WordCell({ label, word, tone }: { label: string; word: string; tone: 'ok' | 'risk' | 'faint' }) {
    return (
        <p className="flex min-h-11 items-center gap-2 sm:min-h-0 sm:justify-center">
            <span className={CELL_LABEL}>{label}</span>
            <MonoLabel size="sm" weight="bold" tone={tone}>{word}</MonoLabel>
        </p>
    );
}

function Problem({ words }: { words: string }) {
    return (
        <p role="alert" className="col-span-full mt-1 flex items-start gap-1.5 text-[12px] leading-[1.4] text-risk">
            <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
            <span>{words}</span>
        </p>
    );
}

/** One kind's switch on one channel, saving on change; put back with the reason when the save fails (the hook's). */
function KindSwitch({ kind, channel, api }: { kind: KindSetting; channel: KindChannel; api: NotificationSettingsApi }) {
    const word = CHANNEL_WORD[channel];
    return (
        <Switch
            label={word}
            accessibleName={`${word} for ${KIND_WORDS[kind.category].title}`}
            checked={channel === 'push' ? kind.push : kind.discord}
            disabled={api.saving.has(switchTarget(channel, kind.category))}
            onChange={(next) => { void api.setSwitch(kind.category, channel, next); }}
            className={SWITCH_IN_GRID}
        />
    );
}

function KindRow({ kind, grid, discord, api }: { kind: KindSetting; grid: string; discord: boolean; api: NotificationSettingsApi }) {
    const id = useId();
    const words = KIND_WORDS[kind.category];
    const problems = [api.problems[switchTarget('push', kind.category)], discord ? api.problems[switchTarget('discord', kind.category)] : undefined]
        .filter((p): p is string => typeof p === 'string');
    return (
        <div role="group" aria-labelledby={id} className={`${ROW} ${grid}`} data-kind={kind.category}>
            <KindText words={words} id={id} />
            <div className={CELLS}>
                <WordCell label="Bell" word={BELL_WORD} tone="ok" />
                <KindSwitch kind={kind} channel="push" api={api} />
                {/* Drawn only while the read says Discord can reach this member. */}
                {discord && <KindSwitch kind={kind} channel="discord" api={api} />}
            </div>
            {problems.map((p) => <Problem key={p} words={p} />)}
        </div>
    );
}

function EmergencyRow({ grid, discord }: { grid: string; discord: boolean }) {
    const id = useId();
    return (
        // 29f's faint rose ground: the one row nothing here mutes.
        <div role="group" aria-labelledby={id} className={`${ROW} ${grid} -mx-3 bg-risk/5 px-3`} data-kind="emergency">
            <KindText words={EMERGENCY_WORDS} id={id} tone="emergency" />
            <div className={CELLS}>
                <WordCell label="Bell" word={BELL_WORD} tone="risk" />
                <WordCell label="Push" word={BELL_WORD} tone="risk" />
                {discord && (
                    <p className="flex min-h-11 items-center gap-2 sm:min-h-0 sm:justify-center sm:text-center">
                        <span className={CELL_LABEL}>Discord</span>
                        <span className="text-[12px] leading-[1.3] text-mute">{EMERGENCY_DISCORD_WORDS}</span>
                    </p>
                )}
            </div>
        </div>
    );
}

/** The column heads (29f: CATEGORY, BELL, PUSH, DISCORD): sub-heads under the card's accent title, so quiet. */
function ColumnHeads({ grid, discord }: { grid: string; discord: boolean }) {
    return (
        <div aria-hidden="true" data-testid="what-reaches-me-heads" className={`hidden border-b border-line-2 pb-2 sm:grid sm:gap-3 ${grid}`}>
            <MonoLabel size="xs" weight="bold" tone="faint">Category</MonoLabel>
            <MonoLabel size="xs" weight="bold" tone="faint" className="text-center">Bell</MonoLabel>
            <MonoLabel size="xs" weight="bold" tone="faint" className="text-center">Push</MonoLabel>
            {discord && <MonoLabel size="xs" weight="bold" tone="faint" className="text-center">Discord</MonoLabel>}
        </div>
    );
}

function KindsTable({ settings, emergency, api }: { settings: NotificationSettings; emergency: boolean; api: NotificationSettingsApi }) {
    const discord = discordColumnShown(settings);
    const grid = discord ? GRID_BELL_PUSH_DISCORD : GRID_BELL_PUSH;
    if (!settings.kinds) {
        // The emergency row's Always cells keep their column heads when the kinds could not be read.
        return (
            <div className="flex flex-col gap-3">
                <CarrierUnavailable sentence={KINDS_UNAVAILABLE} data-testid="what-reaches-me-kinds-unavailable" />
                {emergency && <div><ColumnHeads grid={grid} discord={discord} /><EmergencyRow grid={grid} discord={discord} /></div>}
            </div>
        );
    }
    return (
        <div>
            <ColumnHeads grid={grid} discord={discord} />
            {emergency && <EmergencyRow grid={grid} discord={discord} />}
            {settings.kinds.map((k) => <KindRow key={k.category} kind={k} grid={grid} discord={discord} api={api} />)}
            {discord && <p className="pt-2 text-[12px] leading-[1.4] text-mute">{DISCORD_SOME_NEVER}</p>}
        </div>
    );
}

function QuietHours({ settings, api, browserZone }: { settings: NotificationSettings; api: NotificationSettingsApi; browserZone: string }) {
    const fromId = useId();
    const toId = useId();
    const zoneId = useId();
    const window = settings.quietHours;
    const busy = api.saving.has('quiet');
    const save = (next: QuietWindow | null) => { void api.setQuietHours(next, browserZone); };
    return (
        <section aria-labelledby={`${zoneId}-head`} className="flex flex-col gap-2">
            <MonoLabel as="h3" id={`${zoneId}-head`} size="sm" weight="bold" tone="accent" className="flex items-center gap-2">
                <i className="fa-solid fa-moon text-[10px]" aria-hidden="true" />
                Quiet hours
            </MonoLabel>
            {window === undefined ? (
                <CarrierUnavailable sentence={QUIET_UNAVAILABLE} data-testid="what-reaches-me-quiet-unavailable" />
            ) : (
                <>
                    <Switch
                        label="Quiet hours"
                        hint="Push waits until they end; the bell still fills."
                        checked={window !== null}
                        disabled={busy}
                        onChange={(on) => save(on ? { ...DEFAULT_QUIET_WINDOW } : null)}
                    />
                    {window !== null && (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-ink">
                            <label htmlFor={fromId}>From</label>
                            <Select
                                id={fromId}
                                className="w-auto max-w-[7rem] py-[7px]"
                                value={window.start}
                                disabled={busy}
                                aria-describedby={zoneId}
                                onChange={(e) => save({ start: Number(e.target.value), end: window.end })}
                            >
                                {quietOptions(window.start, window.end).map((m) => <option key={m} value={m}>{minuteLabel(m)}</option>)}
                            </Select>
                            <label htmlFor={toId}>To</label>
                            <Select
                                id={toId}
                                className="w-auto max-w-[7rem] py-[7px]"
                                value={window.end}
                                disabled={busy}
                                aria-describedby={zoneId}
                                onChange={(e) => save({ start: window.start, end: Number(e.target.value) })}
                            >
                                {quietOptions(window.end, window.start).map((m) => <option key={m} value={m}>{minuteLabel(m)}</option>)}
                            </Select>
                            <span id={zoneId} className="text-[12px] text-mute">{zoneWords(settings.timezone, browserZone)}</span>
                        </div>
                    )}
                    <ul className="flex flex-col gap-0.5 text-[12px] leading-[1.4] text-mute">
                        <li>{QUIET_EMERGENCY}</li>
                        <li>{QUIET_DISCORD}</li>
                    </ul>
                    {api.problems.quiet && <Problem words={api.problems.quiet} />}
                </>
            )}
        </section>
    );
}

function OrgControls({ settings }: { settings: NotificationSettings }) {
    const headId = useId();
    return (
        <section aria-labelledby={headId} className="flex flex-col gap-2">
            {/* A sub-head under the card's accent title (29f draws it quiet). */}
            <MonoLabel as="h3" id={headId} size="sm" weight="bold" tone="mute" className="flex items-center gap-2">
                <i className="fa-solid fa-user-shield text-[10px]" aria-hidden="true" />
                What your org controls
            </MonoLabel>
            <p className="text-[12.5px] leading-[1.5] text-mute">{ORG_CONTROLS}</p>
            {typeof settings.discordFailedAt === 'string' && (
                <p role="status" className="text-[12px] leading-[1.4] text-warn">{DISCORD_REFUSED}</p>
            )}
        </section>
    );
}

export default function WhatReachesMeCard() {
    const { currentUser } = useSession();
    const { orgMeta } = useData();
    const api = useNotificationSettings(currentUser?.timezone);
    const browserZone = useMemo(() => detectBrowserTimezone(), []);
    if (!currentUser) return null;
    // A Client never receives emergency messages (the system Client ROLE ID, as Alerts reads it), whatever the read says.
    const isClient = isClientTier(currentUser, orgMeta);
    const { state } = api;

    return (
        <SettingsCard title="What reaches me" data-testid="settings-what-reaches-me">
            {state.status === 'loading' && (
                <div aria-busy="true" className="flex flex-col gap-2.5">
                    <SkeletonLine className="w-1/2" />
                    <SkeletonLine className="w-2/3" />
                    <SkeletonLine className="w-1/3" />
                </div>
            )}
            {state.status === 'unavailable' && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                    <CarrierUnavailable sentence={SETTINGS_UNAVAILABLE} data-testid="what-reaches-me-unavailable" />
                    <ActionButton variant="ghost" size="sm" onClick={api.reload}>Try again</ActionButton>
                </div>
            )}
            {state.status === 'ok' && (
                <div className="flex flex-col gap-5">
                    <KindsTable settings={state.data} emergency={state.data.receivesEmergency && !isClient} api={api} />
                    {discordNotConnected(state.data) && <p className="-mt-3 text-[12px] leading-[1.4] text-mute">{DISCORD_NOT_CONNECTED}</p>}
                    <QuietHours settings={state.data} api={api} browserZone={browserZone} />
                    <OrgControls settings={state.data} />
                    {(state.data.kinds === undefined || state.data.quietHours === undefined) && (
                        <div>
                            <ActionButton variant="ghost" size="sm" onClick={api.reload}>Try again</ActionButton>
                        </div>
                    )}
                </div>
            )}
        </SettingsCard>
    );
}
