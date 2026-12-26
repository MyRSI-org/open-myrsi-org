import React, { useId, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useModalActions } from '../../../../../contexts/useModalActions';
import { refusalText } from '../../../../../lib/voiceDock';
import { normalizeHexColor } from '../../../../../lib/color';
import { drawnColour, MARK_FLOOR } from '../../../../../lib/orgTheme';
import { useDocumentGround } from '../../../../../hooks/useDocumentGround';
import type { DiscordRole, Rank, Role } from '../../../../../types';
import { ActionButton, Field, MonoLabel, RankInsignia, Select } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { grouped } from '../shell/consoleNav';
import { mappableSets, mappedCount, mappingRefusal } from './connectionsModel';

/**
 * 1j's DISCORD ROLES → THIS ORG: each role in the org's Discord server, mapped to a rank and, for those who may hand
 * one out, a permission set. Event-driven and both ways, said as it is: a rank or set changed here moves the
 * member's Discord roles to match; a sync reads the other way (the first mapped role a member holds sets their rank;
 * a mapped set can raise theirs, never lower it). No unit mapping and no schedule — neither exists.
 *
 * The set column is drawn only for holders of admin:user:update_role, because the server judges a set mapping like
 * assigning the set by hand (assertCanAssignRole) — and a role already mapped to a set is shown as words to anyone
 * else, since changing its rank carries that set too. The sets offered leave out the Client set (by its ROLE ID)
 * and the Admin set (connectionsModel.mappableSets); a refusal is said on the card in words.
 */
