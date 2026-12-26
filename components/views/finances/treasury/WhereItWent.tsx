import React from 'react';
import { CategoryBar, Money } from '../../../shared/ui';
import type { FinancePosition } from '../../../../types';
import type { FinanceReadState } from '../useFinanceRead';
import { LEDGER_CATEGORY_WORDS, LEDGER_UNSORTED_WORD } from '../../../../lib/ledger';
import { compactAuec, formatAuec } from '../../../../lib/money';
import { SkeletonBar, Unavailable } from '../shell/states';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * The last thirty days of money out, by category. Unsorted is hatched; a correction is its own part. With nothing out,
 * the band says what came in instead of drawing an empty bar.
 */
const titleCase = (w: string) => w.charAt(0) + w.slice(1).toLowerCase();

export default function WhereItWent({ read, onRetry, onOpenCategory }: {
    read: FinanceReadState<Pick<FinancePosition, 'whereItWent'>>;
    onRetry: () => Promise<void>;
    onOpenCategory?: (category: string) => void;
}) {
    const head = <SectionHead title="Where it went · last 30 days" />;
    if (read.status === 'loading') {
        return <div>{head}<SkeletonBar className="mt-4 h-[30px] w-full" /></div>;
    }
    const block = read.status === 'ok' ? read.data.whereItWent : null;
    if (!block || block.state !== 'ok') {
        return <div>{head}<Unavailable what="where the money went" onRetry={onRetry} className="mt-3" /></div>;
    }
    const out = block.data.lines.filter((l) => l.moneyOut > 0);
    const moneyIn = block.data.lines.reduce((t, l) => t + Math.max(0, l.moneyIn), 0);
    const total = out.reduce((t, l) => t + l.moneyOut, 0);
    return (
        <div data-where-it-went="">
            <SectionHead
                title="Where it went · last 30 days"
                right={total > 0 ? <span className="font-mono text-[11px] text-mute">Out <Money amount={total} size="inline" tone="ink" /></span> : undefined}
            />
            {out.length === 0 ? (
                <p className="mt-3 text-[13px] text-ink-2">
                    Nothing went out in the last 30 days.
                    {moneyIn > 0 && <> <Money amount={moneyIn} size="inline" tone="ok" unit /> came in.</>}
                </p>
            ) : (
                <CategoryBar
                    className="mt-4"
                    caption="Money out by category, last 30 days"
                    format={(v) => compactAuec(v) ?? ''}
                    exact={(v) => `${formatAuec(v) ?? ''} aUEC`}
                    segments={out.map((l) => ({
                        key: l.category,
                        label: titleCase(l.category === 'unsorted' ? LEDGER_UNSORTED_WORD : LEDGER_CATEGORY_WORDS[l.category]),
                        value: l.moneyOut,
                        hatched: l.category === 'unsorted',
                    }))}
                    onSegment={onOpenCategory}
                    segmentAction={onOpenCategory ? 'open in the ledger' : undefined}
                />
            )}
        </div>
    );
}
