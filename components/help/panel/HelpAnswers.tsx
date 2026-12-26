import React, { useEffect, useId, useMemo, useState } from 'react';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { cx } from '../../shared/ui/surface/cx';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useOpenNotificationLink } from '../../../hooks/useOpenNotificationLink';
import { canOpenConsolePage, consoleModuleOn, marketplaceOnForViewer } from '../../../lib/navManifest';
import { HELP_BAND_LABELS, type HelpAnswer } from '../../../lib/help/answers';
import { stampWords, type HubViewer } from '../../../lib/help/hubModel';
import { panelAnswers, type PanelLocked } from '../../../lib/help/panelModel';
import { placeHouseRules, type HouseRule } from '../../../lib/help/houseRules';
import { noteForView, noteOn } from '../../../lib/help/howItWorksNotes';
import { holdersOf, type HoldersRead } from '../../views/home/heldRowModel';
import { HeldHoldersLine } from '../../views/home/HeldAsk';
import { readHolders } from '../../views/home/accessAskClient';
import { useHouseRules } from './houseRulesClient';
import { useHelpLinks } from '../useHelpLinks';
import HowItWorks from '../HowItWorks';

/**
 * What Help here says of one screen: the panel's content, its code on its own (components/help/HelpPanel.tsx holds the frame, the
 * report door and the way to every answer). The screen's answers the viewer can start, the org's house rules, the jobs behind a
 * permission they lack, and the module's How it works.
 */

const HEAD = 'm-0 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-accent';

