/** The org's initials for its brand tile: the first letter of its first two words, or the first two of a single word. */
export function orgInitials(name: string): string {
    const words = name.normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');
    if (words.length === 0) return '?';
    const first = Array.from(words[0]);
    const letters = words.length > 1 ? [first[0], Array.from(words[1])[0]] : first.slice(0, 2);
    return letters.join('').toLocaleUpperCase('en-GB');
}
