import React, { useMemo } from 'react';
import type { HydratedServiceRequest } from '../../../types';
import { clientHeadline, clientStop, lastCrewWords, onTheWaySince, threadEntries } from '../../../lib/clientThread';
import { requestWord } from '../../../lib/requestStates';
import { formatUserTime, type FormatPrefs } from '../../../lib/time';
import { ActionButton, MemberAvatar, MonoLabel, Panel, StatusChip } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { timeAgo } from '../operations/requests/requestStyles';
import ClientStops from './ClientStops';
import { STAND_DOT, shortRef, standTone } from './clientTone';

/**
 * The client's one open request, set on the org's desk (direction A): a pulse while a crew is coming, the headline, the
 * service and the place, the four stops with when each was reached, who is coming, the newest words the crew said to the
 * client and the way into the request. On a desk it sits on the hero's bottom edge; on a phone it is above the org's face.
 * Everything on it is the client's own row as the server projected it: no internals reached this browser, and nothing here
 * promises a time the org did not type.
 */

interface LiveRequestCardProps {
    request: HydratedServiceRequest;
    orgName: string;
    viewerId: number;
    prefs: FormatPrefs;
    nowMs: number;
    onOpen: () => void;
}

const LiveRequestCard: React.FC<LiveRequestCardProps> = ({ request, orgName, viewerId, prefs, nowMs, onOpen }) => {
    const tone = standTone(request.status);
    const coming = clientStop(request.status) === 'coming';
    const words = useMemo(() => lastCrewWords(threadEntries(request, orgName, viewerId)), [request, orgName, viewerId]);
    const lead = request.leadResponder ?? request.assignedMembers.find((m) => m.id === request.leadResponderId);
    const crewCount = request.assignedMembers.length;
    const since = onTheWaySince(request);

    return (
        <Panel as="section" padding="none" aria-label="Your open request" data-testid="open-request" className="shadow-lift">
            <div className="flex flex-wrap items-center gap-3 border-b border-line-2 bg-panel-2 px-5 py-3 md:px-6">
                <MonoLabel size="sm" tone="mute" weight="semibold">Your open request</MonoLabel>
                <StatusChip word={requestWord(request)} size="sm" />
                <span className="ml-auto font-mono text-[12px] text-dim" data-testid="open-request-ref">REF-{shortRef(request.id)}</span>
            </div>
            <div className="grid gap-6 p-5 md:p-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_200px] lg:items-center lg:gap-8">
                <div className="min-w-0">
                    <div className="flex items-center gap-3.5">
                        <span aria-hidden className={cx('size-3 shrink-0 rounded-full', STAND_DOT[tone], coming && 'animate-pulse-live')} data-testid="open-request-pulse" />
                        <h2 className="text-[clamp(21px,3vw,26px)] font-bold leading-[1.2] tracking-[-0.02em] text-ink">{clientHeadline(request)}</h2>
                    </div>
                    <p className="mt-2 flex items-center gap-1.5 pl-[26px] text-body text-ink-2">
                        <i className="fa-solid fa-location-dot text-[12px] text-dim" aria-hidden="true" />
                        <span className="min-w-0 truncate">{request.serviceType} · {request.location}</span>
                    </p>
                    <ClientStops request={request} tone={tone} prefs={prefs} className="mt-5" />
                </div>

                {(lead || crewCount > 0 || words) && (
                    <div className="flex min-w-0 flex-col gap-3">
                        {(lead || crewCount > 0) && (
                            <div className="flex items-center gap-3" data-testid="crew-line">
                                {lead && <MemberAvatar person={{ name: lead.name, avatarUrl: lead.avatarUrl }} size={44} className="border-2 border-info" />}
                                <div className="flex min-w-0 flex-col">
                                    <span className="truncate text-dialog text-ink">
                                        {lead ? lead.name : `${crewCount} crew`}
                                        {lead && crewCount > 1 && <span className="font-normal text-mute"> · {crewCount} crew</span>}
                                    </span>
                                    {since && (
                                        <span className="font-mono text-[12px] text-dim">
                                            On the way since <time dateTime={since}>{formatUserTime(since, prefs)}</time>
                                        </span>
                                    )}
                                </div>
                            </div>
                        )}
                        {words && (
                            <figure className="rounded-lg border border-line-2 bg-panel-2 px-4 py-3" data-testid="last-words">
                                <blockquote className="font-serif text-[17px] leading-[1.5] text-ink whitespace-pre-wrap text-pretty">{words.note}</blockquote>
                                <figcaption className="mt-1.5 text-note text-mute">
                                    {words.who} said to you · <time dateTime={words.at}>{timeAgo(words.at, nowMs)}</time>
                                </figcaption>
                            </figure>
                        )}
                    </div>
                )}

                <div className="flex flex-col gap-2">
                    <ActionButton onClick={onOpen} className="w-full" trailing={<i className="fa-solid fa-arrow-right text-[11px]" aria-hidden="true" />}>
                        Open the request
                    </ActionButton>
                </div>
            </div>
        </Panel>
    );
};

export default LiveRequestCard;
