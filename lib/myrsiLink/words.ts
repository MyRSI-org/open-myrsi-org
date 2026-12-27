// What myrsi.org said, in plain words, for the card in the Admin console and for a connect that was refused. Imports a type only.
import type { LinkCode, LinkRefusedFor } from '../selfHostLink.js';

/** What came of the last message: an answer of theirs, no answer of theirs at all, or something here that could not be read. */
export type Said = 'ok' | LinkCode | 'unreachable' | 'unread';

/** What happened, and what somebody can do about it. Whether it is tried again is the card's to say: that depends on what it was. */
export const SAID_WORDS: Readonly<Record<Said, string>> = Object.freeze({
    ok: 'myrsi.org took the last message.',
    unknown: 'myrsi.org does not know this server any more.',
    clock: "myrsi.org did not take the message because of its time. Check this server's clock: it may be five minutes off at most.",
    slow_down: 'myrsi.org asked this server to wait a little. The rest goes out within a few minutes.',
    closed: 'myrsi.org is not taking messages from servers at the moment.',
    update: 'myrsi.org no longer takes messages from this version of MyRSI. Update this server.',
    shape: 'myrsi.org could not read the message. Update this server, and report it if that does not help.',
    too_large: 'The message was too large for myrsi.org. Update this server, and report it if that does not help.',
    try_again: 'myrsi.org could not take the message just now.',
    code: 'This code does not work. It may be older than 30 minutes, used already, or replaced by a newer one. Generate a new one on your myrsi.org account.',
    address: 'myrsi.org does not take the address in APP_URL.',
    not_reached: 'myrsi.org could not reach this server at the address in APP_URL. Check that it opens from outside your network, then press Connect again.',
    other_server: 'Something else answered at the address in APP_URL. Check the address, and that no sign-in page in front of this server answers first.',
    full: 'That myrsi.org account has as many servers as it can have. Remove one there first.',
    busy: 'myrsi.org is connecting another server. Wait a minute, then press Connect again with the same code.',
    unreachable: 'myrsi.org could not be reached.',
    unread: 'What belongs in the message could not be read here, so nothing was sent.',
});

/** The same for a connect, which nobody tries again but the person at the card. */
export const CONNECT_WORDS: Readonly<Record<LinkCode, string>> = Object.freeze({
    ...SAID_WORDS,
    unknown: SAID_WORDS.shape,
    slow_down: 'myrsi.org is busy, or has had too many tries from here. Wait a minute, then press Connect again with the same code.',
    closed: 'myrsi.org is not taking servers at the moment. Try again later with a new code.',
    try_again: 'myrsi.org could not connect this server just now. Wait a minute, then press Connect again with the same code.',
});

export const REFUSED_WORDS: Readonly<Record<LinkRefusedFor, string>> = Object.freeze({
    name: 'the name', text: 'the text', link: 'a link', picture: 'the picture',
});
