// Tests that `declarations.test.ts` runs, and checks the results of, by
// their titles: those of the members of Vitest's API that need the test that
// is running. Its tests fail where they should.
import { setTimeout as delay, setImmediate } from 'node:timers/promises';
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    onTestFailed,
    onTestFinished,
    test,
    vi
} from 'hypotes';
import { fc, it as property } from 'hypotes/fast-check';

/** The error that a call throws, outside a test */
function errorOf(call: () => unknown): unknown {
    try {
        call();
    } catch (error) {
        return error;
    }

    return undefined;
}

const outside = {
    onTestFinished: errorOf(() => {
        onTestFinished(() => {});
    }),
    // oxlint-disable-next-line hypotes/no-standalone-expect -- Outside a test on purpose
    soft: errorOf(() => expect.soft(1).toBe(1)),
    // oxlint-disable-next-line hypotes/no-standalone-expect, hypotes/valid-expect -- Outside a test on purpose, where it throws before a matcher
    poll: errorOf(() => expect.poll(() => 1))
};

it('throws outside a test, with Vitest messages', () => {
    expect(outside).toEqual({
        onTestFinished: new Error(
            'Hook onTestFinished() can only be called inside a test'
        ),
        soft: new Error('expect.soft() can only be used inside a test'),
        poll: new Error('expect.poll() must be called inside a test')
    });
});

const calls: string[] = [];

describe('the end of a test', () => {
    beforeEach(() => {
        onTestFinished(() => {
            calls.push('finished, from beforeEach');
        });
        return () => {
            calls.push('beforeEach cleanup');
        };
    });
    afterEach(() => {
        calls.push('afterEach');
    });

    it('runs its callbacks after afterEach, the last first', () => {
        onTestFinished(() => {
            calls.push('finished 1');
        });
        onTestFinished(async () => {
            await delay(1);
            calls.push('finished 2');
        });
        onTestFailed(() => {
            calls.push('failed, which it does not');
        });

        expect(calls).toEqual([]);
    });

    it('runs the callbacks of a failed test after the others', () => {
        onTestFailed(context => {
            calls.push(`failed 1, ${context.name}`);
        });
        onTestFailed(() => {
            calls.push('failed 2');
        });
        onTestFinished(() => {
            calls.push('finished');
        });

        expect('test').toBe('passed');
    });
});

it('ran the callbacks in the order that Vitest runs them', () => {
    // hypotes runs a cleanup of beforeEach as an afterEach hook declared
    // with it, so before the afterEach hooks declared after it
    expect(calls).toEqual([
        'beforeEach cleanup',
        'afterEach',
        'finished 2',
        'finished 1',
        'finished, from beforeEach',
        'beforeEach cleanup',
        'afterEach',
        'finished',
        'finished, from beforeEach',
        'failed 2',
        'failed 1, runs the callbacks of a failed test after the others'
    ]);
});

it('fails with the error of a callback, and runs the others', () => {
    onTestFinished(() => {
        calls.push('finished after the callback that threw');
    });
    onTestFinished(() => {
        throw new Error('the callback threw');
    });

    expect(calls).not.toContain('finished after the callback that threw');
});

it('ran the callbacks after the one that threw', () => {
    expect(calls.at(-1)).toBe('finished after the callback that threw');
});

it('fails with the errors of two callbacks', () => {
    onTestFinished(() => {
        throw new Error('the first callback threw');
    });
    onTestFinished(() => {
        throw new Error('the second callback threw');
    });

    expect(calls).toContain('finished after the callback that threw');
});

it('fails with a callback that times out', () => {
    onTestFinished(async () => {
        await expect(new Promise(() => {})).resolves.toBe(1);
    }, 10);
});

it('stops waiting for the assertions of a callback that times out', () => {
    onTestFinished(async () => {
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect(new Promise(() => {})).resolves.toBe(1);
        await new Promise(() => {});
    }, 10);
});

