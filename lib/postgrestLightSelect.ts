/**
 * A lighter row type for `.select('<columns>')` on the UNTYPED Supabase client (no Database generic).
 *
 * postgrest-js parses every select string character by character, even when the client has no schema,
 * only to produce `{ column: any }` rows (embeds as arrays of the same). That parse is most of the build's
 * type-check heap. This declares a first `select` overload on both builders that, for an untyped client
 * and the subset of PostgREST syntax this codebase uses (columns, `alias:column`, json paths `a->b` / `a->>b`,
 * embeds `[alias:]table[!hint][!inner](...)`, every name `[A-Za-z0-9_]+`), produces the SAME row type with a
 * splitter that works a whole token at a time. Every other string (casts `::`, spreads `...`, `*`, aggregates `()`
 * and `count`, `!left`, quoted identifiers, any name with another character, anything malformed) and any typed
 * client fall through to postgrest-js's own GetResult, so they type exactly as before (a malformed string still
 * gets postgrest-js's ParserError). One known difference: a result key repeated with different types (see the test).
 *
 * The two `select` signatures below are copied from @supabase/postgrest-js 2.120.0 (unchanged since 2.117.2). On an upgrade the version
 * tripwire in tests/postgrestLightSelect.test.ts fails. Keep this file `.ts`: as a `.d.ts`, skipLibCheck would hide a mismatch.
 */
import type { UnstableGetResult, PostgrestFilterBuilder } from '@supabase/postgrest-js';

type LsIsAny<T> = 0 extends 1 & T ? true : false;
/** postgrest-js's whitespace (no `\r`: it does not skip one). */
type LsWs = ' ' | '\n' | '\t';
type LsTrimL<S extends string> = S extends `${LsWs}${infer R}` ? LsTrimL<R> : S;
type LsTrimR<S extends string> = S extends `${infer R} ` ? LsTrimR<R> : S extends `${infer R}\n` ? LsTrimR<R> : S extends `${infer R}\t` ? LsTrimR<R> : S;
type LsTrim<S extends string> = LsTrimR<LsTrimL<S>>;
/** Syntax this splitter does not model: hand those strings to postgrest-js. */
type LsExotic<Q extends string> = Q extends `${string}${LsNever}${string}` | `${string}::${string}` | `${string}...${string}` | `${string}()${string}` | `${string}->>${string}->${string}` ? true : false;
/** Characters that never appear in the syntax modelled here (one check per string). */
type LsNever = '*' | '"' | ';' | '\'' | '`' | '=' | '[' | ']' | '{' | '}' | '/' | '\\' | '+' | '&' | '|' | '?' | '<' | '#' | '%' | '^' | '~' | '@' | '$';
/** A union-typed argument: postgrest-js does not split it either, so it keeps postgrest-js's answer. */
type LsIsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;
type LsBad = { k: '__ls_malformed__'; v: true };
/** postgrest-js's identifier letters, `[A-Za-z0-9_]`. */
type LsLower = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'j' | 'k' | 'l' | 'm' | 'n' | 'o' | 'p' | 'q' | 'r' | 's' | 't' | 'u' | 'v' | 'w' | 'x' | 'y' | 'z';
type LsLetter = LsLower | Uppercase<LsLower> | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '_';
type LsLetters<K extends string> = K extends `${infer C}${infer R}` ? C extends LsLetter ? LsLetters<R> : false : true;
/**
 * Every name (alias, column, json-path segment, table, hint) must be one or more identifier letters, as postgrest-js
 * reads one; anything else (`-`, `>`, `\r`, a non-ASCII letter, an empty name) marks the string malformed and hands it
 * to postgrest-js, which reports it.
 */
type LsName<K extends string> = string extends K ? false : K extends '' ? false : LsLetters<K>;
type LsKey<K extends string, V> = LsName<K> extends true ? { k: K; v: V } : LsBad;

/** postgrest-js types a `->` json path as Json and a final `->>` as text. */
type LsJson = string | number | boolean | null | { [key: string]: LsJson | undefined } | LsJson[];
/** A column `name`, `name->a->b` or `name->a->>b` (no whitespace inside): its { k: key, v: type }, else false. `count` is postgrest-js's. */
type LsColumn<C extends string> =
  C extends `${infer Base}->${infer Path}` ? Base extends 'count' ? false : LsName<Base> extends true ? LsPath<Path> : false
  : C extends 'count' ? false : LsName<C> extends true ? { k: C; v: any } : false;
/** A json path after its first `->`: each segment a name; keyed by the last segment. */
type LsPath<P extends string> =
  P extends `>${infer Last}` ? LsName<Last> extends true ? { k: Last; v: string } : false
  : P extends `${infer Seg}->${infer Rest}` ? LsName<Seg> extends true ? LsPath<Rest> : false
  : LsName<P> extends true ? { k: P; v: LsJson } : false;
/** A scalar item `[alias:]column`: keyed by its alias, else the column's key. */
type LsScalar<I extends string> =
  I extends `${infer Alias}:${infer Rest}`
    ? LsColumn<LsTrimL<Rest>> extends { k: string; v: infer V } ? LsKey<LsTrimR<Alias>, V> : LsBad
    : LsColumn<I> extends { k: infer K; v: infer V } ? { k: K; v: V } : LsBad;
/**
 * An embed head `[alias:]table[!hint][!inner]` (no whitespace inside table, hint or `!inner`): its result key, else false.
 * A `count` table, `!left`, and a hint starting `inner` or `left` (postgrest-js reads those as join words) go to postgrest-js.
 */
type LsHead<H extends string> =
  H extends `${infer Alias}:${infer T}` ? LsTable<LsTrimL<T>> extends true ? LsName<LsTrimR<Alias>> extends true ? LsTrimR<Alias> : false : false
  : LsTable<H> extends true ? H extends `${infer T}!${string}` ? T : H : false;
