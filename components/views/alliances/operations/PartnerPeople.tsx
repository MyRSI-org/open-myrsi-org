import React from 'react';
import { Chip, EmptyNote, Panel } from '../../../shared/ui';
import type { LinkOpGuest } from '../../../../lib/link/types';
import { AllianceCard, AllianceUnavailable } from '../shared/allianceParts';
import { answerOf, fromWords, keyed, many } from '../shared/linkWords';

/** On one of our own operations: the partners asked to it and the people they send. Theirs to answer, ours to read. */
export default function PartnerPeople({ guests }: { guests: LinkOpGuest[] | null }) {
    if (guests === null) return <Panel padding="none"><AllianceUnavailable what="the partners' people" /></Panel>;
    return guests.map((g) => (
        <AllianceCard key={g.partnerId} title={fromWords(g)} icon="fa-handshake" aside={g.accepted ? many(g.people.length, 'person', 'people') : 'Invited'} data-testid="partner-people">
            {g.held && <p className="border-b border-line-2 px-4 py-3 text-[12.5px] leading-[1.5] text-warn">{g.held}</p>}
            {g.people.length === 0 ? <EmptyNote density="line" words={g.accepted ? 'Nobody from them yet.' : 'They have not answered.'} className="px-4 py-3" /> : (
                <ul>
                    {keyed(g.people, (p) => p.name).map(({ key, row: p }) => (
                        <li key={key} className="flex flex-wrap items-center gap-2 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                            <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{p.name}</span>
                            <span className="truncate text-[12px] text-mute">{[p.role, p.ship].filter(Boolean).join(' · ')}</span>
                            {p.ready && <Chip tone="ok" size="sm">Ready</Chip>}
                            <Chip tone={answerOf(p.answer).tone} size="sm">{answerOf(p.answer).word}</Chip>
                        </li>
                    ))}
                </ul>
            )}
        </AllianceCard>
    ));
}