/** An assertion that passes after the milliseconds, which nothing awaits */
function expectAfter(ms: number): void {
    // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
    void expect(delay(ms, 1)).resolves.toBe(1);
}

describe('a test that times out while its assertions settle', () => {
    afterEach(() => {
        expectAfter(40);
    });

    // The function's assertion settles while the callback runs, and the
    // hook's is waited for then, before the callback starts its own.
    it('ends the wait of a callback that times out', { timeout: 30 }, () => {
        expectAfter(60);
        onTestFinished(async () => {
            await delay(50);
            await expect(new Promise(() => {})).resolves.toBe(1);
        }, 100);
    });
});

/** An assertion on the promise, which nothing awaits */
function expectUnawaited(promise: Promise<unknown>): void {
    // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
    void expect(promise).resolves.toBe(1);
}

/** Awaits an assertion that never settles */
async function expectNever(): Promise<void> {
    await expect(new Promise(() => {})).resolves.toBe(1);
}

describe('a part of a test that times out while it awaits an assertion', () => {
    it(
        'ends the wait of its function that times out',
        { timeout: 30 },
        expectNever
    );

    // The wait for the first, after the function returned, never ends
    it(
        'ends the wait for what its function left when it times out',
        { timeout: 30 },
        () => {
            expectUnawaited(new Promise(() => {}));
            expectUnawaited(new Promise(() => {}));
        }
    );

    describe('in a hook that leaves an assertion', () => {
        afterEach(() => {
            expectUnawaited(new Promise(() => {}));
        }, 30);

        it('holds an assertion to the timeout of its hook', () => {
            expect(calls).not.toHaveLength(0);
        });
    });

    describe('in a hook without a timeout', () => {
        afterEach(() => {
            expectUnawaited(new Promise(() => {}));
        });

        it('holds what a hook left to its own timeout', { timeout: 30 }, () => {
            expect(calls).not.toHaveLength(0);
        });
    });

    describe('in a hook', () => {
        afterEach(expectNever, 30);

        it('ends the wait of a hook that times out', () => {
            expect(calls).not.toHaveLength(0);
        });
    });
});

it('holds an assertion to the timeout of its callback', () => {
    onTestFinished(() => {
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect(new Promise(() => {})).resolves.toBe(1);
    }, 10);
});

// The assertion has settled by the time that it's waited for
it('fails with a callback whose assertion settles after its timeout', () => {
    onTestFinished(() => delay(60));
    onTestFinished(() => {
        // oxlint-disable-next-line hypotes/valid-expect -- Chained without awaiting
        void expect(delay(40, 1))
            .resolves.toBe(1)
            .then(() => undefined);
    }, 10);
});

it('leaves out what a callback starts after it timed out', () => {
    onTestFinished(() => delay(60));
    onTestFinished(async () => {
        await delay(30);
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect(new Promise(() => {})).resolves.toBe(1);
    }, 10);
});

it.each([0, -1, Infinity])('disables a callback timeout of %s', timeout => {
    onTestFinished(async () => {
        await expect(delay(10)).resolves.toBeUndefined();
    }, timeout);
});

it('fails when a synchronous callback exceeds its deadline', () => {
    onTestFinished(() => {
        // Block the event loop past the deadline so the timer cannot fire.
        const value = new Int32Array(new SharedArrayBuffer(4));
        expect(Atomics.wait(value, 0, 0, 20)).toBe('timed-out');
    }, 5);
});

describe('a beforeEach hook that throws', () => {
    beforeEach(() => {
        onTestFailed(() => {
            calls.push('failed, from a beforeEach hook that threw');
        });
        throw new Error('beforeEach threw');
    });

    it('still runs the callbacks of the hook', () => {
        expect('never').toBe('run');
    });
});

it('ran the callbacks of a test whose beforeEach hook threw', () => {
    expect(calls.at(-1)).toBe('failed, from a beforeEach hook that threw');
});

