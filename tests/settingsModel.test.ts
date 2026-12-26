// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
    cooldownWords,
    customerPortalUrl,
    dateFormatToSave,
    deleteConfirmed,
    deleteRefusal,
    deleteWords,
    deviceLabel,
    displayNameToSave,
    roleSyncOutcome,
    rolesAdminWarning,
    serverSentence,
    timezoneToSave,
} from '../components/views/personnel/settings/settingsModel';
import { ROLES_ADMIN_STANDINGS, rolesAdminStandingOf } from '../lib/deleteSelfCheck';

// =============================================================================
// The pure half (components/views/personnel/settings/settingsModel.ts); what each field of Your
// details stores (the browser-following timezone and the default date format stay unset until
// chosen), the typed word, the delete's words and its roles warning, the device label, the role-pull
// answers.
// =============================================================================

const BROWSER = 'Europe/Berlin';

describe('what each field of Your details stores', () => {
    it('the name trimmed; a blank name is null (the Discord name)', () => {
        expect(displayNameToSave(' Mira ')).toBe('Mira');
        expect(displayNameToSave('   ')).toBeNull();
    });

    it('a member who never chose a zone keeps following the browser when they pick the browser’s zone', () => {
        const unset = { displayName: null, timezone: null, dateFormat: null };
        expect(timezoneToSave(unset, BROWSER, BROWSER)).toBeNull();
        // Choosing another zone stores it.
        expect(timezoneToSave(unset, 'UTC', BROWSER)).toBe('UTC');
        // A member who DID choose the browser's zone before keeps it stored.
        expect(timezoneToSave({ ...unset, timezone: BROWSER }, BROWSER, BROWSER)).toBe(BROWSER);
    });

    it('the default date format stays unset; a saved non-default going back to the default is stored', () => {
        const unset = { displayName: null, timezone: 'UTC', dateFormat: null };
        expect(dateFormatToSave(unset, 'compact_12h')).toBeNull();
        expect(dateFormatToSave({ ...unset, dateFormat: 'iso_24h' }, 'compact_12h')).toBe('compact_12h');
        expect(dateFormatToSave(unset, 'us_12h')).toBe('us_12h');
    });
});

describe('the typed word and the refusals', () => {
    it('DELETE exactly (surrounding space forgiven)', () => {
        expect(deleteConfirmed('DELETE')).toBe(true);
        expect(deleteConfirmed('  DELETE ')).toBe(true);
        expect(deleteConfirmed('delete')).toBe(false);
        expect(deleteConfirmed('Delete')).toBe(false);
        expect(deleteConfirmed('DELETE!')).toBe(false);
        expect(deleteConfirmed('')).toBe(false);
    });

    it('every failed delete reads the same: the server never refuses one, so no code has words of its own', () => {
        const same = { title: 'Your account wasn’t deleted.', detail: 'Try again.' };
        expect(deleteRefusal(Object.assign(new Error('x'), { code: 'LAST_ROLES_ADMIN', status: 409 }))).toStrictEqual(same);
        expect(deleteRefusal(new Error('boom'))).toStrictEqual(same);
        expect(deleteRefusal(null)).toStrictEqual(same);
        expect(deleteRefusal('LAST_ROLES_ADMIN')).toStrictEqual(same);
    });

    it('the server’s sentence comes from the JSON body (no transport ref), then the message, then the fallback', () => {
        expect(serverSentence(Object.assign(new Error('Nope. (ref: r1)'), { body: { message: 'Nope.' } }), 'F')).toBe('Nope.');
        expect(serverSentence(new Error('Plain.'), 'F')).toBe('Plain.');
        expect(serverSentence(null, 'F')).toBe('F');
        expect(serverSentence(new Error('  '), 'F')).toBe('F');
    });
});

describe('what deleting does, in the reader’s words', () => {
    it('a member: a return is a client, nothing the org granted comes back', () => {
        expect(deleteWords('member')).toStrictEqual([
            'Your name, RSI handle, picture and profile are removed and you leave every roster.',
            'The org keeps its records of what you did.',
            'If you sign in again, you come back as a client with your records. Your rank, unit, positions and clearance do not come back, and your profile and RSI handle start empty.',
        ]);
    });

    it('the wall (nobody loaded): words that hold for anyone, and the ban it does not lift', () => {
        expect(deleteWords('unknown', "Jim's Rescue")).toStrictEqual([
            'Your name, RSI handle, picture and profile are removed.',
            'The org keeps its records of what you did.',
            "This does not lift your ban from Jim's Rescue. The ban stays with your Discord account: if you sign in again you meet the same notice, and an appeal you have used stays used.",
            'If you sign in again, you come back as a client with your records. Nothing the org gave you comes back, and your RSI handle starts empty.',
        ]);
        // The account page (no ban) never reads the ban line.
        expect(deleteWords('member').join(' ')).not.toMatch(/ban/i);
    });

    it('a Client: no rank, no roster, no profile', () => {
        expect(deleteWords('client')).toStrictEqual([
            'Your name, RSI handle and picture are removed.',
            'The org keeps its records of your requests.',
            'If you sign in again, your account comes back with its records. Your RSI handle starts empty.',
        ]);
    });
});

