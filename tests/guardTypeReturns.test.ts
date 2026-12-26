// A guard refuses an id of the wrong TYPE; it never returns without checking it. PostgREST casts a numeric string to the row it
// names, so an id the guard skipped ("42" where a number was expected) is still written, unchecked. The behaviour is tested where
// each guard is (tests/crossOrgOpFkValidation.test.ts drives the one this found). This is the tripwire for the next: every
// function that says it guards (assert, require, check, verify, ensure, guard, refuse, authorize) in api/ and lib/db, and an
// early return with no value that rests on a type test, its own or that of a const it narrowed. Each one below was read: what it
// leaves unchecked is never an id that is then written.
//
// Mutation-proved: assertUserAllowedInOperation's old narrowing and return put back; a `typeof id !== 'number'` return in
// assertOpHostRefInOrg.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

const JUDGED: Record<string, string> = {
    'lib/db/comms.ts guardBinding': 'no channel named is the patch that does not touch the binding; the fields are already parsed',
    'lib/db/fleetBookings.ts assertMovedHullsFree': 'the hulls are bookings the operation holds, read back',
    'lib/db/government/internal.ts assertMaySeatWithGrants': 'the permission names are a row of the office',
    'lib/db/hrInterviews.ts assertPanelWithinBound': 'a panel that is not a list is refused by assertIdsInOrg, next',
    'lib/db/opSeats.ts assertClaimable': 'a seat id that is none is refused by the claim, through the same slotIdOf',
    'lib/db/requests.ts assertNoClientInElement': 'the members are rows of the element',
    'lib/db/system.ts assertLiveKitProjectFree': 'a key that is not text is refused above; an absent or empty key or URL names no project, and no id is written',
    'lib/db/users.ts assertBulkSize': 'every caller answers "nothing to do" for what is not a list, next',
    'lib/db/users.ts assertRankEditMovesNoRole': 'the sets are role ids read from the org\'s mapping rows (a null is a rank-only mapping), none means the rank hands out no set; the rank id is asserted in the org by its writer, and nothing is written here',
    'lib/db/users.ts assertSetGrantsHeld': 'the returns pass the system Admin role and the Client floor; an actor role that is not a number is read from the database instead, and nothing is written',
};

const GUARD = /^(assert|require|check|verify|ensure|guard|refuse|authorize)[A-Z]/;
const TYPE_TEST = /\btypeof\b|\bNumber\.is[A-Z]|\bArray\.isArray\b|\bis(Person|Member|Positive|User|Safe)?(Id|Int)\(/;
const NARROWS = /\btypeof\b|\bNumber\.is[A-Z]|\b[a-z]\w*Id(Of|OrNull)\(/;

describe('a guard never passes an id for being the wrong type', () => {
    it('every early return that rests on a type test is judged', { timeout: timeBudget(60_000) }, () => {
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const f of readdirSync(dir)) {
                const at = `${dir}/${f}`;
                if (statSync(at).isDirectory()) walk(at); else if (f.endsWith('.ts')) files.push(at);
            }
        };
        walk('api');
        walk('lib/db');
        const found = new Set<string>();
        for (const file of files) {
            const src = readFileSync(file, 'utf8');
            const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
            const nameOf = (n: ts.Node): string | null => {
                if (ts.isFunctionDeclaration(n)) return n.name?.text ?? null;
                if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)) return n.parent.name.text;
                return null;
            };
            const visit = (n: ts.Node): void => {
                const name = nameOf(n);
                const body = (n as Partial<ts.FunctionDeclaration>).body;
                if (name && GUARD.test(name) && body && ts.isBlock(body)) {
                    const narrowed = new Set<string>();
                    for (const st of body.statements) {
                        if (ts.isVariableStatement(st)) {
                            for (const d of st.declarationList.declarations) {
                                if (ts.isIdentifier(d.name) && d.initializer && NARROWS.test(d.initializer.getText(sf))) narrowed.add(d.name.text);
                            }
                        }
                        if (!ts.isIfStatement(st)) continue;
                        const first = ts.isBlock(st.thenStatement) ? st.thenStatement.statements[0] : st.thenStatement;
                        if (!first || !ts.isReturnStatement(first) || first.expression) continue;
                        const test = st.expression.getText(sf);
                        if (TYPE_TEST.test(test) || [...narrowed].some((v) => new RegExp(`\\b${v}\\b`).test(test))) found.add(`${file} ${name}`);
                    }
                }
                ts.forEachChild(n, visit);
            };
            visit(sf);
        }
        expect([...found].sort()).toEqual(Object.keys(JUDGED).sort());
    });
});
