import { createContext, use } from 'react';

/** The member's sound volume (0 to 100) before they have moved the slider in this browser. */
export const DEFAULT_SOUND_VOLUME = 50;

/**
 * The member's sound volume: its own value beside NotificationContext's movers, so moving the slider re-renders the slider
 * and what plays at it, never every caller of a toast. NotificationProvider gives it; its own module so a screen test that
 * mocks NotificationContext still reaches it.
 */
export const SoundVolumeContext = createContext<number | null>(null);

/**
 * The member's sound volume. Under no NotificationProvider (a screen test that mocks the notification module; the real
 * provider always gives one) it is the default, as a browser that has never moved the slider has.
 */
export const useSoundVolume = (): number => use(SoundVolumeContext) ?? DEFAULT_SOUND_VOLUME;
