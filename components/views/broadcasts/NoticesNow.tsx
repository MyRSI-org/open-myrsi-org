import React, { useId } from 'react';
import { ActionButton, Chip, MonoLabel, OrgNoticeGroup, OrgPlate, Panel } from '../../shared/ui';
import { audienceWord } from '../../../lib/orgNotices';
import type { FormatPrefs } from '../../../lib/time';
import type { Announcement } from '../../../types';

export interface NoticesNowProps {
    /** The notices up now, newest posted first. */
    notices: readonly Announcement[];
    orgName: string;
    orgIconUrl?: string;
    prefs?: FormatPrefs;
    now: number;
    onEdit: (notice: Announcement) => void;
    onTakeDown: (notice: Announcement) => void;
    /** The notices a write is out for. */
    busy: ReadonlySet<string>;
    /** Set when the server's read of the notices up now was cut at this many: the count says "200+", the foot why. */
    cutAt?: number | null;
    className?: string;
}

/**
 * Broadcasts › Now, the org's quiet voice: every notice up now as members read it (the kit OrgNoticeGroup, each row the
 * kit OrgNotice: the words, Warning or Urgent, who posted it, when it comes down), all of them, and under each who sees
 * it and the two things a notices holder does with one that is up: Edit (the composer) and Take down (it comes down
 * now, with an Undo). Each body shows two lines and Read all, so the row reads as one band beside the emergency panel.
 * Nothing up says so.
 */
export default function NoticesNow({ notices, orgName, orgIconUrl, prefs, now, onEdit, onTakeDown, busy, cutAt = null, className = '' }: NoticesNowProps) {
    const emptyHeadingId = useId();
    const byId = new Map(notices.map((n) => [n.id, n]));
    const cut = cutAt !== null && cutAt > 0;

    if (notices.length === 0) {
        return (
            <Panel as="section" padding="none" aria-labelledby={emptyHeadingId} data-testid="notices-now" className={`min-w-0 ${className}`}>
                <div className="flex items-center gap-2.5 border-b border-line-2 px-[18px] py-3">
                    <OrgPlate iconUrl={orgIconUrl} />
                    <MonoLabel as="h2" id={emptyHeadingId} size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Notices up now</MonoLabel>
                </div>
                <p className="px-[18px] py-5 text-[13.5px] text-ink-2" data-testid="notices-now-empty">No notice is up now.</p>
            </Panel>
        );
    }

    return (
        <OrgNoticeGroup
            notices={notices}
            orgName={orgName}
            orgIconUrl={orgIconUrl}
            prefs={prefs}
            now={now}
            title="Notices up now"
            shown={Number.POSITIVE_INFINITY}
            data-testid="notices-now"
            className={`min-w-0 ${className}`}
            bodyLines={2}
            countLabel={cut ? `${notices.length.toLocaleString('en-GB')}+` : undefined}
            footer={cut ? <span data-testid="notices-up-cut">{`${(cutAt ?? 0).toLocaleString('en-GB')} newest shown`}</span> : undefined}
            rowTools={(row) => {
                const n = byId.get(row.id);
                if (!n) return null;
                return (
                    <>
                        <ul aria-label="Who sees it" className="flex min-w-0 flex-wrap items-center gap-1.5">
                            {n.audience.map((a) => <li key={a}><Chip tone="neutral" size="sm">{audienceWord(a)}</Chip></li>)}
                        </ul>
                        <div className="ml-auto flex flex-wrap items-center gap-2">
                            <ActionButton
                                variant="ghost"
                                size="sm"
                                className="max-md:min-h-11"
                                aria-label={`Edit ${n.title}`}
                                onClick={() => onEdit(n)}
                                icon={<i className="fa-solid fa-pen text-[10px]" aria-hidden="true" />}
                            >
                                Edit
                            </ActionButton>
                            <ActionButton
                                variant="ghost"
                                size="sm"
                                className="max-md:min-h-11"
                                aria-label={`Take down ${n.title}`}
                                loading={busy.has(n.id)}
                                onClick={() => onTakeDown(n)}
                                icon={<i className="fa-solid fa-eye-slash text-[10px]" aria-hidden="true" />}
                            >
                                Take down
                            </ActionButton>
                        </div>
                    </>
                );
            }}
        />
    );
}
