import React, { useEffect } from 'react';
import { useGovernment } from '../../contexts/GovernmentContext';
import { whenIdle } from '../../lib/screenPreload';
import type { ViewGateContext } from '../../lib/viewGates';

const Ask: React.FC = () => {
    const { readGovernmentOnce } = useGovernment();
    useEffect(() => whenIdle(readGovernmentOnce), [readGovernmentOnce]);
    return null;
};

/**
 * The government bundle, for the bell and Jump to. It is lazy (nothing in the boot carries it, and its signals do not ask for it
 * until it has been read), and the two read it on every page: the bell's "Cast your vote" for a vote no notice of the member's
 * stands for, Jump to's sections and its Justice rows. The Government page asks for it as it opens. Everywhere else, Home
 * included, the shell asks: once, in an idle moment after the boot address has settled, for a gov:participate holder where
 * Government is on and never for a Client, unless something has asked already.
 */
const ShellGovernment: React.FC<{ activeView: string; gate: ViewGateContext }> = ({ activeView, gate }) => {
    const wanted = activeView !== 'government' && !gate.isClient
        && gate.governmentsEnabled && gate.hasPermission('gov:view') && gate.hasPermission('gov:participate');
    return wanted ? <Ask /> : null;
};

export default ShellGovernment;
