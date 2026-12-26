import React from 'react';
import { MonoLabel, Panel } from '../../../../shared/ui';

/**
 * 2f's right rail, MANAGED IN THE CUSTOMER PORTAL: the credentials are named so an admin knows where they live, and
 * never rendered — not shown, not masked, not editable. Each row is a fact about the connection (connected to which
 * server, which voice server, whose AI key), never the key. A row is drawn only for a service whose page the viewer
 * opens; the door to the portal is for everyone, and the portal itself refuses whoever is not its owner — in its own
 * words, never a console error pretending to be one.
 */
export interface PortalRow {
    key: string;
    icon: string;
    name: string;
    /** The fact; null while it is being read. */
    line: string | null;
}

export default function PortalRail({ rows, canRoute }: { rows: readonly PortalRow[]; canRoute: boolean }) {
    return (
        <aside aria-label="Keys" data-testid="portal-rail">
            <Panel padding="none">
                <div className="px-5 pt-4 pb-4">
                    <MonoLabel as="h2" size="xs" tone="accent" weight="bold" className="flex items-center gap-2 tracking-[0.16em]">
                        <i className="fa-solid fa-building-lock text-[11px]" aria-hidden="true" />
                        Keys
                    </MonoLabel>
                    <p className="mt-2.5 text-[12.5px] leading-[1.55] text-mute text-pretty">
                        Someone with the Admin role changes these on each service's page. A key in the server's settings wins.
                    </p>
                </div>
                {rows.length > 0 && (
                    <ul className="border-t border-line-2 divide-y divide-line-2">
                        {rows.map((r) => (
                            <li key={r.key} className="flex items-start gap-3 px-5 py-3" data-testid={`portal-row-${r.key}`}>
                                <i className={`${r.key === 'discord' ? 'fa-brands' : 'fa-solid'} ${r.icon} mt-[3px] w-4 text-center text-[12px] text-dim`} aria-hidden="true" />
                                <div className="min-w-0 flex-1">
                                    <p className="text-[13px] font-semibold text-ink">{r.name}</p>
                                    <p className="mt-0.5 text-[12px] leading-[1.45] text-mute">{r.line ?? '…'}</p>
                                </div>
                                <i className="fa-solid fa-lock mt-[4px] text-[10px] text-faint" aria-label="Admin role only" />
                            </li>
                        ))}
                    </ul>
                )}
                {canRoute && (
                    <div className="border-t border-line-2 px-5 py-4 flex items-start gap-2.5">
                        <i className="fa-solid fa-circle-info mt-[3px] text-[11px] text-info" aria-hidden="true" />
                        <p className="text-[12px] leading-[1.55] text-ink-2 text-pretty">
                            A connection that is broken can still be <strong className="font-semibold text-ink">re-routed here</strong>: point its alerts at a channel that works without touching a credential. Only reconnecting needs a key.
                        </p>
                    </div>
                )}
            </Panel>
        </aside>
    );
}
