import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DutyShiftWire, User } from '../types';
import type { NavigationActions } from '../contexts/NavigationContext';
import type { ViewGateContext } from '../lib/navManifest';

// =============================================================================
// The shell answers the chip gate once (components/layout/ChipLinksProvider.tsx, chipLinks.ts), and every chip under it
// draws exactly what it drew when it asked for itself.
// =============================================================================
// The REAL chips (MemberChip, MemberPeek, SubjectChip), the REAL view gates (lib/viewGates, the navigation manifest) and the
// REAL movers' path (NavigationActionsContext, which useNavActions reads), with only the viewer's gate facts stubbed. Each
// gate of the matrix renders the same specimens; their markup, and where a click on each link goes, must equal what 56f7ccb
// drew with every chip asking useViewGateContext / canOpenView / useNavActions itself (tests/fixtures/chipLinksParity.recorded.json,
// recorded there over this same world, where the shell's provider did not exist and each chip read the same stubs).
// The one class changed there since: a card's name wraps, where it was cut to one line.
// No provider above a chip: never a link and never a peek, the markup of link="none".

const h = vi.hoisted(() => ({
    gate: null as unknown as ViewGateContext,
    calls: [] as string[],
}));

vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => h.gate }));

const { NavigationActionsContext } = await import('../contexts/navigationActionsContext');
const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
const { default: MemberChip, MemberPeek } = await import('../components/shared/ui/surface/MemberChip');
const { default: SubjectChip } = await import('../components/shared/ui/surface/SubjectChip');
const { SubjectChipGateContext } = await import('../components/shared/ui/surface/subjectChipGate');
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');

const NOW = Date.parse('2026-09-26T12:00:00Z');
const SUBJ = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';

const ann = {
    id: 1, name: 'Ann Vale', avatarUrl: '', rsiHandle: 'annv', callsign: 'Kestrel',
    rank: { id: 3, name: 'Ensign', iconUrl: '', sortOrder: 3 }, unit: { id: 7, name: 'Alpha Wing' },
    tenureStartDate: '2021-07-14T00:00:00Z', createdAt: '2021-07-14T00:00:00Z',
} as unknown as User;
const bob = { id: 2, name: 'Bob Reyes', avatarUrl: '', rsiHandle: 'bob', rank: null, unit: null, createdAt: '2026-09-01T00:00:00Z' } as unknown as User;

const shifts: DutyShiftWire[] = [{
    id: 's1', userId: 1, state: 'available', capability: null,
    startedAt: new Date(NOW - 3600_000).toISOString(), endsAt: new Date(NOW + 7200_000).toISOString(),
    toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
} as unknown as DutyShiftWire];

const roster = {
    ...EMPTY_MEMBER_CHIP_ROSTER,
    byId: new Map([[1, ann], [2, bob]]),
    shiftFor: (id: number) => shifts.find((s) => s.userId === id) ?? null,
    shiftsVisible: true,
    clientRoleId: 9,
    prefs: { timezone: 'UTC', dateFormat: 'iso_24h' as const },
};

/** Every mover a chip could reach, each recording what it was asked. */
const movers = new Proxy({}, {
    get: (_t, name: string) => (...args: unknown[]) => {
        h.calls.push(`${name}(${JSON.stringify(args.map((a) => (a && typeof a === 'object' && 'id' in a && 'name' in a ? { user: (a as User).id } : a)))})`);
    },
}) as NavigationActions;

const ALL = (): boolean => true;
const holds = (...perms: string[]) => (p: string): boolean => perms.includes(p);
const intelOn = { intel: { enabled: true } };

