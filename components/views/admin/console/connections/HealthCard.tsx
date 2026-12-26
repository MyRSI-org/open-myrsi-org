import React from 'react';
import { ActionButton, StatusChip } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { SkeletonBar } from '../shell/ConsoleSkeleton';
import type { Health } from './connectionsModel';

/**
 * One service on 2f's HEALTH board: its name, its state in a registered word beside it and one line saying what that
 * means, and the one fix this page can offer — "Re-route" for a channel the bot lost, or the portal for what only the
 * owner can set. A broken service is tinted; colour is never the only carrier, the word is always there.
 *
 * `health` null: still being read (bars, never a figure). `failed`: the read did not come back — "Couldn't read
 * this." + Try again, never Healthy.
 */
export interface HealthCardProps {
    service: string;
    icon: string;
    brand?: boolean;
    health: Health | null;
    failed?: boolean;
    onRetry: () => void;
    onOpen?: () => void;
    onReroute?: () => void;
    portalUrl?: string;
}

const BROKEN: ReadonlySet<Health['word']> = new Set(['Channel missing', 'Unavailable']);

export default function HealthCard({ service, icon, brand = false, health, failed = false, onRetry, onOpen, onReroute, portalUrl }: HealthCardProps) {
    const broken = health !== null && BROKEN.has(health.word);
    const quiet = health !== null && health.word === 'Not set up';
    return (
        <article
            aria-label={service}
            data-testid={`health-${service.toLowerCase().replace(/\s+/g, '-')}`}
            data-state={failed ? 'failed' : health?.word ?? 'loading'}
            className={cx(
                // RISE on entrance (@starting-style), STATE as a check lands and tints it; index.css folds both under reduced motion.
                'flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-[11px] border px-4 py-3.5 transition-[opacity,translate,border-color,background-color] duration-300 starting:opacity-0 starting:translate-y-2',
                broken ? 'border-risk/35 bg-risk/[0.06]' : 'border-line bg-panel',
            )}
        >
            <i
                className={cx(brand ? 'fa-brands' : 'fa-solid', icon, 'w-5 flex-none text-center text-[15px]', broken ? 'text-risk' : quiet ? 'text-dim' : 'text-accent')}
                aria-hidden="true"
            />
            <div className="min-w-0 flex-1 basis-[220px]">
                <div className="flex flex-wrap items-center gap-2.5">
                    {onOpen ? (
                        <button
                            type="button"
                            onClick={onOpen}
                            className={cx('text-[14px] font-semibold leading-[1.3] hover:text-accent outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line rounded-sm', quiet ? 'text-ink-2' : 'text-ink')}
                        >
                            {service}
                        </button>
                    ) : (
                        <span className={cx('text-[14px] font-semibold leading-[1.3]', quiet ? 'text-ink-2' : 'text-ink')}>{service}</span>
                    )}
                    {health !== null && !failed && <StatusChip word={health.word} size="sm" dot data-testid="health-word" />}
                </div>
                {failed ? (
                    <ConsoleUnavailable compact onRetry={onRetry} className="mt-0.5" />
                ) : health === null ? (
                    <SkeletonBar className="mt-2 h-3 w-2/3" />
                ) : (
                    <p className="mt-1 text-[12.5px] leading-[1.45] text-mute text-pretty" data-testid="health-line">{health.line}</p>
                )}
            </div>
            {!failed && health?.fix === 'reroute' && onReroute && (
                <ActionButton variant="danger" size="sm" onClick={onReroute} className="max-md:min-h-11">Re-route</ActionButton>
            )}
            {!failed && health?.fix === 'portal' && portalUrl !== undefined && (
                <ActionButton
                    variant="ghost"
                    size="sm"
                    href={portalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="max-md:min-h-11"
                    trailing={<i className="fa-solid fa-arrow-up-right-from-square text-[10px]" aria-hidden="true" />}
                >
                    Set up on the server
                </ActionButton>
            )}
        </article>
    );
}
