import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../../../../contexts/AuthContext';
import { useData } from '../../../../../../contexts/DataContext';
import { useMembers } from '../../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import type { AwardRibbon, CommendationValueRow } from '../../../../../../lib/awards';
import { refusalText } from '../../../../../../lib/voiceDock';
import type { Certification, Commendation, SpecializationTag, User } from '../../../../../../types';
import AwardIcon from '../../../../../common/AwardIcon';
import { ribbonText } from '../../../../../common/awardRibbonSkin';
import AchievementImportExportModal from '../../../../../modals/AchievementImportExportModal';
import AwardCertificationModal from '../../../../../modals/AwardCertificationModal';
import AwardCommendationModal from '../../../../../modals/AwardCommendationModal';
import CertificationModal from '../../../../../modals/CertificationModal';
import CommendationModal from '../../../../../modals/CommendationModal';
import SpecializationModal from '../../../../../modals/SpecializationModal';
import {
    ActionButton, FilterBar, Pager, RowTable, TabStrip, usePagedRows, usePageSize, type Column,
} from '../../../../../shared/ui';
import ConsolePage from '../../shell/ConsolePage';
import { grouped } from '../../shell/consoleNav';
import { useConsoleAddress } from '../../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../../registry/types';
import {
    certificationRows, commendationRows, kindOfItem, refreshWords, specialisationRows, visibleKinds,
    type CredentialKind, type CredentialKindDef, type CredentialRow,
} from './credentialsModel';

/**
 * Structure › Credentials (was the v15 MemberAchievementsTab and its three sub-tabs under LegacyMount). The Structure card
 * names it "one catalogue with three kinds", so the page is Units' and Positions' density; the kinds as page tabs
 * (Certifications · Commendations · Specialisations, each only for the holder of its own permission, addressed by `item`),
 * then the kit FilterBar and Pager over one RowTable, A to Z. Each row: the award's picture or glyph, name and description,
 * the certificate's refresh interval or the commendation's worth (its own read, `admin:list_commendation_values`, made only
 * while that tab is on screen; Unavailable when it failed, never +0), and how many members hold it. New … is the header's;
 * Import or export its `more`; Award (only on the award permission its action sits on), Edit and Delete the row's. A delete
 * the server refuses (held, required by a position or a course, awarded) is said in its words. The editors and the award
 * and import dialogs are the existing ones.
 */
const ICON_BUTTON = 'inline-flex size-8 max-md:size-11 items-center justify-center rounded-lg text-mute transition-[color,background-color] duration-150 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

type Worth = { reputationValue: number; ribbon: AwardRibbon };
type Values = ReadonlyMap<number, CommendationValueRow> | 'loading' | 'unavailable';

/** What each commendation is worth, read for this tab alone and again when the catalogue moves. */
function useCommendationValues(on: boolean, catalogue: unknown): Values {
    const { rpcAction } = useData();
    const [values, setValues] = useState<Values>('loading');
    useEffect(() => {
        if (!on) return;
        let cancelled = false;
        void (async () => {
            try {
                const rows = await rpcAction('admin:list_commendation_values', {}) as CommendationValueRow[];
                if (!cancelled) setValues(Array.isArray(rows) ? new Map(rows.map((r) => [r.id, r])) : 'unavailable');
            } catch {
                if (!cancelled) setValues('unavailable');
            }
        })();
        return () => { cancelled = true; };
    }, [on, rpcAction, catalogue]);
    return values;
}

/** undefined while it reads, null when it could not be read (or has no row), else the worth. */
const worthIn = (values: Values, id: number): Worth | null | undefined => {
    if (values === 'loading') return undefined;
    if (values === 'unavailable') return null;
    const row = values.get(id);
    return row ? { reputationValue: row.reputationValue, ribbon: row.ribbon } : null;
};

function WorthCell({ worth }: { worth: Worth | null | undefined }) {
    if (worth === undefined) return <span className="text-[12px] text-faint" data-testid="commendation-worth-cell">…</span>;
    if (worth === null) return <span className="text-[12px] text-mute" data-testid="commendation-worth-cell">Unavailable</span>;
    return (
        <span className="inline-flex items-center gap-1.5 font-mono text-[12px] font-semibold tabular-nums text-ink" data-testid="commendation-worth-cell">
            <i className={`fa-solid fa-medal text-[11px] ${ribbonText(worth.ribbon)}`} aria-hidden="true" />
            {`+${grouped(worth.reputationValue)}`}
        </span>
    );
}

const NONE_CERTS: Certification[] = [];
const NONE_COMMENDS: Commendation[] = [];
const NONE_TAGS: SpecializationTag[] = [];
const NONE_USERS: User[] = [];

/** The dialog open on this page, if any. */
type Open =
    | { kind: 'edit'; of: CredentialKind; row: CredentialRow | null }
    | { kind: 'award'; of: CredentialKind; row: CredentialRow }
    | { kind: 'import'; def: CredentialKindDef };

