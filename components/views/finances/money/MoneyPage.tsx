import React, { useMemo } from 'react';
import { ActionButton, MemberChip } from '../../../shared/ui';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { canOpenView } from '../../../../lib/viewGates';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { FINANCE_BODY } from '../shell/financePages';
import type { FinanceMoney, FinanceMy } from '../../../../types';
import { moneyVisibilityLine } from '../../../../lib/ledgerSourceLine';
import type { FinancePageProps } from '../registry/types';
import { okOf } from './moneyModel';
import MoneySection from './MoneySection';
import BooksSummary from './BooksSummary';
import { useMoneyRead, type MoneySubject } from './useMoneyRead';
import { useOwnMoneyOpen } from './ownMoney';

/**
 * A member's money is a Finances page, never a card on their personnel record (the record shows the person's
 * service only). Two pages share the one rendering (MoneySection).
 *
 *   My money (`page=money`): the viewer's own (`finance_my`), with Record a deposit / Request a withdrawal on their own
 *     permissions; any non-Client member while Finances is on, under either preset (under Officers only it is how a
 *     member records a deposit). The visibility line shares the actions' row, muted, so the money is what is read.
 *   One member's money (`page=member&who=<id>`): an approver's view (`finance_member`, finance:approve), "I've paid it"
 *     on each payout still owed and the desk one press away, headed by the member's chip (avatar, rank) and Open record.
 *
 * A refused read (403 / 404: a Client subject, someone gone, a module switched off) draws one line, the same for every
 * reason; any other failure says so and offers Try again, never a zero.
 */
function Frame({ page, children }: { page: 'money' | 'member'; children: React.ReactNode }) {
    return (
        <div className="@container/fin flex-1 min-h-0 overflow-y-auto overscroll-contain" data-finance-page={page}>
            <div className={`flex flex-col gap-5 px-4 py-6 md:px-6 md:py-7 ${FINANCE_BODY}`}>{children}</div>
        </div>
    );
}

function Refused({ line }: { line: string }) {
    return (
        <p className="animate-rise flex items-center gap-2.5 py-6 text-[14px] text-ink-2" role="status" data-testid="money-absent">
            <i className="fa-solid fa-wallet text-[12px] text-faint" aria-hidden="true" />
            {line}
        </p>
    );
}

export function MyMoneyPage(_props: Partial<FinancePageProps>) {
    const open = useOwnMoneyOpen();
    const subject: MoneySubject | null = useMemo(() => (open ? { self: true } : null), [open]);
    const read = useMoneyRead<FinanceMoney>(subject);
    // Who reads these entries, from the member's own read; unknown says nothing.
    const visibility = read.state.status === 'ok'
        ? moneyVisibilityLine(okOf((read.state.data as FinanceMy).ledgerOpenToMembers ?? null))
        : null;
    // Under Summary only the same read carries the org's figures; beside the money from a wide page, after it on a narrow one.
    const my = read.state.status === 'ok' ? read.state.data as FinanceMy : null;
    const summary = my?.booksSummary ?? null;
    if (!open || read.state.status === 'absent') {
        return <Frame page="money"><Refused line="Your money isn't open here." /></Frame>;
    }
    const lead = visibility ? (
        <p className="inline-flex min-w-0 items-center gap-1.5 text-[12px] leading-[1.4] text-mute" data-testid="money-visibility">
            <i className="fa-solid fa-eye text-[10px] text-dim" aria-hidden="true" />
            {visibility}
        </p>
    ) : undefined;
    return (
        <Frame page="money">
            <div className={summary ? 'grid min-w-0 grid-cols-1 gap-6 @4xl/fin:grid-cols-[minmax(0,1fr)_340px] @4xl/fin:gap-8' : undefined}>
                <div className="animate-rise min-w-0">
                    <MoneySection read={read} self subjectName="" lead={lead} />
                </div>
                {summary && (
                    <div className="animate-rise min-w-0 @max-4xl/fin:border-t @max-4xl/fin:border-line-2 @max-4xl/fin:pt-6 @4xl/fin:border-l @4xl/fin:border-line-2 @4xl/fin:pl-8 [animation-delay:55ms]">
                        <BooksSummary summary={summary} ownEntries={okOf(my?.entries)?.total ?? null} onRetry={read.retry} />
                    </div>
                )}
            </div>
        </Frame>
    );
}

export function MemberMoneyPage({ shell }: FinancePageProps) {
    const { members } = useMembers();
    const { viewMemberProfile } = useNavActions();
    const gate = useViewGateContext();
    const who = shell.who;
    const subject: MoneySubject | null = useMemo(() => (who !== null ? { self: false, id: who } : null), [who]);
    const read = useMoneyRead<FinanceMoney>(subject);
    const member = members.find((m) => m.id === who) ?? null;
    const name = member?.name ?? '';
    const canOpenRecord = member !== null && canOpenView('member-record', gate);
    if (who === null || read.state.status === 'absent') {
        return <Frame page="member"><Refused line="There's no money to show for this member." /></Frame>;
    }
    return (
        <Frame page="member">
            {member && (
                <div className="animate-rise flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2" data-testid="member-money-who">
                    <MemberChip userId={who} person={{ id: who, name, avatarUrl: member.avatarUrl ?? '' }} density="row" link="none" className="min-w-0" />
                    {canOpenRecord && (
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => viewMemberProfile(who)} icon={<i className="fa-solid fa-id-card text-[10px]" aria-hidden="true" />} data-testid="member-money-record">
                            Open record
                        </ActionButton>
                    )}
                </div>
            )}
            <div className="animate-rise [animation-delay:55ms]">
                <MoneySection key={who} read={read} self={false} subjectName={name} />
            </div>
        </Frame>
    );
}
