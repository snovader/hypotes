// The package as its users install it: the packed tarball, installed with npm
// in projects outside the repository, which Node runs without the
// repository's conditions. One project has none of the optional peer
// dependencies, as `npm install --save-dev hypotes` leaves it, and the other
// the two that `hypotes/register` mocks modules with. `yarn test:consumer`
// runs this, apart from the other tests, after `yarn pack:all`, or in CI on
// the tarball that the Pack job packed, which is the one that a release
// publishes.
import {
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
import { npm, run, type Result } from '@snovader/pack';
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

/** The optional peer dependencies that `vi.mock()` needs */
const MOCK_PEERS = ['oxc-parser', 'magic-string'];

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

/** Runs Node in a consumer, with plain Node's options, to its end */
function node(consumer: string, args: string[]): Result {
    return run(process.execPath, args, { cwd: consumer, env: ENVIRONMENT });
}

/**
 * Creates a consumer, a project of its own with the tests above, that
 * installs the tarball and other packages with npm, as a user installs them,
 * without install scripts
 */
function createConsumer(name: string, packages: string[]): string {
    const consumer = join(sandbox, name);
    mkdirSync(join(consumer, 'src'), { recursive: true });
    mkdirSync(join(consumer, 'test'));

    const files = {
        'package.json': `${JSON.stringify({ private: true, type: 'module' })}\n`,
        'name.txt': 'Grace\n',
        'src/greet.ts': GREET,
        'test/greet.test.ts': GREET_TEST,
        'test/sum.test.ts': SUM_TEST
    };
    for (const [file, text] of Object.entries(files)) {
        writeFileSync(join(consumer, file), text);
    }

    const install = npmIn(consumer, [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--package-lock=false',
        ...packages
    ]);
    if (install.status !== 0) {
        throw new Error(
            `npm install exited with ${install.status}:\n${install.stdout}${install.stderr}`
        );
    }

    return consumer;
}

/** The consumer without the optional peer dependencies */
let plain: string;

/** The consumer with those that `vi.mock()` needs */
let mocking: string;

// In a hook, rather than as the module loads, so that the `afterAll` above
// removes the consumers' directory where the tarball is missing or an
// installation fails too
beforeAll(() => {
    const tarball = packedTarball();

    plain = createConsumer('plain', [tarball]);
    mocking = createConsumer('mocking', [
        tarball,
        ...MOCK_PEERS.map(peer => `${peer}@${manifest.devDependencies[peer]}`)
    ]);
});

describe('the installed package, without its optional peer dependencies', () => {
    it("resolves each entry point to its bundle in the consumer's node_modules", () => {
        const subpaths = Object.keys(manifest.exports);
        const { status, stdout, stderr } = node(plain, [
            '--input-type=module',
            '--eval',
            'for (const specifier of process.argv.slice(1)) console.log(import.meta.resolve(specifier));',
            ...subpaths.map(subpath => `${manifest.name}${subpath.slice(1)}`)
        ]);

        // By the repository's condition for the bundle, which the bundle's
        // tests import each entry point by, rather than by `publishConfig`,
        // which Yarn wrote the installed exports from: an entry point that it
        // names another's file for would resolve to what it names
        const installed = join(plain, 'node_modules', manifest.name);
        const bundled = subpaths.map(
            subpath =>
                pathToFileURL(
                    join(installed, manifest.exports[subpath]['hypotes-dist'])
                ).href
        );
        expect(stderr).toBe('');
        expect(status).toBe(0);
        expect(stdout.trimEnd().split(/\r?\n/)).toStrictEqual(bundled);
    });

    it("runs the quick start's test with node --test", () => {
        const { status, stdout } = node(plain, ['--test', 'test/sum.test.ts']);

        expect(stdout).toContain('ℹ pass 2\n');
        expect(stdout).toContain('ℹ fail 0\n');
        expect(status).toBe(0);
    });

    it('runs the test with the hypotes command, through its preload and reporter', () => {
        const { status, stdout } = npmIn(plain, [
            'exec',
            '--offline',
            '--no',
            '--',
            'hypotes',
            'test/sum.test.ts'
        ]);

        expect(stdout).toMatch(/Tests +2 passed \(2\)/);
        expect(status).toBe(0);
    });

    it('says which peer dependencies vi.mock() needs', () => {
        const { status, stdout, stderr } = node(plain, [
            '--import',
            'hypotes/register',
            '--test',
            'test/greet.test.ts'
        ]);

        expect(stdout + stderr).toContain(
            'hypotes/register hoists vi.mock() with oxc-parser and magic-string, its optional peer dependencies, which are missing'
        );
        expect(status).toBe(1);
    });
});

describe('the installed package, with oxc-parser and magic-string', () => {
    it("mocks a module with hypotes/register, as the README's example does", () => {
        const { status, stdout } = node(mocking, [
            '--import',
            'hypotes/register',
            '--test',
            'test/greet.test.ts'
        ]);

        expect(stdout).toContain('ℹ pass 1\n');
        expect(stdout).toContain('ℹ fail 0\n');
        expect(status).toBe(0);
    });
});
