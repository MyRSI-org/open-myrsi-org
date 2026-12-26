import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { isIosSafari, usePWAInstall } from '../hooks/usePWAInstall';

// =============================================================================
// Safari on an iPhone or iPad has no install prompt, so Install app shows there with the Share steps
// (components/layout/IosInstallSteps.tsx; the sidebar's case is tests/sidebarShell.test.tsx). Other browsers on iOS and a
// desktop Safari are left out, and nothing offers an install to an app already running installed.
// =============================================================================

const UA = {
    iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
    iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/127.0 Mobile/15E148 Safari/605.1.15',
    iphoneEdge: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/126.2592.56 Mobile/15E148 Safari/605.1.15',
    iphoneWebView: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 330.0',
    androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
};

describe('isIosSafari', () => {
    it('is Safari on an iPhone, and an iPad that names itself a Mac with a touch screen', () => {
        expect(isIosSafari({ userAgent: UA.iphoneSafari, maxTouchPoints: 5 })).toBe(true);
        expect(isIosSafari({ userAgent: UA.ipadDesktop, maxTouchPoints: 5 })).toBe(true);
    });

    it('is not a Mac, another browser on iOS, an app web view or Android', () => {
        expect(isIosSafari({ userAgent: UA.ipadDesktop, maxTouchPoints: 0 })).toBe(false);
        expect(isIosSafari({ userAgent: UA.iphoneChrome, maxTouchPoints: 5 })).toBe(false);
        expect(isIosSafari({ userAgent: UA.iphoneFirefox, maxTouchPoints: 5 })).toBe(false);
        expect(isIosSafari({ userAgent: UA.iphoneEdge, maxTouchPoints: 5 })).toBe(false);
        expect(isIosSafari({ userAgent: UA.iphoneWebView, maxTouchPoints: 5 })).toBe(false);
        expect(isIosSafari({ userAgent: UA.androidChrome, maxTouchPoints: 5 })).toBe(false);
        expect(isIosSafari(undefined)).toBe(false);
    });
});

describe('usePWAInstall', () => {
    const asBrowser = (userAgent: string, standalone: boolean) => {
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
        vi.stubGlobal('matchMedia', (q: string) => ({
            matches: standalone && q.includes('standalone'), media: q, onchange: null,
            addListener: () => undefined, removeListener: () => undefined,
            addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
        }) as MediaQueryList);
    };
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        window.__pwaInstallPrompt = null;
    });

    it('offers the Share steps on iOS Safari, with no prompt to run', () => {
        asBrowser(UA.iphoneSafari, false);
        const { result } = renderHook(() => usePWAInstall());
        expect(result.current.canInstall).toBe(true);
        expect(result.current.iosSteps).toBe(true);
    });

    it('offers nothing once the app runs installed from the Home Screen', () => {
        asBrowser(UA.iphoneSafari, true);
        const { result } = renderHook(() => usePWAInstall());
        expect(result.current.canInstall).toBe(false);
        expect(result.current.iosSteps).toBe(false);
    });

    it('elsewhere, only the browser prompt it was handed', () => {
        asBrowser(UA.androidChrome, false);
        expect(renderHook(() => usePWAInstall()).result.current).toMatchObject({ canInstall: false, iosSteps: false });
        cleanup();
        window.__pwaInstallPrompt = { prompt: async () => undefined, userChoice: Promise.resolve({ outcome: 'dismissed' as const }) } as unknown as Window['__pwaInstallPrompt'];
        expect(renderHook(() => usePWAInstall()).result.current).toMatchObject({ canInstall: true, iosSteps: false });
    });
});
