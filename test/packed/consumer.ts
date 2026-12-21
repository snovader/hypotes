// The package as its users install it: the packed tarball, installed with npm
// in projects outside the repository, which Node runs without the
// repository's conditions. One project has none of the optional peer
// dependencies, as `npm install --save-dev hypotes` leaves it. The others
// install just the peers for module mocks or property tests. `yarn test:consumer`
// runs this, apart from the other tests, after `yarn pack:all`, or in CI on
// the tarball that the Pack job packed, which is the one that a release
// publishes.
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { npm, run, succeed, type Result } from '@snovader/pack';
import { afterAll, beforeAll, describe, expect, it } from 'hypotes';
import { packedTarball, REPOSITORY } from './tarball.ts';

/** The package's manifest in the repository */
interface Manifest {
    name: string;
    exports: Record<string, { 'hypotes-dist': string }>;
    devDependencies: Record<string, string>;
}

const manifest = JSON.parse(
    readFileSync(join(REPOSITORY, 'package.json'), 'utf8')
) as Manifest;

/** The quick start's test, which needs no preload */
const SUM_TEST = `import { describe, expect, it, vi } from 'hypotes';

describe('sum', () => {
    it('adds numbers', () => {
        expect(1 + 2).toBe(3);
    });

    it('calls back', () => {
        const callback = vi.fn<(value: number) => void>();
        [1, 2].forEach(callback);
        expect(callback).toHaveBeenCalledTimes(2);
    });
});
`;

/** The README's property test with only the generated values */
const SORT_TEST = `import { expect } from 'hypotes';
import { fc, it } from 'hypotes/fast-check';

it.prop([fc.array(fc.integer())])('sorts in order', values => {
    const sorted = values.toSorted((a, b) => a - b);
    for (let index = 1; index < sorted.length; index++) {
        expect(sorted[index - 1]).toBeLessThanOrEqual(sorted[index]);
    }
});
`;

/** The README's property test with fast-check's execution context */
const DELAY_TEST = `import { setTimeout as delay } from 'node:timers/promises';
import { expect } from 'hypotes';
import { fc, it } from 'hypotes/fast-check';

it.prop.withContext([fc.string()], { plugins: [fc.timeout(1000)] })(
    'resolves with the value after a delay',
    async (value, { signal }) => {
        const result = await delay(1, value, { signal });
        expect(result).toBe(value);
    }
);
`;

/** The module that the README's mock replaces a function of */
const GREET = `import { readFileSync } from 'node:fs';

export function greeting(): string {
    return \`Hello, \${readFileSync('name.txt', 'utf8').trim()}!\`;
}
`;

/** The README's test with a module mock, which needs \`hypotes/register\` */
const GREET_TEST = `import { expect, it, vi } from 'hypotes';
import { greeting } from '../src/greet.ts';

const { readFileSync } = vi.hoisted(() => ({
    readFileSync: vi.fn<(path: string, encoding: string) => string>(
        () => 'Ada\\n'
    )
}));

vi.mock('node:fs', async importOriginal => ({
    ...(await importOriginal<typeof import('node:fs')>()),
    readFileSync
}));

it('greets the name in the file', () => {
    expect(greeting()).toBe('Hello, Ada!');
    expect(readFileSync).toHaveBeenCalledWith('name.txt', 'utf8');
});
`;

/**
 * The variables that the consumers' processes run without: the options that
 * run the tests, such as the bundle's condition, the variable that makes a
 * process a child of node:test's run, the colours that the output is compared
 * without, and the variable with which the reporter would report the
 * consumers' tests to the job of GitHub Actions that these tests run in
 */
const UNSET = new Set([
    'NODE_OPTIONS',
    'NODE_TEST_CONTEXT',
    'FORCE_COLOR',
    'GITHUB_ACTIONS'
]);

/**
 * The environment of the consumers' processes: this one's, without the
 * variables above, and without the settings that Yarn gives npm
 */
const ENVIRONMENT = Object.fromEntries(
    Object.entries(process.env).filter(
        ([name]) => !UNSET.has(name) && !name.startsWith('npm_')
    )
);

/**
 * The consumers' directory, in the system's temporary directory, by its real
 * path, as Node resolves modules, where macOS's leads through a symlink
 */
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'hypotes-consumer-')));

afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

/**
 * Runs npm in a consumer, to its end, with the consumers' environment. On
 * Windows it's the npm beside Node, as npm.cmd starts only through a shell.
 */
function npmIn(consumer: string, args: string[]): Result {
    return npm(args, { cwd: consumer, env: ENVIRONMENT });
}

/** Runs Node in a consumer and includes both streams in a failure */
function node(consumer: string, args: string[]): string {
    return succeed(process.execPath, args, { cwd: consumer, env: ENVIRONMENT });
}

/** The link or Windows command script that npm installs for a package's bin */
function installedCommand(consumer: string, name: string): string {
    const file = process.platform === 'win32' ? `${name}.cmd` : name;

    return join(consumer, 'node_modules', '.bin', file);
}

