import React from 'react';
import { Chip, MonoLabel, Panel } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { useConsoleHome } from '../shell/ConsoleHomeContext';
import { grouped } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';

/**
 * Member capacity: the one place a plan constrains anything, so its wording is the test of whether the promise
 * is honest. The number is a FACT beside the other facts an admin acts on (no unit, permission sets with one
 * holder, clients) — no badge, no meter turning amber, no tier, no upgrade button. The whole over-cap sequence
 * is said here while the org is nowhere near it, and nothing is withdrawn at the cap. Clients never count, on
 * any plan.
 *
 * Reads the console's home (`console_home`: the capacity counts for this page's readers, the people and
 * structure figures beside them); a block that could not be read says so, never a zero.
 */
interface Step { key: string; when: string; title: string; text: string }

function sequence(limit: number): Step[] {
    return [
        { key: 'at', when: `At ${grouped(limit)}`, title: 'Nothing happens', text: 'The counter shows you are at your cap.' },
        // Canon 18b's words.
        { key: 'over', when: `${grouped(limit + 1)}+`, title: 'A fourteen-day window opens', text: 'Admins see a banner. Everything keeps working.' },
        { key: 'day15', when: 'Day 15', title: 'The org becomes read-only', text: 'Writes are refused. Reading, sign-in, members’ own accounts and ban appeals still work.' },
        { key: 'any', when: 'Any time', title: 'Under the cap, it lifts at once', text: 'Remove a member and the lock clears on the next request.' },
    ];
}

export default function CapacityPage({ page }: ConsolePageRenderProps) {
    const { read, retry } = useConsoleHome();
    const home = read.status === 'ok' ? read.data : null;
    const counts = home?.counts;
    const people = home?.areas.people?.state === 'ok' ? home.areas.people.data : null;
    const structure = home?.areas.structure?.state === 'ok' ? home.areas.structure.data : null;

    let body: React.ReactNode;
    if (read.status === 'error' || counts?.state === 'unavailable') body = <ConsoleUnavailable onRetry={retry} />;
    else if (home === null || counts === undefined) body = <ConsoleSkeleton rows={4} />;
    else {
        const { members, limit, clients } = counts.data;
        const free = limit === null ? null : Math.max(0, limit - members);
        const pct = limit === null || limit <= 0 ? 0 : Math.min(100, (members / limit) * 100);
        const over = limit !== null && members > limit;
        body = (
            <div className="flex flex-col gap-6">
                <section aria-label="How this org is doing">
                    <MonoLabel as="h2" size="xs" tone="accent">How this org is doing</MonoLabel>
                    <div className="mt-3 flex flex-wrap gap-2" data-testid="capacity-strip">
                        <Chip tone="ok" className="tabular-nums">{limit === null ? `members ${grouped(members)}` : `seats ${grouped(members)} of ${grouped(limit)}`}</Chip>
                        {typeof people?.membersNoUnit === 'number' && <Chip className="tabular-nums">{`no unit: ${grouped(people.membersNoUnit)}`}</Chip>}
                        {typeof structure?.setsWithOneHolder === 'number' && (
                            <Chip className="tabular-nums">{`${grouped(structure.setsWithOneHolder)} ${structure.setsWithOneHolder === 1 ? 'set' : 'sets'} with one holder`}</Chip>
                        )}
                        <Chip className="tabular-nums">{`clients: ${grouped(clients)}`}</Chip>
                    </div>
                </section>

                <section aria-label="Members" className="border-t border-line-2 pt-6">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                        <p className="flex items-baseline gap-2.5" data-testid="capacity-figure">
                            <span className="text-[34px] leading-none font-semibold text-ok">{grouped(members)}</span>
                            <span className="text-[14px] text-ink-2">{limit === null ? 'members' : `of ${grouped(limit)} members`}</span>
                        </p>
                        {free !== null && (
                            <MonoLabel size="xs" tone={over ? 'warn' : 'ok'} weight="bold">
                                {over ? `${grouped(members - (limit ?? 0))} over` : `${grouped(free)} ${free === 1 ? 'seat' : 'seats'} free`}
                            </MonoLabel>
                        )}
                    </div>
                    {limit !== null && (
                        <div className="mt-4 h-2 w-full rounded-full bg-well overflow-hidden" role="img" aria-label={`${grouped(members)} of ${grouped(limit)} members`}>
                            <div className="h-full rounded-full bg-ok origin-left transition-transform duration-[1600ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] starting:scale-x-0" style={{ width: `${pct}%` }} />
                        </div>
                    )}
                </section>

                <Panel padding="md" as="section" aria-label="Member capacity">
                    <MonoLabel as="h2" size="xs" tone="ok" weight="bold">Member capacity</MonoLabel>
                    <p className="mt-2 text-[13.5px] leading-[1.6] text-ink-2">
                        {limit === null
                            ? 'This server has no member limit.'
                            : `Your plan covers ${grouped(limit)} members.`}
                    </p>
                </Panel>

                {limit !== null && (
                    <section aria-label="What happens if you go over">
                        <MonoLabel as="h2" size="xs" tone="accent">What happens if you go over</MonoLabel>
                        <ol className="mt-4 flex flex-col gap-5">
                            {sequence(limit).map((s) => {
                                // 18b: each step's rule wears its word's hue — the two that cost nothing in the ok hue, the two
                                // that do in the warn hue. Status colour beside words that say it, never alone.
                                const ok = s.key === 'any' || s.key === 'at';
                                return (
                                    <li key={s.key} className={cx('grid grid-cols-[72px_minmax(0,1fr)] gap-4 border-l-2 pl-4 sm:grid-cols-[88px_minmax(0,1fr)]', ok ? 'border-ok/45' : 'border-warn/45')} data-step={s.key}>
                                        <MonoLabel size="xs" tone={ok ? 'ok' : 'warn'} weight="bold" className="pt-0.5">{s.when}</MonoLabel>
                                        <div>
                                            <p className="text-[13.5px] font-semibold text-ink">{s.title}</p>
                                            <p className="mt-1 text-[12.5px] leading-[1.55] text-mute">{s.text}</p>
                                        </div>
                                    </li>
                                );
                            })}
                        </ol>
                    </section>
                )}

                {limit !== null && <Panel padding="md" tone="ok" as="section" aria-label="Clients don’t count">
                    <p className="flex items-center gap-2.5 text-[13.5px] font-semibold text-ink">
                        <i className="fa-solid fa-infinity text-[13px] text-ok" aria-hidden="true" />
                        Clients don’t count toward your cap
                    </p>
                    <p className="mt-1.5 text-[12.5px] leading-[1.55] text-mute">
                        {limit === null
                            ? 'Unlimited, always. '
                            : 'Unlimited, always. '}
                        {/* 18b: the org's own client count carries the sentence's weight. */}
                        <span className="font-semibold text-ink-2">{`${grouped(clients)} ${clients === 1 ? 'client' : 'clients'}`}</span>
                        {limit === null ? ' here.' : ` here, against ${grouped(limit)} member seats.`}
                    </p>
                </Panel>}
            </div>
        );
    }

    return (
        <ConsolePage
            page={page}
            explainer="How many members and clients there are."
            width="narrow"
            footnoteVerb="see"
        >
            {body}
        </ConsolePage>
    );
}
