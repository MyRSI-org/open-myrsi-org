import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { RolesOverview } from '../../../../../types';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { ActionButton, Chip, RowTable, type Column } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import { grouped } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';
import SetDetailsDialog from './SetDetailsDialog';
import SetEditor from './SetEditor';
import { idOfItem } from './personItem';
import { refusalWords } from './refusal';
import { setsInOrder, systemSetIds } from './peopleModel';
import { openRosterWith } from './rosterState';

/**
 * People › Permission sets (1h, the list; the editor is `item=<setId>`). They live in People with the roster they apply
 * to; the console calls them permission SETS, never roles.
 *
 * Each set's name, what it is for, "{n} of {catalogue}" permissions and how many hold it. The four system sets carry
 * SYSTEM; and no edit, rename or delete; there is no Owner set. A custom set may be deleted while nobody holds it; a held
 * one says so on its row with the way out, and the server still refuses one held since the list was read, in its words.
 */
export const CLIENT_SET_SENTENCE = 'The client permission set can’t be given member powers, because clients don’t count against your member capacity.';

type Overview = { status: 'loading' } | { status: 'ok'; data: RolesOverview } | { status: 'error' };
type SetRow = RolesOverview['roles'][number];

export default function SetsPage({ page, item }: ConsolePageRenderProps) {
    const id = idOfItem(item);
    if (id !== null) return <SetEditor setId={id} />;
    return <SetsList page={page} />;
}

const ICON_BUTTON = 'inline-flex size-8 max-md:size-11 items-center justify-center rounded-md text-dim hover:text-ink hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

