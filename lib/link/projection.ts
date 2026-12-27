// An operation as it crosses to a partner, both ways. Out: only what is listed here, in the shape every 15.x server reads.
// In: another server's word, rebuilt field by field, with its sizes and types held.
import type { HydratedOperation } from '../../types.js';
import { stripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import { nameFrom } from './names.js';
import { LINK_ANSWERS, LINK_MARKS, type LinkBoardMark, type LinkMarkKind, type LinkOpPerson, type LinkOpPlan } from './types.js';
import type { Shown } from './people.js';

/** One of a partner's people on our operation, as stored. */
export interface GuestRow { operation_id: string; peer_id: string; remote_user_handle: string; display_name: string | null; role: string | null; ship_text: string | null; rsvp_status: string; is_ready: boolean; updated_at: string }

const list = <T>(v: T[] | undefined | null): T[] => (Array.isArray(v) ? v : []);

/** What a board mark is drawn from, without anything that points at a member, a ship or a unit of ours. */
function markData(raw: unknown): Record<string, unknown> {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([k, v]) => {
        if (/id$|ids$|user|member|assign|participant/i.test(k)) return false;
        return typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 200)
            || (Array.isArray(v) && v.every((n) => typeof n === 'number'));
    }));
}

/**
 * Our operation for one partner. Every field is named, none is copied over. Left empty although 15.x filled them: the comms plan and
 * the commander's own notes, which stay in the organisation. Never there: money, the log, the join code, who holds which seat or task,
 * and what any other partner sends.
 */
export function snapshotOf(op: HydratedOperation, people: ReadonlyMap<number, Shown>, theirs: { accepted: boolean; invitedAt: string; acceptedAt: string | null; guests: readonly GuestRow[] }): Record<string, unknown> {
    const named = (id: number | undefined) => (typeof id === 'number' ? people.get(id)?.label : undefined);
    const places = [op.location, ...list(op.additionalLocations)].filter((l): l is NonNullable<typeof l> => !!l).map((l) => ({ id: 0, name: l.name, type: l.type }));
    return {
        id: op.id, name: op.name, type: op.type, status: op.status, description: op.description,
        isJoint: true, isSpecial: false, isTraining: op.isTraining, clearanceLevel: op.clearanceLevel, maxParticipants: op.maxParticipants,
        createdAt: op.createdAt, updatedAt: op.updatedAt, scheduledStart: op.scheduledStart, scheduledEnd: op.scheduledEnd,
        activeStartTime: op.activeStartTime, activeEndTime: op.activeEndTime, roe: op.roe, commsPlan: [], liveStatus: op.liveStatus,
        locationText: op.locationText, additionalLocationTexts: op.additionalLocationTexts, location: op.location ? places[0] : undefined, additionalLocations: op.location ? places.slice(1) : places,
        limitingMarkers: list(op.limitingMarkers).map((m, i) => ({ id: i + 1, name: m.name, code: m.code })),
        ownerId: 0, owner: { id: 0, name: named(op.ownerId) ?? 'Command' },
        participants: list(op.participants).filter((p) => named(p.userId) !== undefined).map((p, i) => ({
            userId: i + 1, user: { id: i + 1, name: named(p.userId) }, timeJoined: p.timeJoined, isReady: p.isReady,
            roleRequested: p.roleRequested, shipUtilized: p.shipUtilized, rsvpStatus: p.rsvpStatus, liveStatus: p.liveStatus,
        })),
        phases: list(op.phases).map((p) => ({ id: p.id, operationId: op.id, name: p.name, description: p.description, phaseType: p.phaseType, sortOrder: p.sortOrder, status: p.status, color: p.color, createdAt: p.createdAt })),
        scheduleEntries: list(op.scheduleEntries).map((e) => ({ id: e.id, operationId: op.id, label: e.label, scheduledTime: e.scheduledTime, phaseId: e.phaseId, notes: e.notes, status: e.status, sortOrder: e.sortOrder, createdAt: e.createdAt })),
        tasks: list(op.tasks).map((t) => ({ id: t.id, operationId: op.id, title: t.title, description: t.description, taskType: t.taskType, phaseId: t.phaseId, status: t.status, priority: t.priority, sortOrder: t.sortOrder, createdAt: t.createdAt })),
        commandNodes: list(op.commandNodes).map((n) => ({ id: n.id, operationId: op.id, parentId: n.parentId, label: n.label, nodeType: n.nodeType, posX: n.posX, posY: n.posY, color: n.color, icon: n.icon, sortOrder: n.sortOrder, liveStatus: n.liveStatus, createdAt: n.createdAt })),
        boardElements: list(op.boardElements).map((b) => ({ id: b.id, operationId: op.id, elementType: b.elementType, label: b.label, posX: b.posX, posY: b.posY, width: b.width, height: b.height, rotation: b.rotation, color: b.color, data: markData(b.data), layer: b.layer, sortOrder: b.sortOrder, createdAt: b.createdAt })),
        logistics: list(op.logistics).map((l) => ({ id: l.id, operationId: op.id, itemName: l.itemName, quantityNeeded: l.quantityNeeded, quantityFulfilled: l.quantityFulfilled, category: l.category, status: l.status, notes: l.notes, createdAt: l.createdAt })),
        alliedOrgs: [{ operationId: op.id, peerId: '', accepted: theirs.accepted, invitedAt: theirs.invitedAt, acceptedAt: theirs.acceptedAt }],
        alliedParticipants: theirs.guests.map((g) => ({
            operationId: op.id, peerId: '', remoteUserHandle: g.remote_user_handle, displayName: g.display_name, avatarUrl: null, role: g.role, shipText: g.ship_text,
            rsvpStatus: g.rsvp_status, isReady: g.is_ready, updatedAt: g.updated_at,
        })),
        tracksUec: false, totalUec: 0, totalCosts: 0, payoutMode: 'equal', log: [],
    };
}

