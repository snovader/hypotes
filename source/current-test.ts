// The test that is running, which the members of Vitest's API that its
// runner drives ask for: `expect.soft`, `expect.poll`, `expect.assertions`,
// `expect.hasAssertions`, `onTestFinished`, and `onTestFailed`.
//
// A test is the current one in the code that its function, its hooks, and
// its callbacks run, and in what they start, through an AsyncLocalStorage:
// so tests that run at once each have their own. Vitest keeps the test that
// started last, for which its global `expect` counts the assertions of every
// test that runs at once, and its `expect.soft` throws after an `await` in
// them.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TestContext as NodeTestContext } from 'node:test';
import type { Expect } from './expect.ts';

type Awaitable<T> = PromiseLike<T> | T;

/** What runs once a test ends, with its context */
export type TestCallback = (context: TestContext) => Awaitable<unknown>;

/**
 * What a test's function and its hooks take: node:test's context, with the
 * members of Vitest's that don't take the place of one of node:test's. Its
 * `signal` is node:test's, which aborts as Vitest's does, and its `skip` is
 * node:test's too, which marks the test as skipped, but returns, where
 * Vitest's throws to end the test.
 */
export interface TestContext extends NodeTestContext {
    /** `expect`, as the package exports it: it knows the test that runs */
    expect: Expect;
    /** `onTestFinished`, for this test */
    onTestFinished: (callback: TestCallback, timeout?: number) => void;
    /** `onTestFailed`, for this test */
    onTestFailed: (callback: TestCallback, timeout?: number) => void;
}

/**
 * An error as @vitest/expect records it: a copy, of the fields that it could
 * serialize
 */
export interface RecordedError {
    message: string;
    name?: string;
    stack?: string;
}

interface ExpectResult {
    state: string;
    errors?: RecordedError[];
}

interface AsyncAssertion {
    check: () => void;
    /** Its place among the test's assertions, in the order that they started */
    order: number;
    promise: Promise<unknown>;
}

/** Vitest's await check throws only if the caller didn't handle the promise. */
function unawaited(check: () => void): boolean {
    try {
        check();
        return false;
    } catch {
        return true;
    }
}

/**
 * A test as @vitest/expect's assertions take it, with the fields of Vitest's
 * that they read and write: a soft assertion records its error in `result`,
 * a `.resolves` or a `.rejects` its promise in `promises`, and each its check
 * that it was awaited in `onFinished`.
 */
export class ExpectTask {
    readonly type = 'test';
    readonly name: string;
    /** The names of its suites and its own, joined by ' > ' */
    readonly fullTestName: string;
    readonly promises: Array<Promise<unknown>> = [];

    // @vitest/expect pushes a promise immediately before its await check,
    // then removes it on settlement, even if nobody awaited it. Take the
    // pair together and observe the promise before control returns to the
    // caller. A poll registers just the check and stays lazy.
    readonly onFinished = {
        push: (check: () => void): void => {
            const promise = this.promises.pop();
            if (promise != null) {
                // Settlement will collect the error even if it rejects now.
                void promise.catch(() => {});
                this.#assertions ??= [];
                this.#assertions.push({
                    check,
                    order: this.#started++,
                    promise
                });
            }
            this.#onCheck(check);
        }
    };

    readonly #onPending: () => void;
    readonly #onCheck: (check: () => void) => void;
    #assertions: AsyncAssertion[] | undefined;
    /** How many assertions with a promise the test has started */
    #started = 0;
    #result: ExpectResult | undefined;

    constructor(
        context: TestContext,
        onPending: () => void,
        onCheck: (check: () => void) => void
    ) {
        this.name = context.name;
        this.fullTestName = context.fullName;
        this.#onPending = onPending;
        this.#onCheck = onCheck;
    }

    // @vitest/expect writes these fields directly, including from native
    // t.after hooks that run after the test function has returned.
    get result(): ExpectResult | undefined {
        return this.#result;
    }

    set result(result) {
        this.#result = result;
        if (result != null) {
            this.#onPending();
        }
    }

    /**
     * What abandons the assertions that start from now on: a callback's
     * deadline must also end the wait for its assertions. It tells them by
     * their order, not by their place in the list, which settling takes
     * while it waits.
     */
    assertionsFromNow(): () => void {
        const first = this.#started;

        return () => {
            this.#assertions = this.#assertions?.filter(
                assertion => assertion.order < first
            );
        };
    }

    /** Collects rejections the caller didn't already handle. */
    async settleAssertions(errors: unknown[]): Promise<void> {
        // Take each batch before awaiting it. A matcher may start another
        // assertion, or node:test may start teardown if the body times out.
        while (this.#assertions != null) {
            const assertions = this.#assertions;
            this.#assertions = undefined;

            for (const { check, promise } of assertions) {
                try {
                    await promise;
                } catch (error) {
                    if (unawaited(check)) {
                        errors.push(error);
                    }
                }
            }
        }
    }
}

