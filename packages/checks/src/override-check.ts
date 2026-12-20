/**
 * Warnings for pnpm overrides that no longer do their job (neibaur-labs/agent-ops#325).
 *
 * It reads only pnpm-lock.yaml: the `overrides` block that pnpm copies there,
 * and the package keys. Two cases, each a warning and never a failure:
 *
 * - superseded: an older pin on a range that overlaps a newer pin for the same
 *   package. Where the ranges overlap, the older pin can win and resolve an
 *   older version (boo-boo-story, 2026-11-20).
 * - unneeded: an override for a package that is not in the lockfile at all.
 *
 * A static read cannot tell whether a parent still asks for a version an
 * override replaces, so anything it cannot read (alias values, `||` ranges,
 * prereleases, parent selectors in the superseded case) is left alone: the
 * check errs toward silence.
 */

type Version = readonly [number, number, number];

interface Bound {
  readonly version: Version;
  readonly inclusive: boolean;
}

/** A version range as one interval; `upper` null means no upper bound. */
interface Interval {
  readonly lower: Bound;
  readonly upper: Bound | null;
}

interface Override {
  readonly key: string;
  readonly value: string;
  /** The package the override applies to (after any parent selector). */
  readonly name: string;
  /** True when the key has a parent selector (`parent>child`). */
  readonly nested: boolean;
  /** The key's range, or null when it cannot be read. */
  readonly range: Interval | null;
  /** The lowest version the value resolves to, or null when it cannot be read. */
  readonly target: Version | null;
}

interface Readable extends Override {
  readonly range: Interval;
  readonly target: Version;
}

const ZERO: Version = [0, 0, 0];
const EVERYTHING: Interval = { lower: { version: ZERO, inclusive: true }, upper: null };

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** A plain release version: one to three numeric parts, no prerelease or build. */
function parseVersion(text: string): Version | null {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(text.trim());
  if (match === null) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function unquote(text: string): string {
  const t = text.trim();
  const q = t[0];
  if (t.length >= 2 && (q === "'" || q === '"') && t.endsWith(q)) return t.slice(1, -1);
  return t;
}

function caret([major, minor, patch]: Version): Interval {
  const upper: Version =
    major > 0 ? [major + 1, 0, 0] : minor > 0 ? [0, minor + 1, 0] : [0, 0, patch + 1];
  return {
    lower: { version: [major, minor, patch], inclusive: true },
    upper: { version: upper, inclusive: false },
  };
}

function tilde(v: Version): Interval {
  return {
    lower: { version: v, inclusive: true },
    upper: { version: [v[0], v[1] + 1, 0], inclusive: false },
  };
}

function tighterLower(a: Bound, b: Bound): Bound {
  const d = compare(a.version, b.version);
  if (d !== 0) return d > 0 ? a : b;
  return a.inclusive ? b : a;
}

function tighterUpper(a: Bound | null, b: Bound | null): Bound | null {
  if (a === null) return b;
  if (b === null) return a;
  const d = compare(a.version, b.version);
  if (d !== 0) return d < 0 ? a : b;
  return a.inclusive ? b : a;
}

/**
 * One comparator (`>=1.2.3`, `<2`, `^1.2`, `~1.2.3`, `1.2.3`) as an interval.
 * A partial version is read with zeros only where semver means the same
 * (`>=1.2`, `<1.2`, `~1.2`, `^1.2`); `>1.2`, `<=1.2`, `1.2` and `^0.x` mean
 * more than that, so they are not read.
 */
function parseComparator(text: string): Interval | null {
  const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(text);
  const raw = match?.[2] ?? '';
  const version = parseVersion(raw);
  if (match === null || version === null) return null;
  const partial = raw.replace(/^v/, '').split('.').length < 3;
  const op = match[1] ?? '=';
  if (partial && (op === '>' || op === '<=' || op === '=' || (op === '^' && version[0] === 0))) {
    return null;
  }
  switch (match[1]) {
    case '>=':
      return { lower: { version, inclusive: true }, upper: null };
    case '>':
      return { lower: { version, inclusive: false }, upper: null };
    case '<':
      return { lower: EVERYTHING.lower, upper: { version, inclusive: false } };
    case '<=':
      return { lower: EVERYTHING.lower, upper: { version, inclusive: true } };
    case '^':
      return caret(version);
    case '~':
      return tilde(version);
    default:
      return { lower: { version, inclusive: true }, upper: { version, inclusive: true } };
  }
}

/** Comparators joined by spaces, all of which must hold; null when unreadable. */
function parseRange(text: string): Interval | null {
  const t = text.trim();
  if (t === '' || t === '*' || t === 'x') return EVERYTHING;
  if (t.includes('||') || t.includes(' - ')) return null;
  let interval: Interval = EVERYTHING;
  for (const part of t.split(/\s+/)) {
    const next = parseComparator(part);
    if (next === null) return null;
    interval = {
      lower: tighterLower(interval.lower, next.lower),
      upper: tighterUpper(interval.upper, next.upper),
    };
  }
  return interval;
}

function overlaps(a: Interval, b: Interval): boolean {
  const lower = tighterLower(a.lower, b.lower);
  const upper = tighterUpper(a.upper, b.upper);
  if (upper === null) return true;
  const d = compare(lower.version, upper.version);
  return d < 0 || (d === 0 && lower.inclusive && upper.inclusive);
}

/** Splits `name@range` at the `@` that is not a scope's leading one. */
function splitSelector(selector: string): { name: string; range: string } {
  const at = selector.indexOf('@', 1);
  if (at === -1) return { name: selector, range: '' };
  return { name: selector.slice(0, at), range: selector.slice(at + 1) };
}

/**
 * The selector a key applies to. A `>` starts a child selector only when a
 * package name follows it (a letter or a scope's `@`); `>=1.0.0` and `>1` are
 * range comparators.
 */
function lastSelector(key: string): { selector: string; nested: boolean } {
  let start = 0;
  for (let i = 1; i < key.length; i += 1) {
    if (key[i] === '>' && key[i - 1] !== '@' && /[A-Za-z@]/.test(key[i + 1] ?? '')) {
      start = i + 1;
    }
  }
  return { selector: key.slice(start), nested: start > 0 };
}

function parseOverride(key: string, value: string): Override {
  const { selector, nested } = lastSelector(key);
  const { name, range } = splitSelector(selector);
  return {
    key,
    value,
    name,
    nested,
    range: parseRange(range),
    target: parseVersion(value.replace(/^[\^~]/, '')),
  };
}

/** A top-level section of the lockfile: the lines under `<name>:` until the next one. */
function section(lines: readonly string[], name: string): readonly string[] {
  const start = lines.indexOf(`${name}:`);
  if (start === -1) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !line.startsWith(' ')) break;
    out.push(line);
  }
  return out;
}

