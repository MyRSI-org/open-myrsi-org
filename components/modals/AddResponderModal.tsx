import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { HydratedServiceRequest, User } from '../../types';
import { useAuth } from '../../contexts/AuthContext';
import { useMembers } from '../../contexts/MembersContext';
import { useNotification } from '../../contexts/NotificationContext';
import { useRequests } from '../../contexts/RequestsContext';
import MemberPicker from '../shared/MemberPicker';
import { ActionButton, Chip, Field, Modal, MonoLabel, Select } from '../shared/ui';
import { refusalWords } from '../shared/ui/surface/refusalWords';
import { useCrewPaint } from '../views/operations/requests/useCrewPaint';

interface AddResponderModalProps {
    isOpen: boolean;
    onClose: () => void;
    request: HydratedServiceRequest;
}

const EYEBROW = 'Service request';
/** The one ask answer the row cannot show: the member already held an open ask (the row reads ASKED either way). */
export const ALREADY_ASKED_WORDS = "Already asked. It's still in their rail.";

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid (the kit's own recipe).
const CHIP_BUTTON = 'rounded-[5px] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line hover:brightness-110';

/**
 * Crew (on the kit Modal): who is on this request, who leads it, and who else to bring. On-duty rows add and remove at once, each click its own
 * write, painted at once through the kit: the chip and the row move on the click, the requests read runs once after, and a refusal takes the
 * paint back with the server's words in this dialog (a toast is inert under it); one that lands after the dialog has closed is a toast, the only
 * place left to say it. An off-duty row is ASKED: `askResponder` writes one action notification to the member and no responder row (module 01:
 * "assigning an off-duty crew produces a request, not an assignment"), and the row reads ASKED for the rest of this dialog's life. The Ask
 * renders ONLY for `request:manage_responders` — the server maps `request:ask_responder` to that permission and the lead's bypass covers
 * add/remove alone — so the lead and a `request:set_lead` holder without it get the read-only off-duty expander, not a control that 403s (hide,
 * don't disable). The Ask reads the server's `{ asked }`: the row is marked ASKED either way; `false` (an open ask already exists) is also said
 * in a line, the one answer the row cannot show. The lead select is the `request:set_lead` gate as before. A member without
 * `request:manage_responders` (or the lead's bypass) does not remove themselves here: their own chip is plain text, not a disabled button, and
 * Leave the crew is on the request's own page (`CrewInPlace`). A dispatcher (request:dispatch off the Client ROLE ID, the mode on) also gets a
 * Bring on on each off-duty row (`duty:bring_on`, Just on): the member moves to the on-duty list as the board lands and is crewed with a click
 * there.
 */
const AddResponderModal: React.FC<AddResponderModalProps> = ({ isOpen, onClose, request }) => {
    const { currentUser, hasPermission, bringOnDuty } = useAuth();
    const { askResponder } = useRequests();
    const { crew, leadId, change, refusal: crewRefusal } = useCrewPaint(request);
    // The asks sent from this dialog: the row says ASKED and offers nothing more. Session-local
    // on purpose — the open ask lives on the member's spine, not on the request row.
    const [askedIds, setAskedIds] = useState<Set<number>>(() => new Set());
    // The ask's own answers, said here: a refusal, or "already asked". Cleared by the next ask.
    const [askRefusal, setAskRefusal] = useState<string | null>(null);
    const [askNote, setAskNote] = useState<string | null>(null);
    const { addToast } = useNotification();
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    // An answer that lands after the dialog has closed (mountedRef false) has no line left in it: the page's toast says it.
    // Called only then (the ask's and the bring on's late refusals).
    const sayAfterClose = useCallback((title: string, words: string) => {
        // eslint-disable-next-line myrsi/no-error-toast-in-dialog -- the dialog closed before the answer came (mountedRef is false)
        addToast(title, null, '', { variant: 'error', description: words });
    }, [addToast]);

    // The server's own rule for add/remove: the permission, or the lead's bypass.
    const isLead = currentUser?.id === request.leadResponderId;
    const canManageResponders = hasPermission('request:manage_responders') || isLead;
    // The ask is the permission ALONE — no lead bypass on `request:ask_responder`. Without it the
    // off-duty rows are the read-only expander, not an Ask that fails.
    const canAsk = hasPermission('request:manage_responders');
    // A dispatcher (request:dispatch, off the Client ROLE ID, the mode on: duty:bring_on's own gates) brings an off-duty
    // member on from the row and crews them here. Never on the viewer's own row, a Client's or a departed member's.
    const { clientRoleId, dutyMode, members } = useMembers();
    const canBringOn = hasPermission('request:dispatch')
        && typeof clientRoleId === 'number' && currentUser?.roleId !== clientRoleId
        && dutyMode !== undefined && dutyMode !== 'off';
    const mayBringOn = useCallback((m: User) => m.id !== currentUser?.id && m.roleId !== clientRoleId && !m.departedAt, [currentUser?.id, clientRoleId]);
    const handleBringOn = useCallback(async (memberId: number): Promise<string | null> => {
        try {
            await (await bringOnDuty(memberId, null))?.board;
            return null;
        } catch (err) {
            const words = refusalWords(err, "They weren't brought on. Try again.");
            // Closed before the answer came: the row is gone with the dialog, so a toast says it.
            if (!mountedRef.current) sayAfterClose(`${members.find((m) => m.id === memberId)?.name ?? 'The member'} was not brought on`, words);
            return words;
        }
    }, [bringOnDuty, members, sayAfterClose]);

    const handleToggle = useCallback(async (memberId: number, currentlyAssigned: boolean) => {
        if (!currentUser) return;
        if (currentlyAssigned && !canManageResponders && memberId === currentUser.id) return;
        await change({ kind: currentlyAssigned ? 'remove' : 'add', memberId });
    }, [change, canManageResponders, currentUser]);

    // The server answers `{ asked: false }` when the member already holds an open ask for this
    // request (idempotent — no second row). Only an explicit `false` reads as "already asked";
    // anything else (true, or a result without the flag) is the ask that went out. Both mark
    // the row: there is nothing more to offer either way.
    const handleAsk = useCallback(async (memberId: number) => {
        setAskRefusal(null);
        setAskNote(null);
        try {
            const res = await askResponder(request.id, memberId);
            const asked = (res as { asked?: boolean } | undefined)?.asked !== false;
            setAskedIds(prev => new Set(prev).add(memberId));
            if (!asked) setAskNote(ALREADY_ASKED_WORDS);
        } catch (err) {
            const words = refusalWords(err, 'The ask did not go through. Try again.');
            // Closed before the answer came: the dialog's alert is gone with it, so a toast says it.
            if (mountedRef.current) setAskRefusal(words);
            else sayAfterClose('The ask did not go through', words);
        }
    }, [request.id, askResponder, sayAfterClose]);

    // A choice saves as it is chosen and shows at once; a second change waits behind the first (one key per request).
    const handleLeadChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
        void change({ kind: 'lead', memberId: e.target.value ? parseInt(e.target.value, 10) : null });
    }, [change]);

    if (!currentUser) return null;

    const assignedIds = new Set(crew.map(m => m.id));
    const showLead = hasPermission('request:set_lead') && crew.length > 0;
    const shortId = request.id.split('-')[1] ?? request.id;
    const canRemove = (memberId: number) => canManageResponders || memberId !== currentUser.id;

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            eyebrow={EYEBROW}
            title="Crew"
            consequence={`REF-${shortId} · ${request.serviceType}. On-duty members join at once${canBringOn ? (canAsk ? '; bring an off-duty member on, or ask them' : '; bring an off-duty member on first') : canAsk ? '; an off-duty member is asked' : ''}.`}
            size="standard"
            refusal={crewRefusal ?? askRefusal}
            footer={<ActionButton onClick={onClose}>Done</ActionButton>}
        >
            <div className="flex flex-col gap-4">
                {showLead && (
                    <Field label="Lead" hint="Whoever leads the crew.">
                        <Select value={leadId ?? ''} onChange={handleLeadChange}>
                            <option value="">No lead set</option>
                            {crew.map(m => (
                                <option key={m.id} value={m.id}>{m.name}</option>
                            ))}
                        </Select>
                    </Field>
                )}

                <section aria-label="On the crew">
                    <div className="mb-2 flex items-center justify-between gap-3">
                        <MonoLabel as="h3" size="sm" tone="mute" data-testid="crew-count">Crew · {crew.length}</MonoLabel>
                        {crew.some(m => canRemove(m.id)) && <MonoLabel size="xs" tone="faint">Click a chip to remove</MonoLabel>}
                    </div>
                    {crew.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                            {crew.map(member => {
                                const lead = member.id === leadId;
                                const chip = (
                                    <Chip tone={lead ? 'accent' : 'neutral'} className="gap-1.5">
                                        {lead && <i className="fa-solid fa-crown text-[9px]" aria-hidden="true" />}
                                        <span>{member.name}</span>
                                        {canRemove(member.id) && <i className="fa-solid fa-xmark text-[9px]" aria-hidden="true" />}
                                    </Chip>
                                );
                                return canRemove(member.id) ? (
                                    <button
                                        key={member.id}
                                        type="button"
                                        className={CHIP_BUTTON}
                                        aria-label={`Remove ${member.name}${lead ? ' (lead)' : ''}`}
                                        onClick={() => { void handleToggle(member.id, true); }}
                                    >
                                        {chip}
                                    </button>
                                ) : (
                                    <span key={member.id} data-testid="crew-chip-self" title="Leave the crew from the request itself">{chip}</span>
                                );
                            })}
                        </div>
                    ) : (
                        <p className="text-[12px] text-mute">No crew yet. Pick from the on-duty list below.</p>
                    )}
                </section>

                {askNote && <p role="status" className="text-[12px] text-mute" data-testid="ask-note">{askNote}</p>}

                {/* The picker runs edge to edge under the chips, at a bounded height so its on-duty list scrolls inside it.
                    Off duty is the Ask only for the permission that can send one; otherwise the read-only expander. */}
                <div className="-mx-5 -mb-[18px] h-[min(42vh,400px)] border-t border-line-2">
                    <MemberPicker
                        assignedIds={assignedIds}
                        onToggle={handleToggle}
                        matchKeyword={request.serviceType}
                        offDutyMode={canBringOn ? 'bring-on' : canAsk ? 'ask' : 'toggle'}
                        onAsk={canAsk ? handleAsk : undefined}
                        askedIds={canAsk ? askedIds : undefined}
                        onBringOn={canBringOn ? handleBringOn : undefined}
                        mayBringOn={canBringOn ? mayBringOn : undefined}
                    />
                </div>
            </div>
        </Modal>
    );
};

export default AddResponderModal;