/** The viewers: who may open a record, who may follow a subject, and the Client who may do neither. */
const GATES: Record<string, ViewGateContext> = {
    everything: { hasPermission: ALL, isClient: false, features: intelOn, governmentsEnabled: false },
    rosterOnly: { hasPermission: holds('user:view:roster'), isClient: false, features: intelOn, governmentsEnabled: false },
    dutyOnly: { hasPermission: holds('user:toggle_duty'), isClient: false, features: intelOn, governmentsEnabled: false },
    intelFiler: { hasPermission: holds('intel:create'), isClient: false, features: intelOn, governmentsEnabled: false },
    intelReader: { hasPermission: holds('intel:view'), isClient: false, features: intelOn, governmentsEnabled: false },
    intelOff: { hasPermission: holds('intel:view', 'user:toggle_duty'), isClient: false, features: { intel: { enabled: false } }, governmentsEnabled: false },
    client: { hasPermission: ALL, isClient: true, features: intelOn, governmentsEnabled: false },
    nothing: { hasPermission: () => false, isClient: false, features: intelOn, governmentsEnabled: false },
};

/** The specimens: every way a chip can be asked to link, and the ways it is asked not to. */
const SPECIMENS: Record<string, React.ReactElement> = {
    memberInline: <MemberChip userId={1} density="inline" now={NOW} />,
    memberRow: <MemberChip userId={1} density="row" now={NOW} />,
    memberCard: <MemberChip userId={1} density="card" now={NOW} />,
    memberRowNoPeek: <MemberChip userId={2} density="row" now={NOW} peek={false} mark="Lead" />,
    memberNone: <MemberChip userId={1} density="row" now={NOW} link="none" />,
    memberOffRoster: <MemberChip person={{ id: 44, name: 'Cara Moss' }} density="inline" now={NOW} />,
    memberFormer: <MemberChip former={4821} density="row" now={NOW} meta="Flight lead" />,
    peekOnRoster: <MemberPeek userId={1} now={NOW} title="Ann">{<span>AV</span>}</MemberPeek>,
    peekOffRoster: <MemberPeek userId={44} now={NOW} title="Somebody">{<span>SB</span>}</MemberPeek>,
    subjectInline: <SubjectChip density="inline" subject={{ id: SUBJ, handle: 'Drayton', kind: 'person', standing: 'hostile', confidence: 'confirmed' }} />,
    subjectRow: <SubjectChip density="row" subject={{ id: SUBJ.toUpperCase(), handle: 'Drayton', kind: 'person', standing: 'caution', classification: 'SECRET', meta: '11 records' }} />,
    subjectCard: <SubjectChip density="card" subject={{ id: SUBJ, handle: 'Nine-Tails', kind: 'org', standing: null, confidence: 'none' }} />,
    subjectNoPeek: <SubjectChip density="inline" peek={false} subject={{ id: SUBJ, handle: 'Drayton', kind: 'person' }} />,
    subjectNone: <SubjectChip density="row" link="none" subject={{ id: SUBJ, handle: 'Drayton', kind: 'person', standing: 'hostile' }} />,
    subjectNoId: <SubjectChip density="inline" subject={{ id: null, handle: 'Unfiled', kind: 'person' }} />,
    subjectHostGate: (
        <SubjectChipGateContext value={{ canOpen: true, open: (id: string) => { h.calls.push(`hostGate(${id})`); } }}>
            <SubjectChip density="inline" subject={{ id: SUBJ, handle: 'Drayton', kind: 'person' }} />
        </SubjectChipGateContext>
    ),
};

interface Drawn { html: string; clicks: string[] }

/** One specimen under one gate, in the shell: its markup, then a plain click on every link it draws. */
function draw(gate: ViewGateContext, specimen: React.ReactElement, inShell: boolean): Drawn {
    h.gate = gate;
    h.calls = [];
    const tree = <MemberChipRosterContext value={roster}>{specimen}</MemberChipRosterContext>;
    const { container } = render(
        <NavigationActionsContext value={movers}>{inShell ? <ChipLinksProvider>{tree}</ChipLinksProvider> : tree}</NavigationActionsContext>,
    );
    const html = container.innerHTML;
    for (const a of Array.from(container.querySelectorAll('a'))) act(() => { fireEvent.click(a); });
    const clicks = h.calls;
    cleanup();
    return { html, clicks };
}

