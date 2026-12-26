import React, { useEffect, useState } from 'react';
import { useSession } from '../../contexts/SessionContext';
import { useData } from '../../contexts/DataContext';
import { ActionButton, Banner, Modal, TypedPhraseField, useTypedPhrase } from '../shared/ui';
import { isClientTier } from '../../lib/clientTier';
import { permissionSatisfied } from '../../lib/permissionImplications';
import { rolesAdminStandingOf, type RolesAdminStanding } from '../../lib/deleteSelfCheck';
import {
    DELETE_WORD, deleteRefusal, deleteWords, rolesAdminWarning, type DeleteTier, type Refusal,
} from '../views/personnel/settings/settingsModel';

interface DeleteAccountModalProps {
    isOpen: boolean;
    onClose: () => void;
    /**
     * Opened from the wall, the org whose ban stands. The same dialog and the same words as the account page's, with the
     * one fact the wall adds: deleting does not lift the ban.
     */
    bannedFrom?: string | null;
}

/** The permission the roles warning is about; only its holders are asked about it. */
const ROLES_ADMIN_PERMISSION = 'admin:config:roles';
/** How long the Delete button waits for the roles check before treating silence as "couldn't check". */
export const ROLES_CHECK_WAIT_MS = 8_000;

/**
 * Delete your account (the member's own `user:delete_self` → `deleteSelf`). The words say what the
 * server does: the name, RSI handle and picture go (`deleteUser` clears `display_name` and empties
 * `rsi_handle`), the profile row is deleted, the member leaves every roster, the org keeps its records,
 * and a later sign-in brings the account back AS A CLIENT with an empty profile and no handle. A Client
 * reads their own version (no rank, no roster, no profile), chosen by the Client ROLE ID; the wall,
 * which has no member loaded, reads the words that hold for anyone, plus "this does not lift your ban".
 * ONE flow from both places: the account page and the wall open this dialog.
 *
 * The server never refuses the delete, the last person who can manage roles included. For a non-Client
 * who holds admin:config:roles the dialog asks `user:check_delete_self` once when it opens and, for
 * 'last' or 'unknown', warns ABOVE the typed field and links the server settings, where the org owner
 * can give the role to someone else. The Delete button waits for that answer, at most
 * ROLES_CHECK_WAIT_MS; silence, a failure or a malformed answer is 'unknown', so the wait can never
 * turn into a refusal. Other members and Clients are never asked.
 *
 * A typed confirm in the kit Modal (UI Baseline "Type DELETE to confirm"; a sheet on phones) on the
 * kit's one typed-phrase part: the button waits for the exact word and acts once, a stray backdrop
 * click never closes it, and a failure is said in the dialog as "wasn't deleted". Success signs the
 * member out (the session's `deleteCurrentUser` chains `logout`), so this dialog never has a success
 * state of its own.
 */
const DeleteAccountModal: React.FC<DeleteAccountModalProps> = ({ isOpen, onClose, bannedFrom = null }) => {
    const { currentUser, deleteCurrentUser, checkDeleteSelf } = useSession();
    const { orgMeta } = useData();
    const phrase = useTypedPhrase(DELETE_WORD, { match: 'trim' });
    const deleting = phrase.running;
    const [refusal, setRefusal] = useState<Refusal | null>(null);
    /** The roles check's answer for this opening; null = not asked, or not answered yet. */
    const [standing, setStanding] = useState<RolesAdminStanding | null>(null);

    const isClient = isClientTier(currentUser, orgMeta);
    const asks = isOpen && !isClient && permissionSatisfied(currentUser?.permissions, ROLES_ADMIN_PERMISSION);

    useEffect(() => {
        if (!asks) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        void (async () => {
            let answer: RolesAdminStanding;
            try {
                const timedOut = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ROLES_CHECK_WAIT_MS); });
                // Inside the try, and deferred a tick: a missing or synchronously throwing check (a
                // test double without it) lands as 'unknown' like any other failure.
                const res = await Promise.race([Promise.resolve().then(() => checkDeleteSelf()), timedOut]);
                answer = rolesAdminStandingOf(res);
            } catch {
                answer = 'unknown';
            } finally {
                clearTimeout(timer);
            }
            if (!cancelled) setStanding(answer);
        })();
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [asks, checkDeleteSelf]);

    if (!isOpen) return null;

    const ready = phrase.armed && (!asks || standing !== null);
    // The wall has no member loaded (the server withholds the bundle): its words say only what holds for anyone.
    const tier: DeleteTier = currentUser ? (isClient ? 'client' : 'member') : 'unknown';
    const words = deleteWords(tier, bannedFrom);
    const warning = asks ? rolesAdminWarning(standing) : null;

    const close = () => {
        // A delete in flight cannot be recalled; the dialog stays until it answers.
        if (deleting) return;
        phrase.reset();
        setRefusal(null);
        setStanding(null);
        onClose();
    };

    const submit = async () => {
        if (!ready) return;
        setRefusal(null);
        await phrase.act(async () => {
            try {
                await deleteCurrentUser();
            } catch (e) {
                setRefusal(deleteRefusal(e));
            }
        });
    };

    return (
        <Modal
            open
            onClose={close}
            tone="danger"
            size="confirm"
            persistent
            title="Delete your account"
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={close} disabled={deleting}>Keep my account</ActionButton>
                    <ActionButton variant="danger" type="submit" disabled={!ready} loading={deleting}>Delete my account</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2 leading-[1.55]" data-testid="delete-account-words">
                    {words.map((line) => <p key={line}>{line}</p>)}
                </div>
                {/* The link sits under the words, not in the Banner's trailing slot: beside a nowrap
                    link the words got a column about 175 px wide in this 420 px dialog. */}
                {warning && (
                    <Banner tone="warn" variant="boxed" title={warning.title} data-testid="delete-account-roles-warning">
                        <p>{warning.detail}</p>
                    </Banner>
                )}
                {refusal && (
                    <Banner tone="risk" variant="boxed" title={refusal.title} data-testid="delete-account-refusal">
                        {refusal.detail}
                    </Banner>
                )}
                <TypedPhraseField
                    state={phrase}
                    label={`Type ${DELETE_WORD} to confirm`}
                    capitals
                    inputClassName="tracking-[0.2em]"
                    data-testid="delete-account-phrase"
                />
            </div>
        </Modal>
    );
};

export default DeleteAccountModal;
