import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render as rtlRender } from '@testing-library/react';

// =============================================================================
// The marks on the components that draw a person or an org by name. The real chips, drawn, then copied by the frame with
// an EMPTY roster net, so only the mark can hide them: each name is a block until the one reveal, and the reveal shows
// only the reporter's and their crew's. A Withheld or a former member carries no name and no mark. The secret-marked
// fields are covered by captureRules (a data-capture="secret" field).
// =============================================================================

vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } }, governmentsEnabled: false }),
}));
vi.mock('../lib/viewGates', () => ({ canOpenView: () => false }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn(), openIntel: vi.fn() }) }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { default: MemberChip } = await import('../components/shared/ui/surface/MemberChip');
const { default: SubjectChip } = await import('../components/shared/ui/surface/SubjectChip');
const { default: OrgActorMark } = await import('../components/shared/ui/surface/OrgActorMark');
const { takeSnapshot, prepareFrame } = await import('../lib/capture/frameClone');
const { buildNameNet } = await import('../lib/capture/frameNets');

const serialise = (n: Node) => new XMLSerializer().serializeToString(n);
/** No roster: the net knows no name, so only the marks can hide one. The reporter is 7. */
const NO_ROSTER = buildNameNet([], new Set([7]));

afterEach(cleanup);

function frameOf(ui: React.ReactElement, reveal: boolean): string {
    // Inside the content area: outside it the shell is shapes, and the chips are judged where a page draws them.
    render(<main data-capture-content="">{ui}</main>);
    const snap = takeSnapshot({ view: 'dispatch', names: NO_ROSTER });
    return serialise(prepareFrame(snap, { reveal, brush: [] }));
}

describe('the chips carry the name mark', () => {
    it('MemberChip: the reporter is revealable, anybody else never', () => {
        const ui = (
            <p>
                <MemberChip person={{ id: 7, name: 'Ann Vale' }} density="row" link="none" />
                <MemberChip person={{ id: 9, name: 'Bo Mercer' }} density="inline" link="none" />
            </p>
        );
        const hidden = frameOf(ui, false);
        expect(hidden).not.toMatch(/Ann Vale|Bo Mercer/);
        cleanup();
        const shown = frameOf(ui, true);
        expect(shown).toContain('Ann Vale');
        expect(shown).not.toContain('Bo Mercer');
    });

    it('a guest of another org is a name, never revealable', () => {
        const shown = frameOf(<MemberChip person={{ id: 7, name: 'Ann Vale' }} guest={{ handle: 'Sparrow', orgCode: 'CV' }} density="inline" />, true);
        expect(shown).not.toContain('Sparrow');
    });

    it('SubjectChip and OrgActorMark are names, never revealable', () => {
        const shown = frameOf(
            <div>
                <SubjectChip density="inline" subject={{ id: '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', handle: 'DeadeyeDrayton', kind: 'person', standing: 'hostile', confidence: 'confirmed' } as never} />
                <OrgActorMark name="Crimson Vanguard" />
                <OrgActorMark name="Crimson Vanguard" density="tile" />
            </div>,
            true,
        );
        expect(shown).not.toMatch(/DeadeyeDrayton|Crimson Vanguard/);
    });

    it('a former member and a withheld person carry no name to hide', () => {
        const { container } = render(
            <div>
                <MemberChip person={{ id: 4, name: 'Old Name' }} former={4821} density="row" />
                <MemberChip person={{ id: 5, name: 'Hidden' }} withheld={{ reason: 'Not cleared' } as never} density="row" />
            </div>,
        );
        expect(container.querySelector('[data-capture]')).toBeNull();
    });
});
