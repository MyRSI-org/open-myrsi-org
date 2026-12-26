import { describe, it, expect } from 'vitest';
import { doorThemeOf, PLATFORM_ACCENT } from '../lib/orgTheme';
import { ACCENT_PRESETS } from '../lib/accentPresets';
import { DEFAULT_ACCENT } from '../components/views/admin/appearance/identityForm';

// =============================================================================
// Branding › Colour's Light surface "has no actual effect". The door and the sign-in pages read the saved ground only
// when the org used its own accent, so an org on the platform accent that chose Light and saved got the dark door
// everywhere. The ground is its own choice: DashboardApp's door, the onboarding wizard, the setup and the handle change
// all take their theme from doorThemeOf.
// =============================================================================

describe('doorThemeOf: the saved ground applies with or without the org’s own accent', () => {
    it('Light with the accent switched off is the light door on the platform accent', () => {
        expect(doorThemeOf({ enabled: false, accent: '#d94f5c', surface: 'light' })).toEqual({ accent: PLATFORM_ACCENT, surface: 'light' });
        expect(doorThemeOf({ surface: 'light' })).toEqual({ accent: PLATFORM_ACCENT, surface: 'light' });
    });

    it('Light with the org’s own accent wears that accent', () => {
        expect(doorThemeOf({ enabled: true, accent: '#D94F5C', surface: 'light' })).toEqual({ accent: '#d94f5c', surface: 'light' });
    });

    it('Dark with the org’s own accent wears it on the dark ground; Dark with none still declares the dark ground, on the console’s own colours', () => {
        expect(doorThemeOf({ enabled: true, accent: '#f0b429', surface: 'dark' })).toEqual({ accent: '#f0b429', surface: 'dark' });
        expect(doorThemeOf({ enabled: true, accent: '#f0b429' })).toEqual({ accent: '#f0b429', surface: 'dark' });
        // never null: the body may wear a member's own ground (lib/ground.ts), and the door is the org's
        expect(doorThemeOf({ enabled: false, accent: '#f0b429', surface: 'dark' })).toEqual({ accent: null, surface: 'dark' });
        expect(doorThemeOf(undefined)).toEqual({ accent: null, surface: 'dark' });
        expect(doorThemeOf(null)).toEqual({ accent: null, surface: 'dark' });
    });

    it('a caller string is never the ground and a refused accent falls back to the platform’s on Light', () => {
        expect(doorThemeOf({ enabled: true, accent: 'red;}body{', surface: 'light' })).toEqual({ accent: PLATFORM_ACCENT, surface: 'light' });
        expect(doorThemeOf({ enabled: true, accent: '#f0b429', surface: 'light]' })).toEqual({ accent: '#f0b429', surface: 'dark' });
    });

    it('the platform accent is the Cyan preset, the console’s own default', () => {
        expect(ACCENT_PRESETS.find((p) => p.name === 'Cyan')?.hex).toBe(PLATFORM_ACCENT);
        expect(DEFAULT_ACCENT).toBe(PLATFORM_ACCENT);
    });
});
