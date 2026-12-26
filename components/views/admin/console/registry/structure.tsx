import React from 'react';
import type { ConsolePageRenderProps } from './types';
import StructureIndex from '../structure/StructureIndexPage';
import Units from '../structure/UnitsPage';
import Ranks from '../structure/RanksPage';
import Positions from '../structure/PositionsPage';
import OfficeGrants from '../structure/officeGrants/OfficeGrantsPage';
import Classification from '../structure/ClassificationPage';
import Government from '../structure/government/GovernmentConsolePage';
import Credentials from '../structure/credentials/CredentialsPage';

/** Structure. The index and the four pages the console owns are built here (console/structure/). */
export function StructureIndexPage(props: ConsolePageRenderProps) {
    return <StructureIndex {...props} />;
}

export function UnitsPage(props: ConsolePageRenderProps) {
    return <Units {...props} />;
}

export function RanksPage(props: ConsolePageRenderProps) {
    return <Ranks {...props} />;
}

export function PositionsPage(props: ConsolePageRenderProps) {
    return <Positions {...props} />;
}

export function ClassificationPage(props: ConsolePageRenderProps) {
    return <Classification {...props} />;
}

/** What offices carry (the owner's policy and each office's named permissions), built here, never a legacy tab. */
export function OfficeGrantsPage(props: ConsolePageRenderProps) {
    return <OfficeGrants {...props} />;
}

export function CredentialsPage(props: ConsolePageRenderProps) {
    return <Credentials {...props} />;
}

export function GovernmentPage(props: ConsolePageRenderProps) {
    return <Government {...props} />;
}
