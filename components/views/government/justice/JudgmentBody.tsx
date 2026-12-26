import React, { useState } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNow } from '../../../../hooks/useNow';
import { LAPSE_WORDS } from '../../../../lib/justice';
import type { GovJudgmentAction, GovJudgmentRecord } from '../../../../lib/justiceReads';
import type { GovPerson } from '../../../../lib/governmentReads';
import { ActionButton, Banner, Chip, MemberChip, MonoLabel, SignedLine } from '../../../shared/ui';
import { KIND_WORDS, caseTitle, chipOf, judgmentTitle } from './justiceModel';
import { actionStateOf, appealLeftWords, appealOpen, goesToDesk, labelOf } from './judgmentModel';
import AppealDialog from './AppealDialog';

/**
 * The judgment record's body (Government 24t, lower), over `gov_judgment?id=` (the reader decides who may: gov:view or
 * anyone in the case). The document in the serif, framed, a framed SignedLine per judge who signed it and each dissent on
 * its own line; "What the app did", each line with its state ("Couldn't carry this out: <why>" where it failed);
 * "Recommendations", each desk's line Owed, Accepted or Refused with the signed reason; and the appeal block (that it was
 * replaced is always said; the replacing judgment, the appealed one and an appeal lodged only when the read names them),
 * with Appeal (./AppealDialog.tsx) for whoever the read says may, while the window is open by the clock. A lapse has no
 * text: its words stand in.
 */

const MODE_WORDS = Object.freeze({ tribunal: 'Tribunal', court: 'Court' });
const nameOf = (p: GovPerson | null): string => p?.name ?? 'A former member';

function Part({ title, testId, children }: { title: string; testId?: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-col gap-3 border-b border-line-2 px-4 py-4 last:border-b-0 sm:px-5" data-testid={testId}>
            <MonoLabel as="h2" size="xs" tone="accent" weight="bold">{title}</MonoLabel>
            {children}
        </section>
    );
}

function ActionLine({ a, fmt }: { a: GovJudgmentAction; fmt: ReturnType<typeof useFormatDate> }) {
    const state = actionStateOf(a);
    const desk = goesToDesk(a);
    const failed = a.state === 'failed';
    const refused = a.state === 'refused';
    return (
        <li className="flex min-w-0 flex-col gap-1 rounded-[10px] border border-line bg-panel px-3.5 py-2.5" data-action-line={a.kind} data-action-state={a.state}>
            <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 text-[13px] font-semibold text-ink">{labelOf(a.kind)}</span>
                <Chip tone={state.tone} size="sm">{state.words}</Chip>
            </span>
            <span className="text-[12px] leading-snug text-mute">{`${a.words}.`}</span>
            {failed && <span className="text-[12.5px] leading-snug text-risk" data-testid="action-failed">{`Couldn't carry this out: ${a.answer ?? 'no reason was recorded.'}`}</span>}
            {refused && (
                <span className="text-[12.5px] leading-snug text-ink-2" data-testid="action-refused">
                    <span className="font-serif">{a.answer ? `"${a.answer}"` : 'No reason was recorded.'}</span>
                    <span className="text-mute">{` Refused by ${nameOf(a.answeredBy)}${a.answeredAt ? ` · ${fmt.date(a.answeredAt)}` : ''}`}</span>
                </span>
            )}
            {!refused && !failed && a.answeredAt && (a.state === 'accepted' || (desk && a.state === 'done')) && (
                <span className="text-[11.5px] text-mute">{`${a.state === 'accepted' ? 'Accepted' : 'Done'} by ${nameOf(a.answeredBy)} · ${fmt.date(a.answeredAt)}`}</span>
            )}
        </li>
    );
}

export interface JudgmentBodyProps {
    record: GovJudgmentRecord;
    onOpenJudgment?: (id: string) => void;
    onOpenCase?: (id: string) => void;
}

