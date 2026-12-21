// Tests that `declarations.test.ts` runs, and checks the results of, by
// their titles. Its tests fail where they should.
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    test,
    vi
} from 'hypotes';
import { fc, it as property } from 'hypotes/fast-check';

it.each([
    [1, 'a'],
    [2, 'b']
])('each spreads %i and %s', (count, text) => {
    expect([typeof count, typeof text]).toEqual(['number', 'string']);
});

it.each([1, [2]])(
    'each passes row %# whole unless every row is an array',
    row => {
        expect(row === 1 || Array.isArray(row)).toBe(true);
    }
);

it.each([{ name: 'a', value: -0 }])(
    'each names $name with $value',
    ({ value }) => {
        expect(value).toBe(-0);
    }
);

it.for([[1, 2]])(
    'for passes [%i, %i] whole, and the context',
    (row, context) => {
        expect(row).toEqual([1, 2]);
        expect(context.name).toBe('for passes [1, 2] whole, and the context');
    }
);

// Vitest takes readonly rows, such as a constant's that tests share
const ROWS = [[3, 'c']] as const;

it.each(ROWS)('each takes readonly rows, %i and %s', (count, text) => {
    expect([count, text]).toEqual([3, 'c']);
});

it.for(ROWS)('for takes readonly rows, [%i, %s]', row => {
    expect(row).toEqual([3, 'c']);
});

it.each`
    a    | b    | sum
    ${1} | ${2} | ${3}
    ${2} | ${3} | ${5}
`('each takes a table, $a + $b is $sum', ({ a, b, sum }) => {
    expect(a + b).toBe(sum);
});

it.for`
    value
    ${'x'}
`('for takes a table, $value', (row, context) => {
    expect(row).toEqual({ value: 'x' });
    expect(context.name).toBe('for takes a table, x');
});

it.each`
    a | b
`('each takes the strings of a template without values as rows, %#', row => {
    expect(row).toBe('\n    a | b\n');
});

it.skip('skip skips', () => {
    expect('ran').toBe('skipped');
});

it.skip.each([1])('skip.each skips %i', () => {
    expect('ran').toBe('skipped');
});

it.skipIf(true)('skipIf skips if true', () => {
    expect('ran').toBe('skipped');
});

it.skipIf(false)('skipIf runs if false', () => {
    expect(true).toBe(true);
});

it.runIf(false)('runIf skips if false', () => {
    expect('ran').toBe('skipped');
});

it.runIf(true)('runIf runs if true', () => {
    expect(true).toBe(true);
});

it.todo('todo is to do');

it('a test without a function is to do');

it('options before the function apply', { skip: 'reason' }, () => {
    expect('ran').toBe('skipped');
});

// oxlint-disable-next-line hypotes/expect-expect -- Fails by its timeout
it('a timeout after the function applies', async () => {
    // A timer that doesn't keep the process running after the test fails
    await new Promise(resolve => {
        setTimeout(resolve, 1000).unref();
    });
}, 10);

describe('with fake timers', () => {
    afterAll(() => {
        vi.useRealTimers();
    });

    // oxlint-disable-next-line hypotes/expect-expect -- Fails by its timeout
    it('a timeout applies while the timers are fake', async () => {
        vi.useFakeTimers();

        // A fake timer, which nothing advances
        await new Promise(resolve => {
            setTimeout(resolve, 1000);
        });
    }, 10);
});

/** The function of a declaration that throws, which never runs */
function neverRuns(): void {
    expect.fail('ran');
}

// oxlint-disable-next-line hypotes/expect-expect -- Fails by the error of the declaration in it
it('options after the function throw, as in Vitest 4', () => {
    // @ts-expect-error -- Options after the function, which Vitest 4 removed
    it('declares nothing', neverRuns, { timeout: 10 });
});

// oxlint-disable-next-line hypotes/expect-expect -- Fails by the error of the declaration in it
it('options after the function of each row throw', () => {
    // @ts-expect-error -- Options after the function, which Vitest 4 removed
    it.each([1])('declares nothing for %i', neverRuns, { timeout: 10 });
});

// oxlint-disable-next-line hypotes/expect-expect -- Fails by the error of the declaration in it
it('two functions throw, as in Vitest', () => {
    // @ts-expect-error -- Two functions, of which Vitest takes neither
    it('declares nothing', neverRuns, neverRuns);
});

// oxlint-disable-next-line hypotes/valid-title -- Says that `test` is `it`
test('test is it', () => {
    expect(test).toBe(it);
});

describe.each(['A'])('describe.each %s', name => {
    it('declares tests in the suite', () => {
        expect(name).toBe('A');
    });
});

describe.each`
    name
    ${'B'}
`('describe.each takes a table, $name', ({ name }) => {
    it('declares tests in the suite of the row', () => {
        expect(name).toBe('B');
    });
});

describe.for`
    name
    ${'C'}
`('describe.for takes a table, $name', row => {
    it('declares tests in the suite of the whole row', () => {
        expect(row).toEqual({ name: 'C' });
    });
});

describe.skip('describe.skip skips', () => {
    it('in a skipped suite', () => {
        expect('ran').toBe('skipped');
    });
});

const calls: string[] = [];

