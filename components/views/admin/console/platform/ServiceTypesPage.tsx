import React, { useMemo, useRef, useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { refusalText } from '../../../../../lib/voiceDock';
import { MARK_FLOOR, pickedColour } from '../../../../../lib/orgTheme';
import { useDocumentGround } from '../../../../../hooks/useDocumentGround';
import type { ServiceTypeConfig } from '../../../../../types';
import {
    ActionButton, Chip, FilterBar, Pager, RowTable, usePagedRows, usePageSize, type BarFacet, type Column,
} from '../../../../shared/ui';
import ConsolePage from '../shell/ConsolePage';
import { grouped } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';
import ServiceTypeDialog from './ServiceTypeDialog';
import { statusWord } from './serviceTypesModel';

/**
 * Platform › Service types (was the v15 ServiceTypesManagementTab under LegacyMount). The Platform card counts them ("11
 * service types 2 hidden"), so the page is the Links list at its density; the kit FilterBar (search, Status) and Pager over
 * one RowTable, A to Z. Each row: the glyph in its colour, the name and description, the Discord channel its new requests
 * post to (or the default one), and whether it is offered on the new-request form or hidden from it. New service type and
 * Edit open ServiceTypeDialog; Delete confirms and says the server's words when refused. Opens on admin:config:servicetypes,
 * the permission all three writes sit on.
 */
const ICON_BUTTON = 'inline-flex size-8 max-md:size-11 items-center justify-center rounded-lg text-mute transition-[color,background-color] duration-150 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

type Status = 'Offered' | 'Hidden';

export default function ServiceTypesPage({ page }: ConsolePageRenderProps) {
    const { serviceTypes = [], deleteServiceType } = useConfig();
    const { confirm } = useNotification();
    const [search, setSearch] = useState('');
    const [status, setStatus] = useState<Status | null>(null);
    // null: no dialog; 'new'; or the type being edited.
    const [editing, setEditing] = useState<ServiceTypeConfig | 'new' | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [pageSize, setPageSize] = usePageSize('console.servicetypes');
    const headRef = useRef<HTMLHeadingElement>(null);
    // The glyph's stored colour drawn for the ground the page wears (lib/orgTheme.ts pickedColour).
    const ground = useDocumentGround();

    const sorted = useMemo(() => [...serviceTypes].sort((a, b) => a.name.localeCompare(b.name)), [serviceTypes]);
    const term = search.trim().toLowerCase();
    const matchesSearch = (t: ServiceTypeConfig) => !term || [t.name, t.description].some((v) => (v ?? '').toLowerCase().includes(term));
    const shown = sorted.filter((t) => matchesSearch(t) && (status === null || statusWord(t) === status));
    const forStatus = sorted.filter(matchesSearch);
    const hidden = sorted.filter((t) => !t.isActive).length;
    const facets: BarFacet[] = [{
        key: 'status', name: 'Status', icon: 'fa-eye', value: status, anyCount: forStatus.length,
        options: (['Offered', 'Hidden'] as const).map((s) => ({ value: s, label: s, count: forStatus.filter((t) => statusWord(t) === s).length })),
        onChange: (v) => setStatus(v === null ? null : (String(v) as Status)),
    }];
    const clearAll = () => { setSearch(''); setStatus(null); };
    const narrowed = term !== '' || status !== null;
    const paged = usePagedRows(shown, pageSize, `${term}|${status ?? ''}`);

    const remove = async (t: ServiceTypeConfig) => {
        const ok = await confirm({
            title: `Delete ${t.name}?`,
            message: 'It comes off the new-request form. Requests already filed keep its name and show a plain icon.',
            confirmText: 'Delete',
            variant: 'danger',
        });
        if (!ok) return;
        setRefusal(null);
        try {
            await deleteServiceType(t.id);
        } catch (e) {
            setRefusal(`${t.name} was not deleted. ${refusalText(e, 'Try again in a moment.')}`);
        }
    };

    const columns: Column<ServiceTypeConfig>[] = [
        {
            key: 'type',
            header: 'Service type',
            width: 'minmax(0,1fr)',
            phone: true,
            render: (t) => (
                <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-9 flex-none items-center justify-center rounded-lg border border-line bg-well" aria-hidden="true">
                        <i className={`${t.icon || 'fa-solid fa-list-check'} text-[14px]`} style={{ color: pickedColour(t.color, ground, MARK_FLOOR) ?? undefined }} />
                    </span>
                    <span className="min-w-0">
                        <span className="block truncate text-[13.5px] font-semibold text-ink" data-service-type-name={t.id}>{t.name}</span>
                        {t.description && <span className="block truncate text-[12px] text-mute">{t.description}</span>}
                    </span>
                </div>
            ),
        },
        {
            key: 'channel',
            header: 'Discord channel',
            width: '170px',
            hideBelow: 'lg',
            render: (t) => (t.discordChannelId
                ? <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-ink-2" title={t.discordChannelId}><i className="fa-brands fa-discord text-[11px] text-faint" aria-hidden="true" />{`…${t.discordChannelId.slice(-4)}`}</span>
                : <span className="text-[12.5px] text-mute">Default channel</span>),
        },
        {
            key: 'status',
            header: 'Status',
            width: '110px',
            hideBelow: 'md',
            render: (t) => <Chip tone={t.isActive ? 'ok' : 'neutral'} dot data-service-type-status={t.id}>{statusWord(t)}</Chip>,
        },
        {
            key: 'actions',
            header: '',
            width: '88px',
            align: 'end',
            phone: true,
            render: (t) => (
                <div className="flex justify-end gap-1">
                    <button type="button" className={ICON_BUTTON} onClick={() => setEditing(t)} aria-label={`Edit ${t.name}`}>
                        <i className="fa-solid fa-pen text-[12px]" aria-hidden="true" />
                    </button>
                    <button type="button" className={`${ICON_BUTTON} hover:text-risk`} onClick={() => { void remove(t); }} aria-label={`Delete ${t.name}`}>
                        <i className="fa-solid fa-trash-can text-[12px]" aria-hidden="true" />
                    </button>
                </div>
            ),
        },
    ];

    return (
        <ConsolePage
            page={page}
            explainer="What clients and members can ask for. A hidden type stays on the requests already filed."
            meta={sorted.length > 0 ? `${grouped(sorted.length)} ${sorted.length === 1 ? 'type' : 'types'}${hidden > 0 ? ` · ${grouped(hidden)} hidden` : ''}` : undefined}
            actions={(
                <ActionButton variant="primary" size="sm" onClick={() => setEditing('new')} className="max-md:min-h-11" icon={<i className="fa-solid fa-plus text-[11px]" aria-hidden="true" />} data-testid="service-type-new">
                    New service type
                </ActionButton>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="service-types-page">
                {sorted.length > 0 && (
                    <FilterBar
                        label="Filter service types"
                        search={{ value: search, onChange: setSearch, placeholder: 'Name or description', label: 'Search service types' }}
                        facets={facets}
                        count={{ shown: shown.length, total: sorted.length, noun: 'types', nounOne: 'type', narrowedOnly: true }}
                        onClearAll={clearAll}
                    />
                )}
                {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="service-type-delete-refusal">{refusal}</p>}
                <h2 ref={headRef} tabIndex={-1} className="sr-only">
                    {paged.total > 0 ? `Service types ${grouped(paged.from)} to ${grouped(paged.to)} of ${grouped(paged.total)}` : 'Service types'}
                </h2>
                {shown.length === 0 ? (
                    <div className="rounded-[12px] border border-line bg-panel px-6 py-10 text-center">
                        <p className="text-[13px] text-dim">{narrowed ? 'No service type matches these filters.' : 'No service types yet.'}</p>
                        {narrowed && <ActionButton variant="link" size="sm" className="mt-2 max-md:min-h-11" onClick={clearAll}>Clear filters</ActionButton>}
                    </div>
                ) : (
                    <>
                        <div key={paged.page} className="animate-rise">
                            <RowTable<ServiceTypeConfig> caption="Service types" columns={columns} rows={paged.rows} rowKey={(t) => String(t.id)} />
                        </div>
                        <Pager
                            page={paged.page}
                            pages={paged.pages}
                            total={paged.total}
                            noun="types"
                            nounOne="type"
                            onPage={paged.setPage}
                            size={pageSize}
                            onSize={setPageSize}
                            focusRef={headRef}
                            label="Service type pages"
                        />
                    </>
                )}
            </div>
            {editing !== null && <ServiceTypeDialog type={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
        </ConsolePage>
    );
}
