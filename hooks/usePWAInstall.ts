import { useState, useEffect, useCallback } from 'react';

interface BeforeInstallPromptEvent extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
    interface Window {
        __pwaInstallPrompt: BeforeInstallPromptEvent | null;
    }
}

/**
 * Safari on an iPhone, iPod or iPad (an iPad on iPadOS 13 or later names itself a Mac with a touch screen), where the browser
 * never offers an install prompt and Share, then Add to Home Screen, is the install. Another browser on iOS names itself
 * (CriOS, FxiOS, EdgiOS and the rest) and an app's own web view carries no `Version/ ... Safari/`: both are left out.
 */
export function isIosSafari(nav: { userAgent: string; maxTouchPoints?: number } | undefined): boolean {
    if (!nav) return false;
    const ua = nav.userAgent || '';
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1);
    return ios && /Version\/[\d.]+.*Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|YaBrowser|DuckDuckGo/i.test(ua);
}

function runningInstalled(): boolean {
    return window.matchMedia('(display-mode: standalone)').matches
        || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * Install app. `canInstall` while there is a way in: the browser's own prompt (`promptInstall`), or on iOS Safari the Share
 * steps (`iosSteps`: the caller shows them in a dialog, there being nothing to prompt). Neither once the app runs installed.
 */
export function usePWAInstall() {
    const [onIosSafari] = useState(() => typeof navigator !== 'undefined' && isIosSafari(navigator));
    const [canPrompt, setCanPrompt] = useState(!!window.__pwaInstallPrompt);
    const [isInstalled, setIsInstalled] = useState(runningInstalled);

    useEffect(() => {
        const onAvailable = () => setCanPrompt(true);
        const onInstalled = () => { setCanPrompt(false); setIsInstalled(true); };

        window.addEventListener('pwa-install-available', onAvailable);
        window.addEventListener('pwa-installed', onInstalled);
        return () => {
            window.removeEventListener('pwa-install-available', onAvailable);
            window.removeEventListener('pwa-installed', onInstalled);
        };
    }, []);

    const promptInstall = useCallback(async () => {
        const event = window.__pwaInstallPrompt;
        if (!event) return false;
        await event.prompt();
        const { outcome } = await event.userChoice;
        if (outcome === 'accepted') {
            window.__pwaInstallPrompt = null;
            setCanPrompt(false);
        }
        return outcome === 'accepted';
    }, []);

    const iosSteps = onIosSafari && !isInstalled;
    return { canInstall: canPrompt || iosSteps, isInstalled, promptInstall, iosSteps };
}
