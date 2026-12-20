import { describe, expect, test } from 'vitest';
import { overrideWarnings } from '../src/override-check.ts';

// A pnpm-lock.yaml in the shape pnpm 10 writes, cut to the parts the check
// reads: the overrides block and the package keys.
const lockfile = (overrides: readonly string[], packages: readonly string[]) =>
  [
    "lockfileVersion: '9.0'",
    '',
    'settings:',
    '  autoInstallPeers: true',
    '',
    ...(overrides.length > 0 ? ['overrides:', ...overrides.map((line) => `  ${line}`), ''] : []),
    'importers:',
    '',
    '  .:',
    '    devDependencies:',
    '      fixture:',
    '        specifier: 1.0.0',
    '        version: 1.0.0',
    '',
    'packages:',
    '',
    ...packages.flatMap((key) => [`  ${key}:`, '    resolution: {integrity: sha512-fixture}', '']),
    'snapshots:',
    '',
    ...packages.flatMap((key) => [`  ${key}: {}`, '']),
  ].join('\n');

const OK = 'Override check: no superseded or unneeded overrides.';

describe('overrideWarnings: superseded overrides', () => {
  test('warns on an older range pin that a newer, overlapping pin supersedes (boo-boo-story, 2026-11-20)', () => {
    const lines = overrideWarnings(
      lockfile(
        [
          'fast-uri@>=3.0.0 <3.1.5: 3.1.5',
          'js-yaml@>=4.0.0 <4.3.1: 4.3.1',
          "'fast-uri@^3': 3.1.8",
          "'js-yaml@^4': 4.3.2",
        ],
        ['fast-uri@3.1.8', 'js-yaml@4.3.2'],
      ),
    );
    expect(lines).toEqual([
      '::warning::Override "fast-uri@>=3.0.0 <3.1.5": "3.1.5" is superseded by "fast-uri@^3": "3.1.8". Where their ranges overlap, the older pin can win and resolve an older version. Remove it if the newer pin covers its advisory.',
      '::warning::Override "js-yaml@>=4.0.0 <4.3.1": "4.3.1" is superseded by "js-yaml@^4": "4.3.2". Where their ranges overlap, the older pin can win and resolve an older version. Remove it if the newer pin covers its advisory.',
    ]);
  });

  test('a bare pin for the package supersedes an older range pin', () => {
    const lines = overrideWarnings(
      lockfile(['postcss@<8.5.10: 8.5.10', 'postcss: 8.5.23'], ['postcss@8.5.23']),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"postcss@<8.5.10": "8.5.10" is superseded by "postcss": "8.5.23"');
  });

  test('pins on ranges that do not overlap are both kept', () => {
    expect(
      overrideWarnings(
        lockfile(['undici@^7: 7.30.1', 'undici@^8: 8.12.2'], ['undici@7.30.1', 'undici@8.12.2']),
      ),
    ).toEqual([OK]);
  });

  test('a newer pin on a range that ends where the other starts does not overlap', () => {
    expect(
      overrideWarnings(lockfile(['yaml@<2.8.3: 2.8.3', 'yaml@>=2.8.3 <3: 2.9.1'], ['yaml@2.9.1'])),
    ).toEqual([OK]);
  });

  test('an older value on the wider range is the one warned about, not the newer one', () => {
    const lines = overrideWarnings(
      lockfile(["'tar@^6': 6.2.0", 'tar@>=6.0.0 <6.2.1: 6.2.1'], ['tar@6.2.1']),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"tar@^6": "6.2.0" is superseded by "tar@>=6.0.0 <6.2.1": "6.2.1"');
  });

  test('exact version keys are ranges of one version (agent-ops minimatch pin)', () => {
    expect(
      overrideWarnings(lockfile(['minimatch@11.0.9: 11.0.13'], ['minimatch@11.0.13'])),
    ).toEqual([OK]);
    const lines = overrideWarnings(
      lockfile(['minimatch@11.0.9: 11.0.10', "'minimatch@^11': 11.0.13"], ['minimatch@11.0.13']),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"minimatch@11.0.9": "11.0.10" is superseded');
  });

  test('scoped packages are compared by their full name', () => {
    const lines = overrideWarnings(
      lockfile(
        [
          "'@parcel/watcher@<2.5.2': 2.5.2",
          "'@parcel/watcher@^2': 2.6.0",
          "'@other/watcher@^2': 2.9.0",
        ],
        ['@parcel/watcher@2.6.0', '@other/watcher@2.9.0'],
      ),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      '"@parcel/watcher@<2.5.2": "2.5.2" is superseded by "@parcel/watcher@^2": "2.6.0"',
    );
  });

  test('stays silent on what it cannot read: alias values, || ranges, prereleases, parent selectors', () => {
    expect(
      overrideWarnings(
        lockfile(
          [
            "'@next/eslint-plugin-next>fast-glob': npm:tinyglobby@0.2.17",
            "'katex@^0.16': 0.18.2",
            "'katex@^0.15 || ^0.16': 0.18.0",
            "'semver@^7': 7.5.4-beta.1",
            'semver@<7.5.2: 7.5.2',
            "'fast-glob@^3': 3.3.3",
            "'a>fast-glob@<3.3.0': 3.3.0",
          ],
          ['tinyglobby@0.2.17', 'katex@0.18.2', 'semver@7.5.2', 'fast-glob@3.3.3'],
        ),
      ),
    ).toEqual([OK]);
  });
});

describe('overrideWarnings: unneeded overrides', () => {
  test('warns on an override for a package that is not in the lockfile at all', () => {
    expect(overrideWarnings(lockfile(['left-pad@<1.3.0: 1.3.0'], ['right-pad@1.0.0']))).toEqual([
      '::warning::Override "left-pad@<1.3.0": "1.3.0" names a package that is not in pnpm-lock.yaml. Remove it if nothing needs it.',
    ]);
  });

  test('reads the package under a parent selector, and scoped and peer-suffixed keys', () => {
    expect(
      overrideWarnings(
        lockfile(
          ["'@next/eslint-plugin-next>fast-glob': 3.3.3", "'@vitest/coverage-v8@<5.0.0': 5.1.2"],
          ['fast-glob@3.3.3', "'@vitest/coverage-v8@5.1.2(vitest@5.1.2)'"],
        ),
      ),
    ).toEqual([OK]);
  });

  test("a package named in another package's key is not counted", () => {
    const lines = overrideWarnings(
      lockfile(['vitest@<5.0.0: 5.1.2'], ["'@vitest/coverage-v8@5.1.2(vitest@5.1.2)'"]),
    );
    expect(lines).toEqual([
      '::warning::Override "vitest@<5.0.0": "5.1.2" names a package that is not in pnpm-lock.yaml. Remove it if nothing needs it.',
    ]);
  });
});

describe('overrideWarnings: input it cannot use', () => {
  test('a lockfile with no overrides says so', () => {
    expect(overrideWarnings(lockfile([], ['a@1.0.0']))).toEqual(['Override check: no overrides.']);
  });

  test('a file that is not a lockfile says so, and warns nothing', () => {
    expect(overrideWarnings('not a lockfile')).toEqual(['Override check: no overrides.']);
    expect(overrideWarnings('')).toEqual(['Override check: no overrides.']);
  });

  test('a value is never run or interpreted', () => {
    const lines = overrideWarnings(lockfile(["'evil@<1.0.0': '$(touch pwned)'"], ['evil@1.0.0']));
    expect(lines).toEqual([OK]);
  });
});