const RECORDED = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'chipLinksParity.recorded.json'), 'utf8')) as Record<string, Drawn>;

beforeEach(() => { h.calls = []; });
afterEach(() => { cleanup(); });

describe('The shell answers the chip gate once, and every chip draws what it drew', () => {
    it('the recorded world covers every gate and specimen (and nothing else)', () => {
        const keys = Object.keys(GATES).flatMap((g) => Object.keys(SPECIMENS).map((s) => `${g}/${s}`));
        expect(Object.keys(RECORDED).sort()).toEqual(keys.sort());
    });

    for (const [gateName, gate] of Object.entries(GATES)) {
        it(`${gateName}: every specimen's markup and its links' destinations equal 56f7ccb's`, () => {
            for (const [name, specimen] of Object.entries(SPECIMENS)) {
                expect({ key: `${gateName}/${name}`, ...draw(gate, specimen, true) }).toEqual({ key: `${gateName}/${name}`, ...RECORDED[`${gateName}/${name}`] });
            }
        });
    }

    it('the shell\'s answer reads nothing: every specimen under every viewer, links followed, sends no request (0, was 0)', () => {
        const fetchSpy = vi.fn(() => Promise.reject(new Error('no fetch')));
        vi.stubGlobal('fetch', fetchSpy);
        try {
            for (const gate of Object.values(GATES)) for (const specimen of Object.values(SPECIMENS)) draw(gate, specimen, true);
        } finally {
            vi.unstubAllGlobals();
        }
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('the world is not vacuous: a record link and a file link are drawn and followed, and some viewer gets neither', () => {
        expect(RECORDED['everything/memberRow'].clicks).toEqual(['viewMemberProfile([{"user":1}])']);
        expect(RECORDED['everything/subjectRow'].clicks).toEqual([`openIntel(["index",{"subject":"${SUBJ}"}])`]);
        expect(RECORDED['everything/peekOnRoster'].clicks).toEqual(['viewMemberProfile([{"user":1}])']);
        expect(RECORDED['client/memberRow'].clicks).toEqual([]);
        expect(RECORDED['client/subjectRow'].clicks).toEqual([]);
        expect(RECORDED['client/subjectHostGate'].clicks).toEqual([`hostGate(${SUBJ})`]);
    });

    it('no shell above a chip: never a link and never a peek, exactly the markup link="none" draws', () => {
        const plain = (specimen: React.ReactElement) => draw(GATES.everything, specimen, false);
        const shell = (specimen: React.ReactElement) => draw(GATES.everything, specimen, true);
        for (const density of ['inline', 'row', 'card'] as const) {
            const outside = plain(<MemberChip userId={1} density={density} now={NOW} />);
            expect(outside).toEqual(shell(<MemberChip userId={1} density={density} now={NOW} link="none" />));
            expect(outside.html).not.toContain('<a');
            const subject = { id: SUBJ, handle: 'Drayton', kind: 'person' as const, standing: 'hostile' as const };
            const subjectOutside = plain(<SubjectChip density={density} subject={subject} />);
            expect(subjectOutside).toEqual(shell(<SubjectChip density={density} subject={subject} link="none" />));
            expect(subjectOutside.html).not.toContain('<a');
        }
        // A face drawn alone is the face, as it is for a viewer who may not open records.
        const face = plain(<MemberPeek userId={1} now={NOW} title="Ann">{<span>AV</span>}</MemberPeek>);
        expect(face.html).not.toContain('<a');
        expect(face.html).toBe(draw(GATES.nothing, <MemberPeek userId={1} now={NOW} title="Ann">{<span>AV</span>}</MemberPeek>, true).html);
        // A host's own gate still links with no shell (the kit preview, the risk panel's preset).
        expect(plain(SPECIMENS.subjectHostGate).clicks).toEqual([`hostGate(${SUBJ})`]);
    });
});