it('has the callbacks on its context, with expect', context => {
    context.onTestFinished(() => {
        calls.push('finished, from the context');
    });
    context.onTestFailed(() => {
        calls.push('failed, from the context, which it does not');
    });

    expect(context.expect).toBe(expect);
    expect(context.name).toBe('has the callbacks on its context, with expect');
});

it.for(['row'])('has the callbacks on the context of %s', (row, context) => {
    context.onTestFinished(() => {
        calls.push(`finished, from the context of ${row}`);
    });

    expect(calls.at(-1)).toBe('finished, from the context');
});

it('ran the callbacks of the context', () => {
    expect(calls.slice(-2)).toEqual([
        'finished, from the context',
        'finished, from the context of row'
    ]);
});

it('has a context whose callbacks throw in a callback', context => {
    onTestFinished(() => {
        context.onTestFinished(() => {});
    });

    expect(context.name).toBe(
        'has a context whose callbacks throw in a callback'
    );
});

it('fails with each error of its soft assertions, and goes on', () => {
    expect.soft(1).toBe(2);
    expect.soft({ a: 1 }, 'an object').toEqual({ a: 2 });
    calls.push('went on after the soft assertions');
});

it('went on after the soft assertions', () => {
    expect(calls.at(-1)).toBe('went on after the soft assertions');
});

it('passes with soft assertions that pass', () => {
    expect.soft(1).toBe(1);
});

it('fails with a soft assertion and what it throws after', () => {
    expect.soft('soft').toBe('hard');
    throw new Error('threw after');
});

it('fails with a soft assertion that a promise fails', async () => {
    await expect.soft(Promise.resolve(1)).resolves.toBe(2);
});

/** A soft assertion, for a hook */
function expectPassing(value: string): void {
    expect.soft(value).toBe('passing');
}

describe('a soft assertion in afterEach', () => {
    afterEach(() => {
        expectPassing('afterEach');
    });

    it('fails the test', () => {
        expect(1).toBe(1);
    });
});

it('reports a soft failure from native teardown', t => {
    t.after(() => {
        expect.soft('native teardown').toBe('passing');
        calls.push('continued native teardown');
    });
});

it('reports native teardown failures after earlier callbacks ran', t => {
    t.onTestFailed(() => {
        calls.push('native teardown failed');
    });
    t.after(async () => {
        await expect
            .soft(Promise.resolve('late teardown'))
            .resolves.toBe('passing');
    });
});

it('settles an assertion from a later native hook', t => {
    t.onTestFinished(() => {
        calls.push('finished before the native hook');
    });
    t.onTestFailed(() => {
        calls.push('failed after the native hook');
    });
    t.after(() => {
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect(setImmediate(1)).resolves.toBe(2);
    });
});

it('finished native teardown and ran its failure callback', () => {
    expect(calls.slice(-4)).toEqual([
        'continued native teardown',
        'native teardown failed',
        'finished before the native hook',
        'failed after the native hook'
    ]);
});

it('runs onTestFailed for a soft assertion', () => {
    onTestFailed(() => {
        calls.push('failed, from a soft assertion');
    });

    expect.soft(1).toBe(2);
});

it('ran onTestFailed for a soft assertion', () => {
    expect(calls.at(-1)).toBe('failed, from a soft assertion');
});

it('passes with as many assertions as expected', () => {
    expect.assertions(3);

    // oxlint-disable-next-line hypotes/valid-expect -- Its matchers are called on the variable, and it counts once
    const assertion = expect(1);
    assertion.toBe(1);
    assertion.toBeTypeOf('number');
    expect.soft(1).toBe(1);
    expect([1]).toHaveLength(1);
});

it('fails with fewer assertions than expected', () => {
    expect.assertions(2);
    expect(1).toBe(1);
});

