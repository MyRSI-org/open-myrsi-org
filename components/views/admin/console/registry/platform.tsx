import React from 'react';
import type { ConsolePageRenderProps } from './types';
import ServiceTypes from '../platform/ServiceTypesPage';

/**
 * Platform's registry file: Service types (its own page since, off LegacyMount; its dialog is the page's own). Member
 * capacity, Data & maintenance and Member reports are this area's other pages (console/platform/, console/support/),
 * mapped in registry/index.ts.
 */
export function ServiceTypesPage(props: ConsolePageRenderProps) {
    return <ServiceTypes {...props} />;
}
