// The helper every borrowing test uses (test/lib/borrow.js): the one place it looks,
// and the skip reason when the package is not installed.
import './lib/home.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { borrow, moduleRoots } from './lib/borrow.js';
import { realHome } from './lib/home.js';

// The old project's name, built from pieces so no line of this file names it (test/census.test.js holds that).
const OLD = 'pdf' + 'leap';

/** A temp node_modules holding empty `files`; removed when the test `t` ends. */
const mods = (t, ...files) => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-borrow-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	for (const f of files) {
		mkdirSync(join(dir, f, '..'), { recursive: true });
		writeFileSync(join(dir, f), '');
	}
	return dir;
};

test('borrow: a root holding every needed path is found, and skip is false', (t) => {
	const own = mods(t, 'lefthook/bin/index.js');
	assert.deepEqual(borrow(['lefthook/bin/index.js'], [own]), { dir: own, skip: false });
});

test('borrow: a root missing one of several needs is not half-used; the reason names the missing set and the root', (t) => {
	const partial = mods(t, 'oxlint/bin/oxlint');
	const r = borrow(['oxlint/bin/oxlint', '@oxlint/plugins/package.json'], [partial]);
	assert.equal(r.dir, null);
	assert.match(r.skip, /no oxlint\/bin\/oxlint \+ @oxlint\/plugins\/package\.json under /);
	assert.ok(r.skip.includes(partial), r.skip);
});

test('borrow: with nothing installed it skips, naming what and where, and says to npm install', (t) => {
	const a = mods(t);
	const r = borrow(['.bin/vitest', 'typescript/package.json'], [a]);
	assert.equal(r.dir, null);
	assert.match(r.skip, /no \.bin\/vitest \+ typescript\/package\.json under /);
	assert.ok(r.skip.includes(a), r.skip);
	assert.match(r.skip, /npm install in repo-gates/);
	assert.doesNotMatch(r.skip, new RegExp(OLD + '|checkout', 'i'));
});

test("moduleRoots: one root, repo-gates' own node_modules", () => {
	assert.deepEqual(moduleRoots(), [join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules')]);
});

// The name part (no test may mention the old project) is held by test/census.test.js, over every tracked file; this guard keeps the by-hand paths.
test("guard: no test reads the old checkout variable or builds a path to another project's node_modules; they borrow through test/lib/borrow.js", () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const VAR = OLD.toUpperCase() + '_DIR';
	const DEV = 'my' + '-dev';
	// The bare variable name is caught anywhere; the one assertion in skill.test.js that the skill does not declare it is exempt by its own pattern.
	const BY_HAND = new RegExp(`\\b${VAR}\\b|${DEV}/apps/|'${DEV}', 'apps'|${OLD}.{0,3}node_modules`, 'i');
	const EXEMPT = { 'skill.test.js': new RegExp(`^\\tassert\\.ok\\(!declared\\.has\\('${VAR}'\\)`) };
	const hits = [];
	const files = [...readdirSync(here).filter((n) => n.endsWith('.test.js')), ...readdirSync(join(here, 'lib')).map((n) => `lib/${n}`)];
	for (const f of files) {
		readFileSync(join(here, f), 'utf8')
			.split('\n')
			.forEach((line, i) => {
				if (BY_HAND.test(line) && !EXEMPT[f]?.test(line)) hits.push(`test/${f}:${i + 1}: ${line.trim()}`);
			});
	}
	assert.deepEqual(hits, [], `a test names another project or looks for its node_modules by hand; use test/lib/borrow.js instead:\n${hits.join('\n')}`);
});

const npmPath = spawnSync('sh', ['-c', 'command -v npm'], { encoding: 'utf8' }).stdout.trim();
const asdfNpm = existsSync(join(realHome, '.asdf')) && /\/\.asdf\/(.*\/)?shims\/[^/]+$/.test(npmPath);

test(
	'the helper keeps npm working under the temp HOME when the parent has no ASDF_DATA_DIR',
	{ skip: asdfNpm ? false : 'pins the asdf-wrapper npm: the real home has no .asdf or npm on PATH is not under an asdf shims directory' },
	() => {
		const env = { ...process.env };
		for (const k of Object.keys(env)) if (k.startsWith('ASDF_')) delete env[k];
		env.HOME = realHome; // guard:self // this process's HOME is already the temp one; the child plays the developer's shell
		const home = join(dirname(fileURLToPath(import.meta.url)), 'lib', 'home.js');
		const code = `import ${JSON.stringify(home)}; import { execFileSync } from 'node:child_process'; process.stdout.write(execFileSync('npm', ['--version'], { encoding: 'utf8' }));`;
		const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env });
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /^\d+\.\d+\.\d+/);
	},
);

const pyPath = spawnSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
const asdfPy = existsSync(join(realHome, '.tool-versions')) && /\/\.asdf\/(.*\/)?shims\/[^/]+$/.test(pyPath);

