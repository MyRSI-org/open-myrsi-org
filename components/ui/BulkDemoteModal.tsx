import React, { useMemo, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useMembers } from '../../contexts/MembersContext';
import apiService from '../../services/apiService';
import { User } from '../../types';
import { useNotification } from '../../contexts/NotificationContext';
import MemberChip from '../shared/ui/surface/MemberChip';
import { toChipData } from '../../lib/memberChip';
import { ActionButton, Modal, Select, TextInput } from '../shared/ui';
import { refusalWords } from '../shared/ui/surface/refusalWords';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import MemberPickEmpty from '../shared/MemberPickEmpty';
import { rosterUnread } from '../shared/rosterUnread';

interface Props {
    memberCount: number;
    memberLimit: number;
    onClose: () => void;
}

type SortKey = 'recent' | 'oldest' | 'rank' | 'name';

/**
 * Admin-driven bulk demote-to-Client modal. Surfaced from the over-cap
 * grace banner and the post-grace admin lockout. Lets the admin pick the
 * users to demote with a counter showing how many more they need to
 * select to fit under their tier's member cap.
 *
 * Intentionally excludes the actor and any other Admins from the list —
 * `assertCanAssignRole` blocks Admin-on-Admin demotions on the server,
 * but filtering client-side keeps the UI honest.
 *
 * Submission: two-step (select → confirm) to mitigate the foot-gun of
 * accidentally demoting too many staff. After success, dispatches a
 * full data refresh and closes.
 */
