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

/**
 * A part of a test's run, which starts assertions: its function, one of its
 * hooks, or a callback of its end. Whatever times the part out abandons it,
 * and so the wait for the assertions that it started, and those that it
 * starts if it goes on.
 */
export class TestPart {
    #abandoned = false;
    #limit: (<T>(awaited: Promise<T>) => Promise<T>) | undefined;

    /** Ends the wait for the part's assertions, now and from now on */
    abandon(): void {
        this.#abandoned = true;
    }

    isAbandoned(): boolean {
        return this.#abandoned;
    }

    /**
     * Has a wait for the part's assertions go through `limit`, which rejects
     * once the part's time is up
     */
    limitWith(limit: <T>(awaited: Promise<T>) => Promise<T>): void {
        this.#limit = limit;
    }

    /** The promise, which rejects too once the part's time is up, if it has a limit */
    wait<T>(awaited: Promise<T>): Promise<T> {
        return this.#limit == null ? awaited : this.#limit(awaited);
    }
}

interface CurrentTest {
    test: RunningTest;
    part: TestPart;
}

const storage = new AsyncLocalStorage<CurrentTest>();

/** A `.resolves` or a `.rejects`, from when it starts until it's judged */
class AsyncAssertion {
    /** The part that started it, if the test was the current one then */
    readonly part: TestPart | undefined;
    /** Fulfills once the assertion's promise settles, either way */
    readonly settlement: Promise<void>;

    readonly #check: () => void;
    #settled = false;
    #rejection: { error: unknown } | undefined;

    constructor(
        promise: Promise<unknown>,
        check: () => void,
        part: TestPart | undefined
    ) {
        this.part = part;
        this.#check = check;
        // Handles the rejection, which settling collects, so that Node
        // doesn't report it as unhandled where nothing awaited it
        this.settlement = promise.then(
            () => this.#settle(),
            (error: unknown) => this.#settle({ error })
        );
    }

    #settle(rejection?: { error: unknown }): void {
        this.#settled = true;
        this.#rejection = rejection;
    }

    isSettled(): boolean {
        return this.#settled;
    }

    isRejected(): boolean {
        return this.#rejection != null;
    }

    /**
     * What it rejected with, if the caller hasn't handled its promise by
     * now: Vitest's await check throws only then
     */
    unhandledRejection(): { error: unknown } | undefined {
        if (this.#rejection == null) {
            return undefined;
        }

        try {
            this.#check();
            return undefined;
        } catch {
            return this.#rejection;
        }
    }
}

/** Which rejections a wait for a test's assertions leaves for a later one */
export interface SettleOptions {
    /**
     * Leaves the assertions that have rejected already to the next wait, so
     * that what runs until then can still handle them
     */
    leaveRejected?: boolean;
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
            const part = storage.getStore()?.part;

            // A part that timed out is no longer the test's to wait for or
            // to check, but its rejections are still handled.
            if (part?.isAbandoned()) {
                void promise?.catch(() => {});
                return;
            }

            if (promise != null) {
                this.#assertions.push(new AsyncAssertion(promise, check, part));
            }
            this.#onCheck(check);
        }
    };

    readonly #onPending: () => void;
    readonly #onCheck: (check: () => void) => void;
    /** The assertions that no wait has taken yet, in the order that they started */
    #assertions: AsyncAssertion[] = [];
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
     * Waits for the test's assertions, and collects what those rejected with
     * that the caller hasn't handled. It leaves out the assertions of a part
     * that was abandoned, and collects the error of a part whose time is up
     * while it waits for one of its assertions, which abandons the part.
     */
    async settleAssertions(
        errors: unknown[],
        options: SettleOptions = {}
    ): Promise<void> {
        const left = options.leaveRejected ? this.#takeRejected() : [];

        // Take each as its turn comes, not the list: a matcher may start
        // another, and node:test starts teardown, with a wait of its own,
        // if the test times out during this one.
        for (
            let assertion = this.#assertions.shift();
            assertion != null;
            assertion = this.#assertions.shift()
        ) {
            const { part } = assertion;
            if (part?.isAbandoned()) {
                continue;
            }

            if (!assertion.isSettled()) {
                try {
                    await (part?.wait(assertion.settlement) ??
                        assertion.settlement);
                } catch (error) {
                    errors.push(error);
                    continue;
                }
            }

            const rejection = assertion.unhandledRejection();
            if (rejection != null) {
                errors.push(rejection.error);
            }
        }

        this.#assertions.unshift(...left);
    }

    /** Takes the assertions that have rejected from those that wait */
    #takeRejected(): AsyncAssertion[] {
        const rejected: AsyncAssertion[] = [];
        const others: AsyncAssertion[] = [];
        for (const assertion of this.#assertions) {
            (assertion.isRejected() ? rejected : others).push(assertion);
        }
        this.#assertions = others;

        return rejected;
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
    /** The parts whose functions haven't returned */
    readonly #running = new Set<TestPart>();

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

    /** Starts a part of the test's run, which lasts until it's ended */
    startPart(): TestPart {
        const part = new TestPart();
        this.#running.add(part);

        return part;
    }

    /** Ends the part, whose function returned or threw */
    endPart(part: TestPart): void {
        this.#running.delete(part);
    }

    /**
     * Abandons the parts that are still running once node:test ends the
     * test: it has timed them out, so nothing waits for them any more
     */
    abandonRunningParts(): void {
        for (const part of this.#running) {
            part.abandon();
        }
        this.#running.clear();
    }

    /**
     * Checks registered before teardown run in order with the callbacks.
     * Collect just the new checks here, never another round of user callbacks.
     */
    async settleAssertions(
        errors: unknown[],
        options?: SettleOptions
    ): Promise<void> {
        await this.#task.settleAssertions(errors, options);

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

/** The test whose function, hook, or callback is running, if one is */
export function currentTest(): RunningTest | undefined {
    return storage.getStore()?.test;
}

/** The part of the current test that is running, if a test is the current one */
export function currentPart(): TestPart | undefined {
    return storage.getStore()?.part;
}

/**
 * Calls the function, with the test as the current one, as a part of the
 * test's run, which ends once the function returns or throws
 */
export async function runAs<T>(
    test: RunningTest,
    fn: () => Awaitable<T>
): Promise<T> {
    const part = test.startPart();

    try {
        return await storage.run({ test, part }, fn);
    } finally {
        test.endPart(part);
    }
}