/** Splits a `  key: value` line, where the key may be quoted. */
function splitEntry(line: string): { key: string; value: string } | null {
  const t = line.trim();
  const q = t[0];
  const end = q === "'" || q === '"' ? t.indexOf(q, 1) + 1 : t.indexOf(':');
  if (end <= 0 || t[end] !== ':') return null;
  return { key: unquote(t.slice(0, end)), value: unquote(t.slice(end + 1)) };
}

function readOverrides(lines: readonly string[]): readonly Override[] {
  const overrides: Override[] = [];
  for (const line of section(lines, 'overrides')) {
    const entry = /^ {2}\S/.test(line) ? splitEntry(line) : null;
    if (entry !== null) overrides.push(parseOverride(entry.key, entry.value));
  }
  return overrides;
}

/** The package names under `packages:`, from keys such as `name@1.0.0(peer@2)`. */
function packageNames(lines: readonly string[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const line of section(lines, 'packages')) {
    if (!/^ {2}\S/.test(line) || !line.trimEnd().endsWith(':')) continue;
    const key = unquote(line.trim().slice(0, -1));
    names.add(splitSelector(key.replace(/\(.*$/, '')).name);
  }
  return names;
}

const readable = (o: Override): o is Readable => !o.nested && o.range !== null && o.target !== null;

const show = (o: Override) => `"${o.key}": "${o.value}"`;

/** The lines to print: one `::warning::` per finding, or one line that says there are none. */
export function overrideWarnings(lockfile: string): readonly string[] {
  const lines = lockfile.split(/\r?\n/);
  const overrides = readOverrides(lines);
  if (overrides.length === 0) return ['Override check: no overrides.'];

  const warnings: string[] = [];
  const pins = overrides.filter(readable);
  for (const older of pins) {
    const newer = pins.find(
      (other) =>
        other !== older &&
        other.name === older.name &&
        compare(other.target, older.target) > 0 &&
        overlaps(other.range, older.range),
    );
    if (newer !== undefined) {
      warnings.push(
        `::warning::Override ${show(older)} is superseded by ${show(newer)}. Where their ranges overlap, the older pin can win and resolve an older version. Remove it if the newer pin covers its advisory.`,
      );
    }
  }

  const present = packageNames(lines);
  for (const o of overrides) {
    // Only a value that is a version: an alias (`npm:`), a removal (`-`), a
    // link or file, or a reference replaces the package, so it is gone.
    if (o.target !== null && !present.has(o.name)) {
      warnings.push(
        `::warning::Override ${show(o)} names a package that is not in pnpm-lock.yaml. Remove it if nothing needs it.`,
      );
    }
  }

  return warnings.length > 0 ? warnings : ['Override check: no superseded or unneeded overrides.'];
}
