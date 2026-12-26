// Ask for access. The module's ONE sender: every notice an ask makes goes through notify() here, and every path that
// resolves its owed row runs here.
//
// The record is public.access_asks (045): the reason and a decline's words live on it, never on a notice (bodies and pushes
// are generic, metadata empty). The owed row (`access_ask`, action, work, push; subject the ask's uuid) goes only to those who
// can GIVE it (giversOf: role grants, as the delegation rule reads them), never to every holder.
//
// Every opening and every resolve is `signal: 'none'`: the base channel can be listened to by anyone with the published
// key, so naming recipients would hand out the very list of role managers the holders read refuses. The member's own fyi
// keeps the default signal.
//
// THE CLOCK IS THE GUARANTEE, THE HOOKS ARE ONLY SPEED. "Gains it through any route" cannot be a hook list (at least ten
// writers change what a member holds, and the next is unwritten): CRON_JOBS.access_asks asks the gate's own question every five
// minutes (settleAccessAsks per org). The two hooks (updateUser's role move, updateRolePermissions) run the same pass at once.
// A read that fails leaves an ask as it is (logged, the next tick), never closes it, and is never "nobody".
import { supabase, getSystemRoles, moduleSwitchOf } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
import { rolesHoldingPermission, liveMembersOnRoles, usersHoldingPermission, userHoldsPermission } from './permissionHolders.js';
import { filterActivelyBanned } from './bans.js';
import { grantingPolicyMemo, type GrantingPolicyMemo } from './officeGrants.js';
import { SecurityDenial } from '../errors.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { listMetaOf } from '../listMeta.js';
import { decodeKeyset, encodeKeyset } from '../intelReads.js';
import { quoteFilterValue } from '../pgrest.js';
import type { ResolvedBy } from '../notificationSpine.js';
import type { ListMeta } from '../../types.js';
import {
    ACCESS_ASK_NOTICES, ACCESS_ASK_SOURCE, ACCESS_ASK_WORDS, ACCESS_ASKS_PAGE_LINK, ASK_GIVER_PERMISSION, ASK_QUEUE_PAGE,
    ASK_RETENTION_DAYS, HOLDER_NAMES_MAX, HOLDERS_READ_CAP, HOLDERS_SHOWN, MY_ASKS_LINK, MY_ASKS_MAX, accessOf, askAgainAt,
    askTargetOf, askTextOf, isAskStatus, isHolderNameable, sameAccessKeys, type AccessAskRow, type AskTarget, type HolderAnswer,
    type MyAccessAsk, type PermissionHoldersAnswer,
} from '../accessAsks.js';
import { log as baseLog } from '../log.js';
import type { MinuteDueAnswer } from './sweeps/minuteDue.js';

