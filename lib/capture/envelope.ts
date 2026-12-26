// The browser's half of the envelope. Two rings kept from boot, the last five console errors and the last three clicks, and the
// collector the report sheet reads when it opens. Everything it keeps is scrubbed as it is kept (lib/support/envelope.ts
// `scrubEnvelopeText`: the stripSecrets net, tokens, query strings, emails, ids), so the sheet shows the reporter exactly what
// would be sent and nothing cleaner sits in memory behind it. The server rebuilds and scrubs again; it never trusts this run.
//
// A click is kept by the control's accessible name, never the text it sits in. A click inside a `data-capture` region is kept
// as that region's kind alone. A click on what the picture draws as a classified view's shapes (classifiedViews.ts
// shapeRootsOf: a view in CLASSIFIED_VIEW_KEYS, or a record marked `data-capture-view="classified"`, its content area and
// every window over it) is kept as `[classified]` alone: the view on screen is the one the app last named (setCaptureView). A
// click that lands on no control is not kept. When the sheet opens the clicks and the console lines go through the picture's
// own nets (netEnvelopeLines: a classified title the browser holds takes the whole line, a member's name or a token its own
// words), so nothing the picture would block rides in the words.
import { APP_VERSION } from '../version.js';
import { shapeRootsOf } from './classifiedViews.js';
import { netSpans, type NameNet } from './frameNets.js';
import {
    ENVELOPE_CLICKS_MAX, ENVELOPE_CLICK_MAX, ENVELOPE_CONSOLE_LINE_MAX, ENVELOPE_CONSOLE_MAX, ENVELOPE_ZOOM_MAX, ENVELOPE_ZOOM_MIN,
    scrubEnvelopeText, type SupportEnvelope, type SupportRealtimeState,
} from '../support/envelope.js';

const consoleRing: string[] = [];
const clickRing: string[] = [];

const keep = (ring: string[], line: string, max: number) => {
    ring.push(line);
    if (ring.length > max) ring.splice(0, ring.length - max);
};

function argText(a: unknown): string {
    if (a instanceof Error) return `${a.name}: ${a.message}`;
    if (typeof a === 'string') return a;
    if (typeof a === 'number' || typeof a === 'boolean' || a === null || a === undefined) return String(a);
    try {
        return JSON.stringify(a)?.slice(0, ENVELOPE_CONSOLE_LINE_MAX) ?? '';
    } catch {
        return Object.prototype.toString.call(a);
    }
}

/** Keeps one console error (its arguments joined), scrubbed and cut. An empty line is not kept. */
export function recordConsoleError(...args: unknown[]): void {
    const line = scrubEnvelopeText(args.map(argText).join(' '), ENVELOPE_CONSOLE_LINE_MAX);
    if (line !== '') keep(consoleRing, line, ENVELOPE_CONSOLE_MAX);
}

/** The last five console errors, oldest first. */
export const consoleErrors = (): string[] => [...consoleRing];
/** The last three clicks, oldest first. */
export const lastClicks = (): string[] => [...clickRing];

const CAPTURE_KINDS = ['classified', 'name', 'secret'] as const;
const CONTROL = [
    'button', 'a[href]', 'summary', 'select', 'input[type="button"]', 'input[type="submit"]', 'input[type="checkbox"]', 'input[type="radio"]',
    '[role="button"]', '[role="link"]', '[role="tab"]', '[role="menuitem"]', '[role="menuitemradio"]', '[role="menuitemcheckbox"]',
    '[role="option"]', '[role="switch"]', '[role="checkbox"]', '[role="radio"]',
].join(', ');

/** The text a control reads as, leaving out what is hidden from a screen reader and any marked region inside it. */
function visibleText(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof Element)) return '';
    if (node.hasAttribute('data-capture') || node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('hidden')) return '';
    if (node instanceof HTMLImageElement) return node.alt;
    return Array.from(node.childNodes).map(visibleText).join(' ');
}

