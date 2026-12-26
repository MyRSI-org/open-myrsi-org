import React from 'react';
import type { ConsoleHome } from '../../../../../types';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { MonoLabel, OwedRow, Panel } from '../../../../shared/ui';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { grouped } from '../shell/consoleNav';
import { needsRow, oldestWaiting } from './homeModel';

/**
 * NEEDS A HUMAN. The server sends only the rows the viewer's pages can act on, in consequence order; each
 * is the kit OwedRow in its rail form (the one owed row), its CTA the drawing's word. A row whose page
 * the viewer cannot open is drawn without a control. A check that could not run says so at the foot —
 * never "nothing waiting" for a check that did not happen, and the heading carries no count then: beside
 * a failed check it would be a total nobody counted.
 *
 * 1b draws it as a rose-framed panel whose heading is a thin tinted strip over plain rows — no wash across
 * the whole panel.
 */
export default function NeedsHuman({ needs, nowMs, timeZone, canOpen, onOpen, onRetry }: {
    needs: ConsoleHome['needsHuman'];
    nowMs: number;
    timeZone?: string;
    canOpen: (page: ConsolePageId) => boolean;
    onOpen: (page: ConsolePageId, item?: string) => void;
    onRetry: () => Promise<void>;
}) {
    const rows = needs.items.map((item) => needsRow(item, nowMs, timeZone));
    const oldest = oldestWaiting(rows, nowMs);
    const complete = needs.unavailable.length === 0;
    if (rows.length === 0 && complete) {
        return (
            <p className="text-[13px] text-mute flex items-center gap-2" data-testid="needs-human-empty">
                <i className="fa-solid fa-circle-check text-[12px] text-ok" aria-hidden="true" />
                Nothing needs a human right now.
            </p>
        );
    }
    return (
        <Panel as="section" aria-label="Needs a human" tone="danger" padding="none">
            <div className="flex flex-wrap items-center gap-x-[11px] gap-y-1 px-[18px] py-[10px] bg-risk/10 border-b border-risk/20">
                <i aria-hidden="true" className="fa-solid fa-triangle-exclamation text-[12px] text-risk" />
                {/* 1b: "NEEDS A HUMAN · 4" — the count is part of the heading, not a chip beside it. */}
                <MonoLabel as="h2" size="sm" tone="risk" weight="bold" className="tracking-[0.2em]">
                    {complete ? <>{'Needs a human · '}<span data-testid="needs-human-count">{grouped(rows.length)}</span></> : 'Needs a human'}
                </MonoLabel>
                <span className="flex-1" />
                {oldest !== null && <span className="text-[12px] text-mute">{oldest}</span>}
            </div>
            <div role="list" className="[&>*:last-child]:border-b-0">
                {rows.map((r) => (
                    <OwedRow
                        key={r.key}
                        role="listitem"
                        kind="action"
                        variant="rail"
                        title={r.title}
                        detail={r.detail}
                        at={r.since ?? nowMs}
                        now={nowMs}
                        tile={{ icon: r.icon, tone: r.tone }}
                        cta={{ label: r.cta, hot: r.hot }}
                        onOpen={canOpen(r.page) ? () => onOpen(r.page, r.item) : undefined}
                        data-needs={r.key}
                    />
                ))}
            </div>
            {!complete && (
                <div className={rows.length > 0 ? 'px-[18px] border-t border-line-2' : 'px-[18px]'}>
                    <ConsoleUnavailable onRetry={onRetry} />
                </div>
            )}
        </Panel>
    );
}
