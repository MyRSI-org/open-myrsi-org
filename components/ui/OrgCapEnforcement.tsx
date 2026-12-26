import React from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useDataField } from '../../contexts/useDataField';
import { preloadable } from '../../lib/preloadable';
import { ErrorBoundary } from '../utility/ErrorBoundary';
import { drawsOrgCap } from './orgCap';

// Nobody pressed anything for it, so it takes no reload and costs the page nothing when it does not load: the server refuses
// a locked org's writes either way.
const OrgCapEnforcementOverlay = preloadable(() => import('./OrgCapEnforcementOverlay'));

/** The over-cap response: its code is asked for only where it draws something for this viewer. */
const OrgCapEnforcement: React.FC = () => {
    const { currentUser } = useAuth();
    // Always mounted with the shell: one field, so a slice it does not read never re-renders it.
    const orgMeta = useDataField('orgMeta');
    if (!drawsOrgCap(orgMeta, currentUser)) return null;
    return <ErrorBoundary fallback={<></>}><OrgCapEnforcementOverlay /></ErrorBoundary>;
};

export default OrgCapEnforcement;
