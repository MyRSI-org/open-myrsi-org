import React, { ReactNode, useState } from 'react';
import ModuleHeader from './ModuleHeader';
import TabStrip from './TabStrip';
import PageBar from './PageBar';
import MonoLabel from './MonoLabel';
import ActionButton from './ActionButton';
import { MODULE_NAV, type ModuleKey } from '../../../../lib/moduleNav';

/**
 * DEV-ONLY (`/__kit`): the one navigation system on EXAMPLE DATA. A module's header with its sections (every section a
 * module has, from lib/moduleNav.ts, with example counts), then the section's page tabs, which is the whole navigation
 * inside a module; and a record page's crumbs-only bar. Mounted by KitPreview and by the Logistics, money and Fleet
 * previews (one specimen per module). Nothing here reads state or calls an RPC.
 */
export function ModuleNavSpecimen({ module, initial, counts = {}, countWords = {}, urgent = {}, pageCounts = {}, fix = {}, meta, actions }: {
    module: ModuleKey;
    initial?: string;
    /** Per section key: what waits there (example). */
    counts?: Readonly<Record<string, number>>;
    /** Per section key: what the count counts ("open"), drawn in its pill. */
    countWords?: Readonly<Record<string, string>>;
    /** Per section key: the count is work waiting on the viewer (amber); otherwise a quiet count. */
    urgent?: Readonly<Record<string, boolean>>;
    /** Per `section.page` key: what waits on a page tab (example). */
    pageCounts?: Readonly<Record<string, number>>;
    fix?: Readonly<Record<string, boolean>>;
    meta?: ReactNode;
    actions?: ReactNode;
}) {
    const def = MODULE_NAV[module];
    const [sectionKey, setSectionKey] = useState(initial ?? def.sections[0].key);
    const [pages, setPages] = useState<Record<string, string>>({});
    const section = def.sections.find((s) => s.key === sectionKey) ?? def.sections[0];
    const pageKey = pages[section.key] ?? section.pages[0].key;
    const page = section.pages.find((p) => p.key === pageKey) ?? section.pages[0];
    return (
        <div className="overflow-hidden rounded-xl border border-line bg-ground" data-kit-nav={module}>
            <ModuleHeader
                heading={false}
                icon={def.icon}
                title={def.label}
                meta={meta}
                actions={actions}
                sectionsLabel={`${def.label} (example)`}
                sections={def.sections.map((s) => ({
                    key: s.key, label: s.label, icon: s.icon, purpose: s.purpose, startsGroup: s.startsGroup,
                    count: counts[s.key], countWord: countWords[s.key], urgent: urgent[s.key], fix: fix[s.key], current: s.key === section.key, onSelect: () => setSectionKey(s.key),
                }))}
            />
            <div className="flex flex-col gap-4 px-4 py-4 md:px-8 md:py-5">
                {section.pages.length > 1 && (
                    <TabStrip
                        aria-label={`${section.label} pages (example)`}
                        items={section.pages.map((p) => {
                            const n = pageCounts[`${section.key}.${p.key}`];
                            return n ? { key: p.key, label: p.label, badge: n, tone: 'warn' as const } : { key: p.key, label: p.label };
                        })}
                        value={page.key}
                        onChange={(k) => setPages((was) => ({ ...was, [section.key]: k }))}
                    />
                )}
                <div className="rounded-[11px] border border-dashed border-line px-4 py-6 text-[12.5px] text-mute">
                    {section.pages.length > 1 ? `${section.label}, ${page.label}` : section.label} (example content)
                </div>
            </div>
        </div>
    );
}

/** The general block on /__kit: a module with sections and page tabs, a module with one section, and a record page. */
export default function KitPreviewNav() {
    return (
        <div className="flex flex-col gap-10 px-6 py-10" data-kit-nav-preview="">
            <div>
                <MonoLabel size="md" tone="accent">Navigation</MonoLabel>
                <h2 className="mt-2 font-sans text-[22px] font-bold tracking-tight text-ink">Module header, sections, page tabs</h2>
                <p className="mt-1.5 text-[12.5px] text-mute">Example data.</p>
            </div>
            <section className="flex flex-col gap-3.5">
                <MonoLabel as="h3" size="sm" tone="faint">ModuleHeader · sections, then a section&apos;s page tabs</MonoLabel>
                <ModuleNavSpecimen
                    module="logistics"
                    initial="warehouse"
                    counts={{ quartermaster: 6, warehouse: 3, blueprints: 4 }}
                    urgent={{ quartermaster: true }}
                    pageCounts={{ 'warehouse.withdrawals': 3, 'quartermaster.requests': 6, 'blueprints.requests': 4 }}
                    meta="3 places · 11,480 SCU held"
                    actions={<ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />}>Add stock</ActionButton>}
                />
            </section>
            <section className="flex flex-col gap-3.5">
                <MonoLabel as="h3" size="sm" tone="faint">ModuleHeader · one section draws no row</MonoLabel>
                <div className="overflow-hidden rounded-xl border border-line">
                    <ModuleHeader heading={false} icon="fa-book-open" title="Wiki" sectionsLabel="Wiki (example)" sections={[{ key: 'pages', label: 'Pages', icon: 'fa-file-lines', current: true, onSelect: () => undefined }]} />
                </div>
            </section>
            <section className="flex flex-col gap-3.5">
                <MonoLabel as="h3" size="sm" tone="faint">PageBar · a record page: crumbs only, the way back first</MonoLabel>
                <div className="overflow-hidden rounded-xl border border-line">
                    <PageBar
                        heading={false}
                        icon="fa-truck-ramp-box"
                        crumbs={[{ label: 'Logistics', onClick: () => undefined }, { label: 'Quartermaster', onClick: () => undefined }, { label: 'Q-Record · M. Sovik' }]}
                        actions={<ActionButton variant="ghost" size="sm">Issue kit</ActionButton>}
                    />
                </div>
            </section>
        </div>
    );
}