/** Installs the tarball and the selected peers in a project of their own */
function createConsumer(
    name: string,
    tarball: string,
    peers: string[]
): string {
    const consumer = join(sandbox, name);
    mkdirSync(join(consumer, 'test'), { recursive: true });
    writeFileSync(
        join(consumer, 'package.json'),
        `${JSON.stringify({ private: true, type: 'module' })}\n`
    );

    const install = npmIn(consumer, [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--package-lock=false',
        tarball,
        ...peers.map(peer => `${peer}@${manifest.devDependencies[peer]}`)
    ]);
    if (install.status !== 0) {
        throw new Error(
            `npm install exited with ${install.status}:\n${install.stdout}${install.stderr}`
        );
    }

    return consumer;
}

/** The same example runs with and without the peers that vi.mock() needs */
function writeMockExample(consumer: string): void {
    mkdirSync(join(consumer, 'src'));
    writeFileSync(join(consumer, 'name.txt'), 'Grace\n');
    writeFileSync(join(consumer, 'src/greet.ts'), GREET);
    writeFileSync(join(consumer, 'test/greet.test.ts'), GREET_TEST);
}

/** The consumer without the optional peer dependencies */
let plain: string;

/** The consumer with those that `vi.mock()` needs */
let mocking: string;

/** The consumer with fast-check alone */
let properties: string;

// In a hook, rather than as the module loads, so that the `afterAll` above
// removes the consumers' directory where the tarball is missing or an
// installation fails too
beforeAll(() => {
    const tarball = packedTarball();

    plain = createConsumer('plain', tarball, []);
    writeFileSync(join(plain, 'test/sum.test.ts'), SUM_TEST);
    writeMockExample(plain);

    mocking = createConsumer('mocking', tarball, [
        'oxc-parser',
        'magic-string'
    ]);
    writeMockExample(mocking);

    properties = createConsumer('properties', tarball, ['fast-check']);
    writeFileSync(join(properties, 'test/sort.test.ts'), SORT_TEST);
    writeFileSync(join(properties, 'test/delay.test.ts'), DELAY_TEST);
});

describe('the installed package, without its optional peer dependencies', () => {
    it("resolves each entry point to its bundle in the consumer's node_modules", () => {
        const subpaths = Object.keys(manifest.exports);
        const resolved = node(plain, [
            '--input-type=module',
            '--eval',
            'for (const specifier of process.argv.slice(1)) console.log(import.meta.resolve(specifier));',
            ...subpaths.map(subpath => `${manifest.name}${subpath.slice(1)}`)
        ]);

        // Yarn takes the installed exports from publishConfig. Compare them
        // with the targets the bundle's tests use, so a wrong target in
        // publishConfig fails even when the file exists.
        const installed = join(plain, 'node_modules', manifest.name);
        const bundled = subpaths.map(
            subpath =>
                pathToFileURL(
                    join(installed, manifest.exports[subpath]['hypotes-dist'])
                ).href
        );
        expect(resolved.trimEnd().split(/\r?\n/)).toStrictEqual(bundled);
    });

    it('loads the lint plugin without oxlint at runtime', () => {
        const output = node(plain, [
            '--input-type=module',
            '--eval',
            "import plugin from 'hypotes/oxlint'; console.log(plugin.meta.name);"
        ]);

        expect(output.trimEnd()).toBe('hypotes');
    });

    it("runs the quick start's test with node --test", () => {
        const stdout = node(plain, ['--test', 'test/sum.test.ts']);

        expect(stdout).toContain('ℹ pass 2\n');
        expect(stdout).toContain('ℹ fail 0\n');
    });

    it('runs the test with the hypotes command, through its preload and reporter', () => {
        // npm exec can select a global command or a differently named bin.
        expect(existsSync(installedCommand(plain, 'hypotes'))).toBe(true);

        const { status, stdout, stderr } = npmIn(plain, [
            'exec',
            '--offline',
            '--no',
            '--',
            'hypotes',
            'test/sum.test.ts'
        ]);

        expect(status, stdout + stderr).toBe(0);
        expect(stdout).toMatch(/Tests +2 passed \(2\)/);
    });

    it('says which peer dependencies vi.mock() needs', () => {
        const { status, stdout, stderr } = run(
            process.execPath,
            ['--import', 'hypotes/register', '--test', 'test/greet.test.ts'],
            { cwd: plain, env: ENVIRONMENT }
        );

        expect(stdout + stderr).toContain(
            'hypotes/register hoists vi.mock() with oxc-parser and magic-string, its optional peer dependencies, which are missing'
        );
        expect(status).toBe(1);
    });
});

describe('the installed package, with oxc-parser and magic-string', () => {
    it("mocks a module with hypotes/register, as the README's example does", () => {
        const stdout = node(mocking, [
            '--import',
            'hypotes/register',
            '--test',
            'test/greet.test.ts'
        ]);

        expect(stdout).toContain('ℹ pass 1\n');
        expect(stdout).toContain('ℹ fail 0\n');
    });
});

describe('the installed package, with fast-check', () => {
    it('runs a property with hypotes/fast-check', () => {
        const stdout = node(properties, ['--test', 'test/sort.test.ts']);

        expect(stdout).toContain('ℹ pass 1\n');
        expect(stdout).toContain('ℹ fail 0\n');
    });

    it('passes the execution context with it.prop.withContext', () => {
        const stdout = node(properties, ['--test', 'test/delay.test.ts']);

        expect(stdout).toContain('ℹ pass 1\n');
        expect(stdout).toContain('ℹ fail 0\n');
    });
});