export default function RoleMapping() {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { syncedDiscordRoles = [], ranks = [], roles = [], rankMappings = {}, roleMappings = {}, syncDiscordRoles, updateRankMapping } = useMembers();
    const { setIsSyncUsersModalOpen } = useModalActions();
    const [fetching, setFetching] = useState(false);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const canSets = hasPermission('admin:user:update_role');
    const sets = canSets ? mappableSets(roles, orgMeta?.clientRoleId) : null;
    const ladder = [...ranks].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));

    const fetchRoles = async () => {
        setFetching(true);
        setFetchError(null);
        try {
            await syncDiscordRoles();
        } catch (e) {
            setFetchError(refusalText(e, 'The server’s roles didn’t come back. Try again.'));
        } finally {
            setFetching(false);
        }
    };

    const count = mappedCount(syncedDiscordRoles, rankMappings, roleMappings);
    // Someone who may not hand out a set sees a role that does as words, locked: say why once, here.
    const anyLocked = sets === null && syncedDiscordRoles.some((r) => !!roleMappings[r.id]);
    return (
        <section aria-label="Discord roles" className="flex flex-col gap-3" data-testid="role-mapping">
            <div className="flex items-center gap-3">
                <MonoLabel as="h2" size="xs" tone="accent" className="flex flex-1 items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Discord roles → this org</MonoLabel>
                {syncedDiscordRoles.length > 0 && (
                    <MonoLabel size="xs" tone="dim" data-testid="mapped-count">{`${grouped(count)} mapped`}</MonoLabel>
                )}
            </div>
            <p className="max-w-[640px] text-[13px] leading-[1.55] text-ink-2 text-pretty">
                When someone’s rank or permission set changes here, the bot gives them the matching Discord role and takes the old one away.
                A sync works the other way: the first mapped role a member holds sets their rank. A mapped permission set can only raise it.
                {anyLocked && ' A role that hands out a permission set is changed only by someone holding admin:user:update_role.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
                <ActionButton variant="ghost" size="sm" loading={fetching} onClick={() => { void fetchRoles(); }} className="max-md:min-h-11" icon={<i className="fa-solid fa-rotate text-[11px]" aria-hidden="true" />}>
                    Fetch server roles
                </ActionButton>
                <ActionButton variant="ghost" size="sm" onClick={() => setIsSyncUsersModalOpen(true)} className="max-md:min-h-11" icon={<i className="fa-solid fa-users-gear text-[11px]" aria-hidden="true" />}>
                    Sync all members
                </ActionButton>
            </div>
            {fetchError && <p role="alert" className="text-[12.5px] text-risk">{fetchError}</p>}
            {syncedDiscordRoles.length === 0 ? (
                <p className="text-[13px] text-mute" data-testid="no-roles">No roles fetched yet. Fetch your server’s roles to map them.</p>
            ) : (
                <div className="@container">
                    <ul className="grid grid-cols-1 items-start gap-2 @min-[36rem]:grid-cols-2" aria-label="Discord roles and what they map to">
                        {syncedDiscordRoles.map((role) => (
                            <MappingCard
                                key={role.id}
                                role={role}
                                ladder={ladder}
                                sets={sets}
                                allRoles={roles}
                                rankId={rankMappings[role.id] ?? ''}
                                setId={roleMappings[role.id] ?? ''}
                                onSave={updateRankMapping}
                            />
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}

function MappingCard({ role, ladder, sets, allRoles, rankId, setId, onSave }: {
    role: DiscordRole;
    ladder: readonly Rank[];
    sets: readonly Role[] | null;
    allRoles: readonly Role[];
    rankId: string;
    setId: string;
    onSave: (discordRoleId: string, rankId: string, roleId?: string) => Promise<void>;
}) {
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const regionId = useId();
    const ground = useDocumentGround();
    const rank = ladder.find((r) => String(r.id) === rankId) ?? null;
    const rankName = rank?.name ?? null;
    const setName = allRoles.find((r) => String(r.id) === setId)?.name ?? null;
    // A role mapped to a set the viewer may not hand out: words only, since changing its rank would carry that set.
    const locked = setId !== '' && sets === null;

    const save = async (nextRank: string, nextSet: string) => {
        setBusy(true);
        setError(null);
        try {
            await onSave(role.id, nextRank, nextSet);
        } catch (e) {
            setError(mappingRefusal(refusalText(e, 'That mapping was not saved. Try again.')));
        } finally {
            setBusy(false);
        }
    };

    const mapped = rankName !== null || setName !== null;
    const words = mapped ? [rankName, setName].filter(Boolean).join(' · ') : 'Not mapped';
    const name = `@${role.name}`;
    // The role's own colour, as Discord data, drawn for the ground the page wears (lib/orgTheme.ts drawnColour); Discord's
    // "no colour" is all zeros, and the dot then stays a quiet line.
    const colour = normalizeHexColor(role.color);
    const dot = colour !== null && colour.slice(1) !== '000000' ? { background: drawnColour(colour, ground, MARK_FLOOR) ?? colour } : undefined;
    const line = (
        <>
            <span aria-hidden="true" className="size-2 flex-none rounded-full bg-line-strong" style={dot} />
            <span className="min-w-0 truncate font-mono text-[12.5px] text-ink">{name}</span>
            <i className="fa-solid fa-arrow-right flex-none text-[9px] text-faint" aria-hidden="true" />
            <RankInsignia src={rank?.iconUrl} size="xs" />
            <span className={cx('min-w-0 flex-1 truncate text-[12.5px]', mapped ? 'font-semibold text-ink-2' : 'text-dim')} data-testid="mapping-words">{words}</span>
        </>
    );
    // 1j's compact card: the role, an arrow and what it maps to (36px at desktop as drawn, 44px targets on a phone).
    // Opening it gives the two selects.
    return (
        <li className={cx('rounded-[10px] border bg-panel', open ? 'border-line-strong' : 'border-line')} data-testid={`mapping-${role.id}`}>
            {locked ? (
                <div className="flex min-h-11 items-center gap-2.5 px-3.5 py-2.5 md:min-h-9 md:py-2" title="It hands out a permission set, so changing it needs admin:user:update_role.">
                    {line}
                    <i className="fa-solid fa-lock flex-none text-[10px] text-faint" aria-hidden="true" />
                </div>
            ) : (
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={regionId}
                    aria-label={`${name}: ${words}. Change`}
                    onClick={() => setOpen((o) => !o)}
                    className="flex min-h-11 w-full items-center gap-2.5 rounded-[10px] px-3.5 py-2.5 text-left transition-[background-color] duration-150 hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line md:min-h-9 md:py-2"
                >
                    {line}
                    <i className={cx('fa-solid fa-chevron-down flex-none text-[10px] text-dim transition-transform duration-200', open && 'rotate-180')} aria-hidden="true" />
                </button>
            )}
            {open && !locked && (
                <div id={regionId} className="flex flex-wrap items-end gap-2.5 border-t border-line-2 px-3.5 py-3 animate-rise">
                    <Field label="Rank" className="w-[150px]">
                        <Select value={rankId} disabled={busy} onChange={(e) => { void save(e.target.value, setId); }}>
                            <option value="">No rank</option>
                            {ladder.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
                        </Select>
                    </Field>
                    {sets !== null && (
                        <Field label="Permission set" className="w-[150px]">
                            <Select value={setId} disabled={busy} onChange={(e) => { void save(rankId, e.target.value); }}>
                                <option value="">No set</option>
                                {/* A set mapped before it was offered here (the Admin set): said as what is saved, never as "No set". */}
                                {setId !== '' && !sets.some((r) => String(r.id) === setId) && <option value={setId} disabled>{setName ?? 'A set not offered here'}</option>}
                                {sets.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
                            </Select>
                        </Field>
                    )}
                </div>
            )}
            {error && <p role="alert" className="px-3.5 pb-2.5 text-[12px] leading-[1.45] text-risk">{error}</p>}
        </li>
    );
}
