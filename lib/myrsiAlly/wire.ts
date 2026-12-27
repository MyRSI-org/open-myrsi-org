// The two calls to myrsi.org that are about alliances: the exchange, and a question. The way out, the key and the address are the link's own.
import { ALLY_CODES, ALLY_LIMITS, ALLY_PATHS, allySignedText, readAllyAnswer, type AllyAct, type AllyAnswer, type LookQuestion } from '../allyLink.js';
import { signedPost, type Pair } from '../myrsiLink/wire.js';

const post = (act: AllyAct, pair: Pair, time: number, body: string, maxBytes: number) =>
    signedPost({ path: ALLY_PATHS[act], pair, time, body, maxBytes, signed: (baseDomain, bodySha256) => allySignedText({ act, baseDomain, id: pair.id, time, bodySha256 }) });

/** Their answer, or null for everything that is not one. */
export async function exchange(pair: Pair, time: number, body: string): Promise<AllyAnswer | null> {
    const got = await post('ally', pair, time, body, ALLY_LIMITS.answerBytes);
    if (!got) return null;
    const answer = readAllyAnswer(got.json);
    return answer !== null && got.status === (answer.ok ? 200 : ALLY_CODES[answer.code]) ? answer : null;
}

/** What came back to a question, as parsed JSON with its status, or null when nothing did. */
export const look = (pair: Pair, time: number, question: LookQuestion): Promise<{ status: number; json: unknown } | null> => post('look', pair, time, JSON.stringify(question), ALLY_LIMITS.answerBytes);
