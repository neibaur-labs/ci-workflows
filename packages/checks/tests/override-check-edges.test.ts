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

// From the local review of the first cut: values that remove or relink a
// package, and partial versions that a zero pad would read too tight.
describe('overrideWarnings: values that are not a version', () => {
  test.each(['-', 'link:../vendor/foo', 'file:./foo.tgz', '$foo'])(
    'does not call an override with value %s unneeded',
    (value) => {
      expect(overrideWarnings(lockfile([`foo: '${value}'`], ['bar@1.0.0']))).toEqual([OK]);
    },
  );
});

describe('overrideWarnings: partial versions', () => {
  test.each([
    ['>1.2', '1.2.5'],
    ['<=1.2', '1.2.9'],
    ['1.2', '1.2.9'],
    ['^0.0', '0.0.9'],
  ])('stays silent on the key range %s, which a zero pad reads too tight', (range, value) => {
    // Read with a zero pad, these overlap the newer pin's range; read as
    // semver, they do not, so nothing may be said.
    expect(
      overrideWarnings(
        lockfile(
          [
            `'lib@${range}': ${value}`,
            "'lib@>=1.3.0 <1.3.1': 1.3.0",
            "'lib@>=0.0.1 <0.0.2': 0.0.1",
          ],
          ['lib@1.3.0'],
        ),
      ).filter((line) => line.includes(`"lib@${range}"`)),
    ).toEqual([]);
  });

  test('a partial version that a zero pad reads correctly still counts', () => {
    const lines = overrideWarnings(
      lockfile(["'lib@>=1.2 <1.3': 1.2.1", "'lib@^1': 1.4.0"], ['lib@1.4.0']),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"lib@>=1.2 <1.3": "1.2.1" is superseded by "lib@^1": "1.4.0"');
  });
});