describe('the roles check’s answer and its warning', () => {
    it('the three words land as themselves', () => {
        expect(ROLES_ADMIN_STANDINGS).toStrictEqual(['last', 'not_last', 'unknown']);
        for (const w of ROLES_ADMIN_STANDINGS) expect(rolesAdminStandingOf({ rolesAdmin: w })).toBe(w);
    });

    it.each([
        ['undefined', undefined], ['null', null], ['a bare word', 'not_last'], ['an empty object', {}],
        ['a wrong case', { rolesAdmin: 'NOT_LAST' }], ['a padded word', { rolesAdmin: ' not_last' }], ['a boolean', { rolesAdmin: false }],
        ['a prototype key', { rolesAdmin: 'toString' }], ['an array', ['not_last']], ['an Error', new Error('not_last')],
    ])('%s is unknown, never not_last', (_label, junk) => {
        expect(rolesAdminStandingOf(junk)).toBe('unknown');
    });

    it('last warns that they are the last, and what to do first', () => {
        expect(rolesAdminWarning('last')).toStrictEqual({
            title: 'You’re the last person with the Admin role.',
            detail: 'After you leave, nobody can give anyone that access from inside the app. Give it to someone else first.',
        });
    });

    it('unknown hedges: the check could not tell', () => {
        expect(rolesAdminWarning('unknown')).toStrictEqual({
            title: 'We couldn’t check whether anyone else can manage roles.',
            detail: 'If nobody can after you leave, it cannot be put right from inside the app. Make sure someone else has that access first.',
        });
    });

    it('not_last, or a check never asked, says nothing', () => {
        expect(rolesAdminWarning('not_last')).toBeNull();
        expect(rolesAdminWarning(null)).toBeNull();
    });
});

describe('there is no portal to send anybody to', () => {
    it.each(['https://acme.myrsi.org', 'http://localhost:3000'])('from %s', (at) => {
        const { protocol, host } = new URL(at);
        expect(customerPortalUrl({ protocol, host })).toBeUndefined();
    });
});

describe('the device label', () => {
    it.each([
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0', 'Firefox on Windows'],
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36 Edg/129.0', 'Edge on Windows'],
        ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 'Safari on macOS'],
        ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36', 'Chrome on Android'],
        ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0 Mobile/15E148 Safari/604.1', 'Chrome on iOS'],
        ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36 OPR/114.0', 'Opera on Linux'],
    ])('%s', (ua, label) => {
        expect(deviceLabel(ua)).toBe(label);
    });

    it('unknown halves say nothing rather than guess', () => {
        expect(deviceLabel('')).toBeNull();
        expect(deviceLabel(null)).toBeNull();
        expect(deviceLabel('curl/8.0')).toBeNull();
    });
});

describe('the role pull’s answers', () => {
    it('reads the server’s strings', () => {
        expect(roleSyncOutcome('SYNC_COOLDOWN:12')).toStrictEqual({ kind: 'cooldown', minutes: 12 });
        expect(roleSyncOutcome('SYNC_COOLDOWN:x')).toStrictEqual({ kind: 'cooldown', minutes: 1 });
        expect(roleSyncOutcome('SYNC_CAP_EXCEEDED')).toStrictEqual({ kind: 'cap' });
        expect(roleSyncOutcome('User not in Discord server')).toStrictEqual({ kind: 'not_in_server' });
        expect(roleSyncOutcome({ success: true })).toStrictEqual({ kind: 'synced' });
        expect(roleSyncOutcome(undefined)).toStrictEqual({ kind: 'synced' });
    });

    it('the time left', () => {
        expect(cooldownWords(3600)).toBe('60m 0s');
        expect(cooldownWords(3552)).toBe('59m 12s');
        expect(cooldownWords(40)).toBe('40s');
        expect(cooldownWords(-3)).toBe('0s');
    });
});