type LsTable<T extends string> =
  T extends `${infer Table}!${infer Rest}`
    ? LsTableName<Table> extends true ? Rest extends 'inner' ? true : Rest extends `${infer Hint}!inner` ? LsHint<Hint> : LsHint<Rest> : false
    : LsTableName<T>;
type LsTableName<T extends string> = T extends 'count' ? false : LsName<T>;
type LsHint<H extends string> = H extends `inner${string}` | `left${string}` ? false : LsName<H>;
/** An embed: keyed by its head, its body's rows as an array. */
type LsEmbed<H extends string, Body extends string> = LsFields<Body, never> extends infer E
  ? LsBad extends E ? LsBad
    : LsHead<H> extends infer K extends string ? { k: K; v: LsRowOf<E>[] } : LsBad
  : never;

type LsFields<S extends string, Acc> =
  S extends `${infer Head},${infer Rest}`
    ? Head extends `${infer Name}(${infer Open}`
      ? LsGroup<`${Open},${Rest}`, LsTrim<Name>, '', [], Acc>
      : LsTrim<Rest> extends '' ? Acc | LsBad : LsFields<Rest, Acc | LsScalar<LsTrim<Head>>>
    : S extends `${infer Name}(${infer Open}`
      ? LsGroup<Open, LsTrim<Name>, '', [], Acc>
      : Acc | LsScalar<LsTrim<S>>;
/** Consume an embed's parenthesised body (nesting tracked in D), then carry on after it. */
type LsGroup<S extends string, Name extends string, Inner extends string, D extends unknown[], Acc> =
  S extends `${infer A})${infer B}`
    ? A extends `${infer X}(${infer Y}`
      ? LsGroup<`${Y})${B}`, Name, `${Inner}${X}(`, [...D, 0], Acc>
      : D extends [unknown, ...infer DD]
        ? LsGroup<B, Name, `${Inner}${A})`, DD, Acc>
        : LsAfter<LsTrimL<B>, Acc | LsEmbed<Name, `${Inner}${A}`>>
    : Acc | LsBad;
type LsAfter<B extends string, Acc> = B extends `,${infer R}` ? LsTrim<R> extends '' ? Acc | LsBad : LsFields<R, Acc> : B extends '' ? Acc : Acc | LsBad;
/**
 * Each item is a { k: key, v: type } pair, never a [key, type] tuple: reading a tuple's element resolves its whole Array
 * surface (about 45 members), once per column of every select string.
 */
type LsPair = { k: string; v: unknown };
/**
 * Only pairs make columns: anything else is dropped, so the row loses that key (reading it is TS2339) rather than gaining
 * an index signature (read through `E & LsPair`, a tuple's `k` was `string`). `& {}` (as postgrest-js's Prettify does) so
 * editors and errors print the row's columns, not this alias.
 */
type LsRowOf<E> = { [P in Extract<E, LsPair> as P['k']]: P['v'] } & {};
/** The row the light path builds from its items (exported for tests/postgrestLightPairs.test.ts). */
export type LightRowOf<E> = LsRowOf<E>;
/** Per member of Query: the light row, or postgrest-js's own result when the string is exotic or malformed. */
type LsUntyped<Row extends Record<string, unknown>, RelationName, Relationships, Query extends string> =
  true extends LsIsUnion<Query> ? UnstableGetResult<any, Row, RelationName, Relationships, Query, any>
  : {} extends Record<Query, 1> ? UnstableGetResult<any, Row, RelationName, Relationships, Query, any> // `string` or a template type: not a literal
  : Query extends string
    ? LsExotic<Query> extends true ? UnstableGetResult<any, Row, RelationName, Relationships, Query, any>
      : LsFields<Query, never> extends infer E
        ? LsBad extends E ? UnstableGetResult<any, Row, RelationName, Relationships, Query, any>
          : RelationName extends string ? LsRowOf<E> : any
        : never
    : never;

/** The row the light path gives an untyped client for `Query` (exported for tests/postgrestLightSelect.test.ts). */
export type LightSelectRow<Query extends string> = LsUntyped<Record<string, unknown>, 't', unknown, Query>;

declare module '@supabase/postgrest-js' {
  interface PostgrestQueryBuilder<ClientOptions, Schema, Relation$1, RelationName, Relationships> {
    select<Query extends string = '*', ResultOne = LsIsAny<Schema> extends true ? LsUntyped<Relation$1['Row'], RelationName, Relationships, Query> : UnstableGetResult<Schema, Relation$1['Row'], RelationName, Relationships, Query, ClientOptions>>(columns?: LsIsAny<Schema> extends true ? Query : never, options?: {
      head?: boolean;
      count?: 'exact' | 'planned' | 'estimated' | (string & {});
    }): PostgrestFilterBuilder<ClientOptions, Schema, Relation$1['Row'], ResultOne[], RelationName, Relationships, 'GET'>;
  }
  interface PostgrestTransformBuilder<ClientOptions, Schema, Row, Result$1, RelationName, Relationships, Method, ThrowOnError> {
    select<Query extends string = '*', NewResultOne = LsIsAny<Schema> extends true ? LsUntyped<Row, RelationName, Relationships, Query> : UnstableGetResult<Schema, Row, RelationName, Relationships, Query, ClientOptions>>(columns?: LsIsAny<Schema> extends true ? Query : never): PostgrestFilterBuilder<ClientOptions, Schema, Row, Method extends 'RPC' ? Result$1 extends unknown[] ? NewResultOne[] : NewResultOne : NewResultOne[], RelationName, Relationships, Method, ThrowOnError>;
  }
}