/** A control's accessible name: aria-labelledby, aria-label, its label, its text, then its title. */
export function accessibleNameOf(el: Element): string {
    const doc = el.ownerDocument;
    const ids = el.getAttribute('aria-labelledby');
    if (ids) {
        const named = ids.split(/\s+/).map((id) => doc.getElementById(id)).filter((n): n is HTMLElement => n !== null).map(visibleText).join(' ');
        if (named.trim() !== '') return named;
    }
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim() !== '') return aria;
    if (el instanceof HTMLInputElement && (el.type === 'button' || el.type === 'submit')) return el.value;
    if ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement) && el.labels && el.labels.length > 0) {
        return Array.from(el.labels).map(visibleText).join(' ');
    }
    const text = el instanceof HTMLSelectElement ? '' : visibleText(el);
    if (text.trim() !== '') return text;
    return el.getAttribute('title') ?? '';
}

/**
 * The report's own controls: the sheet (its strike buttons read as the very lines struck, its Send) and the doors that open it
 * (`data-report-door`: the header help icon, My reports' two buttons). A click on one is never a click before the fault.
 */
const REPORT_OWN = '[data-report-sheet], [data-report-door]';

/** The view on screen as the app last named it (DashboardApp's active view, through ReportSheetProvider). */
let captureView: string | null = null;

/** The app names the view on screen, so a click on a classified view is kept as `[classified]` (clickWords). */
export function setCaptureView(view: string | null | undefined): void {
    captureView = typeof view === 'string' && view !== '' ? view : null;
}

/** Is this element drawn as a classified view's shapes in the picture (the same rule, shapeRootsOf, on this document)? */
function inClassifiedView(el: Element, view: string | null): boolean {
    const body = el.ownerDocument?.body;
    if (!body) return false;
    return shapeRootsOf(view, body).some((root) => root === el || root.contains(el));
}

/**
 * What one click is kept as: `[classified]` on a classified view's shapes, a marked region's kind, a control's name, or
 * nothing (the report's own controls included). `view`: the view on screen (default: the one the app last named).
 */
export function clickWords(target: EventTarget | null, view: string | null = captureView): string | null {
    const start = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    if (!start) return null;
    if (start.closest(REPORT_OWN)) return null;
    if (inClassifiedView(start, view)) return '[classified]';
    const region = start.closest('[data-capture]');
    if (region) {
        const kind = region.getAttribute('data-capture');
        return `[${(CAPTURE_KINDS as readonly (string | null)[]).includes(kind) ? kind : 'marked'}]`;
    }
    const control = start.closest(CONTROL);
    if (!control) return null;
    const name = scrubEnvelopeText(accessibleNameOf(control), ENVELOPE_CLICK_MAX);
    return name === '' ? null : name;
}

export function recordClick(target: EventTarget | null): void {
    const words = clickWords(target);
    if (words !== null) keep(clickRing, words, ENVELOPE_CLICKS_MAX);
}

/** What a net caught in a line, said as its kind alone. */
const NETTED_WORDS = { classified: '[classified]', name: '[name]', secret: '[secret]' } as const;

/**
 * The envelope's lines through the picture's nets (frameNets.ts), as the sheet opens: a line holding a classified title the
 * browser holds is `[classified]` whole (what sits beside a title, its marking or its level, is the record's too); a member's
 * name or a token is replaced by its kind in place. A line the nets do not catch is kept as it was.
 */
export function netEnvelopeLines(lines: readonly string[], net: NameNet): string[] {
    return lines.map((line) => {
        const spans = netSpans(line, net);
        if (spans.length === 0) return line;
        if (spans.some((sp) => sp.kind === 'classified')) return NETTED_WORDS.classified;
        let out = line;
        for (const sp of [...spans].sort((a, b) => b.start - a.start)) out = `${out.slice(0, sp.start)}${NETTED_WORDS[sp.kind]}${out.slice(sp.end)}`;
        return out;
    });
}

/** Empties both rings (a sign-out, a test). */
export function clearCapture(): void {
    consoleRing.length = 0;
    clickRing.length = 0;
}

let installed = 0;
let restore: (() => void) | null = null;

/**
 * Starts both rings on this window: console.error wrapped (the original still runs), an uncaught error and an unhandled
 * rejection kept, and every click read in the capture phase so a control that stops its click is still seen. Counted: the
 * last caller's uninstall puts everything back.
 */