export default function CredentialsPage({ page, item }: ConsolePageRenderProps) {
    const { hasPermission } = useAuth();
    const { setItem } = useConsoleAddress();
    const members = useMembers();
    const { deleteCertification, deleteCommendation, deleteSpecializationTag } = members;
    // Module-level empties: a fresh [] each render would re-run the values read for ever.
    const certifications = members.certifications ?? NONE_CERTS;
    const commendations = members.commendations ?? NONE_COMMENDS;
    const specializationTags = members.specializationTags ?? NONE_TAGS;
    // Counted over the roster once it has landed; until then, and where the read came back without it, no count.
    const roster = members.rosterState === 'loaded' ? members.allUsers ?? NONE_USERS : null;
    const { confirm } = useNotification();
    const kinds = visibleKinds(hasPermission);
    const def = kindOfItem(item, kinds);
    const values = useCommendationValues(def?.key === 'commendations', commendations);
    const [search, setSearch] = useState('');
    const [open, setOpen] = useState<Open | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [pageSize, setPageSize] = usePageSize('console.credentials');
    const headRef = useRef<HTMLHeadingElement>(null);

    // The React Compiler memoises this: no manual memo (it could not keep one beside `def`, which a dialog holds).
    const rows = (def?.key === 'certifications' ? certificationRows(certifications, roster)
        : def?.key === 'commendations' ? commendationRows(commendations, roster)
            : def?.key === 'specialisations' ? specialisationRows(specializationTags, roster) : [])
        .sort((a, b) => a.name.localeCompare(b.name));
    const term = search.trim().toLowerCase();
    const shown = term ? rows.filter((r) => r.name.toLowerCase().includes(term) || r.description.toLowerCase().includes(term)) : rows;
    const paged = usePagedRows(shown, pageSize, `${def?.key ?? ''}|${term}`);

    // The address follows what is drawn: a kind this viewer does not manage, or no kind at all, is put back to the one drawn.
    const drawnKey = def?.key ?? null;
    useEffect(() => {
        if (item !== null && drawnKey !== null && item !== drawnKey) setItem(drawnKey, { replace: true });
    }, [item, drawnKey, setItem]);

    // The frame opens this page on any of the three permissions; a viewer holding none sees nothing here.
    if (def === null) return null;
    const mayAward = def.awardPermission !== null && hasPermission(def.awardPermission);

    const switchTo = (key: string) => {
        setSearch('');
        setRefusal(null);
        setItem(key);
    };

    const remove = async (r: CredentialRow) => {
        if (!(await confirm({ title: `Delete ${r.name}?`, message: `The ${def.one} comes off the catalogue for good.`, confirmText: 'Delete', variant: 'danger' }))) return;
        setRefusal(null);
        try {
            if (def.key === 'certifications') await deleteCertification(r.id);
            else if (def.key === 'commendations') await deleteCommendation(r.id);
            else await deleteSpecializationTag(r.id);
        } catch (e) {
            setRefusal(refusalText(e, `${r.name} was not deleted. Try again in a moment.`));
        }
    };

    const columns: Column<CredentialRow>[] = [
        {
            key: 'name',
            header: def.title,
            width: 'minmax(0,1fr)',
            phone: true,
            render: (r) => (
                <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-9 flex-none items-center justify-center overflow-hidden rounded-lg border border-line bg-well text-ink-2">
                        <AwardIcon imageUrl={r.imageUrl} icon={r.icon} fallbackIcon={def.fallbackIcon} className="max-h-full max-w-full" alt={r.name} />
                    </span>
                    <span className="min-w-0">
                        <span className="block truncate text-[13.5px] font-semibold text-ink" data-credential-name={r.id}>{r.name}</span>
                        {r.description && <span className="block truncate text-[12px] text-mute">{r.description}</span>}
                    </span>
                </div>
            ),
        },
        ...(def.key === 'certifications' ? [{
            key: 'refresh', header: 'Refresh', width: '150px', hideBelow: 'md' as const,
            render: (r: CredentialRow) => <span className="text-[12.5px] text-ink-2" data-credential-refresh={r.id}>{refreshWords(r.refreshMonths)}</span>,
        }] : []),
        ...(def.key === 'commendations' ? [{
            key: 'worth', header: 'Member rep', width: '110px',
            render: (r: CredentialRow) => <WorthCell worth={worthIn(values, r.id)} />,
        }] : []),
        {
            key: 'held',
            header: def.heldHeader,
            width: '96px',
            numeric: true,
            hideBelow: 'md',
            render: (r) => <span className="font-mono text-[12px] tabular-nums text-ink-2" data-credential-held={r.id}>{r.held === null ? null : grouped(r.held)}</span>,
        },
        {
            key: 'actions',
            header: '',
            width: mayAward ? '124px' : '88px',
            align: 'end',
            phone: true,
            render: (r) => (
                <div className="flex justify-end gap-1">
                    {mayAward && (
                        <button type="button" className={ICON_BUTTON} onClick={() => setOpen({ kind: 'award', of: def.key, row: r })} aria-label={`Award ${r.name}`}>
                            <i className="fa-solid fa-user-plus text-[12px]" aria-hidden="true" />
                        </button>
                    )}
                    <button type="button" className={ICON_BUTTON} onClick={() => setOpen({ kind: 'edit', of: def.key, row: r })} aria-label={`Edit ${r.name}`}>
                        <i className="fa-solid fa-pen text-[12px]" aria-hidden="true" />
                    </button>
                    <button type="button" className={`${ICON_BUTTON} hover:text-risk`} onClick={() => { void remove(r); }} aria-label={`Delete ${r.name}`}>
                        <i className="fa-solid fa-trash-can text-[12px]" aria-hidden="true" />
                    </button>
                </div>
            ),
        },
    ];

    const tabs = kinds.length > 1 ? (
        <TabStrip ruled={false} value={def.key} onChange={switchTo} items={kinds.map((k) => ({ key: k.key, label: k.label }))} data-testid="credentials-tabs" />
    ) : undefined;

    const close = () => setOpen(null);
    const editing = open?.kind === 'edit' ? open : null;
    const awarding = open?.kind === 'award' ? open : null;

    return (
        <ConsolePage
            page={page}
            tabs={tabs}
            explainer={def.explainer}
            meta={rows.length > 0 ? `${grouped(rows.length)} ${rows.length === 1 ? def.one : def.many}` : undefined}
            actions={(
                <ActionButton variant="primary" size="sm" onClick={() => setOpen({ kind: 'edit', of: def.key, row: null })} className="max-md:min-h-11" icon={<i className="fa-solid fa-plus text-[11px]" aria-hidden="true" />} data-testid="credential-new">
                    {`New ${def.one}`}
                </ActionButton>
            )}
            more={[{ key: 'import', label: 'Import or export', icon: 'fa-arrow-right-arrow-left', onSelect: () => setOpen({ kind: 'import', def }), testId: 'credential-import-export' }]}
        >
            <div className="flex flex-col gap-5" data-testid="credentials-page" data-credential-kind={def.key}>
                {rows.length > 0 && (
                    <FilterBar
                        label={`Filter ${def.many}`}
                        search={{ value: search, onChange: setSearch, placeholder: 'Name or description', label: `Search ${def.many}` }}
                        count={{ shown: shown.length, total: rows.length, noun: def.many, nounOne: def.one, narrowedOnly: true }}
                        onClearAll={() => setSearch('')}
                    />
                )}
                {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="credential-refusal">{refusal}</p>}
                <h2 ref={headRef} tabIndex={-1} className="sr-only">
                    {paged.total > 0 ? `${def.label} ${grouped(paged.from)} to ${grouped(paged.to)} of ${grouped(paged.total)}` : def.label}
                </h2>
                {shown.length === 0 ? (
                    <div className="rounded-[12px] border border-line bg-panel px-6 py-10 text-center">
                        <p className="text-[13px] text-dim">{term ? `No ${def.one} matches “${search.trim()}”.` : `No ${def.many} yet.`}</p>
                        {term && <ActionButton variant="link" size="sm" className="mt-2 max-md:min-h-11" onClick={() => setSearch('')}>Clear search</ActionButton>}
                    </div>
                ) : (
                    <>
                        <div key={`${def.key}-${paged.page}`} className="animate-rise">
                            <RowTable<CredentialRow> caption={def.label} columns={columns} rows={paged.rows} rowKey={(r) => String(r.id)} />
                        </div>
                        <Pager
                            page={paged.page}
                            pages={paged.pages}
                            total={paged.total}
                            noun={def.many}
                            nounOne={def.one}
                            onPage={paged.setPage}
                            size={pageSize}
                            onSize={setPageSize}
                            focusRef={headRef}
                            label={`${def.label} pages`}
                        />
                    </>
                )}
            </div>

            {editing?.of === 'certifications' && <CertificationModal isOpen onClose={close} certification={editing.row?.source as Certification | undefined} />}
            {editing?.of === 'commendations' && (
                <CommendationModal
                    isOpen
                    onClose={close}
                    commendation={editing.row?.source as Commendation | undefined}
                    worth={editing.row ? worthIn(values, editing.row.id) ?? null : undefined}
                />
            )}
            {editing?.of === 'specialisations' && <SpecializationModal isOpen onClose={close} tag={editing.row?.source as SpecializationTag | undefined} />}
            {awarding?.of === 'certifications' && <AwardCertificationModal isOpen onClose={close} certification={awarding.row.source as Certification} />}
            {awarding?.of === 'commendations' && <AwardCommendationModal isOpen onClose={close} commendation={awarding.row.source as Commendation} />}
            {open?.kind === 'import' && <AchievementImportExportModal isOpen onClose={close} kind={open.def.importKind} />}
        </ConsolePage>
    );
}
