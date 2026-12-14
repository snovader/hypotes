// Vitest's `onTestFinished` and `onTestFailed`, which a test's function, or
// a hook of it, calls to have a callback run once the test ends.
//
// Where they differ from Vitest:
//
// - A callback has a timeout only if it's given one. Vitest gives each its
//   `hookTimeout`, of ten seconds, and aborts the test's signal once it
//   passes.
// - A callback's timeout is also for the `.resolves` and `.rejects`
//   assertions that it starts and doesn't await, which `test-run.ts` waits
//   for, and so is the timeout of a hook of each test. Vitest doesn't wait
//   for them.
import { assertTypes } from '@vitest/utils/helpers';
import {
    currentPart,
    currentTest,
    type RunningTest,
    type TestCallback,
    type TestPart
} from './current-test.ts';
import { isTimeout, Limit } from './limit.ts';

function timeoutError(timeout: number): Error {
    return new Error(
        `Hook timed out in ${timeout}ms.\nIf this is a long-running hook, pass a timeout value as the last argument.`
    );
}

/**
 * Gives the part of the test that is running the timeout, from now, for the
 * assertions that it starts and doesn't await, which are waited for once it
 * returns. It returns the limit, or undefined without a timeout.
 */
function limitPart(
    part: TestPart | undefined,
    timeout: number | undefined
): Limit | undefined {
    if (!isTimeout(timeout)) {
        return undefined;
    }

    const limit = new Limit(timeout, () => timeoutError(timeout));
    part?.limitWith(limit.within);

    return limit;
}

/**
 * Gives the hook of a test that is running its timeout, for the assertions
 * that it starts and doesn't await. node:test times out the hook itself.
 */
export function limitHook(timeout: number | undefined): void {
    limitPart(currentPart(), timeout);
}

/**
 * The callback, which rejects once the timeout passes. The timeout is also
 * for the assertions that the callback starts and doesn't await.
 */
function withTimeout(
    callback: TestCallback,
    timeout: number | undefined
): TestCallback {
    return async context => {
        const part = currentPart();
        const limit = limitPart(part, timeout);
        if (limit == null) {
            return callback(context);
        }

        try {
            return await limit.within(callback(context));
        } catch (error) {
            // The error tells of the timeout, so the part doesn't again
            if (limit.isUp()) {
                part?.abandon();
            }
            throw error;
        }
    };
}

type Name = 'onTestFinished' | 'onTestFailed';

/** The test that is running, or Vitest's errors where none is */
function testFor(name: Name, callback: unknown): RunningTest {
    assertTypes(callback, `"${name}" callback`, ['function']);
    const test = currentTest();
    if (test == null) {
        throw new Error(`Hook ${name}() can only be called inside a test`);
    }

    return test;
}

/**
 * Runs the callback once the test that is running ends, whether it passed
 * or failed: after its `afterEach` hooks, and before the callbacks that were
 * added earlier. Its error fails the test. It throws outside a test.
 */
export function onTestFinished(callback: TestCallback, timeout?: number): void {
    testFor('onTestFinished', callback).onFinished(
        withTimeout(callback, timeout)
    );
}

/**
 * Runs the callback once the test that is running ends, if it failed: after
 * the callbacks of `onTestFinished`, and before the callbacks that were
 * added earlier. It throws outside a test.
 */
export function onTestFailed(callback: TestCallback, timeout?: number): void {
    testFor('onTestFailed', callback).onFailed(withTimeout(callback, timeout));
}

/**
 * The test, for its context's member, which throws, as Vitest's does, once
 * the callbacks of the test's end run. The functions that the package
 * exports don't throw then, as Vitest's don't.
 */
function testOfContext(test: RunningTest, name: Name): RunningTest {
    if (test.isFinishing()) {
        throw new Error(`Cannot call "${name}" inside a test hook.`);
    }

    return test;
}

/** `onTestFinished` and `onTestFailed` of one test, for its context */
export function hooksOf(test: RunningTest): {
    onTestFinished: typeof onTestFinished;
    onTestFailed: typeof onTestFailed;
} {
    return {
        onTestFinished: (callback, timeout) => {
            testOfContext(test, 'onTestFinished').onFinished(
                withTimeout(callback, timeout)
            );
        },
        onTestFailed: (callback, timeout) => {
            testOfContext(test, 'onTestFailed').onFailed(
                withTimeout(callback, timeout)
            );
        }
    };
}
