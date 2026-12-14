// A test's run, with what Vitest's runner does around a test's function: it
// makes the test the current one, awaits the `.resolves` and `.rejects`
// assertions that the function didn't, checks `expect.assertions()` and
// `expect.hasAssertions()`, fails the test with the errors of its soft
// assertions, passes a test that `fails` if it failed, and runs the
// callbacks of `onTestFinished` and `onTestFailed`.
//
// node:test awaits the test's function, then runs the `afterEach` hooks, and
// then the test's own `after` hooks, so the callbacks run in one of those,
// where Vitest runs them: after the `afterEach` hooks. A test gets that hook
// when a callback or an await check is registered, or a soft assertion fails.
// node:test also runs after hooks appended during native teardown.
//
// Where it differs from Vitest:
//
// - A test fails with one error, which node:test reports, so a test with
//   more than one fails with an AggregateError, whose message has the
//   message of each. A soft assertion's error is a copy of the one that
//   @vitest/expect recorded.
// - node:test has a test's result once its function ends, so `fails` judges
//   the function, its soft assertions, and its counts of assertions. Vitest
//   passes a test that `fails` when an `afterEach` hook or a callback of
//   `onTestFinished` throws too, which fails it here.
// - A `.resolves` or a `.rejects` that wasn't awaited fails the test that
//   started it with its error: in the test's function, when it throws too,
//   in a hook, and in a callback, whose assertions are checked to be awaited
//   too. Vitest waits only for those of a function that returns. It reports
//   what another rejects with as an unhandled error of the run, and passes
//   a test whose callback of `onTestFinished` didn't await one. The wait is
//   the test's. The wait for those of a function, a hook, or a callback
//   ends when that times out, and the timeout of a hook or a callback is
//   for its assertions too. The test's timeout is for its function, and
//   for the wait after it. node:test doesn't time out the `after` hook
//   with it, so each wait in teardown has the timeout again, if the test's
//   options or its suites' have one: `--test-timeout` alone isn't known
//   here, but node:test times out the `after` hook with that.
// - An assertion that has rejected by the time the function returns isn't
//   judged then, as in Vitest, but at the test's end, if nothing has handled
//   it by then, such as a callback. So `fails` doesn't judge it.
// - node:test propagates a failing native subtest to its parent after the
//   parent's after hooks, too late to run onTestFailed for that failure.
// - node:test drops what an `after` hook throws once the test has failed, so
//   an error of a callback isn't reported besides the error of the test's
//   function.
import type { TestContext as NodeTestContext } from 'node:test';
import { inspect } from 'node:util';
import {
    runAs,
    RunningTest,
    type RecordedError,
    type TestCallback,
    type TestContext
} from './current-test.ts';
import { expect } from './expect.ts';
import { isTimeout, Limit } from './limit.ts';
import { hooksOf } from './test-hooks.ts';

type Awaitable<T> = PromiseLike<T> | T;

/** The error that a soft assertion failed with, from its copy */
function restore(recorded: RecordedError): Error {
    const error = new Error(recorded.message);
    error.name = recorded.name ?? error.name;
    error.stack = recorded.stack ?? error.stack;

    return error;
}

/** The name and the message of what was thrown, as a stack starts with them */
function describe(error: unknown): string {
    return error instanceof Error
        ? `${error.name}: ${error.message}`
        : inspect(error);
}

/**
 * What a test fails with, of everything that failed it: the error itself,
 * or one that tells of each in its message, which is all that some of
 * node:test's reporters print
 */
function failureOf(errors: unknown[]): unknown {
    if (errors.length === 1) {
        return errors[0];
    }

    const messages = errors.map(
        (error, index) => `${index + 1}. ${describe(error)}`
    );

    return new AggregateError(
        errors,
        `${errors.length} errors:\n\n${messages.join('\n\n')}`
    );
}

/** How a test runs, as its options and its suites' have it */
export interface RunOptions {
    /** Whether the test passes if it failed, and fails if it didn't */
    fails: boolean;
    /**
     * The test's timeout, which node:test times its function out with. It's
     * for the wait for assertions in teardown too, which node:test doesn't
     * time out with it.
     */
    timeout?: number;
}

/** The error of a wait for assertions in teardown that the timeout ended */
function waitTimeoutError(timeout: number): Error {
    return new Error(
        `test timed out after ${timeout}ms, waiting for an assertion that was not awaited`
    );
}

/**
 * The run of a test, from the first of its hooks, or its function, that
 * node:test runs: the test, as the current one, how its function ended, and
 * the end of the test, once it needs one
 */
class TestRun {
    readonly #context: NodeTestContext;
    readonly #test: RunningTest;

    /** Whether something failed the test, whether or not it `fails` */
    #failed = false;
    /** Whether the test's function threw, so that node:test failed the test */
    #threw = false;
    /** Whether the test has an `after` hook that ends it */
    #ends = false;
    /** The test's timeout, of its options or its suites', if they have one */
    #timeout: number | undefined;

