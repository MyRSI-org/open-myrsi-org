import type { ChipTone } from '../../shared/ui';

/**
 * A rail, an icon and a chip take a tone, never a colour literal (the home folder is
 * colour-literal-guarded). Kept apart from the components so a helper can be imported without
 * breaking fast refresh.
 */
export type WidgetTone = 'ok' | 'warn' | 'risk' | 'alert' | 'info' | 'accent' | 'mute';

export const WIDGET_RAIL: Record<WidgetTone, string> = {
    ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', alert: 'bg-alert', info: 'bg-info', accent: 'bg-accent', mute: 'bg-line-strong',
};
export const WIDGET_TEXT: Record<WidgetTone, string> = {
    ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', alert: 'text-alert', info: 'text-info', accent: 'text-accent', mute: 'text-mute',
};
export const WIDGET_CHIP: Record<WidgetTone, ChipTone> = {
    ok: 'ok', warn: 'warn', risk: 'risk', alert: 'alert', info: 'info', accent: 'accent', mute: 'neutral',
};

export const widgetToneText = (tone: WidgetTone): string => WIDGET_TEXT[tone];
