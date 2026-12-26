import React from 'react';
import { ActionButton } from '../../../shared/ui';
import SettingsCard from './SettingsCard';
import { cooldownWords } from './settingsModel';
import { useDiscordRoleSync } from './useDiscordRoleSync';

/**
 * "Discord roles" — a Client's way to pick up a role they were given in the org's Discord server
 * (`user:sync_roles`). Members pull theirs from their record, beside the rank it sets; a Client has
 * no record, so this card is theirs alone.
 */
export default function DiscordRolesCard() {
    const { syncing, cooldown, note, run } = useDiscordRoleSync();
    return (
        <SettingsCard title="Discord roles" data-testid="settings-discord-roles">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <p className="min-w-0 flex-1 text-[12.5px] leading-[1.5] text-mute">Pulls the roles you hold in the org’s Discord server.</p>
                <ActionButton variant="ghost" size="sm" onClick={() => { void run(); }} loading={syncing} disabled={cooldown > 0}>
                    Pull my roles
                </ActionButton>
                {cooldown > 0 && (
                    <p className="basis-full text-[12px] text-faint">
                        You can pull again in <span className="font-mono tabular-nums">{cooldownWords(cooldown)}</span>.
                    </p>
                )}
                {note && (
                    <p role="status" className="basis-full text-[12px] text-warn">
                        {note === 'cap'
                            ? 'The org is at its member limit, so your role didn’t change.'
                            : 'You’re not in the org’s Discord server.'}
                    </p>
                )}
            </div>
        </SettingsCard>
    );
}
