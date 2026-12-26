import React, { useEffect } from 'react';
import type { OfficeGrantsEditorRead } from '../../../../../../lib/officeGrantContracts';
import { roleGrantsOf } from '../../../../../../lib/officeGrants';
import { canOpenConsolePage } from '../../../../../../lib/navManifest';
import { canOpenView } from '../../../../../../lib/viewGates';
import { useAuth } from '../../../../../../contexts/AuthContext';
import { useMembers } from '../../../../../../contexts/MembersContext';
import { useNavActions } from '../../../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../../../hooks/useJumpTo';
import { Panel } from '../../../../../shared/ui';
import ConsolePage from '../../shell/ConsolePage';
import ConsoleSkeleton from '../../shell/ConsoleSkeleton';
import { useConsoleAddress } from '../../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../../registry/types';
import { systemSetIds } from '../../people/peopleModel';
import { useGovRead } from '../../../../government/shell/useGovRead';
import { OFFICE_GRANTS_INTRO, landEditor, officeOfItem, type EditorHolds } from './officeGrantsModel';
import OfficeGrantEditor from './OfficeGrantEditor';
import OfficesBlock from './OfficesBlock';
import PolicyBlock from './PolicyBlock';
import { CouldNotCheck } from './parts';
import SectionHead from '../../../../../shared/ui/surface/SectionHead';

/**
 * It opens with where authority comes from, in plain words, then two blocks, each drawn only for its own permission
 * (hidden, never greyed):
 *   - the owner's policy (admin:config:roles; PolicyBlock): the one switch and the released list, previewed in named
 *     people before Save;
 *   - each office's named permissions (gov:admin; OfficesBlock, and OfficeGrantEditor on `item=<office id>`): picked from
 *     the released list only, with the diff in named people before Save.
 * The page opens on either permission while Government is on, and on admin:config:roles while it is off too (the
 * owner's switch can be turned off before Government comes back; lib/adminConsole/pages.ts `moduleWaivedFor`), never for
 * a Client. The offices are Government's: with it off they are neither read nor drawn. An item the viewer cannot edit,
 * or an office the read does not list, is corrected to the list in place (replaceConsole).
 */

export default function OfficeGrantsPage({ page, item }: ConsolePageRenderProps) {
    const { currentUser, hasPermission } = useAuth();
    const { roles } = useMembers();
    const ctx = useViewGateContext();
    const { openGovernment } = useNavActions();
    const { open, setItem } = useConsoleAddress();
    const canPolicy = hasPermission('admin:config:roles');
    // The offices are Government's: never read or drawn while it is off (the policy alone opens the page then).
    const canOffices = hasPermission('gov:admin') && ctx.governmentsEnabled === true;

    const editorRead = useGovRead<OfficeGrantsEditorRead>(canOffices ? 'gov_office_grants' : null, landEditor, (d) => d.kind === 'structure');
    const editor = editorRead.state.status === 'ok' ? editorRead.state.data : null;
    // The delegation rule's input for an office: the editor's ROLE grants exactly (never what an office gave them), and
    // whether they hold the system Admin role by id. Advice for what is offered; the office writer decides.
    const officePermissions = currentUser?.officePermissions;
    const heldPermissions = currentUser?.permissions;
    const roleId = currentUser?.roleId;
    const holds: EditorHolds = {
        editorIsAdmin: typeof roleId === 'number' && systemSetIds(roles).admin === roleId,
        roleGrants: new Set(roleGrantsOf({ permissions: heldPermissions, officePermissions })),
    };

    const office = editor ? officeOfItem(editor, item) : null;
    const settled = editorRead.state.status !== 'loading';
    // The address follows what is drawn: an item nobody here edits is put back to the list, in place.
    useEffect(() => {
        if (item === null) return;
        if (!canOffices || (settled && office === null)) setItem(null, { replace: true });
    }, [item, canOffices, settled, office, setItem]);

    if (item !== null && canOffices && office && editor) {
        const govOpen = canOpenView('government', ctx);
        return (
            <ConsolePage
                page={page}
                crumbs={['Structure', 'What offices carry', office.name]}
                onBack={() => setItem(null)}
                title={office.name}
                explainer="What holding this office lets someone do, on top of their role."
                module={govOpen ? { label: 'the office record', onOpen: () => openGovernment('overview', { kind: 'office', id: String(office.id) }) } : null}
                refreshKey={office.named.join(',')}
                // The office's list is gov:admin's: the page's footnote would name the policy's permission here.
                footnote={false}
            >
                <OfficeGrantEditor
                    office={office}
                    editor={editor}
                    holds={holds}
                    onSaved={editorRead.reload}
                    onPowers={canOpenConsolePage('structure.government', ctx) ? () => open('structure.government', String(office.id)) : undefined}
                />
            </ConsolePage>
        );
    }

    const govOpen = canOpenConsolePage('structure.government', ctx);
    return (
        <ConsolePage page={page} explainer={OFFICE_GRANTS_INTRO}>
            <div className="sf-stagger flex flex-col gap-6" data-testid="office-grants-page">
                {canPolicy && <PolicyBlock onSaved={() => { if (canOffices) void editorRead.reload(); }} />}
                {canOffices && (editor ? (
                    <OfficesBlock editor={editor} onOpen={(id) => setItem(String(id))} onSetUp={govOpen ? () => open('structure.government') : undefined} />
                ) : (
                    <Panel as="section" aria-label="What each office carries" padding="none" header={<SectionHead as="h3" size="sm" id="offices-pending" title="What each office carries" />} data-testid="offices-block">
                        <div className="px-4 py-4 md:px-6">
                            {editorRead.state.status === 'loading'
                                ? <ConsoleSkeleton rows={4} />
                                : <CouldNotCheck words="Couldn't read the offices." onRetry={() => { void editorRead.reload(); }} busy={editorRead.reloading} />}
                        </div>
                    </Panel>
                ))}
            </div>
        </ConsolePage>
    );
}
