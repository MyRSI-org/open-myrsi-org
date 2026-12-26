/**
 * The owner's set-up list for a release — the decisions v16 brought, in the order they matter (Broadcasts 1j "Day
 * one, for an owner").
 *
 * Every decision here already has a safe answer in place: nothing on the list is broken while the org decides, and
 * nothing expires. A row says what the decision is, what it is doing NOW (counted from the org's own data), and who
 * it touches, in people; it links to the page where it is changed. The one stored answer is "looked at this, keep
 * it" — the settings stay the truth, so a row never claims a setting the org does not have.
 *
 * Who may send an emergency message (inherited from a radio-era permission), where Discord alerts post, duty
 * shifts and quiet time, the six modules that arrived switched on, who manages radio nets, and who can delete old
 * records. A later module APPENDS its rows with their release line; a row is never removed from a shipped
 * release.
 *
 * Pure: the server computes each row's facts (lib/db/console.ts) and the client renders them with these words.
 */
import type { ConsolePageId } from './pages.js';
import type { DutyMode } from '../../types.js';

/** The decision key's shape (CHECK org_setup_answers_decision_key_shape). */
export const SETUP_DECISION_KEY_RE = /^[a-z][a-z0-9_.]{1,63}$/;

/** What the server counts for each row. A row whose facts could not be read is `unavailable`, never a zero. */
export interface SetupFactsByKey {
    'roles.emergency_senders': { senders: number; outsideAdmin: number };
    'discord.alert_routes': { connected: boolean; routed: number; routes: number };
    'duty.shifts': { mode: DutyMode; quietAfterMinutes: number; dutyPeople: number };
    'modules.arrived_on': { on: number; of: number; members: number };
    'comms.net_managers': { managers: number };
    'console.purge_holders': { holders: number };
    'people.position_advertising': { unadvertised: number; positions: number };
}
export type SetupDecisionKey = keyof SetupFactsByKey;

/** NOW, as the row renders it: a registered status word (lib/statusVocabulary.ts) or none, and one line. */
export interface SetupNow { word: string | null; detail: string }

export interface SetupDecision<K extends SetupDecisionKey = SetupDecisionKey> {
    readonly key: K;
    /** The release line the row belongs to (lib/version.ts RELEASE_KEY's shape). */
    readonly release: string;
    readonly title: string;
    /** The row's own permission: who may change what it is about (and so may keep it). */
    readonly permission: string;
    /** Where it is changed. */
    readonly link: ConsolePageId;
    /** The one thing on that page it is changed on, when the page has one. */
    readonly linkItem?: string;
    now(facts: SetupFactsByKey[K]): SetupNow;
    /** Who it touches, in people; null = not a count of people ("—"). */
    touches(facts: SetupFactsByKey[K]): string | null;
}

const people = (n: number): string => (n === 1 ? '1 person' : `${n} people`);
const members = (n: number): string => (n === 1 ? '1 member' : `${n} members`);

const decision = <K extends SetupDecisionKey>(d: SetupDecision<K>): SetupDecision<K> => Object.freeze({ ...d });

export const SETUP_DECISIONS: readonly SetupDecision[] = Object.freeze([
    decision({
        key: 'roles.emergency_senders',
        release: '16.0',
        title: 'Who may send an emergency message?',
        permission: 'admin:config:roles',
        link: 'people.sets',
        now: (f) => (f.outsideAdmin > 0
            ? { word: 'Too wide', detail: `${people(f.senders)} can ring every member's phone, ${f.outsideAdmin} of them outside the Admin set` }
            : { word: null, detail: f.senders === 0 ? 'Nobody can send one' : `Only the Admin set can send one (${people(f.senders)})` }),
        touches: (f) => people(f.senders),
    }),
    decision({
        key: 'discord.alert_routes',
        release: '16.0',
        title: 'Where Discord alerts are posted',
        permission: 'admin:config:discord',
        link: 'connections.discord',
        now: (f) => (f.connected
            ? { word: null, detail: `${f.routed} of ${f.routes} alerts post to a channel` }
            : { word: 'Not set up', detail: 'Discord is not connected. Alerts still reach members in the app.' }),
        touches: () => null,
    }),
    decision({
        key: 'duty.shifts',
        release: '16.0',
        title: 'Duty shifts and quiet time',
        permission: 'admin:config:branding',
        link: 'modules',
        linkItem: 'duty',
        now: (f) => (f.mode === 'off'
            ? { word: null, detail: 'Off · no shifts' }
            : { word: null, detail: `Shifts on · quiet after ${f.quietAfterMinutes} minutes` }),
        touches: (f) => people(f.dutyPeople),
    }),
    decision({
        key: 'modules.arrived_on',
        release: '16.0',
        title: 'Six modules arrived switched on',
        permission: 'admin:config:features',
        link: 'modules',
        now: (f) => ({ word: null, detail: `${f.on} of ${f.of} still on` }),
        touches: (f) => members(f.members),
    }),
    decision({
        key: 'comms.net_managers',
        release: '16.0',
        title: 'Who manages radio nets',
        permission: 'admin:config:roles',
        link: 'people.sets',
        now: (f) => ({ word: null, detail: `${people(f.managers)} can make, rename and delete nets` }),
        touches: (f) => people(f.managers),
    }),
    decision({
        key: 'console.purge_holders',
        release: '16.0',
        title: 'Who can delete old records',
        permission: 'admin:config:roles',
        link: 'people.sets',
        now: (f) => ({ word: null, detail: `${people(f.holders)} can manage permission sets` }),
        touches: (f) => people(f.holders),
    }),
    // Every position arrived advertised nowhere (v15 never showed the choice), so members could not see its vacancies. People
    // Ops' Openings asks the same question of whoever may set it (lib/db/console.ts readAdvertisingPrompt).
    decision({
        key: 'people.position_advertising',
        release: '16.0',
        title: 'Where vacancies are advertised',
        permission: 'hr:manage:positions',
        link: 'structure.positions',
        now: (f) => (f.unadvertised > 0
            ? { word: 'Not set up', detail: `${f.unadvertised} of ${f.positions} ${f.positions === 1 ? 'position is' : 'positions are'} not advertised, so members can't apply for their vacancies` }
            : { word: null, detail: f.positions === 0 ? 'No positions yet' : 'Every position is advertised' }),
        touches: () => null,
    }),
] as SetupDecision[]);

const BY_KEY: ReadonlyMap<string, SetupDecision> = new Map(SETUP_DECISIONS.map((d) => [d.key, d]));

export const isSetupDecisionKey = (v: unknown): v is SetupDecisionKey => typeof v === 'string' && BY_KEY.has(v);

export function setupDecision(key: SetupDecisionKey): SetupDecision {
    const d = BY_KEY.get(key);
    if (!d) throw new Error(`setupDecision: ${key} is not a set-up decision`);
    return d;
}

/** The rows of one release line, in order. */
export const setupDecisionsFor = (release: string): SetupDecision[] => SETUP_DECISIONS.filter((d) => d.release === release);

/** A row as the list draws it: an answered row reads Answered; otherwise its own NOW. */
export function setupRowNow<K extends SetupDecisionKey>(d: SetupDecision<K>, facts: SetupFactsByKey[K], answered: boolean): SetupNow {
    const now = d.now(facts);
    return answered ? { word: 'Answered', detail: now.detail } : now;
}
