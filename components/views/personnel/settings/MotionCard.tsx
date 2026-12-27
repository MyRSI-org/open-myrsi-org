import React, { useEffect, useState } from 'react';
import { Segmented } from '../../../shared/ui';
import { MOTION_CHANGE_EVENT, readMotionChoice, setMotionChoice, type MotionChoice } from '../../../../lib/motion';
import SettingsCard from './SettingsCard';

const OPTIONS = [
    { value: 'device', label: 'Match my device' },
    { value: 'reduce', label: 'Reduce motion' },
] as const;

/**
 * "Motion" (owed, the v16 motion amendment). Match my device follows the device's own setting; Reduce motion
 * folds every animation and transition in the app, the same collapse the device setting gives (index.css,
 * lib/motion.ts). Per browser, like the push-to-talk key: there is no per-member display store without a
 * migration.
 */
export default function MotionCard() {
    const [choice, setChoice] = useState<MotionChoice>(readMotionChoice);

    // Another tab or another reader changed it: follow.
    useEffect(() => {
        const sync = () => setChoice(readMotionChoice());
        window.addEventListener(MOTION_CHANGE_EVENT, sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener(MOTION_CHANGE_EVENT, sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    return (
        <SettingsCard title="Motion" data-testid="settings-motion">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <p className="min-w-0 flex-1 text-[12.5px] leading-[1.5] text-mute">This device only</p>
                <Segmented
                    label="Motion"
                    size="sm"
                    options={OPTIONS}
                    value={choice}
                    onChange={(next) => {
                        const value: MotionChoice = next === 'reduce' ? 'reduce' : 'device';
                        setMotionChoice(value);
                        setChoice(value);
                    }}
                />
            </div>
        </SettingsCard>
    );
}
