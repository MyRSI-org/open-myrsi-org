import React from 'react';
import { Segmented } from '../../../shared/ui';
import { useGroundChoice } from '../../../../hooks/useGroundChoice';
import { setGroundChoice, type GroundChoice } from '../../../../lib/ground';
import { withViewTransition } from '../../../../lib/motion';
import SettingsCard from './SettingsCard';

const OPTIONS = [
    { value: 'org', label: 'Org default' },
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
] as const;

const choiceOf = (value: string): GroundChoice => (value === 'dark' || value === 'light' ? value : 'org');

/**
 * "Theme" (light mode in the member dashboard). Org default follows the org's Branding › Colour surface; Dark or Light is the
 * member's own. Per browser, like Reduce motion beside it (lib/ground.ts): there is no per-member display store without a
 * migration. The page changes inside a View Transition, a cross-fade, which folds to an instant change under either Reduce
 * motion (lib/motion.ts).
 */
export default function GroundCard() {
    const choice = useGroundChoice();
    return (
        <SettingsCard title="Theme" data-testid="settings-ground">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <p className="min-w-0 flex-1 text-[12.5px] leading-[1.5] text-mute">This device only</p>
                <Segmented
                    label="Theme"
                    size="sm"
                    options={OPTIONS}
                    value={choice}
                    onChange={(next) => {
                        const value = choiceOf(next);
                        if (value === choice) return;
                        withViewTransition(() => setGroundChoice(value));
                    }}
                />
            </div>
        </SettingsCard>
    );
}
