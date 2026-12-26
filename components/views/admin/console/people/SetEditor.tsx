import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { RoleChangeTest, RoleDetails, RoleEditorPermission, RolePermissionsPreview } from '../../../../../types';
import { useAuth, useFormatDate } from '../../../../../contexts/AuthContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { ActionButton, Banner, Chip, FilterBar, MemberChip, Modal, MonoLabel, Select } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import ConsolePage from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import { grouped } from '../shell/consoleNav';
import {
    IRREVERSIBLE_PERMISSIONS, categoriesOf, coveringRung, grantDiff, mayGrant, namesSentence, officeGrantWords, officeTestWords, permissionLabel, systemSetIds,
    testWords,
} from './peopleModel';
import { SET_CHANGED_WORDS, refusalBody, refusalCode, refusalWords } from './refusal';
import { CLIENT_SET_SENTENCE } from './SetsPage';

/**
 * The grid stays — it is the honest shape for the data — filtered, by category with All · None, each card the
 * catalogue's own label over the permission string. What it adds is what the old editor lacked: a running diff of what
 * the save changes (JUST ADDED / JUST REMOVED on the cards, arriving through @starting-style, and the rail's list), the
 * blast radius in NAMED people (MemberChips, "and {n} more", every name reachable), the zero-holder line (a save that
 * would leave a permission with nobody is refused, and said before the click), and a test on one member. Every part
 * comes from `admin:preview_role_permissions` / `admin:test_role_change`, recomputed by the save.
 *
 * What the editor OFFERS follows the server's escalation guard: a permission the set lacks is tickable only when the
 * editor's own set holds it exactly, or the editor holds the system Admin set; a set at or above the editor's own is
 * read-only, said in words. The guard is the server's and decides; a refusal (STALE_PREVIEW, ZERO_HOLDER, an
 * escalation) is said in words. A save takes effect at once (`user_update` refreshes every holder; the gate reads
 * permissions on every request).
 */
interface SetEditorProps {
    setId: number;
}

