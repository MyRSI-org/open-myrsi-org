import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useOpenNotificationLink } from '../../../hooks/useOpenNotificationLink';
import { governmentTemplateOf, type GovernmentTemplateId } from '../../../lib/governmentTemplates';
import { ActionButton, Banner, Modal, MonoLabel, Switch, TypedPhraseField, useTypedPhrase, type PageCrumb } from '../../shared/ui';
import GovFormPage from './shell/GovFormPage';
import { useLeaveForm } from './shell/useLeaveForm';
import ChoiceCard from '../../shared/ui/surface/ChoiceCard';
import { cx } from '../../shared/ui/surface/cx';
import { BlockSkeleton, Unavailable } from './shell/states';
import { fetchGovRead } from './shell/useGovRead';
import {
    FOUNDING_TEMPLATES, NO_PERMISSIONS_LINE, SECTION_WORDS, abolishSentence, foundingSentence, glyphOf, landPreview, replacesOffices, restructureBlocker,
    restructureCount, restructureLead, sameSectionSets, sectionsSentence, templateFacts, type PreviewItem, type RestructurePreview,
} from './founding/foundingModel';

/**
 * The ONE founding flow, for both of its doors: "No government yet" (the Government view and the console's Government page,
 * gov:admin) and Restructure (the Government view's header and the console page).
 *
 *   1. the cards: the founding list (lib/governmentTemplates.ts) as kit ChoiceCards, each with its glyph, name, one
 *      sentence and its consequence line; the choice in the accent;
 *   2. the server's preview (`gov_restructure_preview`): founding says in plain words what it creates and that an office
 *      carries no permission until one is attached; a restructure leads, in the one risk-washed block, with who loses a
 *      seat and that the new offices start empty, then names each current holder's fate, the votes that refuse it (said
 *      before the click, with no confirm), the contests it cancels, the bills and orders from abolished offices that carry
 *      on (each linked by its address), offers the template's sections only when they differ (off by default), and asks
 *      for a TYPED COUNT taken from the preview's own number (the offices it abolishes). A founding over offices that
 *      already stand (an org whose v15 offices were built without ever saving a government) ends them just the same
 *      (`gov_restructure` has no founding case), so it leads with the same block, names each holder and asks for the same
 *      count; a vote under way refuses a founding too.
 *   3. `gov:apply_template { templateId, baseVersion, adoptTabs }`: the server builds the plan; a government that moved
 *      since the preview (409 STALE_PREVIEW) is read again and said so; every other refusal is shown in its words.
 *
 * Its commit band (Cancel or Back, the typed count, the one act) never leaves the screen: stuck to the foot of the page in
 * the page frame, the kit Modal's footer in the dialog frame (the console's Restructure, page-sized, so the preview has
 * room), the page's foot in the standalone frame.
 */
export interface GovernmentSetupWizardProps {
    onComplete: () => void;
    /** Founding (no government yet) or a restructure. The preview's own answer wins when it differs. */
    founding?: boolean;
    /** Leave the flow (a Restructure dialog's close); also called before a link in the preview is followed. */
    onCancel?: () => void;
    /** Off inside a frame that already names it. */
    titled?: boolean;
    /**
     * `page`: in the page, its band stuck to the foot; `dialog`: the Restructure dialog (the kit Modal, its band the footer);
     * `standalone`: a page of its own (shell/GovFormPage.tsx) under `crumbs`.
     */
    frame?: 'page' | 'dialog' | 'standalone';
    /** The standalone frame's crumbs before its own (Government). */
    crumbs?: readonly PageCrumb[];
    icon?: string;
    bodyClassName?: string;
}

type Step = 'pick' | 'review';
type PreviewState = { status: 'loading' } | { status: 'error' } | { status: 'ok'; data: RestructurePreview };

const codeOf = (err: unknown): string | undefined => {
    const c = (err as { code?: unknown } | null)?.code;
    return typeof c === 'string' ? c : undefined;
};
const wordsOf = (err: unknown, fallback: string): string => {
    const m = err instanceof Error ? err.message.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() : '';
    return m || fallback;
};

export const FOUNDING_STALE_WORDS = 'The government changed since you looked. It was read again: check what it would do now.';
export const RESTRUCTURE_TITLE = 'Restructure the government';

const sectionList = (tabs: readonly string[] | null): string => (tabs ? tabs.map((k) => SECTION_WORDS[k] ?? k).join(', ') : 'every section');

