import React, { useMemo } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { safeExternalHref } from '../../../lib/linkUrl';
import { CarrierUnavailable, ModuleHeader } from '../../shared/ui';
import type { ExternalTool } from '../../../types';
import { TOOL_LINKS_UNREAD_WORDS, groupToolLinks, memberToolLinks } from './toolLinks';
import PageBody from '../../shared/ui/surface/PageBody';

/**
 * External Tools, the long list: one click behind Home's widget and Jump to's word, with no sidebar row. Every link this
 * member's audience reaches, by category, with its description and address. The audience is the server's
 * (lib/toolAudience.ts); nothing here reads a role.
 */
function ToolCard({ tool }: { tool: ExternalTool }) {
    const href = safeExternalHref(tool.url);
    const inner = (
        <>
            <div className="mb-4 flex items-start justify-between">
                <span className="flex size-11 items-center justify-center rounded-lg border border-accent-line bg-accent-soft text-accent">
                    <i className={`${tool.icon || 'fa-solid fa-link'} text-[18px]`} aria-hidden="true" />
                </span>
                {href && <i className="fa-solid fa-arrow-up-right-from-square text-[11px] text-faint transition-colors group-hover:text-accent" aria-hidden="true" />}
            </div>
            <h3 className="mb-1.5 line-clamp-2 text-[14.5px] font-semibold text-ink">{tool.title}</h3>
            <p className="line-clamp-3 grow text-[13px] leading-[1.5] text-mute">{tool.description}</p>
            <div className="mt-4 truncate border-t border-line-2 pt-3 font-mono text-[10.5px] text-dim">{tool.url}</div>
        </>
    );
    const card = 'group flex h-full flex-col overflow-hidden rounded-xl border border-line bg-panel p-5 transition-colors duration-(--dur-fast) ease-standard motion-reduce:transition-none';
    return href
        ? <a href={href} target="_blank" rel="noopener noreferrer" className={`${card} hover:border-accent-line`}>{inner}</a>
        : <div className={card}>{inner}</div>;
}

const ExternalToolsView: React.FC = () => {
    const { externalTools = [], externalToolsUnread } = useConfig();
    const { currentUser } = useAuth();
    const permissions = currentUser?.permissions;
    const links = useMemo(() => memberToolLinks(externalTools, permissions), [externalTools, permissions]);
    const groups = useMemo(() => groupToolLinks(links), [links]);

    if (!currentUser) return null;

    return (
        <div className="flex h-full flex-col overflow-hidden">
            <ModuleHeader
                icon="fa-toolbox"
                title="External tools"
                meta={externalToolsUnread ? undefined : links.length === 1 ? '1 link' : `${links.length} links`}
                sections={[]}
                sectionsLabel="External tools"
            />
            <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroll="">
                <PageBody className="space-y-8 py-4 sm:py-6">
                    {externalToolsUnread && <CarrierUnavailable sentence={TOOL_LINKS_UNREAD_WORDS} data-testid="tools-unread" />}
                    {groups.map((group) => (
                        <section key={group.key ?? 'lead'} data-tool-group={group.key ?? undefined}>
                            {group.key !== null && (
                                <h2 className="mb-3 flex items-center gap-2 font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-accent">
                                    <i className="fa-solid fa-folder-open text-[11px]" aria-hidden="true" />
                                    {group.key}
                                    <span className="text-faint">{`(${group.tools.length})`}</span>
                                </h2>
                            )}
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                                {group.tools.map((tool) => <ToolCard key={tool.id} tool={tool} />)}
                            </div>
                        </section>
                    ))}
                </PageBody>
            </div>
        </div>
    );
};

export default ExternalToolsView;
