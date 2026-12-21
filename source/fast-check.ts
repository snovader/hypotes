// Property tests with fast-check, as @fast-check/vitest declares them:
// `it.prop([fc.nat()])('should ...', value => { ... })`
import * as fc from 'fast-check';
import { callerSite } from './site.ts';
import {
    createTestAPI,
    parseArguments,
    type Declare,
    type TestAPI,
    type TestOptions
} from './tests.ts';

export { fc };

type Awaitable<T> = PromiseLike<T> | T;

/** A predicate fails its property by throwing, rejecting or returning false. */
type Predicate<Values extends unknown[]> = (
    ...values: Values
) => Awaitable<boolean | void>;

export interface PropAPI {
    /**
     * Declares a test of a property, which checks the predicate against the
     * values of the arbitraries, in a tuple or a record. A promise returned
     * by the predicate is awaited. A failure reports the counterexample,
     * shrunk, with the seed and path that replay it.
     *
     *     it.prop([fc.nat(), fc.string()])('should ...', (count, text) => { ... });
     *     it.prop({ count: fc.nat() })('should ...', ({ count }) => { ... });
     */
    prop<Values extends [unknown, ...unknown[]]>(
        arbitraries: { [K in keyof Values]: fc.Arbitrary<Values[K]> },
        // Infer the values from the arbitraries alone. A plugin that accepts
        // any values, such as fc.timeout(), would infer unknown for them.
        parameters?: NoInfer<fc.Parameters<Values>>
    ): Declare<Predicate<Values>>;
    prop<Values extends Record<string, unknown>>(
        arbitraries: { [K in keyof Values]: fc.Arbitrary<Values[K]> },
        parameters?: NoInfer<fc.Parameters<[Values]>>
    ): Declare<Predicate<[Values]>>;
}

type AnyPredicate = Predicate<unknown[]>;
type ArbitraryTuple = [fc.Arbitrary<unknown>, ...Array<fc.Arbitrary<unknown>>];
type Arbitraries = ArbitraryTuple | Record<string, fc.Arbitrary<unknown>>;

/** `it` and `test`, whose modifiers, such as `skip`, have `prop` too */
export const it: TestAPI<PropAPI> & PropAPI = createTestAPI(define => ({
    prop:
        (arbitraries: Arbitraries, parameters?: fc.Parameters<unknown[]>) =>
        (
            name: string,
            first?: AnyPredicate | TestOptions | number,
            second?: AnyPredicate | TestOptions | number
        ): void => {
            const site = callerSite();
            const { fn: predicate, options } = parseArguments(first, second);
            const test =
                predicate &&
                (() => assertProperty(arbitraries, parameters, predicate));

            define(name, options, test, site);
        }
})) as TestAPI<PropAPI> & PropAPI;
export const test: TestAPI<PropAPI> & PropAPI = it;

/** Runs all the examples and shrinks any failure within the same test. */
function assertProperty(
    arbitraries: Arbitraries,
    parameters: fc.Parameters<unknown[]> | undefined,
    predicate: AnyPredicate
): Promise<void> {
    const values: ArbitraryTuple = Array.isArray(arbitraries)
        ? arbitraries
        : [fc.record(arbitraries)];

    const property = fc.property(...values, (...args) => {
        // fast-check appends its execution context. A predicate with rest
        // parameters should receive only the generated values.
        args.pop();
        const result = predicate(...args);

        // fast-check types async results as Promise. Its typeof check
        // misses callable thenables and tries to read .then on null.
        return result === undefined || typeof result === 'boolean'
            ? result
            : Promise.resolve(result);
    });

    return fc.assert(property, parameters);
}
