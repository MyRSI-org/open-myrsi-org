import React, { useMemo } from 'react';
import { TabStrip, type TabItem } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { OpTab } from '../../../../lib/addressable';
import { OP_TAB_PREFIX, type OpTabItem } from './shellModel';

/**
 * The operation's tabs: S · M · E · A · C, then Live and Debrief, each its letter (or glyph) and its word, on the kit
 * TabStrip: sentence-case page tabs that wrap and never scroll, so every tab is in sight on a phone; roving tabindex,
 * the arrows, Home and End move focus and selection. Present only when it applies (the shell passes the status's
 * list). A blocking checklist line marks its tab for those who move the status (a dot, with its words for a screen
 * reader); Live while the operation runs says Now. A choice goes to `onChange`, which writes the address.
 */
export default function OpTabs({ items, value, onChange }: { items: OpTabItem[]; value: OpTab; onChange: (tab: OpTab) => void }) {
    const tabs: TabItem[] = useMemo(() => items.map((item) => {
        const active = item.key === value;
        return {
            key: item.key,
            testId: `op-tab-${item.key}`,
            label: (
                <span className="inline-flex items-center gap-2">
                    <span
                        aria-hidden="true"
                        className={cx(
                            'relative grid size-5 shrink-0 place-items-center rounded-[5px] border font-mono text-[10.5px] font-bold leading-none',
                            'motion-safe:transition-[background-color,border-color,color] duration-200',
                            active ? 'border-accent bg-accent text-on-accent' : 'border-line-strong bg-panel text-dim',
                        )}
                    >
                        {'letter' in item.glyph ? item.glyph.letter : <i className={cx('fa-solid text-[9px]', item.glyph.icon)} />}
                        {item.gap && <span data-gap="" className="absolute -right-1 -top-1 size-2 rounded-full bg-risk ring-2 ring-chrome" />}
                    </span>
                    <span>{item.word}</span>
                    {item.live && (
                        <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-ok">
                            <span className="size-1.5 rounded-full bg-ok motion-safe:animate-pulse-live" aria-hidden="true" />
                            Now
                        </span>
                    )}
                    {item.gap && <span className="sr-only">: needs work</span>}
                </span>
            ),
        };
    }), [items, value]);
    return (
        <TabStrip
            items={tabs}
            value={value}
            onChange={(k) => onChange(k as OpTab)}
            idPrefix={OP_TAB_PREFIX}
            ruled={false}
            aria-label="Operation"
            data-testid="op-tabs"
        />
    );
}