    constructor(context: NodeTestContext) {
        this.#context = context;
        this.#test = new RunningTest(context as TestContext, () => {
            this.#endLater();
        });

        // The context has Vitest's members before anything reads them
        Object.assign(context, { expect, ...hooksOf(this.#test) });
    }

    /** Calls a function of the test, such as a hook, as the current test */
    call<T>(fn: (context: TestContext) => Awaitable<T>): Promise<T> {
        const test = this.#test;

        return runAs(test, () => fn(test.context()));
    }

    /**
     * Runs the test's function as Vitest's runner does. With `fails`, the
     * test passes if it failed, and fails if it didn't, with Vitest's
     * message.
     */
    async run(
        fn: (context: TestContext) => Awaitable<unknown>,
        { fails, timeout }: RunOptions
    ): Promise<void> {
        this.#timeout = timeout;

        const errors = await this.#errorsOf(fn);

        this.#failed = errors.length > 0;
        this.#threw = this.#failed !== fails;
        if (this.#threw) {
            throw fails ? new Error('Expect test to fail') : failureOf(errors);
        }
    }

    /**
     * Reports soft errors first, then what the function threw and any
     * unawaited rejections. As in Vitest, a throw or rejection takes
     * precedence over a wrong assertion count.
     */
    async #errorsOf(
        fn: (context: TestContext) => Awaitable<unknown>
    ): Promise<unknown[]> {
        const test = this.#test;
        const thrown: unknown[] = [];

        try {
            await this.call(fn);
        } catch (error) {
            thrown.push(error);
        }

        // As Vitest, wait for the assertions that are still to settle. One
        // that has rejected is left to the test's end, by when a hook or a
        // callback may have handled it.
        await test.settleAssertions(thrown, { leaveRejected: true });
        if (thrown.length === 0) {
            try {
                test.checkAssertions();
            } catch (error) {
                thrown.push(error);
            }
        }

        return [...test.takeErrors().map(restore), ...thrown];
    }

    /** Ends the test in an `after` hook, unless it does already */
    #endLater(): void {
        if (!this.#ends) {
            this.#ends = true;
            this.#context.after(async () => {
                this.#test.setFinishing(true);
                try {
                    await this.#end();
                } finally {
                    this.#test.setFinishing(false);
                    // A later native after hook can still record a failure.
                    this.#ends = false;
                }
            });
        }
    }

    /**
     * Runs one batch of callbacks and settles assertions from the hooks
     * and callbacks before judging the result.
     */
    async #callAll(
        callbacks: TestCallback[],
        errors: unknown[]
    ): Promise<void> {
        for (const callback of callbacks) {
            try {
                await this.call(callback);
            } catch (error) {
                errors.push(error);
            }
        }

        await this.#test.settleAssertions(errors, {
            limit: this.#teardownLimit()?.within
        });
    }

    /**
     * The test's timeout, from now, for a wait for assertions in teardown:
     * node:test gives the `after` hook that waits `--test-timeout` alone
     */
    #teardownLimit(): Limit | undefined {
        const timeout = this.#timeout;

        return isTimeout(timeout)
            ? new Limit(timeout, () => waitTimeoutError(timeout))
            : undefined;
    }

    /**
     * Runs the callbacks of `onTestFinished`, and those of `onTestFailed` if
     * the test failed: in its function, in a hook, by a soft assertion, or in
     * a callback. It throws what failed the test since its function ended.
     */
    async #end(): Promise<void> {
        const test = this.#test;
        const errors: unknown[] = [];

        // node:test starts teardown while the function or a hook still runs
        // only if it timed that out
        test.abandonRunningParts();

        await this.#callAll(test.takeFinished(), errors);

        // node:test has failed the test by now if a hook threw, or it timed out
        const hookFailed = !test.context().passed && !this.#threw;
        if (
            this.#failed ||
            hookFailed ||
            errors.length > 0 ||
            test.hasErrors()
        ) {
            await this.#callAll(test.takeFailed(), errors);
        }

        const failures = [...test.takeErrors().map(restore), ...errors];
        if (failures.length > 0) {
            throw failureOf(failures);
        }
    }
}

const runs = new WeakMap<NodeTestContext, TestRun>();

/**
 * The run of the test whose context node:test passes its function and its
 * hooks. From its first use, which may be a `beforeEach` hook, the context
 * has Vitest's members.
 */
function runOf(context: NodeTestContext): TestRun {
    let run = runs.get(context);
    if (run == null) {
        run = new TestRun(context);
        runs.set(context, run);
    }

    return run;
}

/**
 * Calls a function of a test, such as a hook, with the test's context, as
 * the current test
 */
export function callInTest<T>(
    context: NodeTestContext,
    fn: (context: TestContext) => Awaitable<T>
): Promise<T> {
    return runOf(context).call(fn);
}

/**
 * Runs a test's function as Vitest's runner does. With `fails`, the test
 * passes if it failed, and fails if it didn't, with Vitest's message.
 */
export function runTest(
    context: NodeTestContext,
    fn: (context: TestContext) => Awaitable<unknown>,
    options: RunOptions
): Promise<void> {
    return runOf(context).run(fn, options);
}
