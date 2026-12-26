
import { describe, it, expect } from 'vitest';
import { reputationBand, bandTone, bandLabel, clampRating, BAND_FLOORS } from '../lib/reputation';

describe('reputationBand', () => {
    it('is NEW until there is history with this org, whatever the score', () => {
        expect(reputationBand(50, false)).toBe('NEW');
        expect(reputationBand(100, false)).toBe('NEW');
        expect(reputationBand(0, false)).toBe('NEW');
    });
    it('bands the score at the floors', () => {
        expect(reputationBand(0, true)).toBe('POOR');
        expect(reputationBand(BAND_FLOORS.NEUTRAL - 1, true)).toBe('POOR');
        expect(reputationBand(BAND_FLOORS.NEUTRAL, true)).toBe('NEUTRAL');
        expect(reputationBand(BAND_FLOORS.GOOD - 1, true)).toBe('NEUTRAL');
        expect(reputationBand(BAND_FLOORS.GOOD, true)).toBe('GOOD');
        expect(reputationBand(BAND_FLOORS.TRUSTED - 1, true)).toBe('GOOD');
        expect(reputationBand(BAND_FLOORS.TRUSTED, true)).toBe('TRUSTED');
        expect(reputationBand(100, true)).toBe('TRUSTED');
    });
    it('treats an unreadable score as the floor, never as trusted', () => {
        expect(reputationBand(null, true)).toBe('POOR');
        expect(reputationBand(undefined, true)).toBe('POOR');
        expect(reputationBand(Number.NaN, true)).toBe('POOR');
    });
});

describe('bandTone + bandLabel — a mono label, never a status word', () => {
    // Canvas 3a: "NEUTRAL · 58" in the info blue, "NEW · —" dim and border-only (no reading yet
    // carries no hue). The two used to wear each other's tone.
    it('tones the four bands and NEW as the canvas draws them', () => {
        expect(bandTone('POOR')).toBe('risk');
        expect(bandTone('NEUTRAL')).toBe('info');
        expect(bandTone('GOOD')).toBe('ok');
        expect(bandTone('TRUSTED')).toBe('ok');
        expect(bandTone('NEW')).toBe('neutral');
    });
    it('reads "NEUTRAL · 58" with history and "NEW · —" without (the canvas dash)', () => {
        expect(bandLabel(58, true)).toBe('NEUTRAL · 58');
        expect(bandLabel(92, true)).toBe('TRUSTED · 92');
        expect(bandLabel(58.4, true)).toBe('NEUTRAL · 58');
        expect(bandLabel(58, false)).toBe('NEW');
    });
});

describe('clampRating — a whole star, one to five, or nothing', () => {
    it('accepts 1..5 as numbers or digit strings and refuses everything else', () => {
        expect(clampRating(1)).toBe(1);
        expect(clampRating(5)).toBe(5);
        expect(clampRating('4')).toBe(4);
        expect(clampRating(0)).toBeNull();
        expect(clampRating(6)).toBeNull();
        expect(clampRating(4.7)).toBeNull();
        expect(clampRating(-3)).toBeNull();
        expect(clampRating('x')).toBeNull();
        expect(clampRating('4.5')).toBeNull();
        expect(clampRating(null)).toBeNull();
        expect(clampRating(undefined)).toBeNull();
        expect(clampRating(true)).toBeNull();
    });
});