const BulkDemoteModal: React.FC<Props> = ({ memberCount, memberLimit, onClose }) => {
    const { currentUser } = useAuth();
    const { refreshMainState } = useData();
    const { allUsers: users, rosterState } = useMembers();
    const { addToast } = useNotification();
    const discardQuestion = useDiscardQuestion();

    const [selected, setSelected] = useState<Set<number>>(() => new Set());
    const [search, setSearch] = useState('');
    const [sortKey, setSortKey] = useState<SortKey>('recent');
    const [confirming, setConfirming] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    const overBy = Math.max(0, memberCount - memberLimit);

    // Demote candidates: anyone in the org who isn't already a Client and
    // isn't an Admin (server enforces this too — frontend filtering is for UX).
    // The actor is also excluded — admins can't demote themselves through
    // this tool.
    const candidates = useMemo<User[]>(() => {
        return (users || []).filter(u =>
            u.role !== 'Client' &&
            u.role !== 'Admin' &&
            u.id !== currentUser?.id
        );
    }, [users, currentUser?.id]);

    const filtered = useMemo(() => {
        const term = search.trim().toLowerCase();
        let list = candidates;
        if (term) {
            list = list.filter(u =>
                u.name.toLowerCase().includes(term) ||
                u.rsiHandle?.toLowerCase().includes(term)
            );
        }
        const sorted = [...list];
        switch (sortKey) {
            case 'recent':
                sorted.sort((a, b) =>
                    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
                );
                break;
            case 'oldest':
                sorted.sort((a, b) =>
                    new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
                );
                break;
            case 'rank':
                // Lower sortOrder value = lower in chain of command. Sort
                // ascending (lowest rank first) since those are usually the
                // safer demote targets.
                sorted.sort((a, b) => (a.rank?.sortOrder ?? 999) - (b.rank?.sortOrder ?? 999));
                break;
            case 'name':
                sorted.sort((a, b) => a.name.localeCompare(b.name));
                break;
        }
        return sorted;
    }, [candidates, search, sortKey]);

    const remainingToFit = Math.max(0, overBy - selected.size);

    const toggle = (id: number) => {
        setSelected(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const submit = async () => {
        if (selected.size === 0) return;
        setSubmitting(true);
        setError('');
        try {
            const res = await apiService.rpc('admin:bulk_demote_to_client', {
                targetUserIds: Array.from(selected),
            });
            const data = (res as { data?: { updated?: number; skipped?: number } } | null)?.data ?? (res as { updated?: number; skipped?: number } | null);
            const updated = data?.updated ?? 0;
            const skipped = data?.skipped ?? 0;
            // `main` carries the roster's new roles and the orgMeta that clears the grace banner; the actor is never among
            // those demoted, so their own session has nothing to re-read.
            await refreshMainState();
            const msg = skipped > 0
                ? `Demoted ${updated} (${skipped} skipped)`
                : `Demoted ${updated} member${updated === 1 ? '' : 's'} to Client.`;
            addToast(msg, <i className="fa-solid fa-circle-check" />, '', { variant: 'success' });
            onClose();
        } catch (e: unknown) {
            setError(refusalWords(e, 'Bulk demote failed.'));
            setSubmitting(false);
        }
    };

    const footer = !confirming ? (
        <>
            <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={onClose}>Cancel</ActionButton>
            <ActionButton variant="primary" size="md" className="max-md:min-h-11" disabled={selected.size === 0} onClick={() => setConfirming(true)}>Review and demote</ActionButton>
        </>
    ) : (
        <>
            <ActionButton variant="ghost" size="md" className="max-md:min-h-11" disabled={submitting} onClick={() => setConfirming(false)}>Back</ActionButton>
            <ActionButton variant="danger" size="md" className="max-md:min-h-11" loading={submitting} onClick={() => { void submit(); }}>{`Demote ${selected.size} to Client`}</ActionButton>
        </>
    );

    return (
        <Modal
            open
            onClose={onClose}
            size="wide"
            tone="warn"
            title="Demote members to Client"
            consequence={`${overBy} over the cap · ${memberCount} of ${memberLimit} members`}
            dirty={selected.size > 0}
            confirmDiscard={discardQuestion}
            busy={submitting}
            refusal={confirming && error ? error : null}
            footer={footer}
        >
            {!confirming ? (
                <div className="flex flex-col gap-3">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                        <TextInput
                            type="search"
                            autoComplete="off"
                            aria-label="Search by name or RSI handle"
                            placeholder="Search by name or RSI handle"
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            className="flex-1"
                        />
                        <Select aria-label="Order" value={sortKey} onChange={e => setSortKey(e.target.value as SortKey)} className="sm:w-auto">
                            <option value="recent">Newest first</option>
                            <option value="oldest">Oldest first</option>
                            <option value="rank">Rank (lowest first)</option>
                            <option value="name">Name (A to Z)</option>
                        </Select>
                    </div>
                    {rosterUnread(rosterState, users.length) ? (
                        <div className="px-2 py-4"><MemberPickEmpty testId="bulk-demote-unread" /></div>
                    ) : filtered.length === 0 ? (
                        <p className="px-2 py-10 text-center text-[13px] text-mute">No demotable users match this filter.</p>
                    ) : (
                        <ul className="divide-y divide-line-2 rounded-lg border border-line">
                            {filtered.map(u => {
                                const isSelected = selected.has(u.id);
                                return (
                                    <li
                                        key={u.id}
                                        onClick={() => toggle(u.id)}
                                        className={`flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors ${isSelected ? 'bg-warn/10' : 'hover:bg-ghost'}`}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={isSelected}
                                            onChange={() => toggle(u.id)}
                                            onClick={e => e.stopPropagation()}
                                            aria-label={`Pick ${u.name}`}
                                            className="size-4 accent-warn"
                                        />
                                        {/* The row toggles the pick: the chip carries no link and no peek. */}
                                        <MemberChip
                                            userId={u.id}
                                            person={toChipData(u)}
                                            density="row"
                                            link="none"
                                            peek={false}
                                            className="flex-1"
                                            meta={[u.role, u.rank?.name, u.unit?.name].filter(Boolean).join(' · ')}
                                        />
                                        <span className="shrink-0 font-mono text-[10.5px] uppercase tracking-[0.14em] text-faint">
                                            {new Date(u.createdAt).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: '2-digit' })}
                                        </span>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    <p className="text-[12.5px] text-ink-2" role="status">
                        {selected.size > 0 ? (
                            <>
                                <strong className="text-ink">{selected.size}</strong> selected.
                                {remainingToFit > 0
                                    ? <span className="text-warn">{` Demote ${remainingToFit} more to fit under your ${memberLimit}-member cap.`}</span>
                                    : <span className="text-ok"> Selection clears the over-cap state.</span>}
                            </>
                        ) : (
                            <span className="text-mute">{`Demote ${overBy} ${overBy === 1 ? 'member' : 'members'} to Client to fit under your ${memberLimit}-member cap.`}</span>
                        )}
                    </p>
                </div>
            ) : (
                <div className="flex flex-col gap-4">
                    <div className="rounded-lg border border-warn/40 bg-warn/10 p-4">
                        <p className="text-[13px] text-ink">
                            You are about to demote <strong className="text-warn">{selected.size}</strong> {selected.size === 1 ? 'user' : 'users'} to the <strong className="text-accent">Client</strong> role.
                        </p>
                        <p className="mt-2 text-[12.5px] text-ink-2">
                            Demoted users lose Member-tier access immediately. They can be re-promoted later through the Admin panel one at a time.
                        </p>
                    </div>
                    <ul className="divide-y divide-line-2 overflow-hidden rounded-lg border border-line">
                        {Array.from(selected).map(id => {
                            const u = candidates.find(c => c.id === id);
                            if (!u) return null;
                            return (
                                <li key={id} className="flex items-center gap-3 bg-well px-4 py-2.5">
                                    <MemberChip userId={u.id} person={toChipData(u)} density="inline" link="none" peek={false} />
                                    <span className="ml-auto text-[12px] text-mute">{u.role}</span>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
        </Modal>
    );
};

export default BulkDemoteModal;