describe('hooks', () => {
    beforeAll(() => {
        calls.push('beforeAll');
        return () => {
            calls.push('beforeAll cleanup');
        };
    });
    beforeEach(() => {
        calls.push('beforeEach');
        return () => {
            calls.push('beforeEach cleanup');
        };
    });
    afterEach(() => {
        calls.push('afterEach');
    });
    afterAll(() => {
        calls.push('afterAll');
    });

    it('first', () => {
        calls.push('first');
        expect(calls).toEqual(['beforeAll', 'beforeEach', 'first']);
    });

    it('second', () => {
        calls.push('second');
        expect(calls.at(-1)).toBe('second');
    });
});

it('hooks run in the order that node:test runs them', () => {
    // node:test runs after hooks in the order that they were declared, and
    // each cleanup is declared with its hook
    expect(calls).toEqual([
        'beforeAll',
        'beforeEach',
        'first',
        'beforeEach cleanup',
        'afterEach',
        'beforeEach',
        'second',
        'beforeEach cleanup',
        'afterEach',
        'beforeAll cleanup',
        'afterAll'
    ]);
});

it('vi.fn records calls for the matchers', () => {
    const spy = vi.fn((value: number) => value * 2);
    spy(2);

    expect(spy).toHaveBeenCalledWith(2);
    expect(spy).toHaveReturnedWith(4);
});

describe('properties', () => {
    let runs = 0;

    property.prop([fc.nat()], { numRuns: 7 })(
        'prop takes parameters',
        count => {
            runs++;
            expect(count).toBeGreaterThanOrEqual(0);
        }
    );

    it('prop ran 7 times', () => {
        expect(runs).toBe(7);
    });

    property.prop([fc.nat(), fc.string()], { plugins: [fc.timeout(1000)] })(
        'prop passes only the generated values',
        (...values) => {
            expect(values).toEqual([expect.any(Number), expect.any(String)]);
        }
    );

    property.prop({ count: fc.nat(), text: fc.string() })(
        'prop takes a record',
        ({ count, text }, ...rest) => {
            expect(rest).toHaveLength(0);
            expect([typeof count, typeof text]).toEqual(['number', 'string']);
        }
    );

    property.prop.withContext({ count: fc.nat() })(
        'prop.withContext passes the context after a record',
        ({ count }, context) => {
            expect(count).toBeGreaterThanOrEqual(0);
            expect(context).not.toBeNull();
            expect(context).toBeTypeOf('object');
        }
    );

    let cancelled = false;
    property.prop.withContext([fc.string(), fc.nat()], {
        examples: [['abc', 1]],
        endOnFailure: true,
        plugins: [fc.timeout(10)]
    })(
        'prop.withContext times out a pending predicate',
        (text, index, { signal }) => {
            expect(text[index]).toBe('b');
            expect(signal?.aborted).toBe(false);

            return new Promise<void>(resolve => {
                signal?.addEventListener('abort', () => {
                    cancelled = true;
                    resolve();
                });
            });
        }
    );

    it('prop.withContext lets the predicate stop on timeout', () => {
        expect(cancelled).toBe(true);
    });

    // Fails, which it wouldn't if the assertion ran after the property
    property.prop([fc.nat()])('prop awaits an async predicate', async count => {
        await Promise.resolve();
        expect(count).toBeLessThan(0);
    });

    property.prop([fc.nat()])(
        'prop accepts a promise from a regular function',
        count => {
            expect(count).toBeGreaterThanOrEqual(0);
            return Promise.resolve(true);
        }
    );

    property.prop([fc.nat()], { numRuns: 1 })(
        'prop awaits a callable thenable',
        count => {
            expect.assertions(1);
            const then: PromiseLike<void>['then'] = (resolve, reject) => {
                expect(count).toBeGreaterThanOrEqual(0);
                return Promise.resolve().then(resolve, reject);
            };

            // oxlint-disable-next-line unicorn/no-thenable -- A function can implement PromiseLike too
            return Object.assign(() => count, { then });
        }
    );

    // oxlint-disable-next-line hypotes/expect-expect -- The predicate resolves to false
    property.prop([fc.nat()], { seed: 42, examples: [[5]] })(
        'prop fails when a promise resolves to false',
        count => Promise.resolve(count < 0)
    );

    property.prop([fc.nat()])('prop fails on a rejected promise', count =>
        expect(Promise.resolve(count)).resolves.toBeLessThan(0)
    );

    const afterRun = fc.afterEach(() =>
        Promise.reject(new Error('plugin rejected'))
    );
    property.prop([fc.nat()], { plugins: [afterRun] })(
        'prop awaits plugins for a synchronous predicate',
        count => {
            expect(Math.abs(count)).toBe(count);
        }
    );

    // oxlint-disable-next-line hypotes/expect-expect -- A predicate fails the property by returning false
    property.prop([fc.nat()])('prop fails on false', count => count < 0);

    // @ts-expect-error -- A JavaScript predicate can return null
    property.prop([fc.constant(null)])('prop fails on null', value => {
        expect(value).toBeNull();
        return value;
    });

    property.skip.prop([fc.nat()])('skip.prop skips', () => {
        expect('ran').toBe('skipped');
    });

    property.skip.prop.withContext([fc.nat()])(
        'skip.prop.withContext skips',
        () => {
            expect('ran').toBe('skipped');
        }
    );

    property.each([1])('each is on the property API too, %i', value => {
        expect(value).toBe(1);
    });
});