/** A test that node:test runs, and what its function has asked of its end */
export class RunningTest {
    readonly #context: TestContext;
    readonly #task: ExpectTask;
    /** Schedules the test's remaining teardown work */
    readonly #onPending: () => void;

    #checks: Array<() => void> | undefined;
    #finished: TestCallback[] | undefined;
    #failed: TestCallback[] | undefined;
    #assertionCalls = 0;
    #expectedAssertions: number | undefined;
    /** The error of `expect.hasAssertions()`, once it's called */
    #withoutAssertions: Error | undefined;
    /** Whether the callbacks of the test's end are running */
    #finishing = false;

    /**
     * The test of node:test's context, which schedules teardown when a
     * callback is registered or a soft assertion records an error
     */
    constructor(context: TestContext, onPending: () => void) {
        this.#context = context;
        this.#onPending = onPending;
        this.#task = new ExpectTask(context, onPending, check => {
            if (this.#finishing) {
                this.#checks ??= [];
                this.#checks.push(check);
            } else {
                this.onFinished(check);
            }
        });
    }

    /** node:test's context of the test */
    context(): TestContext {
        return this.#context;
    }

    name(): string {
        return this.#context.name;
    }

    /** The names of the test's suites and its own, joined by ' > ' */
    fullName(): string {
        return this.#context.fullName;
    }

    /** The path of the file that node:test runs the test from */
    filePath(): string | undefined {
        return this.#context.filePath;
    }

    /** The test as @vitest/expect's assertions take it */
    task(): ExpectTask {
        return this.#task;
    }

    /** Counts a call of `expect()` */
    countAssertion(): void {
        this.#assertionCalls++;
    }

    /** Expects `count` calls of `expect()` by the end of the test's function */
    expectAssertions(count: number): void {
        this.#expectedAssertions = count;
    }

    /** Expects a call of `expect()`, with the error to throw without one */
    expectAnyAssertion(error: Error): void {
        this.#withoutAssertions = error;
    }

    /**
     * Throws unless `expect()` was called as many times as the test's
     * function expected, with Vitest's messages
     */
    checkAssertions(): void {
        const calls = this.#assertionCalls;
        const expected = this.#expectedAssertions;

        if (expected != null && calls !== expected) {
            throw new Error(
                `expected number of assertions to be ${expected}, but got ${calls}`
            );
        }
        if (this.#withoutAssertions != null && calls === 0) {
            throw this.#withoutAssertions;
        }
    }

    /** Marks when the callbacks of the test are running */
    setFinishing(finishing: boolean): void {
        this.#finishing = finishing;
    }

    /** Whether the callbacks of the test are running */
    isFinishing(): boolean {
        return this.#finishing;
    }

    /** Runs the callback once the test ends, before those added earlier */
    onFinished(callback: TestCallback): void {
        this.#finished ??= [];
        this.#finished.push(callback);
        this.#onPending();
    }

    /** Runs the callback once the test ends, if it failed */
    onFailed(callback: TestCallback): void {
        this.#failed ??= [];
        this.#failed.push(callback);
        this.#onPending();
    }

    /** The callbacks to run now that the test ended, last added first */
    takeFinished(): TestCallback[] {
        const callbacks = this.#finished ?? [];
        this.#finished = undefined;

        return callbacks.reverse();
    }

    /**
     * Checks registered before teardown run in order with the callbacks.
     * Collect just the new checks here, never another round of user callbacks.
     */
    async settleAssertions(errors: unknown[]): Promise<void> {
        await this.#task.settleAssertions(errors);

        const checks = this.#checks;
        this.#checks = undefined;

        if (checks != null) {
            for (const check of checks.reverse()) {
                try {
                    check();
                } catch (error) {
                    errors.push(error);
                }
            }
        }
    }

    /** The callbacks to run now that the test failed, last added first */
    takeFailed(): TestCallback[] {
        const callbacks = this.#failed ?? [];
        this.#failed = undefined;

        return callbacks.reverse();
    }

    /** Whether a soft assertion failed since its errors were last taken */
    hasErrors(): boolean {
        return Boolean(this.#task.result?.errors?.length);
    }

    /** The errors of the soft assertions that failed since they were last taken */
    takeErrors(): RecordedError[] {
        const errors = this.#task.result?.errors ?? [];
        this.#task.result = undefined;

        return errors;
    }
}

const storage = new AsyncLocalStorage<RunningTest>();

/** The test whose function, hook, or callback is running, if one is */
export function currentTest(): RunningTest | undefined {
    return storage.getStore();
}

/** Calls the function with the test as the current one */
export function runAs<T>(test: RunningTest, fn: () => T): T {
    return storage.run(test, fn);
}
