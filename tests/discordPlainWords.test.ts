// @vitest-environment node
import { describe, it, expect } from 'vitest';

// A member's words posted to Discord (the comms log mirror, the emergency card, the bot's replies) never render a typed `<@id>`,
// `<@&id>` or `<#id>` as a pill naming a member, a role or a channel; the `<` is escaped, so Discord shows the text.

const { plainForDiscord } = await import('../lib/commsBot/words');

describe('plainForDiscord', () => {
    it('escapes the opening bracket of a member, role or channel mention, so none renders as a pill', () => {
        const out = plainForDiscord('Rally at <#700000000000000001> with <@&800000000000000002> and <@900000000000000003>');
        expect(out).toBe('Rally at \\<#700000000000000001\\> with \\<@&800000000000000002\\> and \\<@900000000000000003\\>');
        expect(out).not.toMatch(/(^|[^\\])<[@#]/);
    });

    it('still escapes markdown as before', () => {
        expect(plainForDiscord('**bold** _x_ `c` > q')).toBe('\\*\\*bold\\*\\* \\_x\\_ \\`c\\` \\> q');
    });
});
