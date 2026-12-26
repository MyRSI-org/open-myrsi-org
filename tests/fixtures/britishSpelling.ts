// The UI's house spelling is British. The American spellings this catches, each a whole word: never part of a
// hyphenated or underscored token, so a class name (`items-center`) or a column (`organization_id`) is not prose.
// "Judgment" is the house spelling (a court's judgment), so "judgement" is caught too.

const AMERICAN = [
    // -ize / -ization (organize, authorized, prioritizing, organization); `size`, `prize`, `seize` and kin are not -ize verbs.
    '[a-z]+(?:iz(?:e|es|ed|ing|er|ers)|izations?)',
    'colors?', 'favor(?:s|ed|ite|ites|able)?', 'honor(?:s|ed|able)?', 'behavior(?:s|al)?', 'center(?:s|ed)?',
    'defense', 'offense', 'judgements?', 'canceled', 'canceling', 'labeled', 'labeling', 'traveled', 'traveling',
    'modeled', 'modeling', 'fulfill(?:s|ment)?', 'enroll(?:s|ment)?', 'catalogs?', 'analyz(?:e|es|ed|ing)', 'gray',
];
const NOT_IZE = new Set(['size', 'sizes', 'sized', 'sizing', 'resize', 'resized', 'resizes', 'resizing', 'prize', 'prizes', 'seize', 'seized', 'seizes', 'capsize', 'downsize']);
const WORD = new RegExp(`(?<![-\\w])(?:${AMERICAN.join('|')})(?![-\\w])`, 'gi');

/** Every American spelling in `text`, lower-cased. */
export function americanSpellings(text: string): string[] {
    return [...text.matchAll(WORD)].map((m) => m[0].toLowerCase()).filter((w) => !NOT_IZE.has(w));
}
