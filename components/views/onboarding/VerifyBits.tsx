import React, { ReactNode, useEffect, useState } from 'react';
import { ActionButton, MonoLabel, Panel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import type { RsiWatch } from '../../../hooks/useRsiWatch';
import {
    ABSENT_BODY, ABSENT_ROW_MISSING, ABSENT_TITLE, absentRowFound, agoWord, CHECK_NOW, COPIED, COPY,
    FOUND_META, FOUND_TITLE, NEW_TAB, NOT_FOUND_BODY, notFoundRow, notFoundTitle, OPEN_BIO,
    RSI_PROFILE_SETTINGS_URL, UNREACHABLE_BODY, UNREACHABLE_ROW_STATUS, UNREACHABLE_TITLE,
    unreachableRowRetry, WATCHING_TITLE, watchMeta,
} from './onboardingCopy';

// =============================================================================
// The pieces the VERIFY card and the handle-change card share. Composed from the kit; the
// only bespoke shapes are the numbered step tile and the status strip, both drawn on tokens.
// =============================================================================

/** The step card: a Panel with no body padding so the card can carry its own sections and strip. */
export function StepCard({ children, ...rest }: { children: ReactNode } & React.HTMLAttributes<HTMLElement>) {
    return (
        <Panel as="section" padding="none" {...rest}>
            {children}
        </Panel>
    );
}

export function CardTitle({ children }: { children: ReactNode }) {
    return <h1 className="mt-[13px] text-[23px] font-bold leading-[1.2] tracking-[-0.015em] text-ink text-pretty">{children}</h1>;
}

export function CardLede({ children }: { children: ReactNode }) {
    return <p className="mt-[10px] text-[14px] leading-[1.65] text-mute text-pretty">{children}</p>;
}

/** The card's foot strip. */
export function CardFoot({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <div className={cx('flex items-center gap-[13px] border-t border-line-2 bg-chrome px-[26px] py-4', className)}>{children}</div>;
}

/** `01` / `02` — the numbered instruction. */
export function NumberedStep({ n, title, children }: { n: string; title: string; children: ReactNode }) {
    return (
        <div className="flex items-start gap-[14px]">
            <span
                aria-hidden="true"
                className="inline-flex size-6 flex-none items-center justify-center rounded-[7px] border border-accent-line bg-accent-soft font-mono text-[9.5px] font-bold text-accent"
            >
                {n}
            </span>
            <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-semibold leading-[1.4] text-ink">{title}</div>
                {children}
            </div>
        </div>
    );
}

/** The verification code in mono, with COPY → COPIED (navigator.clipboard; the label reverts after 2 s). */
export function CodeBox({ code, className = '' }: { code: string; className?: string }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied) return;
        const id = setTimeout(() => setCopied(false), 2_000);
        return () => clearTimeout(id);
    }, [copied]);
    const copy = () => {
        const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
        if (clipboard?.writeText) {
            void clipboard.writeText(code).then(() => setCopied(true)).catch(() => setCopied(false));
        }
    };
    return (
        <div className={cx('flex items-stretch overflow-hidden rounded-[10px] border border-line-strong bg-well', className)} data-testid="verify-code-box">
            <code className="min-w-0 flex-1 select-all px-4 py-[14px] font-mono text-[15px] font-medium tracking-[0.14em] text-accent">{code}</code>
            <button
                type="button"
                onClick={copy}
                aria-live="polite"
                className={cx(
                    'flex-none px-[18px] font-mono text-[10px] font-bold uppercase tracking-[0.14em] transition-[color,background-color] duration-150',
                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line',
                    copied ? 'bg-ok text-ground-2' : 'text-accent hover:bg-ghost',
                )}
            >
                {copied ? COPIED : COPY}
            </button>
        </div>
    );
}

