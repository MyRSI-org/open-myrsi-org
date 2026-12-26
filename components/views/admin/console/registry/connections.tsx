import React from 'react';
import type { ConsolePageRenderProps } from './types';
import ConnectionsIndex from '../connections/ConnectionsIndexPage';
import Discord from '../connections/DiscordPage';
import Radio from '../connections/RadioPage';
import Links from '../connections/LinksPage';
import FeedsKeys from '../connections/FeedsKeysPage';
import Ai from '../connections/AiPage';
import WhatsWorking from '../connections/WhatsWorkingPage';

/**
 * Connections. The index is the status board and the routing; Discord is its own page; Links members use came from the retired
 * Broadcast area. Feeds and keys is its own page: partner feeds and the keys partners read this org's feed with.
 */
export function ConnectionsIndexPage(props: ConsolePageRenderProps) {
    return <ConnectionsIndex {...props} />;
}

export function DiscordPage(props: ConsolePageRenderProps) {
    return <Discord {...props} />;
}

export function RadioPage(props: ConsolePageRenderProps) {
    return <Radio {...props} />;
}

export function AiPage(props: ConsolePageRenderProps) {
    return <Ai {...props} />;
}

export function IntelFeedsPage(props: ConsolePageRenderProps) {
    return <FeedsKeys {...props} />;
}

export function LinksPage(props: ConsolePageRenderProps) {
    return <Links {...props} />;
}

/** What's working: MyRSI's parts as members meet them, a remedy per part, the open incidents. */
export function WhatsWorkingPage(props: ConsolePageRenderProps) {
    return <WhatsWorking {...props} />;
}
