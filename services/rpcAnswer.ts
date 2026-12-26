/**
 * What an act answered. The dispatcher sends `{ success: true, data }` (api/services.ts) and apiService.rpc hands back that whole
 * body; the handler's own answer is its `data`. Anything else (no body, not an object) answers undefined, never the body itself.
 * Imports nothing, so any screen may read an answer through it without pulling in another module's client.
 */
export const answerDataOf = (answer: unknown): unknown =>
    (typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? (answer as { data?: unknown }).data : undefined);