test(
	'the helper keeps asdf shims such as python3 resolving under the temp HOME',
	{ skip: asdfPy ? false : 'pins the asdf shim: the real home has no .tool-versions or python3 on PATH is not under an asdf shims directory' },
	(t) => {
		// a scratch cwd, so asdf cannot find the repository's own .tool-versions on its walk up
		const cwd = mods(t);
		const r = spawnSync('python3', ['-c', 'print(1)'], { encoding: 'utf8', env: process.env, cwd });
		assert.equal(r.status, 0, r.stderr);
	},
);

test("a test process leaves nothing in the temp directory, and the next one removes a killed one's root", () => {
	const home = join(dirname(fileURLToPath(import.meta.url)), 'lib', 'home.js');
	const outer = tmpdir();
	const run = (body) =>
		spawnSync(
			process.execPath,
			[
				'--input-type=module',
				'-e',
				`import ${JSON.stringify(home)}; import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'; mkdtempSync(join(tmpdir(), 'x-')); ${body}`,
			],
			{ encoding: 'utf8' },
		);
	const before = readdirSync(outer).sort();
	assert.equal(run("import { execFileSync } from 'node:child_process'; execFileSync('mktemp', ['-d']);").status, 0);
	assert.deepEqual(readdirSync(outer).sort(), before, 'a normal exit left an entry behind');
	assert.equal(run("process.kill(process.pid, 'SIGKILL');").signal, 'SIGKILL');
	assert.equal(readdirSync(outer).length, before.length + 1, 'the killed process should have left its root');
	assert.equal(run('').status, 0);
	assert.deepEqual(readdirSync(outer).sort(), before, 'the next import did not remove the dead root');
});

test('guard: every test file imports ./lib/home.js FIRST, and none sets or drops the isolated home variables', () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const bad = [];
	// An `env: {...}` literal with no spread and no HOME key builds a child's environment from nothing, so the child finds
	// the real home through the password database. Each entry is a file, a fragment of the one line, and why that line is no child's environment.
	const SCRATCH_ENV_OK = [
		['receipts.test.js', 'HOOK_RECEIPTS_CUTOFF: before, PUBLISHED_REF', 'an option of the init() helper, which spreads it over cleanEnv()'],
		['receipts.test.js', "HOOK_RECEIPTS_CUTOFF: 'no-such-rev'", 'an option of the init() helper, which spreads it over cleanEnv()'],
	];
	const usedOk = new Set();
	for (const f of readdirSync(here).filter((n) => n.endsWith('.test.js'))) {
		const lines = readFileSync(join(here, f), 'utf8').split('\n');
		const text = lines.join('\n');
		// Not caught on purpose: os.userInfo().homedir, a literal path or an aliased homedir() are deliberate constructions. Also passing: an `env` built in a variable or by a call, and a literal whose string or comment holds `...` or `HOME:`.
		for (const m of text.matchAll(/\benv:\s*\{/g)) {
			const open = text.indexOf('{', m.index);
			let depth = 0;
			let close = open;
			for (; close < text.length; close++) {
				if (text[close] === '{') depth++;
				else if (text[close] === '}' && --depth === 0) break;
			}
			const body = text.slice(open, close + 1);
			const line = lines[text.slice(0, m.index).split('\n').length - 1];
			if (/\.\.\./.test(body) || /(?<![\w.])HOME\s*[:,}]/.test(body)) continue;
			const ok = SCRATCH_ENV_OK.find(([file, frag]) => file === f && line.includes(frag));
			if (ok) usedOk.add(ok);
			else bad.push(`test/${f}:${text.slice(0, m.index).split('\n').length}: ${line.trim()}  (an environment built from scratch with no HOME)`);
		}
		const first = lines.find((l) => /^import\b/.test(l));
		if (!/^import\s+(['"])\.\/lib\/home\.js\1\s*;?\s*$/.test(first ?? '')) bad.push(`test/${f}: first import is ${JSON.stringify(first)}, not import './lib/home.js'`);
		lines.forEach((line, i) => {
			if (f === 'borrow.test.js' && line.includes('guard:self')) return; // the guard's own pattern lines and the one deliberate real-home child
			const where = `test/${f}:${i + 1}: ${line.trim()}`;
			if (/\b(HOME|XDG_CONFIG_HOME|GIT_CONFIG_GLOBAL|GIT_CONFIG_NOSYSTEM)\b.*(real(?:Home)|homedir\()/.test(line)) bad.push(`${where}  (derived from the real home)`);
			if (/delete\s+[\w.]+\.(HOME|XDG_CONFIG_HOME|GIT_CONFIG_GLOBAL|GIT_CONFIG_NOSYSTEM)\b|\b(HOME|XDG_CONFIG_HOME|GIT_CONFIG_GLOBAL):\s*undefined/.test(line)) bad.push(`${where}  (drops it)`);
			if (/env:\s*\{\s*PATH:/.test(line) && !/\bHOME\b/.test(line)) bad.push(`${where}  (an environment built from scratch with no HOME)`);
		});
	}
	assert.deepEqual(bad, [], `a test file would run bd or git in the developer's home:\n${bad.join('\n')}`);
	for (const ok of SCRATCH_ENV_OK) assert.ok(usedOk.has(ok), `SCRATCH_ENV_OK lists "${ok[1]}" in ${ok[0]} but no such env literal is there`);
});