const log = baseLog.child({ module: 'db.accessAsks' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const DAY_MS = 86_400_000;
/** Open asks one org's pass reads a page; asks per org are few, the page only bounds a runaway. */
const PASS_PAGE = 200;
/** Org ids the clock reads a page. */
const ORG_PAGE = 500;
/** Rows a cleanup reads a page. */
const PRUNE_PAGE = 500;
const PRUNE_MAX_PAGES = 400;

type AskRow = { id: string; organization_id: string; member_id: number; ask_key: string; status: string };

/**
 * A refusal in words, nothing written: a 400 the screens print as it is (api/actions/badRequest.ts; no audit, it is not an
 * authorization event). A read or a write that FAILED is `failure` instead: the dispatcher's 500, logged, and the screens' own
 * retry line (components/views/home/accessAskClient.ts askRefusal).
 */
const refuse = (words: string): BadRequest => new BadRequest(words);
const failure = (words: string): Error => new Error(words);

// ── Reads (api/query.ts) ────────────────────────────────────────────────────────────────────────────────

/**
 * `permission_holders?names=a,b`: any non-Client member (the Client is refused by its ROLE ID above the read). Every name is
 * checked against HOLDER_NAMEABLE, and at most HOLDER_NAMES_MAX, BEFORE any read: anything else is a SecurityDenial. Per name
 * the gate's own answer (usersHoldingPermission: the ladder, office grants, Clients out by id), banned out, capped; a name
 * whose read fails is `unavailable`, never an empty list. The people are one org-scoped explicit select (strict).
 */
export async function readPermissionHolders(organizationId: string, viewerId: number, rawNames: unknown): Promise<PermissionHoldersAnswer> {
    if (!organizationId) throw new Error('readPermissionHolders: organizationId is required');
    const names = typeof rawNames === 'string' ? [...new Set(rawNames.split(',').map((n) => n.trim()).filter((n) => n !== ''))] : [];
    if (names.length === 0 || names.length > HOLDER_NAMES_MAX || !names.every(isHolderNameable)) {
        throw new SecurityDenial(names.length > HOLDER_NAMES_MAX ? ACCESS_ASK_WORDS.namesTooMany : ACCESS_ASK_WORDS.namesOffList, {
            auditEvent: 'authz.permission_holders.denied',
            fields: { organizationId, userId: viewerId, count: names.length },
        });
    }
    const memo = grantingPolicyMemo();
    const holders: Record<string, HolderAnswer> = {};
    for (const name of names) {
        try {
            const read = await usersHoldingPermission(organizationId, name, { cap: HOLDERS_READ_CAP, excludeBanned: true, grantingPolicy: memo });
            // Nobody named but more may exist (the office half unread, or every one read was banned): could not tell, never
            // "Nobody holds this yet.".
            holders[name] = read.ids.length === 0 && read.saturated
                ? { state: 'unavailable' }
                : { state: 'ok', ids: read.ids.slice(0, HOLDERS_SHOWN), more: read.saturated || read.ids.length > HOLDERS_SHOWN };
        } catch (err) {
            log.warn('permission_holders: a holder read failed (unavailable, never nobody)', { organizationId, err });
            holders[name] = { state: 'unavailable' };
        }
    }
    const ids = [...new Set(Object.values(holders).flatMap((h) => (h.state === 'ok' ? h.ids : [])))];
    return { holders, people: await peopleOf(organizationId, ids) };
}

/** `{ id, name, avatarUrl }` per id, one org-scoped explicit select. Strict: a failed read throws. */
async function peopleOf(organizationId: string, ids: readonly number[]): Promise<PermissionHoldersAnswer['people']> {
    if (ids.length === 0) return [];
    const { data, error } = await supabase.from('users')
        .select('id, name, avatar_url')
        .eq('organization_id', organizationId)
        .in('id', [...ids])
        .order('id', { ascending: true })
        .limit(ids.length);
    if (error) throw new Error('Could not read the members.');
    return ((data ?? []) as Array<{ id: number; name: string; avatar_url: string | null }>)
        .map((r) => ({ id: r.id, name: r.name, avatarUrl: r.avatar_url ?? null }));
}

/** `my_access_asks`: the session member's last MY_ASKS_MAX asks, newest first. Strict. Never who decided or who was told. */
export async function readMyAccessAsks(organizationId: string, memberId: number, nowMs: number = Date.now()): Promise<{ asks: MyAccessAsk[] }> {
    if (!organizationId) throw new Error('readMyAccessAsks: organizationId is required');
    if (!isId(memberId)) return { asks: [] };
    const { data, error } = await supabase.from('access_asks')
        .select('id, ask_key, status, created_at, closed_at, decline_words')
        .eq('organization_id', organizationId)
        .eq('member_id', memberId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(MY_ASKS_MAX);
    if (error) throw new Error('Could not read your requests.');
    const asks: MyAccessAsk[] = [];
    for (const r of (data ?? []) as Array<{ id: string; ask_key: string; status: string; created_at: string; closed_at: string | null; decline_words: string | null }>) {
        if (!isAskStatus(r.status)) continue;
        const row: MyAccessAsk = { id: r.id, key: r.ask_key, status: r.status, at: r.status === 'open' ? r.created_at : (r.closed_at ?? r.created_at) };
        if (r.status === 'declined' && typeof r.decline_words === 'string') row.words = r.decline_words;
        const again = askAgainAt(r.status, r.closed_at, nowMs);
        if (again) row.askAgainAt = again;
        asks.push(row);
    }
    return { asks };
}

/** `access_asks` (admin:config:roles): the org's open asks, oldest first, ASK_QUEUE_PAGE a page by keyset. Strict. */
export async function readAccessAskQueue(organizationId: string, after: unknown): Promise<{ asks: AccessAskRow[]; meta: ListMeta; next: string | null }> {
    if (!organizationId) throw new Error('readAccessAskQueue: organizationId is required');
    const cursor = decodeKeyset(after);
    if (cursor === 'bad') throw new Error('That page is out of date. Start again from the top.');
    let q = supabase.from('access_asks')
        .select('id, member_id, ask_key, reason, created_at')
        .eq('organization_id', organizationId)
        .eq('status', 'open');
    if (cursor) {
        q = q.or(`created_at.gt.${quoteFilterValue(cursor.at)},and(created_at.eq.${quoteFilterValue(cursor.at)},id.gt.${quoteFilterValue(cursor.id)})`);
    }
    const { data, error } = await q.order('created_at', { ascending: true }).order('id', { ascending: true }).limit(ASK_QUEUE_PAGE);
    if (error) throw new Error('Could not read the access asks.');
    const rows = (data ?? []) as Array<{ id: string; member_id: number; ask_key: string; reason: string; created_at: string }>;
    const people = new Map((await peopleOf(organizationId, [...new Set(rows.map((r) => r.member_id))])).map((p) => [p.id, p]));
    const asks: AccessAskRow[] = rows.map((r) => ({
        id: r.id, member: people.get(r.member_id) ?? null, memberId: r.member_id, key: r.ask_key, reason: r.reason, at: r.created_at,
    }));
    const last = rows[rows.length - 1];
    return {
        asks,
        // Oldest first: no recency stamp on the meta (listMetaOf's stamp is a newest-first window's).
        meta: listMetaOf(rows, ASK_QUEUE_PAGE),
        next: rows.length >= ASK_QUEUE_PAGE && last ? encodeKeyset({ at: last.created_at, id: last.id }) : null,
    };
}

// ── Who can give ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The live, unbanned members on a role that holds admin:config:roles AND (is the system Admin role, by id, or holds one of the
 * key's names EXACTLY), less the asker. Role grants only (the delegation rule: a non-Admin editor adds only what their ROLE
 * holds exactly), so a ladder or office holder is not a giver. The Client role is out by id (and an unplaced Client throws).
 * Throws when a read fails: the caller never reads a failure as "nobody". `memo` (one org's pass) reads each access once:
 * who can give depends on the org and the access alone, the asker is taken out after.
 */
export async function giversOf(organizationId: string, target: AskTarget, askerId: number, memo?: GiversMemo): Promise<{ ids: number[]; saturated: boolean }> {
    if (!organizationId) throw new Error('giversOf: organizationId is required');
    let all: Promise<Givers>;
    if (memo) {
        const access = accessOf(target);
        const known = memo.get(access);
        all = known ?? giversOfAccess(organizationId, target);
        if (!known) memo.set(access, all);
    } else {
        all = giversOfAccess(organizationId, target);
    }
    const { ids, saturated } = await all;
    return { ids: ids.filter((id) => id !== askerId), saturated };
}

type Givers = { ids: number[]; saturated: boolean };
/** One org pass's givers, per access (accessOf). */
export type GiversMemo = Map<string, Promise<Givers>>;

async function giversOfAccess(organizationId: string, target: AskTarget): Promise<Givers> {
    const managers = await rolesHoldingPermission(organizationId, ASK_GIVER_PERMISSION, {
        match: { anyOf: [ASK_GIVER_PERMISSION] }, includeSystemAdminRole: true,
    });
    const exact = await rolesHoldingPermission(organizationId, target.names[0], {
        match: { anyOf: target.names }, includeSystemAdminRole: true,
    });
    const both = new Set(exact.roleIds);
    const roleIds = managers.roleIds.filter((id) => both.has(id));
    const members = await liveMembersOnRoles(organizationId, roleIds);
    const banned = await filterActivelyBanned(organizationId, members.ids);
    return { ids: members.ids.filter((id) => !banned.has(id)), saturated: managers.saturated || exact.saturated || members.saturated };
}

// ── The notices ─────────────────────────────────────────────────────────────────────────────────────────

/** The ONE writer of the owed row: to the givers, signal none, a push, generic words, empty metadata. */
async function oweAsk(organizationId: string, askId: string, to: readonly number[]): Promise<number> {
    if (to.length === 0) return 0;
    const n = ACCESS_ASK_NOTICES.owed;
    const res = await notify({
        organizationId, to: { users: [...to] }, kind: 'action', category: 'work',
        source: ACCESS_ASK_SOURCE, sourceId: askId, type: n.type, title: n.title, body: n.body,
        link: ACCESS_ASKS_PAGE_LINK, signal: 'none',
    });
    return res.recipientIds.length;
}

/** The member's own fyi (about_me, the default signal), generic words, the link to their Home layout. Best effort. */
async function tellMember(organizationId: string, memberId: number, askId: string, which: 'granted' | 'declined' | 'closed'): Promise<void> {
    const n = ACCESS_ASK_NOTICES[which];
    try {
        await notify({
            organizationId, to: { users: [memberId] }, kind: 'fyi', category: 'about_me',
            source: ACCESS_ASK_SOURCE, sourceId: askId, type: n.type, title: n.title, body: n.body, link: MY_ASKS_LINK,
        });
    } catch (err) {
        log.warn('access ask: telling the member failed', { organizationId, err });
    }
}

/** Every open owed copy of one ask, as one group (signal none). Throws on a failed resolve. */
const resolveAsk = (organizationId: string, askId: string, resolvedBy: ResolvedBy): Promise<number> =>
    resolveNotifications({ organizationId, source: ACCESS_ASK_SOURCE, sourceId: askId, resolvedBy, scope: 'group', signal: 'none' });

/** One recipient's own copy of one ask (scope self, signal none). */
const resolveCopy = (organizationId: string, askId: string, userId: number, reason: string): Promise<number> =>
    resolveNotifications({ organizationId, source: ACCESS_ASK_SOURCE, sourceId: askId, resolvedBy: { by: 'system', reason }, scope: 'self', userId, signal: 'none' });

/**
 * After every owe: the ask read again, on its id and open. Closed or deleted meanwhile, the rows just written are resolved at
 * once (`system:gone`, as platform_daily's orphan pass would). Every closer resolves AFTER its own claim (a gone site after its
 * delete), so a close on either side of an owe leaves no row open. Throws on a failed read (the orphan pass is the floor).
 */
async function resolveIfClosed(organizationId: string, askId: string): Promise<void> {
    const { data, error } = await supabase.from('access_asks')
        .select('id')
        .eq('id', askId)
        .eq('organization_id', organizationId)
        .eq('status', 'open')
        .maybeSingle();
    if (error) throw new Error('Could not read the ask again.');
    if (data) return;
    await resolveAsk(organizationId, askId, { by: 'system', reason: 'gone' });
}

// ── The member's holding, the switch ────────────────────────────────────────────────────────────────────

/** Does the member hold ANY of the key's names (the gate's own question)? Throws when it could not be told. */
async function holdsAny(organizationId: string, memberId: number, target: AskTarget, memo: GrantingPolicyMemo): Promise<boolean> {
    for (const name of target.names) {
        if (await userHoldsPermission(organizationId, memberId, name, { grantingPolicy: memo })) return true;
    }
    return false;
}

/** The target's switch: true, false, or null when it could not be read. No switch: on. */
const switchOf = (organizationId: string, target: AskTarget): Promise<boolean | null> =>
    target.module ? moduleSwitchOf(organizationId, target.module) : Promise.resolve(true);

// ── The writes (api/actions/personnel.ts) ───────────────────────────────────────────────────────────────

/**
 * personnel:ask_access { key, reason } (user:manage:self; the member forced by the dispatcher). Refused in words with nothing
 * written: a key off the list, a missing or over-long reason, the module off, already held, a read that failed (never "no"),
 * the cool-down, nobody who can give. Then the insert (the unique index answers a double press) and the owed row.
 */
export async function askAccess(organizationId: string, memberId: number, input: { key: unknown; reason: unknown }): Promise<{ id: string; at: string }> {
    if (!organizationId) throw new Error('askAccess: organizationId is required');
    if (!isId(memberId)) throw new Error('A signed-in member is required.');
    const target = askTargetOf(input.key);
    if (!target) throw refuse(ACCESS_ASK_WORDS.offList);
    const reason = askTextOf(input.reason, ACCESS_ASK_WORDS.reasonMissing);
    if ('problem' in reason) throw refuse(reason.problem);

    const on = await switchOf(organizationId, target);
    if (on === null) throw failure(ACCESS_ASK_WORDS.unavailable);
    if (!on) throw refuse(ACCESS_ASK_WORDS.moduleOff);

    let held: boolean;
    try { held = await holdsAny(organizationId, memberId, target, grantingPolicyMemo()); }
    catch (err) { log.warn('access ask: the holder read failed', { organizationId, err }); throw failure(ACCESS_ASK_WORDS.unavailable); }
    if (held) throw refuse(ACCESS_ASK_WORDS.alreadyHeld);

    // Per access, never per key (accessOf): an open ask, or a cooling one, through a twin key (the People Ops widget and the
    // People Ops page) is this ask's own. The unique index answers a double press on one key.
    const twins = sameAccessKeys(target);
    const { data: openTwin, error: openError } = await supabase.from('access_asks')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('member_id', memberId)
        .eq('status', 'open')
        .in('ask_key', twins)
        .limit(1);
    if (openError) throw failure(ACCESS_ASK_WORDS.unavailable);
    if (((openTwin ?? []) as unknown[]).length > 0) throw refuse(ACCESS_ASK_WORDS.alreadyAsked);

    const { data: lastClosed, error: lastError } = await supabase.from('access_asks')
        .select('status, closed_at')
        .eq('organization_id', organizationId)
        .eq('member_id', memberId)
        .in('ask_key', twins)
        .neq('status', 'open')
        .order('closed_at', { ascending: false })
        .limit(1);
    if (lastError) throw failure(ACCESS_ASK_WORDS.unavailable);
    const last = ((lastClosed ?? []) as Array<{ status: string; closed_at: string | null }>)[0];
    if (last && isAskStatus(last.status) && askAgainAt(last.status, last.closed_at, Date.now())) throw refuse(ACCESS_ASK_WORDS.coolingDown);

    let givers: { ids: number[]; saturated: boolean };
    try { givers = await giversOf(organizationId, target, memberId); }
    catch (err) { log.warn('access ask: the givers read failed', { organizationId, err }); throw failure(ACCESS_ASK_WORDS.unavailable); }
    if (givers.ids.length === 0) {
        if (givers.saturated) throw failure(ACCESS_ASK_WORDS.unavailable);
        throw refuse(ACCESS_ASK_WORDS.nobody);
    }

    const { data: made, error: insertError } = await supabase.from('access_asks')
        .insert({ organization_id: organizationId, member_id: memberId, ask_key: target.key, reason: reason.text })
        .select('id, created_at')
        .single();
    if (insertError) {
        if ((insertError as { code?: string }).code === '23505') throw refuse(ACCESS_ASK_WORDS.alreadyAsked);
        log.error('access ask: the insert failed', { organizationId, code: (insertError as { code?: string }).code });
        throw failure(ACCESS_ASK_WORDS.failed);
    }
    const row = made as { id: string; created_at: string };
    // A notify that fails leaves the ask open with no copy: the clock owes it again within five minutes.
    try { await oweAsk(organizationId, row.id, givers.ids); }
    catch (err) { log.warn('access ask: owing it failed (the clock owes it again)', { organizationId, err }); }
    // Withdrawn from another tab while it was owed: its rows go now, never a day in the managers' rail.
    try { await resolveIfClosed(organizationId, row.id); }
    catch (err) { log.warn('access ask: the read after owing it failed (platform_daily closes any row left)', { organizationId, err }); }
    return { id: row.id, at: row.created_at };
}

/** personnel:withdraw_access_ask { id } (user:manage:self): the member's own OPEN ask, claimed on id, org, member and open. */
export async function withdrawAccessAsk(organizationId: string, memberId: number, rawId: unknown): Promise<{ id: string }> {
    if (!organizationId) throw new Error('withdrawAccessAsk: organizationId is required');
    if (!isId(memberId)) throw new Error('A signed-in member is required.');
    if (typeof rawId !== 'string' || !UUID_RE.test(rawId)) throw refuse(ACCESS_ASK_WORDS.notFound);
    const id = rawId.toLowerCase();
    const { data, error } = await supabase.from('access_asks')
        .update({ status: 'withdrawn', closed_at: new Date().toISOString(), decided_by: memberId })
        .eq('id', id)
        .eq('organization_id', organizationId)
        .eq('member_id', memberId)
        .eq('status', 'open')
        .select('id');
    if (error) throw failure(ACCESS_ASK_WORDS.failed);
    if (((data ?? []) as unknown[]).length === 0) throw refuse(ACCESS_ASK_WORDS.notFound);
    try { await resolveAsk(organizationId, id, { by: 'system', reason: 'withdrawn' }); }
    catch (err) { log.warn('access ask: resolving a withdrawal failed (platform_daily closes it)', { organizationId, err }); }
    return { id };
}

/**
 * personnel:decline_access_ask { id, words } (admin:config:roles): an org-scoped claim on an OPEN ask. Another org's id (or
 * none) is a SecurityDenial; a lost race "This ask was already closed."; the decider's own ask is refused. A member who holds
 * it now is closed as granted and the answer says so.
 */
export async function declineAccessAsk(organizationId: string, deciderId: number, input: { id: unknown; words: unknown }): Promise<{ id: string; outcome: 'declined' | 'granted'; message?: string }> {
    if (!organizationId) throw new Error('declineAccessAsk: organizationId is required');
    if (!isId(deciderId)) throw new Error('A signed-in member is required.');
    if (typeof input.id !== 'string' || !UUID_RE.test(input.id)) throw refuse(ACCESS_ASK_WORDS.notFound);
    const id = input.id.toLowerCase();
    const words = askTextOf(input.words, ACCESS_ASK_WORDS.wordsMissing);
    if ('problem' in words) throw refuse(words.problem);

    const { data: found, error: readError } = await supabase.from('access_asks')
        .select('id, member_id, ask_key, status')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (readError) throw failure(ACCESS_ASK_WORDS.failed);
    const ask = found as { id: string; member_id: number; ask_key: string; status: string } | null;
    if (!ask) {
        throw new SecurityDenial(ACCESS_ASK_WORDS.notFound, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: deciderId, targetId: id } });
    }
    if (ask.status !== 'open') throw refuse(ACCESS_ASK_WORDS.notFound);
    if (ask.member_id === deciderId) throw refuse(ACCESS_ASK_WORDS.ownAsk);

    const target = askTargetOf(ask.ask_key);
    if (target) {
        let held = false;
        try { held = await holdsAny(organizationId, ask.member_id, target, grantingPolicyMemo()); }
        catch (err) { log.warn('access ask: the holder read failed at a decline (declined as asked)', { organizationId, err }); }
        if (held && await closeAsk(organizationId, ask, 'granted', { by: 'system', reason: 'granted' })) {
            return { id, outcome: 'granted', message: ACCESS_ASK_WORDS.nowHeld };
        }
    }

    const { data, error } = await supabase.from('access_asks')
        .update({ status: 'declined', decline_words: words.text, decided_by: deciderId, closed_at: new Date().toISOString() })
        .eq('id', id)
        .eq('organization_id', organizationId)
        .eq('status', 'open')
        .select('id');
    if (error) throw failure(ACCESS_ASK_WORDS.failed);
    if (((data ?? []) as unknown[]).length === 0) throw refuse(ACCESS_ASK_WORDS.notFound);
    try { await resolveAsk(organizationId, id, { by: 'user', userId: deciderId }); }
    catch (err) { log.warn('access ask: resolving a decline failed (platform_daily closes it)', { organizationId, err }); }
    await tellMember(organizationId, ask.member_id, id, 'declined');
    return { id, outcome: 'declined' };
}

/**
 * Close one open ask as granted or closed: claim-first (open → status), then its owed rows (signal none), then the member is
 * told. False when the claim matched nothing (another writer closed it first: nobody is told twice).
 */
async function closeAsk(organizationId: string, ask: Pick<AskRow, 'id' | 'member_id'>, status: 'granted' | 'closed', resolvedBy: ResolvedBy): Promise<boolean> {
    const { data, error } = await supabase.from('access_asks')
        .update({ status, closed_at: new Date().toISOString() })
        .eq('id', ask.id)
        .eq('organization_id', organizationId)
        .eq('status', 'open')
        .select('id');
    if (error) throw new Error('Could not close the ask.');
    if (((data ?? []) as unknown[]).length === 0) return false;
    try { await resolveAsk(organizationId, ask.id, resolvedBy); }
    catch (err) { log.warn('access ask: resolving a close failed (platform_daily closes it)', { organizationId, err }); }
    await tellMember(organizationId, ask.member_id, ask.id, status);
    return true;
}

// ── A member gone ───────────────────────────────────────────────────────────────────────────────────────

/**
 * The six gone sites (the departure, the delete, a permanent ban, every move to the system Client ROLE ID), held by
 * tests/notificationSettingsGoneParity.test.ts. Their asks are DELETED (the words with them; nothing reads them again), then
 * each open one's owed rows are resolved `system:gone`: after the delete, the claim, so an owe racing it is caught by one side
 * or the other (resolveIfClosed). Their own owed copies of other members' asks are resolved `system:gone` (the clock owes an
 * ask with no copy left again). Strict on the delete: a failure throws (each caller logs it).
 */
export async function accessAsksMemberGone(organizationId: string, memberId: number): Promise<void> {
    if (!organizationId) throw new Error('accessAsksMemberGone: organizationId is required');
    if (!isId(memberId)) return;
    const { data: own, error: ownError } = await supabase.from('access_asks')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('member_id', memberId)
        .eq('status', 'open')
        .limit(PASS_PAGE);
    if (ownError) throw new Error('Could not read their access asks.');
    const { error: deleteError } = await supabase.from('access_asks')
        .delete()
        .eq('organization_id', organizationId)
        .eq('member_id', memberId);
    if (deleteError) throw new Error('Could not remove their access asks.');
    for (const a of (own ?? []) as Array<{ id: string }>) {
        try { await resolveAsk(organizationId, a.id, { by: 'system', reason: 'gone' }); }
        catch (err) { log.warn('access ask: resolving a gone member\'s ask failed (platform_daily closes it)', { organizationId, err }); }
    }

    const { data: copies, error: copiesError } = await supabase.from('notifications')
        .select('source_id')
        .eq('organization_id', organizationId)
        .eq('user_id', memberId)
        .eq('source', ACCESS_ASK_SOURCE)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .limit(PASS_PAGE);
    if (copiesError) throw new Error('Could not read their owed access asks.');
    for (const c of (copies ?? []) as Array<{ source_id: string | null }>) {
        if (typeof c.source_id !== 'string') continue;
        await resolveCopy(organizationId, c.source_id, memberId, 'gone');
    }
}

// ── The pass (the clock, and the two hooks) ─────────────────────────────────────────────────────────────

export interface AccessAskPass { open: number; granted: number; closed: number; gone: number; unable: number; owed: number; left: number }

const emptyPass = (): AccessAskPass => ({ open: 0, granted: 0, closed: 0, gone: 0, unable: 0, owed: 0, left: 0 });

/** The open copies' recipients of one ask. Throws on a failed read. */
async function openCopiesOf(organizationId: string, askId: string): Promise<number[]> {
    const { data, error } = await supabase.from('notifications')
        .select('user_id')
        .eq('organization_id', organizationId)
        .eq('source', ACCESS_ASK_SOURCE)
        .eq('source_id', askId)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .order('user_id', { ascending: true })
        .limit(1000);
    if (error) throw new Error('Could not read the owed copies.');
    return ((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id);
}

/** A place in one org's open asks (oldest first): the keyset of an ask. */
type AskKeyset = { at: string; id: string };

/**
 * Where a clock tick that ran out of time stopped, for the next tick to start there (server.ts keeps it between ticks): the
 * org, and the last ask settled there (null: the org's first). Without it every tick would start again at the oldest ask of
 * the lowest org, and the asks past one tick's budget would never be settled.
 */
export interface AccessAsksResume { org: string; after: AskKeyset | null }

/**
 * One org's open asks, each asked the gate's own question: the member gone (missing, departed, deleted or on the Client ROLE
 * ID) → their asks deleted; the key off the list or its module off → closed and told; the member holds a name → granted and
 * told; else each open copy held by someone who can no longer give is resolved (their own copy), and an ask with no open copy
 * left is owed again to its givers. A read that fails leaves that ask as it is (logged, the next tick). Never throws.
 */
export async function settleAccessAsks(organizationId: string, opts: { stopAtMs?: number } = {}): Promise<AccessAskPass> {
    return (await settleOrg(organizationId, { stopAtMs: opts.stopAtMs, after: null })).pass;
}

/**
 * settleAccessAsks from the ask after `after` on. `last` is the last ask it settled (`after` when none); `stopped` when time
 * ran out before the org's last open ask. Who can give and each switch are read once per access and per module in the pass.
 */
async function settleOrg(organizationId: string, opts: { stopAtMs?: number; after: AskKeyset | null }): Promise<{ pass: AccessAskPass; last: AskKeyset | null; stopped: boolean }> {
    const pass = emptyPass();
    let last = opts.after;
    if (!organizationId) return { pass, last, stopped: false };
    const memo = grantingPolicyMemo();
    const givers: GiversMemo = new Map();
    const switches = new Map<string, Promise<boolean | null>>();
    const switchIn = (target: AskTarget): Promise<boolean | null> => {
        const key = target.module ?? '';
        let on = switches.get(key);
        if (!on) { on = switchOf(organizationId, target); switches.set(key, on); }
        return on;
    };
    // The Client role by its id; unplaced (or unread) is null, and then nothing but a gone member is decided.
    const clientRoleId: number | null = await getSystemRoles(organizationId).then((sys) => sys.client?.id ?? null, () => null);

    let after = opts.after;
    for (let page = 0; page < 50; page++) {
        let q = supabase.from('access_asks')
            .select('id, organization_id, member_id, ask_key, status, created_at')
            .eq('organization_id', organizationId)
            .eq('status', 'open');
        if (after) q = q.or(`created_at.gt.${quoteFilterValue(after.at)},and(created_at.eq.${quoteFilterValue(after.at)},id.gt.${quoteFilterValue(after.id)})`);
        const { data, error } = await q.order('created_at', { ascending: true }).order('id', { ascending: true }).limit(PASS_PAGE);
        if (error) { log.warn('access asks: the open asks could not be read', { organizationId }); return { pass, last, stopped: false }; }
        const rows = (data ?? []) as Array<AskRow & { created_at: string }>;
        if (rows.length === 0) break;

        const memberIds = [...new Set(rows.map((r) => r.member_id))];
        const { data: members, error: membersError } = await supabase.from('users')
            .select('id, role_id, deleted_at, departed_at')
            .eq('organization_id', organizationId)
            .in('id', memberIds)
            .limit(memberIds.length);
        if (membersError) { log.warn('access asks: the askers could not be read', { organizationId }); return { pass, last, stopped: false }; }
        const memberOf = new Map(((members ?? []) as Array<{ id: number; role_id: number | null; deleted_at: string | null; departed_at: string | null }>).map((m) => [m.id, m]));
        const goneDone = new Set<number>();

        for (let i = 0; i < rows.length; i++) {
            const ask = rows[i];
            if (opts.stopAtMs !== undefined && Date.now() > opts.stopAtMs) {
                pass.left += rows.length - i;
                return { pass, last, stopped: true };
            }
            pass.open += 1;
            try {
                const m = memberOf.get(ask.member_id);
                // Gone: no live row, recorded as left, or on the Client ROLE ID (a Client that cannot be placed decides nothing).
                const gone = !m || m.deleted_at !== null || m.departed_at !== null || (clientRoleId !== null && m.role_id === clientRoleId);
                if (gone) {
                    if (!goneDone.has(ask.member_id)) {
                        goneDone.add(ask.member_id);
                        await accessAsksMemberGone(organizationId, ask.member_id);
                    }
                    pass.gone += 1;
                    continue;
                }
                if (clientRoleId === null) { pass.left += 1; continue; }
                const target = askTargetOf(ask.ask_key);
                if (!target) {
                    if (await closeAsk(organizationId, ask, 'closed', { by: 'system', reason: 'closed' })) pass.closed += 1;
                    continue;
                }
                const on = await switchIn(target);
                if (on === null) { pass.left += 1; continue; }
                if (!on) {
                    if (await closeAsk(organizationId, ask, 'closed', { by: 'system', reason: 'closed' })) pass.closed += 1;
                    continue;
                }
                // The gate's own question; a read that throws leaves the ask open (never closed, never "no").
                if (await holdsAny(organizationId, ask.member_id, target, memo)) {
                    if (await closeAsk(organizationId, ask, 'granted', { by: 'system', reason: 'granted' })) pass.granted += 1;
                    continue;
                }
                const able = new Set((await giversOf(organizationId, target, ask.member_id, givers)).ids);
                let copies = await openCopiesOf(organizationId, ask.id);
                for (const userId of copies.filter((u) => !able.has(u))) {
                    await resolveCopy(organizationId, ask.id, userId, 'no_longer_able');
                    pass.unable += 1;
                }
                copies = copies.filter((u) => able.has(u));
                if (copies.length === 0 && able.size > 0) {
                    await oweAsk(organizationId, ask.id, [...able]);
                    pass.owed += 1;
                    // Closed since the page was read (a decline, a withdrawal, a gone site, a hook): its new rows go now.
                    await resolveIfClosed(organizationId, ask.id);
                }
            } catch (err) {
                pass.left += 1;
                log.warn('access asks: an ask was left as it is (a read failed)', { organizationId, err });
            } finally {
                last = { at: ask.created_at, id: ask.id };
            }
        }
        if (rows.length < PASS_PAGE) break;
        const tail = rows[rows.length - 1];
        after = { at: tail.created_at, id: tail.id };
    }
    return { pass, last, stopped: false };
}

/**
 * The hooks after the two writes a giver makes from the ask (updateUser's role move, updateRolePermissions): the same pass at
 * once, best effort (logged, never thrown, never undoing the write). The clock is the guarantee.
 */
export async function settleAccessAsksAfterChange(organizationId: string | undefined): Promise<void> {
    if (!organizationId) return;
    try { await settleAccessAsks(organizationId); }
    catch (err) { log.warn('access asks: the settle after a change failed (the clock settles it)', { organizationId, err }); }
}

/**
 * CRON_JOBS.access_asks: every org with an open ask, one pass each, until `stopAtMs`. It starts where the last tick stopped
 * (`resume`) and answers where this one stopped: null once it reached the last open ask, so a backlog past one tick's budget
 * is settled over the next ticks, never only its head. Never throws.
 */
export async function runAccessAsksClock(opts: { stopAtMs?: number; resume?: AccessAsksResume | null; due?: MinuteDueAnswer } = {}): Promise<AccessAskPass & { orgs: number; failed: boolean; resume: AccessAsksResume | null }> {
    const total = { ...emptyPass(), orgs: 0, failed: false };
    // The minute's answer (sweeps/fiveMinuteDue.ts accessAskOpenDue): no open ask anywhere is a pass whose first page came back empty
    // (the next tick starts at the start).
    if (opts.due && !opts.due.mayHave('access_asks')) return { ...total, resume: null };
    const start = opts.resume ?? null;
    // Where the next tick starts should this one fail part way: the furthest point settled.
    let reached: AccessAsksResume | null = start;
    let lastOrg: string | null = null;
    try {
        for (let page = 0; page < 100; page++) {
            let q = supabase.from('access_asks').select('organization_id').eq('status', 'open');
            if (lastOrg !== null) q = q.gt('organization_id', lastOrg);
            else if (start !== null) q = q.gte('organization_id', start.org);
            const { data, error } = await q.order('organization_id', { ascending: true }).limit(ORG_PAGE);
            if (error) { total.failed = true; log.warn('access asks clock: the orgs could not be read'); return { ...total, resume: reached }; }
            const rows = (data ?? []) as Array<{ organization_id: string }>;
            if (rows.length === 0) break;
            const orgs = [...new Set(rows.map((r) => r.organization_id))];
            for (const org of orgs) {
                const from = start !== null && org === start.org ? start.after : null;
                if (opts.stopAtMs !== undefined && Date.now() > opts.stopAtMs) return { ...total, resume: { org, after: from } };
                const { pass: p, last, stopped } = await settleOrg(org, { stopAtMs: opts.stopAtMs, after: from });
                total.orgs += 1;
                for (const k of Object.keys(p) as Array<keyof AccessAskPass>) total[k] += p[k];
                reached = { org, after: last };
                if (stopped) return { ...total, resume: reached };
            }
            lastOrg = rows[rows.length - 1].organization_id;
        }
    } catch (err) {
        total.failed = true;
        log.error('access asks clock failed', { err });
        return { ...total, resume: reached };
    }
    return { ...total, resume: null };
}

// ── platform_daily's two cleanups ───────────────────────────────────────────────────────────────────────

/**
 * Closed asks past ASK_RETENTION_DAYS (their reason and words with them), and every open `access_ask` row whose ask is no
 * longer open (a resolve that failed before a delete or a close): resolved `system:gone`. Paged to an empty page; never throws.
 */
export async function pruneAccessAsks(nowMs: number = Date.now()): Promise<{ pruned: { total: number; byOrg: Record<string, number> }; orphans: { total: number; byOrg: Record<string, number> } }> {
    const pruned = { total: 0, byOrg: {} as Record<string, number> };
    const orphans = { total: 0, byOrg: {} as Record<string, number> };
    try {
        const cutoff = new Date(nowMs - ASK_RETENTION_DAYS * DAY_MS).toISOString();
        for (let page = 0; page < PRUNE_MAX_PAGES; page++) {
            const { data, error } = await supabase.from('access_asks')
                .select('id, organization_id')
                .neq('status', 'open')
                .lt('closed_at', cutoff)
                .order('closed_at', { ascending: true })
                .order('id', { ascending: true })
                .limit(PRUNE_PAGE);
            if (error) { log.warn('pruneAccessAsks: select failed', { code: (error as { code?: string }).code }); break; }
            const rows = (data ?? []) as Array<{ id: string; organization_id: string }>;
            if (rows.length === 0) break;
            const { data: gone, error: deleteError } = await supabase.from('access_asks')
                .delete()
                .in('id', rows.map((r) => r.id))
                .neq('status', 'open')
                .lt('closed_at', cutoff)
                .select('id, organization_id');
            if (deleteError) { log.warn('pruneAccessAsks: delete failed', { code: (deleteError as { code?: string }).code }); break; }
            const removed = (gone ?? []) as Array<{ id: string; organization_id: string }>;
            for (const r of removed) { pruned.total += 1; pruned.byOrg[r.organization_id] = (pruned.byOrg[r.organization_id] ?? 0) + 1; }
            if (removed.length === 0) { log.warn('pruneAccessAsks made no progress; stopping'); break; }
        }
    } catch (err) {
        log.warn('pruneAccessAsks threw', { err });
    }
    try {
        let afterId = 0;
        for (let page = 0; page < PRUNE_MAX_PAGES; page++) {
            const { data, error } = await supabase.from('notifications')
                .select('id, organization_id, source_id')
                .eq('source', ACCESS_ASK_SOURCE)
                .eq('kind', 'action')
                .is('resolved_at', null)
                .gt('id', afterId)
                .order('id', { ascending: true })
                .limit(PRUNE_PAGE);
            if (error) { log.warn('pruneAccessAsks: the owed rows could not be read'); break; }
            const rows = (data ?? []) as Array<{ id: number; organization_id: string; source_id: string | null }>;
            if (rows.length === 0) break;
            afterId = rows[rows.length - 1].id;
            const askIds = [...new Set(rows.map((r) => r.source_id).filter((s): s is string => typeof s === 'string' && UUID_RE.test(s)))];
            const { data: open, error: openError } = askIds.length === 0 ? { data: [], error: null } : await supabase.from('access_asks')
                .select('id')
                .in('id', askIds)
                .eq('status', 'open')
                .limit(askIds.length);
            if (openError) { log.warn('pruneAccessAsks: the open asks could not be read'); break; }
            const stillOpen = new Set(((open ?? []) as Array<{ id: string }>).map((r) => r.id));
            const done = new Set<string>();
            for (const r of rows) {
                const key = `${r.organization_id}|${r.source_id}`;
                if (typeof r.source_id !== 'string' || stillOpen.has(r.source_id) || done.has(key)) continue;
                done.add(key);
                try {
                    const n = await resolveAsk(r.organization_id, r.source_id, { by: 'system', reason: 'gone' });
                    orphans.total += n;
                    orphans.byOrg[r.organization_id] = (orphans.byOrg[r.organization_id] ?? 0) + n;
                } catch (err) {
                    log.warn('pruneAccessAsks: an orphan could not be resolved', { organizationId: r.organization_id, err });
                }
            }
            if (rows.length < PRUNE_PAGE) break;
        }
    } catch (err) {
        log.warn('pruneAccessAsks (orphans) threw', { err });
    }
    return { pruned, orphans };
}