// oxlint-disable-next-line hypotes/expect-expect -- Fails by expect.hasAssertions()
it('fails with no assertions when it expects some', () => {
    expect.hasAssertions();
});

it('passes with an assertion when it expects some', () => {
    expect.hasAssertions();
    expect(1).toBe(1);
});

// oxlint-disable-next-line hypotes/expect-expect -- Fails by what it throws
it('fails with what it throws rather than its count of assertions', () => {
    expect.assertions(5);
    throw new Error('threw rather than counted');
});

it('fails with a promise that it did not await', () => {
    // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
    void expect(Promise.resolve(1)).resolves.toBe(1);
});

const failures: string[] = [];

describe('concurrent teardown', { concurrency: true }, () => {
    const finishing = Promise.withResolvers<void>();

    it('owns a soft assertion started by onTestFinished', () => {
        onTestFailed(context => {
            failures.push(context.name);
        });
        onTestFinished(() => {
            // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
            void expect.soft(delay(15, 1)).resolves.toBe(2);
            finishing.resolve();
        });
    });

    it('awaits its own passing assertions', async () => {
        onTestFailed(context => {
            failures.push(context.name);
        });
        await finishing.promise;
        onTestFinished(async () => {
            await expect.soft(Promise.resolve(1)).resolves.toBe(1);
            await expect(Promise.reject(new Error('rejected'))).rejects.toThrow(
                'rejected'
            );
            await expect.poll(() => 1).toBe(1);
        });
    });
});

it('checks a poll started by onTestFinished', () => {
    onTestFailed(context => {
        failures.push(context.name);
    });
    onTestFinished(() => {
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect.poll(() => 1).toBe(2);
    });
});

it('can await a poll in a later callback', () => {
    // oxlint-disable-next-line hypotes/valid-expect -- Awaited by the callback
    const poll = expect.poll(() => 1).toBe(1);
    onTestFinished(() => poll);
});

it('settles a chained soft assertion', () => {
    onTestFinished(() => {
        // oxlint-disable-next-line hypotes/valid-expect -- Chained without awaiting
        void expect
            .soft(setImmediate(1))
            .resolves.toBe(2)
            .then(() => undefined);
    });
});

it('owns hard assertions from both kinds of callback', () => {
    const pending = Promise.withResolvers<number>();
    onTestFinished(async () => {
        pending.resolve(3);
        // The assertion rejects while this callback is still running.
        await setImmediate();
    });
    onTestFinished(() => {
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect(pending.promise).resolves.toBe(4);
    });
    onTestFailed(context => {
        failures.push(context.name);
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect(setImmediate(5)).resolves.toBe(6);
    });
});

