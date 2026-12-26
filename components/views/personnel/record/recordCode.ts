import React from 'react';
import { preloadable } from '../../../../lib/preloadable';
import { onIntent } from '../../../../lib/screenPreload';
import RouteSkeleton from '../../../shared/ui/surface/RouteSkeleton';
import ManageLoading from './ManageLoading';

/**
 * The parts of the `member-record` page whose code loads on its own, so a viewer opening another member's Overview fetches
 * neither your own surface, nor the staff's tools, nor the Academy's training record until the page draws one.
 *
 *   MeViewEntry              your own surface (`me`): DashboardApp's entry for the view (its VIEW_CODE), and what `member-record`
 *                            draws when it names you; the route skeleton until it is here, and the tab's one reload, as every
 *                            view. ManagePanelPart the Manage tab's tools, drawn once the tab is first opened (ManageMount
 *                            asks whether the tab exists without them); started on the tab's intent. AwardsTrainingRecordPart
 *                            the Awards tab's training record, nothing drawn until it is here.
 */
export const MeViewEntry = preloadable(() => import('./MeView'), { fallback: React.createElement(RouteSkeleton), reload: true });

export const ManagePanelPart = preloadable(() => import('./ManagePanel'), { fallback: React.createElement(ManageLoading) });

export const AwardsTrainingRecordPart = preloadable(() => import('../../academy/transcript/AwardsTrainingRecord'));

/** The Manage tab's intent: its tools' code, started when the tab is about to be pressed (only code moves). */
export const manageTabIntent = onIntent(() => { void ManagePanelPart.preload(); });
