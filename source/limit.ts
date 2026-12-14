// The time that a part of a test has, by a timeout of Vitest's API: a hook,
// a callback of a test's end, or the wait for a test's assertions.
import { performance } from 'node:perf_hooks';
import { getSafeTimers } from '@vitest/utils/timers';

type Awaitable<T> = PromiseLike<T> | T;

/** Whether the timeout is one: Vitest takes 0 and Infinity for none */
export function isTimeout(timeout: number | undefined): timeout is number {
    return timeout != null && timeout > 0 && timeout !== Infinity;
}

/**
 * A timeout that runs from when the limit is made: in real time, while the
 * timers are fake too
 */
export class Limit {
    readonly #deadline: number;
    readonly #error: () => Error;
    /** Whether a timer of the limit has fired */
    #hasFired = false;

    /** A limit of the milliseconds, with what makes the error of its end */
    constructor(timeout: number, error: () => Error) {
        this.#deadline = performance.now() + timeout;
        this.#error = error;
    }

    /**
     * Whether the time is up: once the deadline passes, or once a timer of
     * the limit fires, which Node may do a little before it, since it starts
     * timers from the event loop's clock, which lags while work runs
     */
    isUp(): boolean {
        return this.#hasFired || performance.now() >= this.#deadline;
    }

    /**
     * Resolves with what's awaited, or rejects with the limit's error once
     * the time is up, whichever comes first
     */
    readonly within = async <T>(awaited: Awaitable<T>): Promise<T> => {
        const { setTimeout, clearTimeout } = getSafeTimers();
        const timedOut = Promise.withResolvers<never>();
        const timer = setTimeout(() => {
            this.#hasFired = true;
            timedOut.reject(this.#error());
        }, this.#deadline - performance.now());

        try {
            const value = await Promise.race([awaited, timedOut.promise]);
            // Synchronous work and microtasks can delay the timer itself.
            if (this.isUp()) {
                throw this.#error();
            }

            return value;
        } finally {
            clearTimeout(timer);
        }
    };
}
