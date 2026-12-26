// A malformed request: a handler's input that could never name anything (a string where an id goes,
// an id of 0). The dispatcher (api/services.ts) answers it 400 with this message and writes NO
// security-audit record — it is not an authorization event, and an audit line for every bad payload
// would bury the ones that matter. A well-formed id that the org does not hold is still the
// handler's SecurityDenial.
export class BadRequest extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'BadRequest';
        Object.setPrototypeOf(this, BadRequest.prototype);
    }
}