export default function JudgmentBody({ record, onOpenJudgment, onOpenCase }: JudgmentBodyProps) {
    const fmt = useFormatDate();
    const nowMs = useNow(60_000).getTime();
    const [appealing, setAppealing] = useState(false);
    const j = record.judgment;
    const { appeal } = record;
    // Appeal for whoever the read says may, inside the window by the clock: it goes when the window shuts (hidden, never greyed).
    const mayAppeal = appealOpen(record, nowMs);
    const signers = record.signatures.filter((s) => s.kind === 'sign');
    const dissents = record.signatures.filter((s) => s.kind === 'dissent');
    const did = record.actions.filter((a) => !goesToDesk(a));
    const recommended = record.actions.filter((a) => goesToDesk(a));
    const parties = [j.accused, j.otherParty].map(chipOf).filter((p): p is NonNullable<ReturnType<typeof chipOf>> => p !== null);
    const link = (label: string, onClick: (() => void) | undefined, testId: string) => (onClick
        ? <ActionButton variant="link" size="sm" onClick={onClick} data-testid={testId}>{label}</ActionButton>
        : null);

    return (
        <div className="grid overflow-hidden rounded-xl border border-line bg-panel lg:grid-cols-[minmax(0,1fr)_340px]" data-testid="judgment-record" data-capture-view="classified">
            <article className="flex min-w-0 flex-col lg:border-r lg:border-line-2">
                {appeal.replaced && (
                    <div className="border-b border-line-2 px-4 py-3 sm:px-5">
                        <Banner
                            tone="warn"
                            variant="boxed"
                            title={appeal.replacedBy ? `Replaced by ${judgmentTitle(appeal.replacedBy.ref).toLowerCase()} on appeal` : 'Replaced on appeal'}
                            action={appeal.replacedBy ? link('Read it', onOpenJudgment && (() => onOpenJudgment((appeal.replacedBy as { id: string }).id)), 'judgment-replaced-by') : undefined}
                            data-testid="judgment-replaced"
                        >
                            It stays on the record. It is no longer in force.
                        </Banner>
                    </div>
                )}
                <div className="flex flex-col gap-2 border-b border-line-2 px-4 py-4 sm:px-5">
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10.5px] uppercase tracking-[0.06em] text-mute" data-testid="judgment-meta">
                        <span>{KIND_WORDS[j.kind]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{MODE_WORDS[j.mode]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{`Entered ${fmt.date(j.enteredAt)}`}</span>
                        {link(caseTitle(j.ref), onOpenCase && (() => onOpenCase(j.caseId)), 'judgment-case-link')}
                    </p>
                    {parties.length > 0 && (
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            {parties.map((p, i) => (
                                <React.Fragment key={p.id}>
                                    {i > 0 && <span className="text-[12px] text-faint">and</span>}
                                    <MemberChip person={p} density="inline" peek={false} />
                                </React.Fragment>
                            ))}
                        </span>
                    )}
                </div>

                <Part title="The judgment" testId="judgment-document">
                    <div className="rounded-xl border border-line-strong bg-linear-to-br from-well to-panel px-5 py-4" data-capture="classified">
                        <p className="whitespace-pre-wrap break-words font-serif text-[16px] leading-[1.65] text-ink" data-testid="judgment-text">{j.body ?? LAPSE_WORDS.hearing}</p>
                    </div>
                    {signers.length > 0 && (
                        <div className="grid gap-2 sm:grid-cols-2" data-testid="judgment-signers">
                            {signers.map((s) => (
                                <SignedLine key={`${s.person?.id ?? 'former'}-${s.signedAt}`} variant="framed" verb="Signed by" name={nameOf(s.person)} when={`${s.officeLabel} · ${fmt.date(s.signedAt)}`} />
                            ))}
                        </div>
                    )}
                </Part>

                {dissents.map((s) => (
                    <Part key={`${s.person?.id ?? 'former'}-${s.signedAt}`} title="Dissent" testId="judgment-dissent">
                        <p className="whitespace-pre-wrap break-words font-serif text-[15px] leading-[1.65] text-ink-2" data-capture="classified">{s.dissent ?? ''}</p>
                        <SignedLine variant="framed" verb="Dissent by" name={nameOf(s.person)} when={`${s.officeLabel} · ${fmt.date(s.signedAt)}`} />
                    </Part>
                ))}
            </article>

            <aside className="flex min-w-0 flex-col bg-panel-2 max-lg:border-t max-lg:border-line-2" aria-label="What this judgment did">
                <Part title="What the app did" testId="judgment-did">
                    {did.length === 0
                        ? <p className="text-[12.5px] text-mute">Nothing. The finding is the judgment.</p>
                        : <ul className="flex flex-col gap-2">{did.map((a) => <ActionLine key={a.id} a={a} fmt={fmt} />)}</ul>}
                </Part>
                <Part title="Recommendations" testId="judgment-recommended">
                    {recommended.length === 0
                        ? <p className="text-[12.5px] text-mute">None.</p>
                        : <ul className="flex flex-col gap-2">{recommended.map((a) => <ActionLine key={a.id} a={a} fmt={fmt} />)}</ul>}
                </Part>
                {(appeal.lodged || appeal.appealOf || mayAppeal) && (
                    <Part title="The appeal" testId="judgment-appeal">
                        {mayAppeal && j.appealDueAt && (
                            <div className="flex flex-col gap-2" data-testid="judgment-appeal-open">
                                <p className="text-[12.5px] text-ink-2">{`You can appeal until ${fmt.date(j.appealDueAt)} · ${appealLeftWords(j.appealDueAt, nowMs)}.`}</p>
                                <div>
                                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-scale-balanced text-[11px]" aria-hidden="true" />} onClick={() => setAppealing(true)} data-testid="judgment-appeal-verb">
                                        Appeal
                                    </ActionButton>
                                </div>
                            </div>
                        )}
                        {appeal.appealOf && (
                            <p className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-2" data-testid="judgment-appeal-of">
                                {`This judgment ${j.appealOutcome === 'upheld' ? 'upheld' : 'replaced'} ${appeal.appealOf.ref}.`}
                                {link('Read it', onOpenJudgment && (() => onOpenJudgment((appeal.appealOf as { id: string }).id)), 'judgment-appeal-of-link')}
                            </p>
                        )}
                        {appeal.lodged && (
                            <p className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-2" data-testid="judgment-appeal-lodged">
                                {`Appealed: ${caseTitle(appeal.lodged.ref).toLowerCase()}${appeal.lodged.state === 'hearing' ? ', being heard' : ''}.`}
                                {link('Open it', onOpenCase && (() => onOpenCase((appeal.lodged as { caseId: string }).caseId)), 'judgment-appeal-case-link')}
                            </p>
                        )}
                    </Part>
                )}
            </aside>
            {appealing && mayAppeal && j.appealDueAt && (
                <AppealDialog
                    judgment={{ id: j.id, ref: j.ref, appealDueAt: j.appealDueAt }}
                    nowMs={nowMs}
                    onClose={() => setAppealing(false)}
                    onLodged={(caseId) => { setAppealing(false); onOpenCase?.(caseId); }}
                />
            )}
        </div>
    );
}