/** One `permission_holders` read for every name the panel shows, never for a Client (the model asks none). */
function useHolders(names: readonly string[]): HoldersRead {
    const key = names.join(',');
    // The answer is kept with the names it answered, so a new set of names reads as loading until its own answer lands.
    const [landed, setLanded] = useState<{ key: string; read: HoldersRead } | null>(null);
    useEffect(() => {
        if (key === '') return undefined;
        let gone = false;
        readHolders(key.split(',')).then(
            (answer) => { if (!gone) setLanded({ key, read: { status: 'ok', answer } }); },
            () => { if (!gone) setLanded({ key, read: { status: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [key]);
    return landed !== null && landed.key === key ? landed.read : { status: 'loading' };
}

/** Keyed by the view (HelpPanel), so a new screen starts with every answer closed. */
export default function HelpAnswers({ view }: { view: string }) {
    const gate = useViewGateContext();
    const openNotice = useOpenNotificationLink();
    const { linkFor, openLink } = useHelpLinks();
    const viewer = useMemo<HubViewer>(() => ({ isClient: gate.isClient, hasPermission: gate.hasPermission, moduleOn: consoleModuleOn(gate) }), [gate]);
    const model = useMemo(() => panelAnswers(view, viewer), [view, viewer]);
    const holders = useHolders(model.holderNames);
    const rulesOn = !gate.isClient && viewer.moduleOn('wiki') && gate.hasPermission('wiki:view');
    const { read: rules, retry } = useHouseRules(view, rulesOn);
    const placed = useMemo(
        () => placeHouseRules(rules.status === 'ok' ? rules.rules : [], model.mine.map((a) => a.id)),
        [rules, model.mine],
    );
    const forView = noteForView(view, gate.isClient);
    const note = forView !== null && noteOn(forView, {
        isClient: gate.isClient, moduleOn: viewer.moduleOn, governmentsEnabled: gate.governmentsEnabled, canOpenConsole: canOpenConsolePage('home', gate),
        marketplaceOpen: marketplaceOnForViewer(gate),
    }) ? forView : null;
    const [openAnswer, setOpenAnswer] = useState<string | null>(null);
    const openPage = (id: string) => openNotice(`?view=wiki&page=${encodeURIComponent(id)}`);
    const nothing = model.mine.length === 0 && model.locked.length === 0 && placed.after.length === 0 && note === null;

    return (
        <>
            {model.mine.length > 0 && (
                <section aria-label="Answers for this screen" className="flex flex-col gap-1.5">
                    {model.mine.map((a) => (
                        <PanelAnswer
                            key={a.id}
                            answer={a}
                            open={openAnswer === a.id}
                            onToggle={() => setOpenAnswer((was) => (was === a.id ? null : a.id))}
                            link={linkFor(a)}
                            onOpen={openLink}
                            rules={placed.under.get(a.id) ?? []}
                            onOpenPage={openPage}
                        />
                    ))}
                </section>
            )}

            {rulesOn && <HouseRules read={rules} after={placed.after} onRetry={retry} onOpenPage={openPage} />}

            {model.locked.length > 0 && (
                <section aria-label="Other roles here" className="flex flex-col gap-2" data-help-locked-list="">
                    <h3 className={HEAD}>Other roles here</h3>
                    {model.locked.map((l) => <LockedLine key={l.answer.id} line={l} holders={holders} />)}
                </section>
            )}

            {note !== null && <HowItWorksFold note={note} />}

            {nothing && <p className="m-0 text-[13.5px] text-mute" data-help-panel-empty="">Nothing written for this screen yet.</p>}
        </>
    );
}

function PanelAnswer({ answer, open, onToggle, link, onOpen, rules, onOpenPage }: {
    answer: HelpAnswer;
    open: boolean;
    onToggle: () => void;
    link: { to: string; label: string } | null;
    onOpen: (to: string) => void;
    rules: readonly HouseRule[];
    onOpenPage: (id: string) => void;
}) {
    const bodyId = useId();
    const numbered = useMemo(() => answer.steps.map((text, i) => ({ text, num: i + 1 })), [answer.steps]);
    return (
        <div className={cx('rounded-lg border', open ? 'border-accent-line bg-panel' : 'border-line-2 bg-panel')} data-help-panel-answer={answer.id}>
            <button
                type="button"
                aria-expanded={open}
                aria-controls={bodyId}
                onClick={onToggle}
                className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left text-[13.5px] font-medium text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
                <i aria-hidden="true" className={cx('fa-solid fa-play text-[9px] text-accent transition-transform duration-150', open && 'rotate-90')} />
                <span className="min-w-0 flex-1">{answer.title}</span>
            </button>
            {open && (
                <div id={bodyId} className="flex flex-col gap-3 px-3 pb-3">
                    <p className="m-0 text-[13px] leading-relaxed text-ink-2">{answer.body}</p>
                    {numbered.length > 0 && (
                        <ol className="m-0 list-none space-y-1.5 p-0" aria-label="Steps">
                            {numbered.map(({ text, num }) => (
                                <li key={num} className="flex gap-2.5 text-[13px] leading-relaxed text-ink-2">
                                    <span aria-hidden="true" className="inline-flex size-5 flex-none items-center justify-center rounded-full border border-accent-line bg-accent-soft font-mono text-[10px] text-accent tabular-nums">{num}</span>
                                    <span className="min-w-0">{text}</span>
                                </li>
                            ))}
                        </ol>
                    )}
                    {link !== null && (
                        <div>
                            <ActionButton variant="primary" size="sm" className="min-h-11" onClick={() => onOpen(link.to)} icon={<i aria-hidden="true" className="fa-solid fa-arrow-right" />} data-help-link="">
                                {link.label}
                            </ActionButton>
                        </div>
                    )}
                    <p className="m-0 font-mono text-[10px] uppercase tracking-[0.12em] text-faint">{HELP_BAND_LABELS[answer.band]} · {stampWords(answer.checked)}</p>
                </div>
            )}
            {rules.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-line-2 px-3 py-2.5">
                    {rules.map((r) => <RuleRow key={r.id} rule={r} onOpenPage={onOpenPage} />)}
                </div>
            )}
        </div>
    );
}

function RuleRow({ rule, onOpenPage }: { rule: HouseRule; onOpenPage: (id: string) => void }) {
    return (
        <div className="flex gap-2.5" data-help-house-rule={rule.id} {...(rule.classified ? { 'data-capture': 'classified' } : {})}>
            <i aria-hidden="true" className="fa-solid fa-shield-halved mt-1 flex-none text-[11px] text-accent" />
            <div className="min-w-0 flex-1">
                <button type="button" onClick={() => onOpenPage(rule.id)} className="m-0 min-h-11 p-0 text-left text-[13px] font-semibold text-ink underline-offset-2 hover:underline">
                    {rule.title}
                </button>
                {rule.blurb !== '' && <p className="m-0 text-[12.5px] leading-relaxed text-mute">{rule.blurb}</p>}
            </div>
        </div>
    );
}

function HouseRules({ read, after, onRetry, onOpenPage }: {
    read: ReturnType<typeof useHouseRules>['read'];
    after: readonly HouseRule[];
    onRetry: () => void;
    onOpenPage: (id: string) => void;
}) {
    if (read.status === 'off' || read.status === 'loading') return null;
    if (read.status === 'failed') {
        return (
            <section aria-label="House rules" className="flex flex-wrap items-center gap-2" data-help-house-rules="failed">
                <p className="m-0 text-[13px] text-mute">Couldn&apos;t load the house rules.</p>
                <ActionButton size="sm" variant="ghost" className="min-h-11" onClick={onRetry}>Try again</ActionButton>
            </section>
        );
    }
    if (after.length === 0) return null;
    return (
        <section aria-label="House rules" className="flex flex-col gap-2" data-help-house-rules="">
            <h3 className={HEAD}>House rules</h3>
            {after.map((r) => <RuleRow key={r.id} rule={r} onOpenPage={onOpenPage} />)}
        </section>
    );
}

function LockedLine({ line, holders }: { line: PanelLocked; holders: HoldersRead }) {
    return (
        <div className="flex gap-2.5 rounded-lg border border-line-2 bg-panel px-3 py-2.5" data-help-locked={line.answer.id}>
            <i aria-hidden="true" className="fa-solid fa-lock mt-1 flex-none text-[11px] text-faint" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="m-0 text-[13px] font-medium text-ink">{line.answer.title}</p>
                <p className="m-0 text-[12.5px] leading-relaxed text-mute">{line.words}</p>
                {line.named && <HeldHoldersLine holders={holdersOf({ key: 'help', word: line.answer.title, names: [line.permission] }, holders)} />}
            </div>
        </div>
    );
}

function HowItWorksFold({ note }: { note: Parameters<typeof HowItWorks>[0]['note'] }) {
    const [open, setOpen] = useState(false);
    const id = useId();
    return (
        <section aria-label="How it works" className="flex flex-col gap-2">
            <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className={cx(HEAD, 'flex min-h-11 items-center gap-2 text-left')}>
                <i aria-hidden="true" className={cx('fa-solid fa-chevron-right text-[9px] transition-transform duration-150', open && 'rotate-90')} />
                How it works
            </button>
            {open && <div id={id}><HowItWorks note={note} /></div>}
        </section>
    );
}
