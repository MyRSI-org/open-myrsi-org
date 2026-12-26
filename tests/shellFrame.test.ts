import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CLIENT_MAIN_PADDED_VIEWS, MAIN_PADDED_VIEWS, clientFrameRoutes, memberFrameRoutes, pageOwnsFrame } from '../lib/shellFrame';

// The list of full-screen view keys in DashboardApp is gone. Every routed page owns its frame (full height, no padding on
// <main>: its header across the top, its own scroller, its width from the kit PageBody); Home alone sits on main's padding,
// and a Client's Home and My account with it. A key no page answers draws Home: Home's frame.

const routed = (...keys: string[]): Record<string, true> => Object.fromEntries(keys.map((k) => [k, true]));
const MEMBER = routed('dashboard', 'dispatch', 'operations', 'operation-detail', 'requests', 'request-detail', 'week', 'wiki', 'help', 'tos', 'account', 'finances', 'fleet');
const CLIENT = routed('dashboard', 'requests', 'request-detail', 'account');

describe('which page owns its frame', () => {
    it('the boards keep the whole frame, as before: Dispatch, the Operations lanes, Requests', () => {
        for (const view of ['dispatch', 'operations', 'operation-detail', 'requests']) expect(pageOwnsFrame(view, false, MEMBER), view).toBe(true);
    });

    it('every other routed module page owns its frame too (its PageBody picks the width)', () => {
        for (const view of ['week', 'wiki', 'help', 'tos', 'finances', 'fleet', 'request-detail', 'account']) expect(pageOwnsFrame(view, false, MEMBER), view).toBe(true);
    });

    it('Home sits on main\'s padding and scrolls in it', () => {
        expect(MAIN_PADDED_VIEWS).toEqual(['dashboard']);
        expect(pageOwnsFrame('dashboard', false, MEMBER)).toBe(false);
    });

    it('a key no page answers draws Home, so it takes Home\'s frame (the retired list held one, marketplace-listing)', () => {
        expect(pageOwnsFrame('marketplace-listing', false, MEMBER)).toBe(false);
        expect(pageOwnsFrame('toString', false, MEMBER)).toBe(false);
    });

    it('a Client: Home and My account on main\'s padding, My requests and the thread own their frame', () => {
        expect(CLIENT_MAIN_PADDED_VIEWS).toEqual(['dashboard', 'account']);
        expect(pageOwnsFrame('dashboard', true, CLIENT)).toBe(false);
        expect(pageOwnsFrame('account', true, CLIENT)).toBe(false);
        expect(pageOwnsFrame('requests', true, CLIENT)).toBe(true);
        expect(pageOwnsFrame('request-detail', true, CLIENT)).toBe(true);
        // A member's account (Settings) is a module page: it owns its frame.
        expect(pageOwnsFrame('account', false, MEMBER)).toBe(true);
    });

    it('a Client on a member page they may open (Help, Terms) falls through to the member switch: that page owns its frame', () => {
        const mayOpen = clientFrameRoutes(true, MEMBER, CLIENT);
        expect(pageOwnsFrame('help', true, mayOpen)).toBe(true);
        expect(pageOwnsFrame('tos', true, mayOpen)).toBe(true);
        // Their own screens keep theirs: Home and My account on main's padding, My requests owning its frame.
        expect(pageOwnsFrame('dashboard', true, mayOpen)).toBe(false);
        expect(pageOwnsFrame('account', true, mayOpen)).toBe(false);
        expect(pageOwnsFrame('requests', true, mayOpen)).toBe(true);
        // A key a Client may not open draws their Home: Home's frame.
        expect(pageOwnsFrame('finances', true, clientFrameRoutes(false, MEMBER, CLIENT))).toBe(false);
    });
});

describe('A member on a key they may not open', () => {
    it('Home is drawn for the render before the redirect, so the frame is Home\'s, never the page\'s', () => {
        expect(pageOwnsFrame('finances', false, memberFrameRoutes(false, MEMBER))).toBe(false);
        expect(pageOwnsFrame('finances', false, memberFrameRoutes(true, MEMBER))).toBe(true);
        expect(pageOwnsFrame('dashboard', false, memberFrameRoutes(true, MEMBER))).toBe(false);
    });

    it('DashboardApp frames a member through the gate the redirect asks, not the routed map alone', () => {
        const src = readFileSync(resolve(__dirname, '../DashboardApp.tsx'), 'utf8');
        const line = src.split(/\r?\n/).find((l) => l.includes('const fullScreen = pageOwnsFrame('));
        expect(line).toBeDefined();
        expect(line).toContain('memberFrameRoutes(memberMayOpenFrame, VIEW_CODE)');
    });
});
