import React from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { ActionButton, MonoLabel } from '../../../../shared/ui';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { useConsoleRead } from '../shell/useConsoleRead';
import { useNow } from '../shell/useNow';
import { daysAgo, daysSince } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';
import PurgePanel from './PurgePanel';
import SavedKeys from '../../../../open/SavedKeys';
import Upkeep from '../../../../open/Upkeep';
import ConnectionKeys from '../../../../open/ConnectionKeys';
import { landAdminData } from './purgeModel';
import { useNavActions } from '../../../../../contexts/useNavActions';
import { grouped } from '../shell/consoleNav';
import GameLists from '../../../../open/GameLists';
import UpgradeNotes from '../../../../open/UpgradeNotes';

/**
 * Data & maintenance: safe things first, irreversible things quarantined. Above the hazard tape, taking a copy — the
 * full export stays in the server settings and the wiki's page count with a door to its export and import on the Wiki's
 * own Tools page. Below it, for holders of admin:data:purge only, the purge. Nothing is offered that the viewer cannot
 * run (hide, never grey).
 */

/** The Wiki's count (the pages this viewer may read) and the door to the Wiki's Tools page. */
function WikiToolsDoor({ pages, onOpen }: { pages: number | null; onOpen: () => void }) {
    return (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-[11px] border border-line bg-panel px-5 py-4" data-testid="wiki-tools-door">
            <i className="fa-solid fa-book text-[15px] text-ok" aria-hidden="true" />
            <div className="min-w-0 flex-1 basis-[260px]">
                <p className="text-[14px] font-semibold text-ink">Wiki</p>
                <p className="mt-0.5 text-[12.5px] leading-[1.5] text-mute">
                    {pages === null ? '' : `${grouped(pages)} ${pages === 1 ? 'page' : 'pages'}. `}
                    Its export and import are on the Wiki&apos;s Tools page.
                </p>
            </div>
            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onOpen} trailing={<i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />}>
                Wiki tools
            </ActionButton>
        </div>
    );
}

export default function DataPage({ page }: ConsolePageRenderProps) {
    const { hasPermission } = useAuth();
    const { openWiki } = useNavActions();
    const { read, retry } = useConsoleRead('admin_data', landAdminData);
    const nowMs = useNow();
    const data = read.status === 'ok' ? read.data : null;
    const mayPurge = hasPermission('admin:data:purge');

    const exportLine = (() => {
        if (data === null) return null;
        if (data.lastExportedAt.state !== 'ok') return <ConsoleUnavailable compact onRetry={retry} />;
        const days = daysSince(data.lastExportedAt.data, nowMs);
        // 1n: "Last taken 6 days ago." A fact beside the export, never a nag.
        const age = 'font-semibold text-ink-2';
        return days === null
            ? null
            : <span data-testid="last-export">{'Last taken '}<span className={age}>{daysAgo(days)}</span>.</span>;
    })();

    return (
        <ConsolePage page={page} explainer="Your org's records: take a copy, fetch the lists of the game, or delete old records." width="narrow">
            {read.status === 'error' ? (
                <ConsoleUnavailable onRetry={retry} />
            ) : data === null ? (
                <ConsoleSkeleton rows={5} />
            ) : (
                <div className="flex flex-col gap-6">
                    <UpgradeNotes />
                    <section aria-label="Take a copy" className="flex flex-col gap-3">
                        <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Take a copy</MonoLabel>
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-[11px] border border-line bg-panel px-5 py-4" data-testid="full-export">
                            <i className="fa-solid fa-box-archive text-[15px] text-ok" aria-hidden="true" />
                            <div className="min-w-0 flex-1 basis-[260px]">
                                <p className="text-[14px] font-semibold text-ink">Full copy</p>
                                {/* A block, not a <p>: the date that could not be read is "Couldn't read this." + Try again. */}
                                <div className="mt-0.5 text-[12.5px] leading-[1.5] text-mute">
                                    Every record is in your own Supabase project. Take a copy there, under Database, then Backups. {exportLine}
                                </div>
                            </div>
                        </div>
                        {/* The Wiki's count stays here; its export and import live on the Wiki's own
                               Tools page, a door for wiki:edit_page (the server sends the figure to no one else).  */}
                        {data.wiki !== undefined && hasPermission('wiki:edit_page') && (
                            data.wiki.state === 'ok'
                                ? <WikiToolsDoor pages={data.wiki.data.pages} onOpen={() => openWiki('tools')} />
                                : <ConsoleUnavailable onRetry={retry} />
                        )}
                        {/* Said where people look for it: 15.x had an import here. */}
                        <div className="flex items-start gap-3 px-5 py-1" data-testid="import-not-yet">
                            <i className="fa-solid fa-file-import mt-0.5 text-[15px] text-mute" aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                                <p className="text-[13.5px] font-semibold text-ink">Import an org</p>
                                <p className="mt-0.5 text-[12.5px] leading-[1.5] text-mute">
                                    Not supported yet. An org exported from myrsi.org, or from another server, cannot be read by this version. It comes in the next release.
                                </p>
                            </div>
                        </div>
                    </section>

                    <GameLists />

                    <ConnectionKeys services={['uex']} />

                    <SavedKeys />

                    <Upkeep />

                    {mayPurge && (
                        // 1n: the irreversible things are quarantined — a zone of their own under the crawling tape, its
                        // ground tinted rose, everything that deletes inside it.
                        <section aria-label="Permanent deletion" className="rounded-[13px] border border-risk/20 bg-risk/[0.04] overflow-hidden" data-testid="deletion-zone">
                            <div aria-hidden="true" className="sf-tape sf-tape-risk h-2 opacity-80" data-testid="hazard-tape" />
                            <div className="px-4 sm:px-5 pt-4 pb-5 flex flex-col gap-4">
                                <div>
                                    <MonoLabel as="h2" size="xs" tone="risk" weight="bold" className="flex items-center gap-2 after:h-px after:flex-1 after:bg-risk/20">
                                        <i className="fa-solid fa-triangle-exclamation text-[11px]" aria-hidden="true" />
                                        Permanent deletion
                                    </MonoLabel>
                                    <p className="mt-2 text-[13px] leading-[1.55] text-ink-2">
                                        Purging removes rows from the database. There is no undo and no recycle bin, so take a copy first.
                                    </p>
                                </div>
                                <PurgePanel />
                            </div>
                        </section>
                    )}
                </div>
            )}
        </ConsolePage>
    );
}