// ── In ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Bigger than any real operation. A snapshot past it is dropped whole. */
export const SNAPSHOT_MAX = 1_000_000;
export class Malformed extends Error { constructor() { super('malformed_request'); this.name = 'Malformed'; } }

/** A version as a partner counts it, and as our column holds it. */
export function versionOf(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > 2_147_483_647) throw new Malformed();
    return raw;
}

type Raw = Record<string, unknown>;
const rows = (v: unknown, most: number): Raw[] => (Array.isArray(v) ? v.slice(0, most).filter((x): x is Raw => x !== null && typeof x === 'object' && !Array.isArray(x)) : []);
const line = (v: unknown, most = 160): string => stripHtmlSingleLine(v, most);
const lineOrNull = (v: unknown, most = 160): string | null => line(v, most) || null;
const prose = (v: unknown, most = 20_000): string | null => stripHtml(v, most) || null;
const instant = (v: unknown): string | null => (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1_000_000_000, Math.max(0, Math.trunc(v))) : 0);

export const answerOf = (v: unknown): string => ((LINK_ANSWERS as readonly string[]).includes(v as string) ? v as string : 'Pending');

function personOf(name: string, role: unknown, ship: unknown, answer: unknown, ready: unknown): LinkOpPerson {
    return { name, role: lineOrNull(role), ship: lineOrNull(ship), answer: answerOf(answer), ready: ready === true };
}

const number = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100_000, Math.max(-100_000, v)) : 0);
const size = (v: unknown): number | null => number(v) > 0 ? number(v) : null;
/** The points of one drawn line, and of a whole board. */
const POINTS_MAX = 4000;
const BOARD_POINTS_MAX = 40_000;

/** A mark's line, or none when it is not one or the board has had its share. */
function pointsOf(m: Raw, room: { left: number }): number[] {
    const points = m.data !== null && typeof m.data === 'object' ? (m.data as Raw).points : null;
    if (!Array.isArray(points) || points.length > Math.min(POINTS_MAX, room.left) || !points.every((p) => typeof p === 'number' && Number.isFinite(p))) return [];
    room.left -= points.length;
    return points as number[];
}