it('leaves a caught assertion failure to the callback', () => {
    onTestFinished(async () => {
        let caught: unknown;
        try {
            await expect(Promise.resolve(1)).resolves.toBe(2);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(Error);
    });
});

it('leaves a rejection to the callback that handles it', async () => {
    // oxlint-disable-next-line hypotes/valid-expect -- Handled by the callback
    const assertion = expect(Promise.resolve(1)).resolves.toBe(2);
    onTestFinished(() => assertion.catch(() => {}));

    await expect(Promise.resolve(1)).resolves.toBe(1);
});

it('fails with a rejection that no callback handles', async () => {
    // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
    void expect(Promise.resolve(1)).resolves.toBe(2);
    onTestFinished(() => {});

    await expect(Promise.resolve(1)).resolves.toBe(1);
});

it('throws after starting an assertion in the body', () => {
    // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
    void expect(setImmediate(7)).resolves.toBe(8);
    throw new Error('body threw');
});

describe('a cleanup that throws', () => {
    beforeEach(() => () => {
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect(setImmediate(9)).resolves.toBe(10);
        throw new Error('cleanup threw');
    });

    it('keeps the cleanup error', () => {
        onTestFailed(context => {
            failures.push(context.name);
        });
        expect(1).toBe(1);
    });
});

it.fails('expects only the body failure', () => {
    onTestFinished(() => {
        // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
        void expect.soft(setImmediate(11)).resolves.toBe(12);
    });
    throw new Error('expected body failure');
});

it('ran each failure callback once for its own test', () => {
    expect(failures).toEqual([
        'owns a soft assertion started by onTestFinished',
        'checks a poll started by onTestFinished',
        'owns hard assertions from both kinds of callback',
        'keeps the cleanup error'
    ]);
});

describe('tests that run at once', { concurrency: true }, () => {
    it('counts the assertions of its own, while another runs', async () => {
        expect.assertions(1);
        await delay(20);
        expect(1).toBe(1);
    });

    it('counts its own assertions too', async () => {
        expect.assertions(2);
        await delay(10);
        expect(1).toBe(1);
        expect(2).toBe(2);
    });

    it('collects its own soft errors, while another runs', async () => {
        await delay(20);
        expect.soft('first').toBe('1');
    });

    it('collects its own soft errors too', async () => {
        await delay(10);
        expect.soft('second').toBe('2');
    });
});

property.prop([fc.nat()], { numRuns: 3 })(
    'counts assertions across all runs of a property',
    count => {
        expect.assertions(3);
        expect(count).toBeGreaterThanOrEqual(0);
    }
);

it('polls until the matcher passes', async () => {
    let count = 0;
    await expect.poll(() => ++count, { interval: 1 }).toBe(3);

    expect(count).toBe(3);
});

it('polls with a negated matcher', async () => {
    let count = 0;
    await expect.poll(() => ++count, { interval: 1 }).not.toBe(1);

    expect(count).toBe(2);
});

it('fails with the last error of a poll', async () => {
    await expect
        .poll(() => 1, { interval: 1, timeout: 20, message: 'the value' })
        .toBe(2);
});

it('preserves a read-only poll error and releases its retry timer', async () => {
    const error = new DOMException('read failed', 'NetworkError');
    // The fixture process must exit as soon as the poll times out.
    const options = {
        interval: 600_000,
        timeout: 10,
        message: 'waiting for a read'
    };

    let received: unknown;
    try {
        await expect
            .poll(() => {
                throw error;
            }, options)
            .toBe(1);
    } catch (reason) {
        received = reason;
    }

    expect(received).toBe(error);
    expect(error.message).toBe('read failed');
});

it('fails with a poll that it did not await', () => {
    // oxlint-disable-next-line hypotes/valid-expect -- Not awaited on purpose
    void expect.poll(() => 1).toBe(1);
});

describe('with fake timers', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('polls in real time, and moves fake timers forward', async () => {
        vi.useFakeTimers();
        let done = false;
        setTimeout(() => {
            done = true;
        }, 200);

        await expect.poll(() => done, { interval: 50 }).toBe(true);
    });
});

it.fails('fails passes a test that throws', () => {
    expect(1).toBe(2);
});

it.fails('fails fails a test that passes', () => {
    expect(1).toBe(1);
});

it.fails('fails passes a test with a soft failure', () => {
    expect.soft(1).toBe(2);
});

// oxlint-disable-next-line hypotes/expect-expect -- Fails by its count of assertions
it.fails('fails passes a test with fewer assertions than expected', () => {
    expect.assertions(1);
});

it('fails as an option', { fails: true }, () => {
    expect(1).toBe(2);
});

test.fails.each([1, 2])('fails.each %i', value => {
    expect(value).toBe(1);
});

it.skip.fails('skip.fails skips', () => {
    expect(1).toBe(1);
});

describe('a describe block that fails', { fails: true }, () => {
    it('passes its test that throws', () => {
        expect(1).toBe(2);
    });

    it('fails its test that passes', () => {
        expect(1).toBe(1);
    });
});

property.fails.prop([fc.nat()])(
    'fails.prop passes a failed property',
    count => {
        expect(count).toBeLessThan(0);
    }
);
