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

    /** A limit of the milliseconds, with what makes the error of its end */
    constructor(timeout: number, error: () => Error) {
        this.#deadline = performance.now() + timeout;
        this.#error = error;
    }

    isUp(): boolean {
        return performance.now() >= this.#deadline;
    }

    /**
     * Resolves with what's awaited, or rejects with the limit's error once
     * the time is up, whichever comes first
     */
    readonly within = async <T>(awaited: Awaitable<T>): Promise<T> => {
        const { setTimeout, clearTimeout } = getSafeTimers();
        const timedOut = Promise.withResolvers<never>();
        const timer = setTimeout(() => {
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