export function installCapture(win: Window = window): () => void {
    installed += 1;
    if (installed === 1) {
        const con = (win as Window & { console: Console }).console;
        const original = con.error;
        const wrapped = function (this: unknown, ...args: unknown[]) {
            try { recordConsoleError(...args); } catch { /* the ring never breaks the log */ }
            return original.apply(this, args);
        };
        con.error = wrapped;
        const onError = (e: ErrorEvent) => recordConsoleError(e.error instanceof Error ? e.error : e.message);
        const onRejection = (e: PromiseRejectionEvent) => recordConsoleError('Unhandled rejection', e.reason);
        const onClick = (e: MouseEvent) => recordClick(e.target);
        win.addEventListener('error', onError);
        win.addEventListener('unhandledrejection', onRejection);
        win.document.addEventListener('click', onClick, true);
        restore = () => {
            if (con.error === wrapped) con.error = original;
            win.removeEventListener('error', onError);
            win.removeEventListener('unhandledrejection', onRejection);
            win.document.removeEventListener('click', onClick, true);
        };
    }
    let done = false;
    return () => {
        if (done) return;
        done = true;
        installed -= 1;
        if (installed === 0 && restore) {
            restore();
            restore = null;
        }
    };
}

/** The nine lines before the reporter strikes any, as the sheet shows them. */
export type EnvelopeDraft = Omit<SupportEnvelope, 'struck'>;

export interface EnvelopeContext {
    view: string;
    /** A record page's short reference ("SR-4471"), when the screen has one. */
    record?: string | null;
    role: SupportEnvelope['role'];
    realtime: SupportRealtimeState | null;
    now?: Date;
}

function browserOf(ua: string): string | null {
    const m = /\b(Edg|OPR|Firefox|Chrome|CriOS|FxiOS)\/(\d+)/.exec(ua);
    const names: Record<string, string> = { Edg: 'Edge', OPR: 'Opera', Firefox: 'Firefox', Chrome: 'Chrome', CriOS: 'Chrome', FxiOS: 'Firefox' };
    if (m) return `${names[m[1]]} ${m[2]}`;
    const safari = /\bVersion\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//.exec(ua);
    return safari ? `Safari ${safari[1]}` : null;
}

function osOf(ua: string): string | null {
    if (/\b(iPhone|iPad|iPod)\b/.test(ua)) return 'iOS';
    if (/\bAndroid\b/.test(ua)) return 'Android';
    if (/\bWindows\b/.test(ua)) return 'Windows';
    if (/\bCrOS\b/.test(ua)) return 'ChromeOS';
    if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) return 'macOS';
    if (/\bLinux\b/.test(ua)) return 'Linux';
    return null;
}

function runsInstalled(win: Window): boolean {
    try {
        if (win.matchMedia?.('(display-mode: standalone)').matches) return true;
    } catch { /* no media query support: a browser */ }
    return (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function timeZoneOf(): string | null {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    } catch {
        return null;
    }
}

/** The nine lines as this browser sees them now. `when` and `role` are replaced by the server's own record on filing. */
export function collectEnvelope(ctx: EnvelopeContext, win: Window = window): EnvelopeDraft {
    const ua = win.navigator.userAgent ?? '';
    const deploy = (win as Window & { __BUILD_ID__?: unknown }).__BUILD_ID__;
    const zoom = Math.round((win.devicePixelRatio || 1) * 100);
    return {
        screen: { view: ctx.view, record: ctx.record ?? null },
        build: { version: APP_VERSION, deploy: typeof deploy === 'string' && deploy !== '' ? deploy : null },
        when: { at: (ctx.now ?? new Date()).toISOString(), timeZone: timeZoneOf() },
        running: { app: runsInstalled(win) ? 'installed' : 'browser', browser: browserOf(ua), os: osOf(ua) },
        viewport: {
            width: Math.max(1, Math.round(win.innerWidth)),
            height: Math.max(1, Math.round(win.innerHeight)),
            zoom: Math.min(ENVELOPE_ZOOM_MAX, Math.max(ENVELOPE_ZOOM_MIN, zoom)),
        },
        role: ctx.role,
        network: { online: win.navigator.onLine !== false, realtime: ctx.realtime },
        clicks: lastClicks(),
        console: consoleErrors(),
    };
}
