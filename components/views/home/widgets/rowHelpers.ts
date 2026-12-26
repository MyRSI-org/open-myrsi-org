import type { CSSProperties } from 'react';
import type { ServiceTypeConfig } from '../../../../types';
import type { Ground } from '../../../../lib/ground';
import { MARK_FLOOR, pickedColour } from '../../../../lib/orgTheme';
import { formatDuration } from '../../../../lib/requestStates';
import { resolveStatus, type StatusTone } from '../../../../lib/statusVocabulary';
import type { WidgetChip, WidgetTone } from '../widgetKit';

/**
 * What the nine widget bodies share. Plain module: no React, no hooks — the bodies import it,
 * the tests exercise it through them.
 */

/** How many rows a body shows — 1a draws two to four; wide and narrow widgets cap alike. */
export const HOME_ROW_CAP = 5;

/**
 * The kit's status hues onto the widget row's tones, one to one — the urgency ladder keeps its
 * four rungs on home (Critical risk · High alert · Medium warn · Low info). `neutral` is the
 * mute rail.
 */
export function toneOf(tone: StatusTone): WidgetTone {
    switch (tone) {
        case 'ok': return 'ok';
        case 'warn': return 'warn';
        case 'risk': return 'risk';
        case 'info': return 'info';
        case 'accent': return 'accent';
        case 'alert': return 'alert';
        default: return 'mute';
    }
}

/**
 * The hue is the registry's, never the caller's: a module state the registry lacks is
 * registered under an existing hue in `lib/statusVocabulary.ts` in the same change that first
 * renders it; an unregistered word reads "Unknown" in neutral, exactly as the kit's
 * `StatusChip` renders it.
 */
export function statusChip(word: string | null | undefined): WidgetChip {
    const s = resolveStatus(word);
    return { label: s.word, tone: toneOf(s.tone) };
}

/** A short mono fact as a chip (a clock, a count, a reading). The word is always there; the tone is the reading's. */
export const factChip = (label: string, tone: WidgetTone): WidgetChip => ({ label, tone });

/** The request's REF as the queue and the detail print it (`SR-9F4D2E` → `REF-9F4D2E`). */
export const refOf = (id: string): string => `REF-${(id.split('-')[1] ?? id.slice(0, 8)).toUpperCase()}`;

/** "1 responder" / "2 responders" — a count in words the reader can check. */
export const plural = (n: number, one: string, many: string = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The rows a body shows, and how many it held back (the frame's `ALL →` is the way to the rest). */
export function capRows<T>(rows: readonly T[]): { shown: T[]; total: number; held: number } {
    return { shown: rows.slice(0, HOME_ROW_CAP), total: rows.length, held: Math.max(0, rows.length - HOME_ROW_CAP) };
}

const REQUEST_ICON_FALLBACK = 'fa-file-invoice';

/**
 * The org's icon for a service type, in the service's stored colour — org data, applied at
 * runtime through `iconStyle` (never a colour literal in this folder); the file glyph, mute,
 * when the org has no icon for the name.
 *
 * The colour is fitted at paint time for a mark on the ground the page wears (`pickedColour`, 3:1 on every surface of it): on
 * light the default sky stands 2.1:1 on the white panel, and a navy picked on light would stand 1.1:1 on dark. On dark every
 * colour that clears is drawn as stored, value for value. On light a colour the fit cannot read (no hex) is left out, and
 * the icon wears the row's own tone. The stored value never changes.
 */
export function serviceGlyph(serviceTypes: readonly ServiceTypeConfig[], serviceType: string, ground: Ground = 'dark'): { icon: string; style?: CSSProperties } {
    const t = serviceTypes.find((s) => s.name === serviceType);
    if (!t?.icon) return { icon: REQUEST_ICON_FALLBACK };
    const drawn = pickedColour(t.color, ground, MARK_FLOOR);
    return drawn ? { icon: t.icon, style: { color: drawn } } : { icon: t.icon };
}

/** Two letters for a name with no avatar — the canvas's "KD". */
export const initialsOf = (name: string | null | undefined): string =>
    (name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

/**
 * One line of plain text from a body that may carry HTML (a bulletin's `body` is the intel
 * editor's output): tags stripped, entities the editor writes unescaped, whitespace folded,
 * cut at `max` characters on an ellipsis. Never the whole body — a home row is a glance.
 */
export function excerptOf(body: string | null | undefined, max = 140): string {
    const text = (body ?? '')
        .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, ' ')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/\s+/g, ' ')
        .trim();
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1).trimEnd()}…`;
}

/** An elapsed or remaining span as the canvas prints it — `2H 40M`, `41M`, `3D 2H`. */
export const spanWord = (ms: number): string => formatDuration(ms).toUpperCase();