/** The deep link to Account ▸ Profile ▸ Bio — a NEW TAB, so this page keeps watching. */
export function BioLink({ className = '' }: { className?: string }) {
    return (
        <ActionButton
            variant="ghost"
            href={RSI_PROFILE_SETTINGS_URL}
            target="_blank"
            rel="noopener noreferrer"
            icon={<i className="fa-solid fa-arrow-up-right-from-square text-[11px] text-accent" />}
            trailing={<MonoLabel size="xs" tone="dim">{NEW_TAB}</MonoLabel>}
            className={cx('w-full', className)}
        >
            {OPEN_BIO}
        </ActionButton>
    );
}

// ---------------------------------------------------------------------------------------
// The status strip — FOUR honest states, from useRsiWatch.
// ---------------------------------------------------------------------------------------

type StripTone = 'info' | 'ok' | 'risk' | 'warn';

const STRIP: Record<StripTone, string> = {
    info: 'border-line-2 bg-linear-120 from-info/8 to-chrome to-60%',
    ok: 'border-ok/30 bg-linear-120 from-ok/14 to-chrome to-65%',
    risk: 'border-risk/30 bg-linear-120 from-risk/12 to-chrome to-65%',
    warn: 'border-warn/35 bg-linear-120 from-warn/13 to-chrome to-65%',
};

export interface WatchStripProps {
    watch: RsiWatch;
    /** The handle being watched, for the fact rows. */
    handle: string;
    /** The wall clock (useNow(1000) upstream) so LAST CHECKED / NEXT IN tick. */
    now: number;
    /** The handle change's compact watching line ("Watching @new" · NEXT CHECK IN 5S). */
    watchingTitle?: string;
    watchingMeta?: string;
    /** The handle change's found words. */
    foundTitle?: string;
    foundMeta?: string;
    /** What to do about a missing handle — the member EDITs above; the change cancels. */
    notFoundBody?: string;
    /**
     * What to do while RSI is unreachable. The default holds for the PRE-SESSION journeys (the
     * identity lives in this tab for an hour; keep the tab open).
     */
    unreachableBody?: string;
    className?: string;
}

type FactTone = 'ok' | 'risk' | 'warn' | 'dim';
const FACT_TONE: Record<FactTone, string> = { ok: 'text-ok', risk: 'text-risk', warn: 'text-warn', dim: 'text-dim' };
const STRIP_GLYPH: Record<StripTone, string> = { info: 'text-info', ok: 'text-ok', risk: 'text-risk', warn: 'text-warn' };

function FactRow({ glyph, tone, children }: { glyph: string; tone: FactTone; children: ReactNode }) {
    return (
        <div className="flex items-center gap-[9px] font-mono text-[11.5px] leading-none text-mute">
            <i className={cx('fa-solid w-[11px] text-center text-[9px]', glyph, FACT_TONE[tone])} aria-hidden="true" />
            <span>{children}</span>
        </div>
    );
}

/** The strip's sentence — the ONE live region (polite): it changes only when the state does, unlike the ticking meta line beneath it. */
function StripTitle({ children }: { children: ReactNode }) {
    return <div aria-live="polite" className="text-[13.5px] font-semibold leading-[1.35] text-ink">{children}</div>;
}

function CheckNow({ watch }: { watch: RsiWatch }) {
    return (
        <ActionButton variant="ghost" size="sm" onClick={watch.checkNow} loading={watch.checking} className="flex-none">
            <MonoLabel size="sm" tone="mute">{CHECK_NOW}</MonoLabel>
        </ActionButton>
    );
}

/** The strip's frame: a tone wash over the card's chrome, the glyph, the words, the action. */
function StripFrame({ tone, glyph, spin = false, action, children, state, className = '' }: {
    tone: StripTone; glyph: string; spin?: boolean; action?: ReactNode; children: ReactNode; state: string; className?: string;
}) {
    return (
        <div
            data-testid="watch-strip"
            data-strip-state={state}
            className={cx('flex flex-wrap items-start gap-[13px] border-t px-[26px] py-[18px]', STRIP[tone], className)}
        >
            <i className={cx('fa-solid mt-[2px] flex-none text-[15px]', glyph, STRIP_GLYPH[tone], spin && 'animate-spin')} aria-hidden="true" />
            <div className="min-w-[200px] flex-1">{children}</div>
            {action}
        </div>
    );
}

