import React from 'react';
import { useNavActions } from '../../../../contexts/useNavActions';
import { BULLETIN_UPDATE_EVENT, INTEL_UPDATE_EVENT } from '../../../../lib/intelRealtime';
import type { IntelAdvisoryRow, IntelBulletinRow, IntelBulletinSeverity } from '../../../../lib/intelReads';
import { SkeletonRows, SubjectChip } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { landBulletins, SEVERITY_TONE, SEVERITY_WORD } from '../../intel/intelScreensModel';
import { useIntelRead } from '../../intel/useIntelRead';
import { WidgetEmpty, type WidgetTone } from '../widgetKit';
import { WIDGET_RAIL, WIDGET_TEXT } from '../widgetTones';
import type { HomeWidgetBodyProps } from '../widgetRegistry';
import { HOME_ROW_CAP, excerptOf } from './rowHelpers';

/**
 * INTEL & CAUTIONS. Two reads of Intelligence's own, each the server's gate (clearance and caveats in SQL, Client-denied,
 * behind the switch, on intel:view): `intel_bulletins` live and `intel_advisories` open. Bulletins first, then
 * advisories, five rows at most.
 *
 * A row is 1a's: a 3px rail in the severity's tone, the target (a bulletin's title; an advisory's subject, through the
 * SubjectChip, never a hand-drawn handle) with its severity word beside it, and one summary line: a bulletin's body as
 * plain text, an advisory's instruction (what members are meant to do). An advisory's reason and notes are never on it.
 * A read that failed says so in its own line; the net is "quiet" only when both answered with nothing.
 */
const BULLETIN_WORD: Readonly<Record<IntelBulletinSeverity, { word: string; tone: WidgetTone }>> = {
    hostile: { word: 'Hostile', tone: 'risk' },
    caution: { word: 'Caution', tone: 'alert' },
    watch: { word: 'Watch', tone: 'warn' },
};

const landAdvisories = (data: unknown): IntelAdvisoryRow[] | null => {
    const rows = (data as { intelAdvisories?: unknown } | null)?.intelAdvisories;
    return Array.isArray(rows) ? rows as IntelAdvisoryRow[] : null;
};
const BULLETIN_EVENTS = { events: [BULLETIN_UPDATE_EVENT] } as const;
const ADVISORY_EVENTS = { events: [INTEL_UPDATE_EVENT] } as const;

function IntelRow({ tone, target, word, wordTone, summary, onOpen, kind }: {
    tone: WidgetTone; target: React.ReactNode; word: string; wordTone: WidgetTone; summary: string; onOpen: () => void; kind: 'bulletin' | 'advisory';
}) {
    return (
        <button
            type="button"
            onClick={onOpen}
            data-testid="widget-row"
            data-kind={kind}
            className="flex items-start gap-[11px] px-[17px] py-[11px] w-full text-left hover:bg-panel-2 transition-colors motion-reduce:transition-none"
        >
            <span aria-hidden className={`w-[3px] self-stretch rounded-full shrink-0 ${WIDGET_RAIL[tone]}`} />
            <span className="flex-1 min-w-0">
                <span className="flex items-center gap-[9px] min-w-0">
                    <span className="font-mono text-[12px] leading-none text-ink truncate min-w-0" data-testid="intel-target">{target}</span>
                    <span className={`font-mono font-bold text-[8.5px] leading-none tracking-[0.1em] uppercase shrink-0 ${WIDGET_TEXT[wordTone]}`} data-testid="intel-word">{word}</span>
                </span>
                {summary && <span className="block mt-2 text-[11.5px] leading-[1.5] text-ink-2 text-pretty" data-testid="intel-summary">{summary}</span>}
            </span>
        </button>
    );
}

export default function IntelWidget(_props: HomeWidgetBodyProps) {
    const { openIntel } = useNavActions();
    // No limit: the server pages at 25, 50 or 100 and refuses any other size; the widget draws its first HOME_ROW_CAP below.
    const bulletins = useIntelRead<IntelBulletinRow[]>(`intel_bulletins&state=live`, landBulletins, BULLETIN_EVENTS);
    const advisories = useIntelRead<IntelAdvisoryRow[]>(`intel_advisories&state=open`, landAdvisories, ADVISORY_EVENTS);

    const rows: React.ReactNode[] = [];
    for (const b of bulletins.data ?? []) {
        const sev = BULLETIN_WORD[b.severity] ?? BULLETIN_WORD.watch;
        rows.push(
            <IntelRow key={`b-${b.id}`} kind="bulletin" tone={sev.tone} target={b.title} word={sev.word} wordTone={sev.tone}
                summary={excerptOf(b.body)} onOpen={() => openIntel('bulletins')} />,
        );
    }
    for (const a of advisories.data ?? []) {
        const tone = SEVERITY_TONE[a.severity] ?? 'info';
        const subject = a.subject ?? { id: null, kind: 'person' as const, handle: a.handle };
        rows.push(
            <IntelRow key={`a-${a.id}`} kind="advisory" tone={tone} word={SEVERITY_WORD[a.severity] ?? 'Notice'} wordTone={tone}
                // The row is the control; the chip inside it is drawn, never a second link.
                target={<SubjectChip subject={subject} density="inline" link="none" peek={false} />}
                summary={a.instruction ? excerptOf(a.instruction) : 'ADVISORY'}
                onOpen={() => (a.subject ? openIntel('index', { subject: a.subject.id }) : openIntel('index', { has: 'advisory' }))} />,
        );
    }
    const shown = rows.slice(0, HOME_ROW_CAP);
    const failed = [bulletins.status === 'error' ? 'the live bulletins' : null, advisories.status === 'error' ? 'the open advisories' : null].filter((w): w is string => w !== null);
    const loading = bulletins.status === 'loading' || advisories.status === 'loading';

    if (shown.length === 0 && failed.length === 0) {
        if (loading) return <SkeletonRows rows={3} bar="h-9" label="Reading Intelligence" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
        return <WidgetEmpty>The intel net is quiet.</WidgetEmpty>;
    }
    const retry = () => { if (bulletins.status === 'error') bulletins.retry(); if (advisories.status === 'error') advisories.retry(); };
    return (
        <div className="flex flex-col py-1" data-capture="classified">
            {shown}
            {failed.length > 0 && (
                <p className="flex flex-wrap items-center gap-x-2 px-[17px] py-3 text-[12px] text-warn" data-testid="intel-unread">
                    <span>{`Couldn’t read ${failed.join(' or ')}.`}</span>
                    <button type="button" onClick={retry} className="font-semibold text-accent hover:underline">Try again</button>
                </p>
            )}
        </div>
    );
}
