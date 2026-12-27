// What the partner link shows a browser. It imports types only, so the screens and the server read one set of shapes.
import type { AllyDesk, AllyOf } from '../myrsiAlly/types.js';

/** What a partner may take from us, one switch each. All off until somebody turns them on. */
export interface LinkChannels {
    reports?: boolean;
    warrants?: boolean;
    bulletins?: boolean;
    operations?: boolean;
    roster?: boolean;
    fleet?: boolean;
}
export const LINK_CHANNELS = ['reports', 'warrants', 'bulletins', 'operations', 'roster', 'fleet'] as const;
export type LinkChannel = typeof LINK_CHANNELS[number];

export const LINK_KINDS = ['Alliance', 'Neutral', 'Rivalry'] as const;
export type LinkKind = typeof LINK_KINDS[number];

/** The highest clearance level the ceilings may name. */
export const LINK_CEILING_MAX = 5;

export type LinkHealth = 'unknown' | 'healthy' | 'degraded' | 'down';

/** A partner as any member allowed to read Alliances sees it. */
export interface LinkEntry {
    id: string;
    /** What we call it. */
    name: string;
    /** What it calls itself, where that differs. */
    theirName: string | null;
    tag: string | null;
    blurb: string | null;
    status: string;
    type: string;
    lastContactAt: string | null;
}

/** A partner as somebody who manages Alliances sees it. Never a key, only whether there is one. */
export interface LinkPartner extends LinkEntry {
    label: string;
    baseUrl: string;
    inboundMaxClearance: number;
    outboundMaxClearance: number;
    channels: LinkChannels;
    pairingState: string;
    /** The other side's code has been typed in and still counts. */
    codeEntered: boolean;
    hasKey: boolean;
    createdAt: string;
    health: LinkHealth;
    failures: number;
    lastOkAt: string | null;
    nextAttemptAt: string | null;
    alert: string | null;
    /** A name of this partner's reads as ours, or as another partner's. */
    nameClash: 'ours' | 'partner' | null;
    /** An org on myrsi.org. Null: a partner on its own server. */
    ally: AllyOf | null;
}

/** Our own card, as partners see it. */
export interface LinkCard {
    orgName: string;
    orgTag?: string;
    iconUrl?: string;
    blurb?: string;
    directoryVisible: boolean;
}

export interface LinkRosterMember {
    id: number;
    rsiHandle: string;
    name: string;
    avatarUrl: string | null;
    rankName: string | null;
    rankIcon: string | null;
    unitName: string | null;
    roleName: string | null;
    isDuty: boolean;
    specializations: Array<{ name: string; icon: string | null }>;
}
export interface LinkRoster { memberCount: number; members: LinkRosterMember[]; fetchedAt: string }
export interface LinkFleet {
    groupCount: number;
    totalShips: number;
    shipsByCategory: Array<{ category: string; count: number }>;
    groups: Array<{ name: string; type: string; totalShips: number }>;
    fetchedAt: string;
}

/** One person on a partner's operation, as the partner names them. */
export interface LinkOpPerson { name: string; role: string | null; ship: string | null; answer: string; ready: boolean }

/** A partner's operation: our copy, read only. `plan` is null while the partner shares no more than its existence. */
export interface LinkOperation {
    id: string;
    partnerId: string;
    partnerName: string;
    partnerTheirName: string | null;
    accepted: boolean;
    invitedAt: string;
    updatedAt: string | null;
    plan: LinkOpPlan | null;
    /** Our own people's answers; only on the operation's own page. */
    ours?: Array<{ userId: number; name: string; answer: string; ship: string | null; ready: boolean }>;
}
/** What a mark on a tactical board may be. */
export const LINK_MARKS = ['unit', 'waypoint', 'ship', 'icon', 'zone', 'line', 'text'] as const;
export type LinkMarkKind = typeof LINK_MARKS[number];
/** One mark, drawn in the order it is listed. `points` are a line's own, in pairs from where it stands. */
export interface LinkBoardMark {
    kind: LinkMarkKind;
    label: string | null;
    x: number;
    y: number;
    width: number | null;
    height: number | null;
    rotation: number;
    colour: string | null;
    points: number[] | null;
    freehand: boolean;
}
export interface LinkOpPlan {
    name: string;
    type: string;
    status: string;
    description: string | null;
    training: boolean;
    clearanceLevel: number;
    markers: Array<{ code: string; name: string }>;
    maxParticipants: number | null;
    scheduledStart: string | null;
    scheduledEnd: string | null;
    startedAt: string | null;
    endedAt: string | null;
    situation: string | null;
    roe: string | null;
    notes: string | null;
    places: string[];
    lead: string | null;
    people: LinkOpPerson[];
    phases: Array<{ name: string; description: string | null; status: string | null }>;
    schedule: Array<{ label: string; at: string | null; notes: string | null }>;
    tasks: Array<{ title: string; description: string | null; status: string | null }>;
    supplies: Array<{ item: string; needed: number; have: number }>;
    /** Their command structure from the top down; `depth` 0 is the top. */
    command: Array<{ label: string; depth: number }>;
    board: LinkBoardMark[];
}

/** The answers a member can give to a partner's operation, in the words every 15.x server knows. */
export const LINK_ANSWERS = ['Accepted', 'Tentative', 'Declined'] as const;
export type LinkAnswer = typeof LINK_ANSWERS[number];

/** On one of our operations: a partner asked to it, with the people it sends. */
export interface LinkOpGuest {
    partnerId: string;
    partnerName: string;
    partnerTheirName: string | null;
    accepted: boolean;
    invitedAt: string;
    /** Why this partner is not sent the operation as it stands, or null when it is. */
    held: string | null;
    people: LinkOpPerson[];
}

/** `link_partners`: those who look after partners get everything there is to look after, everybody else who they are. */
export type LinkPartnersAnswer =
    | { managed: false; partners: LinkEntry[] }
    | { managed: true; partners: LinkPartner[]; card: LinkCard; ceiling: number; desk: AllyDesk };
/** Null is not shared with us, unless it is named in `unread`: then nobody could say. */
export interface LinkShares { roster: LinkRoster | null; fleet: LinkFleet | null; unread: Array<'roster' | 'fleet'> }