export function WatchStrip({
    watch,
    handle,
    now,
    watchingTitle = WATCHING_TITLE,
    watchingMeta,
    foundTitle = FOUND_TITLE,
    foundMeta = FOUND_META,
    notFoundBody = NOT_FOUND_BODY,
    unreachableBody = UNREACHABLE_BODY,
    className = '',
}: WatchStripProps) {
    const errorLine = watch.error && (
        <div className="mt-2 flex items-start gap-1.5 text-[12px] text-risk" role="alert">
            <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
            <span>{watch.error}</span>
        </div>
    );

    switch (watch.phase) {
        case 'found':
            return (
                <StripFrame tone="ok" glyph="fa-circle-check" state="found" className={className} action={watch.error ? <CheckNow watch={watch} /> : undefined}>
                    <StripTitle>{foundTitle}</StripTitle>
                    <MonoLabel as="div" size="sm" tone="ok" weight="normal" className="mt-2 tracking-[0.04em]">{foundMeta}</MonoLabel>
                    {errorLine}
                </StripFrame>
            );
        case 'code_absent':
            return (
                <StripFrame tone="risk" glyph="fa-triangle-exclamation" state="code_absent" className={className} action={<CheckNow watch={watch} />}>
                    <StripTitle>{ABSENT_TITLE}</StripTitle>
                    <div className="mt-[11px] flex flex-col gap-[7px]">
                        <FactRow glyph="fa-check" tone="ok">{absentRowFound(handle)}</FactRow>
                        <FactRow glyph="fa-xmark" tone="risk">{ABSENT_ROW_MISSING}</FactRow>
                    </div>
                    <p className="mt-3 text-[12.5px] leading-[1.6] text-mute text-pretty">{ABSENT_BODY}</p>
                    {errorLine}
                </StripFrame>
            );
        case 'handle_not_found':
            return (
                <StripFrame tone="warn" glyph="fa-user-slash" state="handle_not_found" className={className} action={<CheckNow watch={watch} />}>
                    <StripTitle>{notFoundTitle(handle)}</StripTitle>
                    <div className="mt-[11px] flex flex-col gap-[7px]">
                        <FactRow glyph="fa-xmark" tone="warn">{notFoundRow(handle)}</FactRow>
                    </div>
                    <p className="mt-3 text-[12.5px] leading-[1.6] text-mute text-pretty">{notFoundBody}</p>
                    {errorLine}
                </StripFrame>
            );
        case 'rsi_unreachable':
            return (
                <StripFrame tone="warn" glyph="fa-cloud" state="rsi_unreachable" className={className} action={<CheckNow watch={watch} />}>
                    <StripTitle>{UNREACHABLE_TITLE}</StripTitle>
                    <div className="mt-[11px] flex flex-col gap-[7px]">
                        <FactRow glyph="fa-question" tone="warn">{UNREACHABLE_ROW_STATUS}</FactRow>
                        <FactRow glyph="fa-clock-rotate-left" tone="dim">
                            {unreachableRowRetry(agoWord(watch.lastReachedAt === null ? null : now - watch.lastReachedAt))}
                        </FactRow>
                    </div>
                    <p className="mt-3 text-[12.5px] leading-[1.6] text-mute text-pretty">{unreachableBody}</p>
                    {errorLine}
                </StripFrame>
            );
        case 'idle':
        case 'watching':
        default:
            return (
                <StripFrame tone="info" glyph="fa-circle-notch" spin state="watching" className={className} action={<CheckNow watch={watch} />}>
                    <StripTitle>{watchingTitle}</StripTitle>
                    <MonoLabel as="div" size="sm" tone="dim" weight="normal" className="mt-2 tracking-[0.04em]">
                        {watchingMeta ?? watchMeta({ now, lastCheckedAt: watch.lastCheckedAt, nextAt: watch.nextAt, attempt: watch.attempt, checking: watch.checking })}
                    </MonoLabel>
                    {errorLine}
                </StripFrame>
            );
    }
}
