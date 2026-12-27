import React, { useMemo } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useModalActions } from '../../../../contexts/useModalActions';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { safeExternalHref } from '../../../../lib/linkUrl';
import { TOOL_EDITOR_PERMISSION, toolTileWords } from '../../../../lib/toolAudience';
import { canOpenView } from '../../../../lib/viewGates';
import type { ExternalTool } from '../../../../types';
import { ActionButton, CarrierUnavailable, MonoLabel } from '../../../shared/ui';
import { TOOL_LINKS_UNREAD_WORDS, capToolGroups, groupToolLinks, memberToolLinks } from '../../tools/toolLinks';
import type { HomeWidgetBodyProps } from '../widgetRegistry';

/**
 * EXTERNAL LINKS: the outside tools this org uses, on the screen members start from. UEX and the org's links this member's
 * audience reaches, by category and in the org's order, the first six here and the rest behind "View all". The links ride the
 * boot bundle and `external_tools_update`, so the frame says LIVE, unless the server could not tell who may read them: then it
 * says so, keeps what it holds, offers no way to add one and no count. A tile says EVERYONE or OFFICERS ONLY, as the canvas
 * draws; Console › Links says which permission. A member hides it like any widget; the org's External links switch takes it off
 * the page.
 */
const TILE_CAP = 6;

const TILE = 'flex min-w-0 items-center gap-[10px] rounded-[9px] border border-line-strong bg-well px-3 py-[11px] max-md:min-h-11';

function ToolTile({ tool }: { tool: ExternalTool }) {
    const href = safeExternalHref(tool.url);
    const inner = (
        <>
            <i aria-hidden="true" className={`${tool.icon || 'fa-solid fa-link'} flex-none text-[12px] text-mute`} />
            <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-medium leading-tight text-ink">{tool.title}</span>
                <MonoLabel size="xs" tone="faint" className="mt-1 block truncate">{toolTileWords(tool.audience)}</MonoLabel>
            </span>
        </>
    );
    return href
        ? <a href={href} target="_blank" rel="noopener noreferrer" data-testid="tool-tile" className={`${TILE} transition-colors duration-(--dur-fast) ease-standard hover:border-accent-line motion-reduce:transition-none`}>{inner}</a>
        : <div data-testid="tool-tile" className={TILE}>{inner}</div>;
}

export default function ExternalToolsWidget(_props: HomeWidgetBodyProps) {
    const { externalTools = [], externalToolsUnread } = useConfig();
    const { currentUser, hasPermission } = useAuth();
    const { openExternalToolModal } = useModalActions();
    const permissions = currentUser?.permissions;
    const groups = useMemo(() => capToolGroups(groupToolLinks(memberToolLinks(externalTools, permissions)), TILE_CAP), [externalTools, permissions]);
    // A link added on a could-not-tell would not come back on the re-read, and the editor would add it again.
    const mayAdd = hasPermission(TOOL_EDITOR_PERMISSION) && !externalToolsUnread;
    return (
        <div className="flex flex-col gap-3 px-[14px] py-[14px]" data-testid="external-tools">
            {externalToolsUnread && <CarrierUnavailable sentence={TOOL_LINKS_UNREAD_WORDS} data-testid="tools-unread" />}
            {groups.map((group, at) => (
                <div key={group.key ?? 'lead'} className="flex flex-col gap-2" data-tool-group={group.key ?? undefined}>
                    {group.key !== null && <MonoLabel as="h3" size="xs" tone="accent">{group.key.toUpperCase()}</MonoLabel>}
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-[9px]">
                        {group.tools.map((tool) => <ToolTile key={tool.id} tool={tool} />)}
                        {mayAdd && at === groups.length - 1 && (
                            <button type="button" onClick={() => openExternalToolModal()} className="flex items-center gap-[9px] rounded-[9px] border border-dashed border-line-strong px-3 py-[11px] text-[12px] text-dim transition-colors hover:border-accent-line hover:text-ink motion-reduce:transition-none max-md:min-h-11">
                                <i aria-hidden="true" className="fa-solid fa-plus text-[10px]" />
                                Add a link
                            </button>
                        )}
                    </div>
                </div>
            ))}
        </div>
    );
}

/** The frame's source word: nothing while the links were read; UNAVAILABLE when they could not be. */
export function ExternalToolsSourceWord(_props: { source: string }) {
    const { externalToolsUnread } = useConfig();
    if (!externalToolsUnread) return null;
    return <MonoLabel size="xs" tone="faint" className="whitespace-nowrap" data-testid="widget-source">· UNAVAILABLE</MonoLabel>;
}

/** The frame's header affordance: the long list (the view keeps its own gate), drawn past one link. Nothing on a could-not-tell. */
export function ExternalToolsAllLink() {
    const { externalTools = [], externalToolsUnread } = useConfig();
    const { currentUser } = useAuth();
    const { setActiveView } = useNavActions();
    const gate = useViewGateContext();
    const count = useMemo(() => memberToolLinks(externalTools, currentUser?.permissions).length, [externalTools, currentUser?.permissions]);
    if (externalToolsUnread || count < 2 || !canOpenView('external-tools', gate)) return null;
    return (
        <ActionButton variant="link" size="sm" aria-label="View all: External links" onClick={() => setActiveView('external-tools')} className="inline-flex items-center gap-1">
            View all
            <i aria-hidden="true" className="fa-solid fa-chevron-right ml-1 text-[10px]" />
        </ActionButton>
    );
}
