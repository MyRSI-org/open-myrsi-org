import React from 'react';
import { ActionButton } from '../../../shared/ui';
import { useAuth } from '../../../../contexts/AuthContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useOwnMoneyOpen } from './ownMoney';

/**
 * The way from a member named in Finances (a desk row, a ledger entry, the Ledger's Who filter) to that member's
 * money (`?view=finances&page=member&who=<id>`). Drawn only for finance:approve (the page's own permission, hidden
 * never greyed) and only for someone on the roster this viewer holds: a guest from another org or a departed member
 * has no money page to open. The viewer's own name opens My money instead. The label is the whole name (a tag or a
 * title before it stays part of it). `quiet`: ink, the accent on hover, for a row whose own figures carry the colour.
 */
export default function MemberMoneyLink({ id, name, className, quiet = false }: { id: number; name: string; className?: string; quiet?: boolean }) {
    const { currentUser, hasPermission } = useAuth();
    const { members } = useMembers();
    const { openFinances } = useNavActions();
    const own = useOwnMoneyOpen();
    const self = currentUser?.id === id;
    if (!own || !hasPermission('finance:approve')) return null;
    if (!self && !members.some((m) => m.id === id)) return null;
    const label = self ? 'My money' : name.trim() ? `${name.trim()}'s money` : 'Their money';
    const open = () => (self ? openFinances('money') : openFinances('member', null, id));
    const icon = <i className="fa-solid fa-wallet text-[10px]" aria-hidden="true" />;
    if (quiet) {
        return (
            <button
                type="button"
                onClick={open}
                className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded text-[12px] font-semibold text-ink-2 transition-colors duration-150 hover:text-accent outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line ${className ?? 'max-md:min-h-11'}`}
                data-testid="member-money-link"
            >
                {icon}
                <span className="min-w-0 truncate">{label}</span>
            </button>
        );
    }
    return (
        <ActionButton variant="link" size="sm" className={className ?? 'max-md:min-h-11'} onClick={open} icon={icon} data-testid="member-money-link">
            {label}
        </ActionButton>
    );
}