function SetsList({ page }: { page: ConsolePageRenderProps['page'] }) {
    const { roles, allUsers, getRolesOverview, deleteRole } = useMembers();
    const { confirm, addToast } = useNotification();
    const { setItem, open } = useConsoleAddress();
    const ctx = useViewGateContext();
    const [overview, setOverview] = useState<Overview>({ status: 'loading' });
    const [tick, setTick] = useState(0);
    const [editing, setEditing] = useState<SetRow | 'new' | null>(null);

    // Re-read when the sets or their holders move (a save emits reference_update; keyed on what the overview names of a
    // holder (who, which set, the name it shows), so a member's picture, duty or away changing reads nothing.
    const holders = useMemo(() => allUsers.map((u) => `${u.id}:${u.roleId}:${u.name}:${u.displayName ?? ''}:${u.departedAt ?? ''}`).join('|'), [allUsers]);
    useEffect(() => {
        let cancelled = false;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            try {
                const data = await getRolesOverview();
                if (!cancelled) setOverview(data && Array.isArray(data.roles) ? { status: 'ok', data } : { status: 'error' });
            } catch {
                if (!cancelled) setOverview({ status: 'error' });
            }
        })();
        return () => { cancelled = true; };
    }, [getRolesOverview, roles, holders, tick]);

    const retry = useCallback(() => setTick((t) => t + 1), []);

    // A held set's delete is blocked on its row, before any click, with the way out beside it: the roster filtered to the
    // set, where Change permission set moves them. Offered only to a viewer who can open Members.
    const canRoster = canOpenConsolePage('people.members', ctx);
    const moveHolders = (set: SetRow) => {
        openRosterWith({ set: set.id });
        open('people.members');
    };

    const remove = async (set: SetRow) => {
        // A held set has no Delete (its row says why); the confirm below says nobody holds it, which is only true at 0.
        if (set.holderCount > 0) return;
        const ok = await confirm({ title: `Delete ${set.name}?`, message: 'The set goes for good. Nobody holds it, so nobody loses anything.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        try {
            await deleteRole(set.id);
            addToast('Permission set deleted', null, '', { variant: 'success' });
            retry();
        } catch (e) {
            addToast('Not deleted', null, '', { variant: 'error', description: refusalWords(e, 'Try again.') });
        }
    };

    const catalogue = overview.status === 'ok' ? overview.data.catalogueSize : 0;
    const columns: Column<SetRow>[] = [
        // 1h's columns: the set takes about three fifths, the two counts sit read across under their headers (left, mono,
        // tabular — not pushed against the icons at the far edge), then the icons.
        {
            key: 'set',
            header: 'Permission set',
            width: 'minmax(0,1.6fr)',
            phone: true,
            render: (s) => (
                <span className="flex flex-col min-w-0 py-1 whitespace-normal">
                    <span className="flex flex-wrap items-center gap-2">
                        <span className="text-[13.5px] font-semibold text-ink">{s.name}</span>
                        {s.lock === 'client' ? <Chip size="sm" tone="warn">System · locked</Chip> : s.isSystem ? <Chip size="sm" tone="warn">System</Chip> : null}
                    </span>
                    <span className={cx('mt-0.5 text-[12px] leading-[1.45]', s.lock === 'client' ? 'text-mute' : 'text-dim')}>
                        {s.lock === 'client' ? CLIENT_SET_SENTENCE : (s.description || 'No description.')}
                    </span>
                    {!s.isSystem && s.holderCount > 0 && (
                        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-[1.45]" data-testid="set-delete-blocked">
                            <span className="text-ink-2">
                                <strong className="font-semibold text-ink">Blocked.</strong>
                                {` ${s.holderCount === 1 ? '1 member holds' : `${grouped(s.holderCount)} members hold`} ${s.name}.`}
                            </span>
                            {canRoster && (
                                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => moveHolders(s)}>
                                    {`Move ${grouped(s.holderCount)} ${s.holderCount === 1 ? 'holder' : 'holders'} in the roster`}
                                </ActionButton>
                            )}
                        </span>
                    )}
                </span>
            ),
        },
        {
            key: 'permissions',
            header: 'Permissions',
            width: 'minmax(120px,0.5fr)',
            render: (s) => (
                <span className="font-mono text-[12.5px] tabular-nums whitespace-nowrap text-ink-2">
                    {s.lock === 'client' ? `${grouped(s.grantCount)} fixed` : `${grouped(s.grantCount)} of ${grouped(catalogue)}`}
                </span>
            ),
        },
        {
            key: 'holders',
            header: 'Holders',
            width: 'minmax(64px,0.35fr)',
            phone: true,
            render: (s) => <span className="font-mono text-[12.5px] tabular-nums whitespace-nowrap text-ink-2">{grouped(s.holderCount)}</span>,
        },
        {
            key: 'actions',
            header: <span className="sr-only">Actions</span>,
            width: '112px',
            align: 'end',
            hideBelow: 'md',
            render: (s) => (
                <span className="inline-flex items-center justify-end gap-0.5">
                    {s.lock === 'client' ? (
                        <button type="button" className={ICON_BUTTON} aria-label={`See what ${s.name} can do`} onClick={() => setItem(String(s.id))}>
                            <i className="fa-solid fa-lock text-[12px] text-warn" aria-hidden="true" />
                        </button>
                    ) : (
                        <>
                            <button type="button" className={ICON_BUTTON} aria-label={`Edit ${s.name}'s permissions`} onClick={() => setItem(String(s.id))}>
                                <i className="fa-solid fa-key text-[12px]" aria-hidden="true" />
                            </button>
                            <button type="button" className={ICON_BUTTON} aria-label={`Rename ${s.name}`} onClick={() => setEditing(s)}>
                                <i className="fa-solid fa-pencil text-[12px]" aria-hidden="true" />
                            </button>
                            {!s.isSystem && s.holderCount === 0 && (
                                <button type="button" className={ICON_BUTTON} aria-label={`Delete ${s.name}`} onClick={() => { void remove(s); }}>
                                    <i className="fa-solid fa-trash-can text-[12px]" aria-hidden="true" />
                                </button>
                            )}
                        </>
                    )}
                </span>
            ),
        },
    ];

    return (
        <ConsolePage
            page={page}
            explainer="Every member holds exactly one permission set. A set is a list of permissions."
            actions={<ActionButton size="sm" icon={<i className="fa-solid fa-plus text-[11px]" />} className="max-md:min-h-11" onClick={() => setEditing('new')}>New permission set</ActionButton>}
            refreshKey={roles}
        >
            {overview.status === 'error' ? (
                <ConsoleUnavailable onRetry={retry} />
            ) : overview.status === 'loading' ? (
                <ConsoleSkeleton rows={6} />
            ) : (
                <RowTable<SetRow>
                    columns={columns}
                    rows={setsInOrder(overview.data.roles, systemSetIds(roles).admin)}
                    rowKey={(s) => String(s.id)}
                    caption="Permission sets"
                    onRowClick={(s) => setItem(String(s.id))}
                    rowClassName={() => 'h-auto min-h-14 py-2'}
                    emptyState="No permission sets yet."
                />
            )}
            {editing !== null && (
                <SetDetailsDialog
                    set={editing === 'new' ? null : { id: editing.id, name: editing.name, description: editing.description ?? undefined, is_system: editing.isSystem }}
                    onClose={() => { setEditing(null); retry(); }}
                />
            )}
        </ConsolePage>
    );
}
