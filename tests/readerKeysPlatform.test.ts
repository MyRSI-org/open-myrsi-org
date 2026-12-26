// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { commandKeyWords, deleteKeyWords, moveKeysWords, readerOnMac } from '../lib/readerKeys';

// A hint names the keys the reader actually has. The platform comes from navigator.userAgentData.platform, else
// navigator.platform, else the user agent; a Mac (or an iPad) reads the Mac glyphs, every other platform the Ctrl / Alt words.

describe('readerOnMac', () => {
    it('reads userAgentData first, then platform, then the user agent', () => {
        expect(readerOnMac({ userAgentData: { platform: 'macOS' }, platform: 'Win32' })).toBe(true);
        expect(readerOnMac({ userAgentData: { platform: 'Windows' }, platform: 'MacIntel' })).toBe(false);
        expect(readerOnMac({ platform: 'MacIntel' })).toBe(true);
        expect(readerOnMac({ platform: 'iPad' })).toBe(true);
        expect(readerOnMac({ platform: 'Win32' })).toBe(false);
        expect(readerOnMac({ platform: 'Linux x86_64' })).toBe(false);
        expect(readerOnMac({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)' })).toBe(true);
        expect(readerOnMac({ platform: '', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).toBe(false);
        expect(readerOnMac(undefined)).toBe(false);
    });
});

describe('the words a hint draws', () => {
    it('a Command chord: the Mac glyph on a Mac, Ctrl+ elsewhere', () => {
        expect(commandKeyWords('K', true)).toBe('⌘K');
        expect(commandKeyWords('K', false)).toBe('Ctrl+K');
        expect(commandKeyWords('Enter', true)).toBe('⌘↵');
        expect(commandKeyWords('Enter', false)).toBe('Ctrl+Enter');
    });

    it('the delete and the move keys', () => {
        expect(deleteKeyWords(true)).toBe('⌫');
        expect(deleteKeyWords(false)).toBe('Del');
        expect(moveKeysWords(true)).toBe('⌥↑ and ⌥↓');
        expect(moveKeysWords(false)).toBe('Alt+↑ and Alt+↓');
    });
});
