import { createElement, type ComponentType } from 'react';
import { preloadable } from '../../../../../lib/preloadable';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import type { ConsolePageRenderProps } from './types';

/** A console page's code, loaded on its own; its skeleton until it is here. */
export const consolePageCode = (load: () => Promise<{ default: ComponentType<ConsolePageRenderProps> }>) =>
    preloadable(load, { fallback: createElement('div', { className: 'p-6' }, createElement(ConsoleSkeleton, { rows: 6 })) });