export default function GovernmentSetupWizard({ onComplete, founding = true, onCancel, titled = true, frame = 'page', crumbs = [], icon = 'fa-landmark', bodyClassName }: GovernmentSetupWizardProps) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const openLink = useOpenNotificationLink();
    const [step, setStep] = useState<Step>('pick');
    const [picked, setPicked] = useState<GovernmentTemplateId | null>(null);
    const [preview, setPreview] = useState<PreviewState>({ status: 'loading' });
    const [adoptTabs, setAdoptTabs] = useState(false);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const discardQuestion = useDiscardQuestion();
    const readSeqRef = useRef(0);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const dialog = frame === 'dialog';
    const standalone = frame === 'standalone';

    const template = picked ? governmentTemplateOf(picked) : null;
    const read = async (id: GovernmentTemplateId) => {
        const seq = ++readSeqRef.current;
        setPreview({ status: 'loading' });
        const landed = await fetchGovRead(`gov_restructure_preview&template=${id}`, landPreview);
        if (seq !== readSeqRef.current) return;
        setPreview(landed.status === 'ok' ? { status: 'ok', data: landed.data } : { status: 'error' });
    };

    useEffect(() => { if (step === 'review') headingRef.current?.focus(); }, [step]);

    const goReview = () => {
        if (!picked) return;
        phrase.reset();
        setAdoptTabs(false);
        setNotice(null);
        setRefusal(null);
        setStep('review');
        void read(picked);
    };

    // The standalone page's way out: Cancel and its crumbs ask while a template is picked (the dialog's question, kept).
    const holds = (picked !== null || adoptTabs) && !busy;
    const leave = useLeaveForm(standalone && holds, discardQuestion, onCancel ?? onComplete);

    const follow = (link: string) => {
        // A page of its own needs no close first: the link opens in its place (as the dialog did, nothing is asked).
        if (!standalone) onCancel?.();
        openLink(link);
    };

    const p = preview.status === 'ok' ? preview.data : null;
    const isFounding = p ? p.founding : founding;
    // A founding over offices that already stand (no government ever saved) ends their seats like a restructure: said, named
    // and confirmed by the typed count the same way. The server refuses a vote under way for a founding too.
    const replaces = !!p && replacesOffices(p);
    const count = p ? restructureCount(p) : 0;
    const blocker = p ? restructureBlocker(p) : null;
    // The kit's typed-phrase part: the count, as digits, the space around it ignored; no phrase when nothing ends.
    const phrase = useTypedPhrase(count > 0 ? String(count) : '', { match: 'trim' });
    const armed = !!p && !blocker && (count === 0 || phrase.armed) && !busy;
    // The template's sections are offered only when they would change what members see (never a switch that does nothing).
    const tabsDiffer = !!p && !p.founding && !sameSectionSets(p.tabs.current, p.tabs.template);

    const apply = async () => {
        if (!p || !picked || !armed) return;
        setBusy(true);
        setRefusal(null);
        setNotice(null);
        try {
            await rpcAction('gov:apply_template', { templateId: picked, baseVersion: p.baseVersion, adoptTabs: p.founding || !tabsDiffer ? false : adoptTabs });
            addToast(p.founding ? 'Government founded' : 'Government restructured', <i className="fa-solid fa-check" />, '', {
                variant: 'success',
                description: p.founding ? `${template?.name ?? 'The government'} is set up.` : `It now runs as ${template?.label ?? 'the new shape'}.`,
            });
            onComplete();
        } catch (err) {
            if (codeOf(err) === 'STALE_PREVIEW') {
                setNotice(FOUNDING_STALE_WORDS);
                phrase.reset();
                await read(picked);
            } else {
                setRefusal(wordsOf(err, 'That did not go through. Try again.'));
                if (codeOf(err) === 'RESTRUCTURE_BUSY' || codeOf(err) === 'RESTRUCTURE_CANDIDATE') await read(picked);
            }
        } finally {
            setBusy(false);
        }
    };

    const options = useMemo(() => FOUNDING_TEMPLATES.map((t) => ({
        value: t.id,
        title: t.label,
        icon: glyphOf(t.icon),
        sentence: t.decides,
        consequence: <span data-template-facts="">{templateFacts(t).line}</span>,
    })), []);

    // ── The pick step ────────────────────────────────────────────────────────────────────────────────────────────
    const pickBody = (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div className="min-w-0">
                    {titled && <h2 className="text-[17px] font-semibold leading-tight text-ink">{founding ? 'Found a government' : RESTRUCTURE_TITLE}</h2>}
                    <p className={cx('max-w-[620px] text-[13.5px] leading-[1.55] text-ink-2', titled && 'mt-1')}>
                        {founding
                            ? 'Choose the shape it starts from. Every office can be changed afterwards.'
                            : 'Choose the shape it becomes. You see what it would end before anything changes.'}
                    </p>
                </div>
                <MonoLabel size="xs" tone="faint">{`${FOUNDING_TEMPLATES.length} shapes`}</MonoLabel>
            </div>
            <ChoiceCard name="government-template" legend="Choose a shape" hideLegend options={options} value={picked} onChange={setPicked} columns={2} />
        </div>
    );
    const pickBand = (
        <div className="flex w-full flex-wrap items-center justify-end gap-2" data-testid="founding-commit">
            {template && <span className="mr-auto min-w-0 truncate text-[12.5px] font-medium text-ink-2" data-testid="founding-picked">{template.label}</span>}
            {onCancel && <ActionButton variant="ghost" onClick={standalone ? () => { void leave(); } : onCancel} className="max-md:min-h-11">Cancel</ActionButton>}
            <ActionButton onClick={goReview} disabled={!picked} className="max-md:min-h-11" trailing={<i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />} data-testid="founding-continue">
                {founding ? 'Continue' : 'See what it would change'}
            </ActionButton>
        </div>
    );

    // ── The review step ──────────────────────────────────────────────────────────────────────────────────────────
    const builds = p?.template.branches
        ?? template?.branches.map((b) => ({ name: b.name, branchType: b.branchType, offices: b.offices.map((o) => ({ name: o.name, fillMethod: o.fillMethod, maxHolders: o.maxHolders })) }))
        ?? [];
    const lead = p && replaces ? restructureLead(p) : null;

    const reviewBody = (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-start gap-3">
                <span className="flex size-9 flex-none items-center justify-center rounded-[9px] border border-accent-line bg-accent-soft text-accent">
                    <i className={cx('fa-solid text-[14px]', template ? glyphOf(template.icon) : 'fa-landmark')} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                    <MonoLabel as="p" size="xs" tone="accent" weight="semibold">{isFounding ? 'Found the government' : 'Restructure to'}</MonoLabel>
                    <h2 ref={headingRef} tabIndex={-1} className="mt-0.5 text-[17px] font-semibold leading-tight text-ink outline-hidden">
                        {template?.label ?? 'This shape'}
                    </h2>
                    {template && <p className="mt-1 max-w-[640px] text-[13.5px] leading-[1.55] text-ink-2">{template.decides}</p>}
                </div>
            </div>

            {notice && <Banner tone="warn" variant="boxed" title={notice} data-testid="founding-notice" />}

            {preview.status === 'loading' && <BlockSkeleton rows={4} label="Reading what it would change" />}
            {preview.status === 'error' && (
                <Unavailable words="What it would change couldn't be read. Nothing has changed." onRetry={() => { if (picked) void read(picked); }} data-testid="founding-unavailable" />
            )}

            {p && blocker && (
                <Banner tone="risk" variant="boxed" title={blocker} data-testid="restructure-blocked">
                    {p.busy.length > 0 && <ItemLinks items={p.busy} onFollow={follow} />}
                </Banner>
            )}

            {p && replaces && lead && (
                <>
                    {/* The one risk-washed block: who loses a seat, that the new offices start empty, then each office. A
                        founding over offices that already stand leads with it too: it ends them just the same. */}
                    <section aria-label={p.founding ? 'What it replaces' : 'Before you restructure'} className="sf-enter rounded-xl border border-risk/40 bg-risk/6 p-4 md:p-5" data-testid="restructure-offices">
                        <MonoLabel as="h3" size="xs" tone="risk" weight="semibold">{p.founding ? 'What it replaces' : 'Before you restructure'}</MonoLabel>
                        <p className="mt-2.5 text-[14px] font-medium leading-[1.6] text-ink" data-testid="restructure-lead">
                            {lead.ends ?? (p.offices.length === 0 ? 'No office is live now, so nobody loses a seat.' : 'Nobody holds a seat in the offices it abolishes.')}
                        </p>
                        <p className="mt-1.5 text-[13.5px] leading-[1.6] text-ink-2" data-testid="restructure-starts">
                            {[abolishSentence(p), p.founding ? null : lead.starts].filter(Boolean).join(' ')}
                        </p>
                        {p.offices.length > 0 && (
                            <ul className="mt-3 divide-y divide-line-2 overflow-hidden rounded-lg border border-line bg-panel">
                                {p.offices.map((o) => (
                                    <li key={o.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3.5 py-2.5" data-preview-office={o.id}>
                                        <button type="button" onClick={() => follow(o.link)} className="min-w-0 text-left text-[13.5px] font-semibold text-ink underline-offset-2 hover:underline focus-visible:underline outline-hidden">
                                            {o.name}
                                        </button>
                                        {o.branchName && <span className="text-[12px] text-faint">{o.branchName}</span>}
                                        <span className="ml-auto text-[13px]">
                                            {o.holders.length === 0
                                                ? <span className="text-mute">Empty</span>
                                                : (
                                                    <>
                                                        <span className="font-medium text-ink">{o.holders.map((x) => x.name || 'A member').join(', ')}</span>
                                                        <span className="text-ink-2">{o.holders.length === 1 ? ' loses the seat' : ' lose their seats'}</span>
                                                    </>
                                                )}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                    {p.cancels.length > 0 && (
                        <section aria-label="Elections it cancels" data-testid="restructure-cancels">
                            <MonoLabel as="h3" size="xs" tone="accent" weight="semibold">Elections it cancels</MonoLabel>
                            <p className="mt-1.5 text-[13px] text-ink-2">They have not reached the vote, so no vote is lost.</p>
                            <ItemLinks items={p.cancels} onFollow={follow} />
                        </section>
                    )}
                    {(p.inFlight.length > 0 || p.ordersInForce.length > 0) && (
                        <section aria-label="What carries on" data-testid="restructure-carries-on">
                            <MonoLabel as="h3" size="xs" tone="accent" weight="semibold">What carries on</MonoLabel>
                            {p.inFlight.length > 0 && (
                                <>
                                    <p className="mt-1.5 text-[13px] text-ink-2">Bills in passage carry on.</p>
                                    <ItemLinks items={p.inFlight} onFollow={follow} />
                                </>
                            )}
                            {p.ordersInForce.length > 0 && (
                                <>
                                    <p className="mt-2 text-[13px] text-ink-2">Orders issued from the offices it abolishes stay in force.</p>
                                    <ul className="mt-1.5 flex flex-col gap-1">
                                        {p.ordersInForce.map((o) => (
                                            <li key={o.id} className="text-[13px]">
                                                <button type="button" onClick={() => follow(o.link)} className="text-left font-medium text-ink underline-offset-2 hover:underline focus-visible:underline outline-hidden">{o.title || 'Untitled order'}</button>
                                                {o.officeName && <span className="text-faint">{` · ${o.officeName}`}</span>}
                                            </li>
                                        ))}
                                    </ul>
                                </>
                            )}
                        </section>
                    )}
                </>
            )}

            {p && p.founding && template && (
                // "Before you found it", the one warn-washed block, blunt about what it creates.
                <Banner tone="warn" variant="boxed" className="sf-enter" data-testid="founding-before" role={undefined} title="Before you found it">
                    <p className="m-0 text-ink" data-testid="founding-creates">{foundingSentence(template)}</p>
                    <p className="mt-2">{NO_PERMISSIONS_LINE}</p>
                    <p className="mt-2" data-testid="founding-sections">{sectionsSentence(template.tabs)}</p>
                </Banner>
            )}

            {(p || preview.status === 'loading') && builds.length > 0 && (
                <section aria-label="What it builds" data-testid="founding-builds">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="semibold">What it builds</MonoLabel>
                    <div className="mt-2 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                        {builds.map((b) => (
                            <div key={b.name} className="rounded-xl border border-line bg-panel">
                                <p className="border-b border-line-2 px-3.5 py-2 text-[13px] font-semibold text-ink">
                                    {b.name}
                                    {b.branchType !== 'Custom' && b.branchType.toLowerCase() !== b.name.toLowerCase() && <span className="ml-2 text-[11.5px] font-normal text-mute">{b.branchType}</span>}
                                </p>
                                <ul className="px-3.5 py-2">
                                    {b.offices.map((o) => (
                                        <li key={o.name} className="flex items-baseline justify-between gap-3 py-0.5 text-[12.5px]">
                                            <span className="text-ink-2">{o.name}</span>
                                            <span className="flex-none text-faint">{o.maxHolders > 1 ? `${o.fillMethod} · ${o.maxHolders} seats` : o.fillMethod}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {p && !p.founding && !blocker && (
                <>
                    <p className="text-[13px] leading-[1.6] text-ink-2">{NO_PERMISSIONS_LINE}</p>
                    {tabsDiffer && (
                        <Switch
                            label="Show the template's sections"
                            hint={`Members see ${sectionList(p.tabs.current)} now. The template shows ${sectionList(p.tabs.template)}.`}
                            checked={adoptTabs}
                            onChange={setAdoptTabs}
                            data-testid="restructure-adopt-tabs"
                        />
                    )}
                </>
            )}

            {refusal && <Banner tone="risk" variant="boxed" title={refusal} data-testid="founding-refusal" />}
        </div>
    );
    const reviewBand = (
        // On a phone the typed count takes the first row, Back and the act share the second.
        <div className="flex w-full flex-wrap items-end justify-between gap-3" data-testid="founding-commit">
            <ActionButton variant="ghost" onClick={() => { readSeqRef.current += 1; setStep('pick'); }} className="max-md:min-h-11 max-sm:order-2" icon={<i className="fa-solid fa-arrow-left text-[10px]" aria-hidden="true" />}>Back</ActionButton>
            {p && !blocker && (
                <div className="flex flex-wrap items-end gap-3 max-sm:contents">
                    {count > 0 && (
                        <TypedPhraseField
                            state={phrase}
                            label={`Type ${count} to confirm`}
                            hint="The number of offices it abolishes."
                            numeric
                            onEnter={() => void apply()}
                            inputTestId="restructure-typed"
                            className="w-[200px] max-sm:order-1 max-sm:w-full"
                        />
                    )}
                    <ActionButton
                        variant={replaces ? 'danger' : 'primary'}
                        loading={busy}
                        disabled={!armed}
                        onClick={() => void apply()}
                        className="max-md:min-h-11 max-sm:order-3"
                        data-testid="founding-apply"
                    >
                        {p.founding ? 'Found the government' : 'Restructure'}
                    </ActionButton>
                </div>
            )}
        </div>
    );

    const body = step === 'pick' ? pickBody : reviewBody;
    const band = step === 'pick' ? pickBand : reviewBand;

    if (standalone) {
        return (
            <GovFormPage icon={icon} crumbs={crumbs} title={RESTRUCTURE_TITLE} leave={leave} footer={band} bodyClassName={bodyClassName} data-testid="restructure-page">
                <div data-testid="founding-flow" data-step={step}>{body}</div>
            </GovFormPage>
        );
    }
    if (dialog) {
        // Page-sized, so the preview has room; the band is the footer, so nothing scrolls under it.
        return (
            <Modal open onClose={onCancel ?? onComplete} title={RESTRUCTURE_TITLE} size="page" persistent dirty={holds} confirmDiscard={discardQuestion} footer={band}>
                <div data-testid="founding-flow" data-step={step}>{body}</div>
            </Modal>
        );
    }
    return (
        <div className="flex flex-col gap-5" data-testid="founding-flow" data-step={step}>
            {body}
            {/* The commit band stays in view at the foot of whatever scrolls the page (the pick step's Continue too). */}
            <div className="sticky bottom-0 z-10 -mx-1 border-t border-line-2 bg-ground/95 px-1 py-3 pb-[max(0.75rem,var(--bar-inset-bottom))] backdrop-blur-sm">{band}</div>
        </div>
    );
}

function ItemLinks({ items, onFollow }: { items: readonly PreviewItem[]; onFollow: (link: string) => void }) {
    const kind = { election: 'Election', bill: 'Bill', motion: 'Motion' } as const;
    return (
        <ul className="mt-1.5 flex flex-col gap-1">
            {items.map((i) => (
                <li key={`${i.kind}-${i.id}`} className="text-[13px]">
                    <button type="button" onClick={() => onFollow(i.link)} className="text-left font-medium text-ink underline-offset-2 hover:underline focus-visible:underline outline-hidden">{i.title || kind[i.kind]}</button>
                    <span className="text-faint">{` · ${kind[i.kind]} · ${i.status}`}</span>
                </li>
            ))}
        </ul>
    );
}
