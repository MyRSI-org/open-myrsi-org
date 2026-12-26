import React from 'react';
import type { OwnMemberProfile } from '../../../../types';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { unansweredPrompts, type ProfilePromptKey } from './profileModel';

/**
 * The new member's three prompts (pass [#1c] "a brand-new member"): Add a callsign · Add a line
 * about you · Mark your usual days. One tap each takes the member to that field. A prompt goes once
 * its field is saved, and the row goes with the last one. Rendered on the member's own profile only;
 * never a notification, never a nag.
 */

const PROMPT: Record<ProfilePromptKey, { label: string; icon: string }> = {
    callsign: { label: 'Add a callsign', icon: 'fa-solid fa-id-badge' },
    intro: { label: 'Add a line about you', icon: 'fa-solid fa-pen' },
    week: { label: 'Mark your usual days', icon: 'fa-solid fa-calendar-week' },
};

export interface SelfProfilePromptsProps {
    own: OwnMemberProfile;
    onPick: (key: ProfilePromptKey) => void;
}

export default function SelfProfilePrompts({ own, onPick }: SelfProfilePromptsProps) {
    const open = unansweredPrompts(own);
    if (open.length === 0) return null;
    return (
        <div data-testid="profile-prompts" className="flex flex-wrap gap-2 rounded-[11px] border border-accent-line bg-accent-soft px-3.5 py-3">
            {open.map((key) => (
                <ActionButton
                    key={key}
                    variant="ghost"
                    size="sm"
                    icon={<i className={PROMPT[key].icon} />}
                    onClick={() => onPick(key)}
                >
                    {PROMPT[key].label}
                </ActionButton>
            ))}
        </div>
    );
}