/** A board mark as a canvas may be handed it: a kind we draw, numbers that are numbers, a colour that is one. */
function markOf(m: Raw, room: { left: number }): LinkBoardMark {
    const data = m.data !== null && typeof m.data === 'object' ? m.data as Raw : {};
    const all = pointsOf(m, room);
    const points = all.slice(0, all.length - (all.length % 2)).map(number);
    return {
        kind: (LINK_MARKS as readonly unknown[]).includes(m.elementType) ? m.elementType as LinkMarkKind : 'icon', label: lineOrNull(m.label, 120),
        x: number(m.posX), y: number(m.posY), width: size(m.width), height: size(m.height), rotation: number(m.rotation),
        colour: typeof m.color === 'string' && /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : null, points: points.length >= 4 ? points : null, freehand: data.freehand === true,
    };
}

/** Who answers to whom, from the top down. One whose parent is not there stands at the top, and a loop is walked once. */
function commandOf(raw: unknown): LinkOpPlan['command'] {
    const idOf = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);
    const nodes = rows(raw, 300).map((n) => ({ id: idOf(n.id), parent: idOf(n.parentId), label: line(n.label), order: number(n.sortOrder) })).filter((n) => n.label !== '').sort((a, b) => a.order - b.order);
    const there = new Set(nodes.map((n) => n.id));
    const out: LinkOpPlan['command'] = [];
    const walked = new Set<(typeof nodes)[number]>();
    const walk = (n: (typeof nodes)[number], depth: number): void => {
        if (walked.has(n)) return;
        walked.add(n);
        out.push({ label: n.label, depth });
        if (n.id !== null) for (const c of nodes) if (c.parent === n.id) walk(c, depth + 1);
    };
    for (const n of nodes) if (n.parent === null || !there.has(n.parent)) walk(n, 0);
    for (const n of nodes) walk(n, 0);
    return out;
}

// ── Kept ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Half of a character that needs two: text no jsonb column takes. */
const HALVES = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
/** Text as it came, cut well past what is shown of it: tags are taken out when it is read. */
const words = (v: unknown, shown: number): string | undefined => (typeof v === 'string' && v !== '' ? v.slice(0, shown * 3).replace(HALVES, '') : undefined);
const figure = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const named = (v: unknown, shown: number): { name?: string } | undefined => (v !== null && typeof v === 'object' && !Array.isArray(v) ? { name: words((v as Raw).name, shown) } : undefined);
const yes = (v: unknown): true | undefined => (v === true ? true : undefined);

/**
 * A partner's snapshot as it may be stored: what planOf and ourAnswersOn read and nothing else, each field by its name, each list as
 * long as it is drawn, so that neither its size nor how many values it holds is the partner's choice. Null for "nothing to show".
 */