type Load<T> = { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error'; words: string };

const keyOf = (s: ReadonlySet<string>): string => [...s].sort().join('\n');


/** A hyphenated word kept whole on a narrow screen: "Quartermaster-General" never breaks at its hyphen. */
function keepHyphenated(words: string): React.ReactNode[] {
    let at = 0;
    return words.split(/(\s+)/).map((t) => {
        const from = at;
        at += t.length;
        return t.includes('-') ? <span key={from} className="whitespace-nowrap">{t}</span> : t;
    });
}

export default function SetEditor({ setId }: SetEditorProps) {
    const { currentUser } = useAuth();
    const { roles, members, clientRoleId, getRoleDetails, previewRolePermissions, testRoleChange, updateRolePermissions } = useMembers();
    const { addToast } = useNotification();
    const { setItem } = useConsoleAddress();
    const id = useId();

    const [load, setLoad] = useState<Load<RoleDetails>>({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);
    const [draft, setDraft] = useState<ReadonlySet<string>>(() => new Set());
    const [filter, setFilter] = useState('');
    const [editorGrants, setEditorGrants] = useState<Load<ReadonlySet<string>> | null>(null);
    const [tierProbe, setTierProbe] = useState<Load<boolean> | null>(null);
    const [preview, setPreview] = useState<Load<RolePermissionsPreview> | null>(null);
    const [testTarget, setTestTarget] = useState<number | null>(null);
    const [test, setTest] = useState<Load<RoleChangeTest> | null>(null);
    const [saving, setSaving] = useState(false);
    const [refusal, setRefusal] = useState<{ words: string; stale: boolean } | null>(null);
    const [sheet, setSheet] = useState(false);
    const [everyone, setEveryone] = useState(false);

    // The details: the set, the catalogue, its holders and the version a save is checked against.
    useEffect(() => {
        let cancelled = false;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            setLoad({ status: 'loading' });
            try {
                const data = await getRoleDetails(setId);
                if (cancelled) return;
                setLoad({ status: 'ok', data });
                setDraft(new Set(data.role.permissions));
                setRefusal(null);
                setPreview(null);
            } catch (e) {
                // The server's own words ("Could not check who holds these permissions."), never "not found".
                if (!cancelled) setLoad({ status: 'error', words: refusalWords(e, 'Couldn’t read this permission set.') });
            }
        })();
        return () => { cancelled = true; };
    }, [getRoleDetails, setId, attempt]);

    const details = load.status === 'ok' ? load.data : null;
    const locked = details !== null && (details.lock === 'client' || (typeof clientRoleId === 'number' && details.role.id === clientRoleId));
    const system = useMemo(() => systemSetIds(roles), [roles]);
    const editorIsAdmin = typeof currentUser?.roleId === 'number' && system.admin === currentUser.roleId;

    // The editor's own set's grants, exactly (the escalation guard reads role grants, never the ladder) — only when the
    // editor is not on the system Admin set, which may grant anything.
    useEffect(() => {
        if (editorIsAdmin || locked || details === null || typeof currentUser?.roleId !== 'number') return undefined;
        let cancelled = false;
        const mine = currentUser.roleId;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            try {
                const own = mine === details.role.id ? details : await getRoleDetails(mine);
                if (!cancelled) setEditorGrants({ status: 'ok', data: new Set(own.role.permissions) });
            } catch (e) {
                if (!cancelled) setEditorGrants({ status: 'error', words: refusalWords(e, 'Couldn’t read your own set.') });
            }
        })();
        return () => { cancelled = true; };
    }, [editorIsAdmin, locked, details, currentUser?.roleId, getRoleDetails]);

    // Is this set at or above the editor's own? The unchanged preview answers it (the tier half of the guard).
    useEffect(() => {
        if (editorIsAdmin || locked || details === null) return undefined;
        let cancelled = false;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            try {
                const p = await previewRolePermissions(details.role.id, details.role.permissions);
                if (!cancelled) setTierProbe({ status: 'ok', data: p.escalation.refused && p.escalation.reason === 'tier' });
            } catch (e) {
                if (!cancelled) setTierProbe({ status: 'error', words: refusalWords(e, 'Couldn’t check whether you can change this set.') });
            }
        })();
        return () => { cancelled = true; };
    }, [editorIsAdmin, locked, details, previewRolePermissions]);

    const base = useMemo<ReadonlySet<string>>(() => new Set(details?.role.permissions ?? []), [details]);
    const diff = useMemo(() => grantDiff(base, draft), [base, draft]);
    const changed = diff.added.length + diff.removed.length;
    const draftKey = keyOf(draft);
    const tierLocked = !editorIsAdmin && tierProbe?.status === 'ok' && tierProbe.data;
    // Editable only once the guard's answers are in: a set the editor may change, read, and their own grants known.
    const editable = details !== null && !locked && (editorIsAdmin || (tierProbe?.status === 'ok' && !tierProbe.data));
    const ownGrants = editorIsAdmin ? null : editorGrants?.status === 'ok' ? editorGrants.data : null;

    // The running diff, recomputed by the server a beat after the last change.
    useEffect(() => {
        if (!details || locked || changed === 0) return undefined;
        let cancelled = false;
        const perms = draftKey ? draftKey.split('\n') : [];
        const timer = window.setTimeout(() => {
            void (async () => {
                if (cancelled) return;
                setPreview((p) => (p?.status === 'ok' ? p : { status: 'loading' }));
                try {
                    const data = await previewRolePermissions(details.role.id, perms);
                    if (!cancelled) setPreview({ status: 'ok', data });
                } catch (e) {
                    if (!cancelled) setPreview({ status: 'error', words: refusalWords(e, 'Couldn’t work out what this changes.') });
                }
            })();
        }, 300);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [details, locked, changed, draftKey, previewRolePermissions]);

    // The test on one member: a holder of this set by default.
    const target = testTarget ?? details?.holders[0]?.id ?? null;
    useEffect(() => {
        if (!details || locked || target === null || changed === 0) return undefined;
        let cancelled = false;
        const perms = draftKey ? draftKey.split('\n') : [];
        const timer = window.setTimeout(() => {
            void (async () => {
                if (cancelled) return;
                setTest({ status: 'loading' });
                try {
                    const data = await testRoleChange(details.role.id, perms, target);
                    if (!cancelled) setTest({ status: 'ok', data });
                } catch (e) {
                    if (!cancelled) setTest({ status: 'error', words: refusalWords(e, 'Couldn’t test this.') });
                }
            })();
        }, 350);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [details, locked, target, changed, draftKey, testRoleChange]);

    const toggle = useCallback((name: string) => {
        setRefusal(null);
        setDraft((prev) => {
            const next = new Set(prev);
            if (next.has(name)) next.delete(name); else next.add(name);
            return next;
        });
    }, []);

    const offered = useCallback((name: string) => mayGrant(name, { onSet: base.has(name), editorIsAdmin, editorGrants: ownGrants }), [base, editorIsAdmin, ownGrants]);

    const setCategory = (perms: readonly RoleEditorPermission[], on: boolean) => {
        setRefusal(null);
        setDraft((prev) => {
            const next = new Set(prev);
            for (const p of perms) {
                if (on && offered(p.name)) next.add(p.name);
                if (!on) next.delete(p.name);
            }
            return next;
        });
    };

    const discard = () => {
        setDraft(new Set(base));
        setRefusal(null);
        setPreview(null);
        setTest(null);
    };

    const p = preview?.status === 'ok' ? preview.data : null;
    // The server read a set that has moved since this editor loaded it (another officer saved): its preview is of THAT
    // set, so it never matches this draft, and a save would be refused STALE_PREVIEW. Said before the click.
    const staleBase = p !== null && details !== null && p.baseVersion !== details.baseVersion;
    // A preview for an older draft is not this draft's: the save waits for the one that matches.
    const previewCurrent = p !== null && !staleBase && grantDiffKey(p) === `${diff.added.join(',')}|${diff.removed.join(',')}`;
    const zeroHolder = previewCurrent && p.zeroHolder.refused;
    const escalation = previewCurrent && p.escalation.refused ? p.escalation : null;
    const canSave = editable && changed > 0 && previewCurrent && !zeroHolder && escalation === null && !saving;

    const save = async () => {
        if (!details || !canSave) return;
        setSaving(true);
        setRefusal(null);
        try {
            const res = await updateRolePermissions(details.role.id, [...draft], details.baseVersion);
            addToast('Permission set saved', null, '', {
                variant: 'success',
                description: res.affectedCount === 1 ? 'It changed for 1 member, at once.' : `It changed for ${grouped(res.affectedCount)} members, at once.`,
            });
            setAttempt((n) => n + 1);
        } catch (e) {
            const code = refusalCode(e);
            if (code === 'STALE_PREVIEW') {
                setRefusal({ words: SET_CHANGED_WORDS, stale: true });
            } else if (code === 'ZERO_HOLDER') {
                const lost = refusalBody(e)?.permissions;
                const labels = Array.isArray(lost) ? lost.map((x) => permissionLabel(x as { name: string; description?: string | null })) : [];
                setRefusal({
                    words: labels.length > 0
                        ? `Nobody else would have ${namesSentence(labels.slice(0, 3), Math.max(0, labels.length - 3))}. Give it to another permission set first.`
                        : 'A permission would be left with nobody. Give it to another permission set first.',
                    stale: false,
                });
            } else {
                setRefusal({ words: refusalWords(e, 'Not saved. Try again.'), stale: false });
            }
        } finally {
            setSaving(false);
        }
    };

    if (load.status === 'loading') {
        return <ConsolePage page="people.sets" crumbs={['People', 'Permission sets', '…']} footnote={false}><ConsoleSkeleton rows={8} /></ConsolePage>;
    }
    if (load.status === 'error') {
        return (
            <ConsolePage page="people.sets" footnote={false}>
                <div role="status" className="flex flex-col gap-3">
                    <p className="text-[14px] text-ink-2">{load.words}</p>
                    <div className="flex items-center gap-2">
                        <ActionButton variant="ghost" size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</ActionButton>
                        <ActionButton variant="link" size="sm" onClick={() => setItem(null)}>All permission sets</ActionButton>
                    </div>
                </div>
            </ConsolePage>
        );
    }

    const d = load.data;
    const categories = categoriesOf(locked ? d.allPermissions.filter((x) => base.has(x.name)) : d.allPermissions, filter);
    const holdersWord = d.holderCount === 1 ? 'held by 1 member' : `held by ${grouped(d.holderCount)} ${locked ? 'clients' : 'members'}`;
    const added = new Set(diff.added);
    // A permission a ticked higher rung already gives (Manage Intelligence includes Verify): the card names the rung.
    const coveredBy = (name: string): string | null => {
        const rung = coveringRung(draft, name);
        return rung === null ? null : permissionLabel(d.allPermissions.find((c) => c.name === rung) ?? { name: rung });
    };
    const removed = new Set(diff.removed);

    const rail = (
        <SetRail
            setName={d.role.name}
            changed={changed}
            addedNames={diff.added}
            removedNames={diff.removed}
            catalogue={d.allPermissions}
            preview={preview}
            previewCurrent={previewCurrent}
            everyone={everyone}
            onEveryone={() => setEveryone(true)}
            testTarget={target}
            onTestTarget={(uid) => { setTestTarget(uid); setTest(null); }}
            test={test}
            testOptions={members.filter((m) => !(typeof clientRoleId === 'number' && m.roleId === clientRoleId)).map((m) => ({ id: m.id, name: m.name }))}
            holders={d.holders}
            canSave={canSave}
            saving={saving}
            onSave={() => { void save(); }}
            onDiscard={discard}
            refusal={refusal ?? (staleBase ? { words: SET_CHANGED_WORDS, stale: true } : null)}
            onReload={() => setAttempt((n) => n + 1)}
            zeroHolder={zeroHolder ? p?.zeroHolder.permissions ?? [] : null}
            escalation={escalation}
            idBase={id}
        />
    );

    return (
        <ConsolePage
            page="people.sets"
            crumbs={['People', 'Permission sets', d.role.name]}
            title={(
                <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span>{d.role.name}</span>
                    <span className="text-[13px] font-normal text-accent">{holdersWord}</span>
                </span>
            )}
            explainer={locked ? CLIENT_SET_SENTENCE : (d.role.description || undefined)}
            refreshKey={d.baseVersion}
        >
            <div className={cx('grid gap-6', !locked && 'lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_320px]')}>
                <div className="flex flex-col gap-6 min-w-0" data-testid="set-grid">
                    {/* The permission list filters on the kit FilterBar, as every list that filters does. */}
                    <FilterBar label="Filter permissions" search={{ value: filter, onChange: setFilter, placeholder: 'Filter permissions' }} />
                    {locked && (
                        <Banner tone="warn" variant="boxed" data-testid="client-set-locked" role={undefined} icon={<i className="fa-solid fa-lock" />}
                            title={`Nothing here can be changed. ${d.role.name} holds ${base.size === 1 ? 'this permission' : `these ${grouped(base.size)} permissions`} and never any other.`} />
                    )}
                    {!locked && tierLocked && (
                        <Banner tone="warn" variant="boxed" role="status" data-testid="set-tier-locked"
                            title="This set is at or above your own, so you can't change it. Someone on a higher set can." />
                    )}
                    {!locked && !editorIsAdmin && tierProbe?.status === 'error' && (
                        <div role="status" className="flex flex-wrap items-center gap-3 text-[13px] text-mute">
                            <span>{tierProbe.words}</span>
                            <ActionButton variant="link" size="sm" onClick={() => { setTierProbe(null); setAttempt((n) => n + 1); }}>Try again</ActionButton>
                        </div>
                    )}
                    {!locked && !editorIsAdmin && editorGrants?.status === 'error' && editable && (
                        <p role="status" className="text-[12.5px] text-mute">{`${editorGrants.words} Only removals are offered until it can be read.`}</p>
                    )}
                    {categories.length === 0 && <p className="text-[13px] text-mute">No permission matches.</p>}
                    {categories.map((cat) => {
                        const held = cat.perms.filter((x) => draft.has(x.name)).length;
                        return (
                            <section key={cat.key} aria-labelledby={`${id}-${cat.key}`}>
                                <div className="flex items-center gap-3">
                                    {/* Ink on purpose: a group's label inside the card, under the card's accent header. */}
                                    <MonoLabel as="h3" id={`${id}-${cat.key}`} size="xs" weight="bold" tone="ink" className="tracking-[0.14em]">{cat.label}</MonoLabel>
                                    <MonoLabel size="xs" tone="faint" className="tabular-nums">{locked ? `${grouped(held)}` : `${grouped(held)} of ${grouped(cat.perms.length)}`}</MonoLabel>
                                    <span aria-hidden="true" className="h-px flex-1 bg-line-2" />
                                    {editable && (
                                        <span className="flex items-center gap-1 text-[11.5px]">
                                            <button type="button" className="rounded-sm px-1 text-mute hover:text-ink max-md:min-h-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line" aria-label={`Give every ${cat.label} permission you can`} onClick={() => setCategory(cat.perms, true)}>All</button>
                                            <span aria-hidden="true" className="text-trace">·</span>
                                            <button type="button" className="rounded-sm px-1 text-mute hover:text-ink max-md:min-h-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line" aria-label={`Take every ${cat.label} permission away`} onClick={() => setCategory(cat.perms, false)}>None</button>
                                        </span>
                                    )}
                                </div>
                                <ul className="mt-2.5 grid gap-2.5 xl:grid-cols-2">
                                    {cat.perms.map((perm) => (
                                        <li key={perm.name}>
                                            <PermissionCard
                                                perm={perm}
                                                on={draft.has(perm.name)}
                                                coveredBy={coveredBy(perm.name)}
                                                state={added.has(perm.name) ? 'added' : removed.has(perm.name) ? 'removed' : null}
                                                control={editable && offered(perm.name)}
                                                readOnly={!editable}
                                                onToggle={toggle}
                                            />
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        );
                    })}
                </div>
                {!locked && (
                    <>
                        {/* Beside the grid from 1024 px; under it, a sticky bar that opens the same rail as a sheet. */}
                        <aside aria-label="What this save changes" className="max-lg:hidden lg:sticky lg:top-4 self-start">{rail}</aside>
                        {changed > 0 && (
                            <div className="lg:hidden sticky bottom-0 z-10 -mx-4 md:-mx-6 border-t border-accent-line bg-chrome/95 px-4 py-3 pb-[max(0.75rem,var(--bar-inset-bottom))] flex items-center gap-3" data-testid="set-bar">
                                <span className="text-[13px] font-semibold text-ink">{changed === 1 ? 'You changed 1 thing' : `You changed ${grouped(changed)} things`}</span>
                                <ActionButton size="sm" className="ml-auto min-h-11" onClick={() => setSheet(true)}>
                                    {previewCurrent && p ? `Save · affects ${grouped(p.affected.count)}` : 'Review'}
                                </ActionButton>
                            </div>
                        )}
                        {sheet && (
                            <Modal open onClose={() => setSheet(false)} title={`${d.role.name} · your changes`} size="standard">
                                {rail}
                            </Modal>
                        )}
                    </>
                )}
            </div>
        </ConsolePage>
    );
}

const grantDiffKey = (p: RolePermissionsPreview): string => `${p.grants.added.map((g) => g.name).sort().join(',')}|${p.grants.removed.map((g) => g.name).sort().join(',')}`;

/** One permission: the catalogue's own words over the string; JUST ADDED / JUST REMOVED arrive with @starting-style. */
function PermissionCard({ perm, on, coveredBy, state, control, readOnly, onToggle }: {
    perm: RoleEditorPermission;
    on: boolean;
    /** The label of the ticked rung that already gives this permission, when the set does not grant it itself. */
    coveredBy: string | null;
    state: 'added' | 'removed' | null;
    /** A checkbox the editor may use; without one the card states the fact. */
    control: boolean;
    readOnly: boolean;
    onToggle: (name: string) => void;
}) {
    const label = permissionLabel(perm);
    const irreversible = IRREVERSIBLE_PERMISSIONS.has(perm.name);
    // 1h: a held permission sits on a faint wash of the org accent (the drawing's warm cards), one not held on the panel.
    const frame = state === 'added' ? 'border-ok/45 bg-ok/6' : state === 'removed' ? 'border-risk/45 bg-risk/6' : on ? 'border-accent-line/45 bg-accent-soft/60' : 'border-line bg-panel';
    const body = (
        <>
            {control ? (
                <input type="checkbox" checked={on} onChange={() => onToggle(perm.name)} className="mt-[3px] size-4 shrink-0 accent-accent cursor-pointer" aria-labelledby={`perm-${perm.id}-label`} aria-describedby={coveredBy ? `perm-${perm.id}-name perm-${perm.id}-covered` : `perm-${perm.id}-name`} />
            ) : (
                <i className={cx('fa-solid mt-[3px] w-4 shrink-0 text-center text-[11px]', on ? 'fa-check text-accent' : 'fa-minus text-trace')} aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span id={`perm-${perm.id}-label`} className={cx('text-[13px] font-semibold', on || state === 'removed' || coveredBy ? 'text-ink' : 'text-ink-2')}>{label}</span>
                    {irreversible && (
                        <i role="img" className="fa-solid fa-triangle-exclamation text-[10px] text-risk" title="Deletes records for good" aria-label="Deletes records for good" />
                    )}
                    {state === 'added' && <Chip size="sm" tone="ok" className="transition-[opacity,translate] duration-200 starting:opacity-0 starting:translate-y-1">Just added</Chip>}
                    {state === 'removed' && <Chip size="sm" tone="risk" className="transition-[opacity,translate] duration-200 starting:opacity-0 starting:translate-y-1">Just removed</Chip>}
                </span>
                <span id={`perm-${perm.id}-name`} className="mt-0.5 block truncate font-mono text-[11px] text-faint">{perm.name}</span>
                {coveredBy && (
                    <span id={`perm-${perm.id}-covered`} className="mt-1 block text-[11.5px] text-mute">{`Included in ${coveredBy}`}</span>
                )}
                {!control && !readOnly && !on && (
                    <span className="mt-1 block text-[11.5px] text-dim">Your own set doesn&apos;t have this, so you can&apos;t give it.</span>
                )}
            </span>
        </>
    );
    const cls = cx('flex items-start gap-3 rounded-[11px] border px-3.5 py-3 min-h-11 transition-[background-color,border-color] duration-150', frame);
    return control ? <label className={cx(cls, 'cursor-pointer hover:border-line-strong')}>{body}</label> : <div className={cls}>{body}</div>;
}

interface SetRailProps {
    setName: string;
    changed: number;
    addedNames: string[];
    removedNames: string[];
    catalogue: RoleEditorPermission[];
    preview: Load<RolePermissionsPreview> | null;
    previewCurrent: boolean;
    everyone: boolean;
    onEveryone: () => void;
    testTarget: number | null;
    onTestTarget: (id: number) => void;
    test: Load<RoleChangeTest> | null;
    testOptions: Array<{ id: number; name: string }>;
    holders: RoleDetails['holders'];
    canSave: boolean;
    saving: boolean;
    onSave: () => void;
    onDiscard: () => void;
    refusal: { words: string; stale: boolean } | null;
    onReload: () => void;
    zeroHolder: Array<{ name: string; description: string | null }> | null;
    escalation: RolePermissionsPreview['escalation'] | null;
    idBase: string;
}

const NAMED = 6;

/** The rail: what changed and for whom, who would be left, a test on one member, and the save. */
function SetRail(props: SetRailProps) {
    const {
        changed, addedNames, removedNames, catalogue, preview, previewCurrent, everyone, onEveryone, testTarget, onTestTarget, test,
        testOptions, holders, canSave, saving, onSave, onDiscard, refusal, onReload, zeroHolder, escalation, idBase,
    } = props;
    const fmt = useFormatDate();
    const labelOf = (name: string) => permissionLabel(catalogue.find((c) => c.name === name) ?? { name });
    const p = preview?.status === 'ok' && previewCurrent ? preview.data : null;
    const affectedNames = p ? p.affected.members.map((m) => m.label) : holders.map((m) => m.label);
    const effectFor = (name: string, direction: 'gain' | 'lose') => p?.effects.find((e) => e.permission === name && e.direction === direction) ?? null;
    const implied = (name: string) => p?.impliedNoChange.find((x) => x.permission === name) ?? null;
    const who = (n: number) => (n === 0 ? 'Nobody holds this set, so nobody' : namesSentence(affectedNames.slice(0, 3), Math.max(0, n - Math.min(3, affectedNames.length))));

    return (
        <div className="flex flex-col divide-y divide-line-2 rounded-[13px] border border-line bg-panel" data-testid="set-rail">
            <section className="px-4 py-4" aria-labelledby={`${idBase}-diff`}>
                {/* Faint while nothing has changed: the head is the state's own word, the accent once there is a change. */}
                <MonoLabel as="h3" id={`${idBase}-diff`} size="xs" weight="bold" tone={changed > 0 ? 'accent' : 'faint'}>
                    {changed === 0 ? 'Nothing changed yet' : changed === 1 ? 'You changed 1 thing' : `You changed ${grouped(changed)} things`}
                </MonoLabel>
                {changed === 0 && <p className="mt-2 text-[12.5px] leading-[1.5] text-mute">Tick or untick a permission. What it does to people shows here before you save.</p>}
                <ul className="mt-2.5 flex flex-col gap-2.5" aria-live="polite">
                    {addedNames.map((name) => {
                        const fx = effectFor(name, 'gain');
                        return (
                            <li key={`+${name}`} className="flex gap-2.5">
                                <span aria-hidden="true" className="font-mono text-[13px] text-ok">+</span>
                                <span className="min-w-0">
                                    <span className="block text-[13px] font-semibold text-ink"><span className="sr-only">Added: </span>{labelOf(name)}</span>
                                    {p && (
                                        <span className="mt-0.5 block text-[12px] leading-[1.5] text-mute">
                                            {fx ? `${who(fx.affectedCount)} gain${fx.affectedCount === 1 ? 's' : ''} it.` : 'Nobody gains anything new.'}
                                        </span>
                                    )}
                                </span>
                            </li>
                        );
                    })}
                    {removedNames.map((name) => {
                        const fx = effectFor(name, 'lose');
                        const keeps = implied(name);
                        const rest = fx?.remainingAfter;
                        return (
                            <li key={`-${name}`} className="flex gap-2.5">
                                <span aria-hidden="true" className="font-mono text-[13px] text-risk">−</span>
                                <span className="min-w-0">
                                    <span className="block text-[13px] font-semibold text-ink"><span className="sr-only">Removed: </span>{labelOf(name)}</span>
                                    {p && (
                                        <span className="mt-0.5 block text-[12px] leading-[1.5] text-mute">
                                            {keeps
                                                ? `Nobody loses it: ${labelOf(keeps.by)} still covers it.`
                                                : fx
                                                    ? `${who(fx.affectedCount)} lose${fx.affectedCount === 1 ? 's' : ''} it.${rest ? ` ${restWords(rest)}` : ''}`
                                                    : 'Nobody loses anything.'}
                                        </span>
                                    )}
                                </span>
                            </li>
                        );
                    })}
                </ul>
                {changed > 0 && preview?.status === 'loading' && <ConsoleSkeleton rows={2} label="Working out who this reaches" delay={SKELETON_DELAY_MS} className="mt-2" />}
                {changed > 0 && preview?.status === 'error' && <p className="mt-2 text-[12px] text-warn" role="status">{preview.words}</p>}
            </section>

            {changed > 0 && p && (
                <section className="px-4 py-4" aria-labelledby={`${idBase}-blast`} data-testid="set-blast-radius">
                    <MonoLabel as="h3" id={`${idBase}-blast`} size="xs" weight="bold" tone="accent">Blast radius</MonoLabel>
                    <p className="mt-1.5 flex items-baseline gap-2">
                        {/* The space keeps "2 members" one phrase to a screen reader; the flex gap draws it. */}
                        <span className="text-[22px] font-semibold text-ink tabular-nums">{grouped(p.affected.count)}</span>{' '}
                        <span className="text-[13px] text-ink-2">{`${p.affected.count === 1 ? 'member' : 'members'} affected on save`}</span>
                    </p>
                    {p.affected.members.length > 0 && (
                        <ul className="mt-2.5 flex flex-col gap-1.5">
                            {(everyone ? p.affected.members : p.affected.members.slice(0, NAMED)).map((m) => (
                                <li key={m.id}><MemberChip person={{ id: m.id, name: m.label }} density="row" /></li>
                            ))}
                        </ul>
                    )}
                    {!everyone && p.affected.members.length > NAMED && (
                        <ActionButton variant="link" size="sm" className="mt-2 max-md:min-h-11" onClick={onEveryone}>{`and ${grouped(p.affected.members.length - NAMED)} more`}</ActionButton>
                    )}
                    {p.affected.more > 0 && (everyone || p.affected.members.length <= NAMED) && (
                        <p className="mt-2 text-[12px] text-mute">{`and ${grouped(p.affected.more)} more past the first ${grouped(p.affected.members.length)}.`}</p>
                    )}
                </section>
            )}

            {changed > 0 && p && removedNames.length > 0 && (
                <section className="px-4 py-4" aria-labelledby={`${idBase}-zero`} data-testid="set-zero-holder">
                    {/* 1h names the check, not its answer: the line under it says which way it came out. */}
                    <MonoLabel as="h3" id={`${idBase}-zero`} size="xs" weight="bold" tone={zeroHolder ? 'risk' : 'accent'}>Nobody would be left</MonoLabel>
                    {zeroHolder ? (
                        <p className="mt-2 flex gap-2.5 text-[12.5px] leading-[1.5] text-ink-2" role="alert">
                            <i className="fa-solid fa-circle-xmark mt-[3px] text-[12px] text-risk" aria-hidden="true" />
                            <span>{`Nobody else would have ${namesSentence(zeroHolder.slice(0, 3).map(permissionLabel), Math.max(0, zeroHolder.length - 3))}. Give it to another permission set first.`}</span>
                        </p>
                    ) : (
                        <p className="mt-2 flex gap-2.5 text-[12.5px] leading-[1.5] text-ink-2">
                            <i className="fa-solid fa-circle-check mt-[3px] text-[12px] text-ok" aria-hidden="true" />
                            <span>Every permission you&apos;re removing is still held by someone else.</span>
                        </p>
                    )}
                </section>
            )}

            {escalation && (
                <section className="px-4 py-4" role="alert">
                    <p className="text-[12.5px] leading-[1.5] text-warn">
                        {escalation.reason === 'tier'
                            ? 'This change would put the set at or above your own, so it can’t be saved by you.'
                            : `You can’t give a permission your own set doesn’t have: ${namesSentence(escalation.permissions.slice(0, 3).map(labelOf), Math.max(0, escalation.permissions.length - 3))}.`}
                    </p>
                </section>
            )}

            {changed > 0 && (
                <section className="px-4 py-4" aria-labelledby={`${idBase}-test`} data-testid="set-test">
                    <MonoLabel as="h3" id={`${idBase}-test`} size="xs" weight="bold" tone="accent">Test it on someone</MonoLabel>
                    {testOptions.length > 0 ? (
                        <>
                            <Select aria-label="Member to test" className="mt-2 max-md:min-h-11" value={testTarget ?? ''} onChange={(e) => onTestTarget(Number(e.target.value))}>
                                {testTarget === null && <option value="">Choose a member</option>}
                                {testOptions.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                            </Select>
                            {test?.status === 'loading' && <ConsoleSkeleton rows={2} label="Testing" delay={SKELETON_DELAY_MS} className="mt-2" />}
                            {test?.status === 'error' && <p className="mt-2 text-[12px] text-warn" role="status">{test.words}</p>}
                            {test?.status === 'ok' && (
                                <ul className="mt-2.5 flex flex-col gap-1.5" data-testid="set-test-results">
                                    {test.data.results.length === 0 && <li className="text-[12.5px] text-mute">{`Nothing changes for ${test.data.target.label}.`}</li>}
                                    {test.data.results.map((r) => {
                                        // What an office still gives them, whatever the set says (only while the line was read).
                                        const offices = test.data.officeLine === 'on' ? r.offices ?? [] : [];
                                        // An office words the row unless the set kept it: a loss it keeps, or a gain it already gave.
                                        const byOffice = offices.length > 0 && !(r.after && r.before);
                                        return (
                                            <li key={r.permission} className="flex flex-col gap-0.5 text-[12.5px]">
                                                <span className="flex items-baseline gap-2">
                                                    {/* 1h: a gain in ok, a loss in risk; never had it and still won't is quiet — nothing is lost. An
                                                        office that still gives it keeps it theirs: ok. */}
                                                    <i className={cx('fa-solid text-[11px]', r.after || byOffice ? 'fa-check text-ok' : r.before ? 'fa-xmark text-risk' : 'fa-xmark text-faint')} aria-hidden="true" />
                                                    <span className="text-ink">{permissionLabel({ name: r.permission, description: r.description })}</span>
                                                    <span className="font-mono text-[10.5px] text-faint">{byOffice ? officeTestWords(r.before, r.after) : testWords(r.before, r.after)}</span>
                                                </span>
                                                {offices.length > 0 && <span className="pl-[19px] text-[12px] leading-[1.45] text-mute" data-testid="set-test-office">{keepHyphenated(officeGrantWords(offices, (iso) => fmt.date(iso)))}</span>}
                                            </li>
                                        );
                                    })}
                                    {test.data.more > 0 && <li className="text-[12px] text-mute">{`and ${grouped(test.data.more)} more`}</li>}
                                    {test.data.officeLine === 'unavailable' && (
                                        <li className="text-[12px] leading-[1.45] text-warn" data-testid="set-test-office-unread">
                                            {"Couldn't check what their offices give them, so this is their permission set's answer alone."}
                                        </li>
                                    )}
                                </ul>
                            )}
                        </>
                    ) : <p className="mt-2 text-[12.5px] text-mute">There is nobody to test on yet.</p>}
                </section>
            )}

            <section className="px-4 py-4 flex flex-col gap-2.5">
                {refusal !== null && (
                    <div role="alert" className="flex flex-col gap-2 text-[12.5px] leading-[1.5] text-risk">
                        <p>{refusal.words}</p>
                        {refusal.stale && <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" onClick={onReload}>Load it again</ActionButton>}
                    </div>
                )}
                <div className="flex items-center gap-2">
                    <ActionButton className="flex-1 justify-center min-h-11" disabled={!canSave} loading={saving} onClick={onSave}>
                        {p && changed > 0 ? `Save · affects ${grouped(p.affected.count)}` : 'Save'}
                    </ActionButton>
                    <ActionButton variant="ghost" className="min-h-11" disabled={changed === 0 || saving} onClick={onDiscard}>Discard</ActionButton>
                </div>
                <p className="text-[12px] leading-[1.5] text-mute">A save takes effect at once for everyone on this set. MyRSI records it with your name.</p>
            </section>
        </div>
    );
}

function restWords(rest: NonNullable<RolePermissionsPreview['effects'][number]['remainingAfter']>): string {
    if (rest.count === 0) return 'Nobody else holds it.';
    const named = rest.sample.slice(0, 2).map((m) => (m.via.roleName ? `${m.label} (${m.via.roleName})` : m.label));
    const others = rest.count - named.length;
    return rest.count === 1
        ? `${named[0]} still holds it.`
        : `${grouped(rest.count)} people still hold it: ${namesSentence(named, Math.max(0, others))}.`;
}