export function storableSnapshot(raw: unknown): Record<string, unknown> | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Malformed();
    const s = raw as Raw;
    const level = s.clearanceLevel;
    const room = { left: BOARD_POINTS_MAX };
    const idOf = (v: unknown): string | number | undefined => (typeof v === 'string' ? words(v, 27) : figure(v));
    const kept = {
        name: words(s.name, 200), type: words(s.type, 60), status: words(s.status, 40), description: words(s.description, 20_000), situation: words(s.situation, 20_000), isTraining: yes(s.isTraining),
        // One that is no number stays unreadable, never becomes "none"
        clearanceLevel: tooMarked(s.limitingMarkers) ? 'unreadable' : level === undefined || level === null ? undefined : figure(level) ?? 'unreadable',
        limitingMarkers: rows(s.limitingMarkers, 100).map((m) => ({ code: words(m.code, 60), name: words(m.name, 120) })),
        maxParticipants: figure(s.maxParticipants), scheduledStart: words(s.scheduledStart, 40), scheduledEnd: words(s.scheduledEnd, 40), activeStartTime: words(s.activeStartTime, 40), activeEndTime: words(s.activeEndTime, 40),
        roe: words(s.roe, 20_000), commanderNotes: words(s.commanderNotes, 20_000),
        locationText: words(s.locationText, 200), additionalLocationTexts: Array.isArray(s.additionalLocationTexts) ? s.additionalLocationTexts.slice(0, 20).map((p) => words(p, 200) ?? '') : undefined,
        location: named(s.location, 200), additionalLocations: rows(s.additionalLocations, 20).map((l) => ({ name: words(l.name, 200) })), owner: named(s.owner, 160),
        participants: rows(s.participants, 500).map((p) => ({ user: named(p.user, 160), roleRequested: words(p.roleRequested, 160), shipUtilized: words(p.shipUtilized, 160), rsvpStatus: words(p.rsvpStatus, 40), isReady: yes(p.isReady) })),
        phases: rows(s.phases, 200).map((p) => ({ name: words(p.name, 160), description: words(p.description, 4000), status: words(p.status, 40) })),
        scheduleEntries: rows(s.scheduleEntries, 200).map((e) => ({ label: words(e.label, 160), scheduledTime: words(e.scheduledTime, 40), notes: words(e.notes, 4000) })),
        tasks: rows(s.tasks, 300).map((t) => ({ title: words(t.title, 160), description: words(t.description, 4000), status: words(t.status, 40) })),
        logistics: rows(s.logistics, 300).map((l) => ({ itemName: words(l.itemName, 160), quantityNeeded: figure(l.quantityNeeded), quantityFulfilled: figure(l.quantityFulfilled) })),
        commandNodes: rows(s.commandNodes, 300).map((n) => ({ id: idOf(n.id), parentId: idOf(n.parentId), label: words(n.label, 160), sortOrder: figure(n.sortOrder) })),
        boardElements: rows(s.boardElements, 1000).map((m) => {
            const points = pointsOf(m, room);
            const freehand = yes(m.data !== null && typeof m.data === 'object' ? (m.data as Raw).freehand : undefined);
            return {
                elementType: words(m.elementType, 40), label: words(m.label, 120), posX: figure(m.posX), posY: figure(m.posY), width: figure(m.width), height: figure(m.height), rotation: figure(m.rotation),
                color: words(m.color, 20), layer: figure(m.layer), sortOrder: figure(m.sortOrder), data: points.length > 0 || freehand ? { points: points.length > 0 ? points : undefined, freehand } : undefined,
            };
        }),
        // Compared with what our members said, so cut nowhere near it
        alliedParticipants: rows(s.alliedParticipants, 300).map((p) => ({ remoteUserHandle: words(p.remoteUserHandle, 120), displayName: words(p.displayName, 120), shipText: words(p.shipText, 200), rsvpStatus: words(p.rsvpStatus, 40), isReady: yes(p.isReady) })),
    };
    const text = JSON.stringify(kept);
    // A NUL is text no column holds
    if (text.length > SNAPSHOT_MAX || text.includes('\\u0000')) throw new Malformed();
    const out = JSON.parse(text) as Record<string, unknown>;
    for (const [k, v] of Object.entries(out)) if (Array.isArray(v) && v.length === 0) delete out[k];
    // Its own size, so that what one partner fills can be added up without reading it
    return { ...out, [KEPT_SIZE]: text.length };
}
export const KEPT_SIZE = 'keptSize';

/** Markers that are no list, or more than are read: one left out would let somebody in. */
const tooMarked = (v: unknown): boolean => v !== undefined && v !== null && (!Array.isArray(v) || v.length > 100);

/** A stored snapshot as our screens draw it. Read this way every time: what an older version stored was not looked at. */
export function planOf(raw: unknown): LinkOpPlan | null {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const s = raw as Raw;
    const status = line(s.status, 40);
    const nested = (v: unknown): Raw => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Raw : {});
    const room = { left: BOARD_POINTS_MAX };
    const places = [s.locationText, ...(Array.isArray(s.additionalLocationTexts) ? s.additionalLocationTexts.slice(0, 20) : []), nested(s.location).name, ...rows(s.additionalLocations, 20).map((l) => l.name)]
        .map((p) => line(p, 200)).filter((p) => p !== '');
    const level = s.clearanceLevel;
    return {
        name: line(s.name, 200) || 'Untitled operation', type: line(s.type, 60), status: ['Planning', 'Scheduled', 'Active', 'Concluded'].includes(status) ? status : 'Scheduled',
        description: prose(s.description), situation: prose(s.situation), training: s.isTraining === true,
        // A level nobody can read is one nobody here holds
        clearanceLevel: tooMarked(s.limitingMarkers) ? Number.MAX_SAFE_INTEGER : level === undefined || level === null ? 0 : typeof level === 'number' && Number.isSafeInteger(level) && level >= 0 ? level : Number.MAX_SAFE_INTEGER,
        markers: rows(s.limitingMarkers, 100).map((m) => ({ code: line(m.code, 60) || '?', name: line(m.name, 120) })),
        maxParticipants: typeof s.maxParticipants === 'number' && s.maxParticipants > 0 ? count(s.maxParticipants) : null,
        scheduledStart: instant(s.scheduledStart), scheduledEnd: instant(s.scheduledEnd), startedAt: instant(s.activeStartTime), endedAt: instant(s.activeEndTime),
        roe: prose(s.roe), notes: prose(s.commanderNotes), places: [...new Set(places)],
        lead: s.owner ? nameFrom(nested(s.owner).name, 160) || null : null,
        people: rows(s.participants, 500).map((p) => personOf(nameFrom(nested(p.user).name, 160) || 'Member', p.roleRequested, p.shipUtilized, p.rsvpStatus, p.isReady)),
        phases: rows(s.phases, 200).map((p) => ({ name: line(p.name), description: prose(p.description, 4000), status: lineOrNull(p.status, 40) })),
        schedule: rows(s.scheduleEntries, 200).map((e) => ({ label: line(e.label), at: instant(e.scheduledTime), notes: prose(e.notes, 4000) })),
        tasks: rows(s.tasks, 300).map((t) => ({ title: line(t.title), description: prose(t.description, 4000), status: lineOrNull(t.status, 40) })),
        supplies: rows(s.logistics, 300).map((l) => ({ item: line(l.itemName), needed: count(l.quantityNeeded), have: count(l.quantityFulfilled) })),
        command: commandOf(s.commandNodes),
        board: rows(s.boardElements, 1000).sort((a, b) => number(a.layer) - number(b.layer) || number(a.sortOrder) - number(b.sortOrder)).map((m) => markOf(m, room)),
    };
}

export interface Said { displayName?: string | null; shipText?: string | null; rsvpStatus?: string | null; isReady?: boolean; removed?: boolean }
export const GONE = 'gone';
/** An answer as one word, to tell whether the host already has it. */
export const saidAs = (a: Said): string => (a.removed ? GONE : JSON.stringify([a.displayName ?? '', a.shipText ?? '', a.rsvpStatus ?? '', a.isReady === true]));

/** Our people as the host lists them on its copy, by the name each is filed under. */
export function ourAnswersOn(raw: unknown): Map<string, string> {
    const listed = raw !== null && typeof raw === 'object' ? rows((raw as Raw).alliedParticipants, 300) : [];
    const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    return new Map(listed.flatMap((p) => {
        const handle = (text(p.remoteUserHandle) ?? '').slice(0, 120);
        return handle ? [[handle, saidAs({ displayName: text(p.displayName), shipText: text(p.shipText), rsvpStatus: text(p.rsvpStatus), isReady: p.isReady === true })] as const] : [];
    }));
}
