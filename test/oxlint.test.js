// The anti-slop oxlint plugin: it installs only where it can run, it never
// rewrites a config the host already has, and the `slop-check` gate it adds
// goes RED on the defect it exists for, with the rule's own id.
//
// repo-gates installs no dependencies, so a real oxlint run needs an oxlint
// from somewhere. The inversion tests borrow the one in repo-gates' own
// node_modules (symlinked, read-only, no network) and SKIP when there is none,
// which is the case in CI. A skip is not a pass: the count is reported apart.
import './lib/home.js';
import { bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { loadManifest } from '../lib/manifest.js';
import { oxlintLoadsPlugin } from '../lib/oxlint.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'bin', 'repo-gates.js');
const PAYLOAD = join(HERE, '..', 'payload');
const PLUGIN = 'tools/oxlint/anti-slop';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, ...args) => execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const walk = (dir) =>
	readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? walk(p) : [p];
	});

const OXLINT_DEPS = { oxlint: '1.82.0', '@oxlint/plugins': '1.82.0' };

function fixture(devDependencies = OXLINT_DEPS, files = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-oxlint-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'echo ok' }, devDependencies }, null, 2));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	mkdirSync(join(dir, 'src'));
	writeFileSync(join(dir, 'src/ok.ts'), 'export const answer: number = 42;\n');
	for (const [rel, body] of Object.entries(files)) writeFileSync(join(dir, rel), body);
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

// ---------------------------------------------------------------- offline ---

test('oxlint + @oxlint/plugins present: plugin, README, config and the slop-check gate land', () => {
	const dir = fixture();
	const out = run(dir, 'init');
	assert.match(out, /detected\s+.*oxlint/);
	assert.match(out, /slop-check\s+npx oxlint/);
	// No other linter here, so plain oxlint is judged beside the slop check (lib/plan.js plainOxlint).
	assert.match(read(dir, 'scripts/gates.sh'), /NAMES=\(slop-check oxlint-check ci-skips test\)/);
	assert.ok(existsSync(join(dir, PLUGIN, 'index.ts')));
	assert.ok(existsSync(join(dir, PLUGIN, 'rules/no-chained-type-assertions.ts')));
	assert.ok(existsSync(join(dir, PLUGIN, 'shared/dictionary-types.ts')));
	assert.ok(!existsSync(join(dir, PLUGIN, 'effect')), 'the Effect sub-plugin stays out of a repo without effect');
	const readme = read(dir, 'tools/oxlint/README.md');
	assert.doesNotMatch(readme, /@@/, 'placeholders were substituted');
	assert.match(readme, /npx oxlint/);
	const cfg = JSON.parse(read(dir, '.oxlintrc.json'));
	assert.deepEqual(cfg.jsPlugins, [{ name: 'anti-slop', specifier: `./${PLUGIN}/index.ts` }]);
	assert.ok(cfg.ignorePatterns.includes(`${PLUGIN}/**`), 'the vendored plugin is not linted by itself');
});

test('no oxlint: nothing oxlint-shaped is written and there is no slop-check gate', () => {
	const dir = fixture({});
	const out = run(dir, 'init');
	// `^\s*detected`: the report's detected line, not the note that recommends oxlint.
	assert.doesNotMatch(out, /slop-check|tools\/oxlint|oxlintrc|^\s*detected\s.*oxlint/m);
	assert.ok(!existsSync(join(dir, 'tools')));
	assert.ok(!existsSync(join(dir, '.oxlintrc.json')));
});

test('oxlint without @oxlint/plugins: nothing is installed, and the note names the exact package to add', () => {
	const dir = fixture({ oxlint: '^1.82.0' });
	const out = run(dir, 'init');
	assert.match(out, /`@oxlint\/plugins` is not/);
	assert.match(out, /npm i -D --save-exact @oxlint\/plugins@1\.82\.0/);
	assert.doesNotMatch(out, /slop-check\s+npx/);
	assert.ok(!existsSync(join(dir, 'tools')));
	assert.ok(!existsSync(join(dir, '.oxlintrc.json')), 'a config naming an unloadable plugin would break every oxlint run');
});

test('an existing oxlint config that does not load the plugin: never rewritten, slop-check withheld, keys printed', () => {
	const mine = '{\n  // "specifier": "./tools/oxlint/anti-slop/index.ts"\n  "rules": { "no-debugger": "error" }\n}\n';
	for (const name of ['.oxlintrc.json', 'oxlint.config.ts']) {
		const dir = fixture(OXLINT_DEPS, { [name]: mine });
		const out = run(dir, 'init', '--force');
		assert.equal(read(dir, name), mine, `${name} was rewritten`);
		if (name !== '.oxlintrc.json') assert.ok(!existsSync(join(dir, '.oxlintrc.json')), 'a second config was written beside the host one');
		assert.match(out, new RegExp(`${name.replaceAll('.', '\\.')} already exists and does not load the anti-slop plugin`));
		assert.match(out, /`slop-check` gate is WITHHELD/);
		assert.match(out, /once the keys are merged, re-run init: it adds the `slop-check` row/);
		assert.match(out, /"specifier": "\.\/tools\/oxlint\/anti-slop\/index\.ts"/);
		assert.match(out, /"anti-slop\/no-reflect-get": "error"/);
		assert.match(out, /"tools\/oxlint\/anti-slop\/\*\*"/);
		assert.ok(existsSync(join(dir, PLUGIN, 'index.ts')), 'the plugin files still land');
		const names = read(dir, 'scripts/gates.sh')
			.match(/^NAMES=\((.*)\)$/m)[1]
			.split(' ');
		assert.ok(!names.includes('slop-check'), 'a slop-check that runs without the plugin is a green tick for nothing');
		// The host's oxlint is still the host's linter: judged as its own, under a name that claims no plugin.
		assert.deepEqual(names, ['oxlint-check', 'ci-skips', 'test']);
		assert.doesNotMatch(out, /slop-check\s+npx oxlint/);
	}
});

test('an existing oxlint config that already loads the plugin: its rules and plugins left as they are (only `ignorePatterns` entries are inserted into JSON), slop-check present, no merge note', () => {
	const shipped = readFileSync(join(PAYLOAD, '.oxlintrc.json'), 'utf8');
	const asTs = `export default ${shipped.trim()};\n`;
	for (const [name, body] of [
		['.oxlintrc.json', shipped.replace('"off"', '"warn"')],
		['oxlint.config.ts', asTs],
	]) {
		const dir = fixture(OXLINT_DEPS, { [name]: body });
		const out = run(dir, 'init');
		if (name === '.oxlintrc.json') {
			const was = JSON.parse(body);
			const now = JSON.parse(read(dir, name));
			assert.deepEqual({ ...now, ignorePatterns: null }, { ...was, ignorePatterns: null }, `${name}: more than ignorePatterns changed`);
			assert.deepEqual(now.ignorePatterns.slice(0, was.ignorePatterns.length), was.ignorePatterns, "the host's own entries stay first");
			assert.ok(now.ignorePatterns.length > was.ignorePatterns.length, 'the installer paths were added');
		} else {
			assert.equal(read(dir, name), body, `${name} was rewritten`);
		}
		assert.doesNotMatch(out, /WITHHELD|Merge these keys/);
		const names = read(dir, 'scripts/gates.sh')
			.match(/^NAMES=\((.*)\)$/m)[1]
			.split(' ');
		assert.deepEqual(names, ['slop-check', 'oxlint-check', 'ci-skips', 'test']);
	}
});

const SPEC = '{ "name": "anti-slop", "specifier": "./tools/oxlint/anti-slop/index.ts" }';
const GLOBS = '"boundaries/include": ["src/*.ts"], "boundaries/x/**/y": 1';
const LOADS_WITH_GLOBS = `{\n  "settings": { ${GLOBS} },\n  "jsPlugins": [${SPEC}]\n}\n`;

test('oxlintLoadsPlugin reads a json or js config whose strings hold comment markers', () => {
	const rows = [
		['plain JSON with glob strings, plugin loaded', LOADS_WITH_GLOBS, true],
		['plain JSON with glob strings, no plugin', `{ "settings": { ${GLOBS} }, "jsPlugins": [] }`, false],
		['JSONC with a line comment and a block comment', `{\n  // note\n  /* block */\n  "jsPlugins": [${SPEC}]\n}`, true],
		['a line comment after a value', `{ "jsPlugins": [${SPEC}], // trailing\n  "rules": {} }`, true],
		['a URL in $schema', `{ "$schema": "https://example.com/x.json", "jsPlugins": [${SPEC}] }`, true],
		['a string holding /* with no closing */', `{ "a": "/* open", "jsPlugins": [${SPEC}] }`, true],
		['an escaped quote before a /*', `{ "a": "say \\" /* x", "jsPlugins": [${SPEC}] }`, true],
		['a trailing comma (oxlint accepts it)', `{ "jsPlugins": [${SPEC},], }`, true],
		['the plugin named only inside a comment', '{ // "./tools/oxlint/anti-slop/index.ts"\n  "jsPlugins": [] }', false],
		['the plugin as a bare string specifier', '{ "jsPlugins": ["./tools/oxlint/anti-slop/index.ts"] }', true],
		['an empty jsPlugins', '{ "jsPlugins": [] }', false],
		['a config that is not JSON', '{ "jsPlugins": [', false],
	];
	for (const [label, text, want] of rows) {
		const dir = fixture(OXLINT_DEPS, { '.oxlintrc.json': text });
		assert.equal(oxlintLoadsPlugin(dir), want, label);
	}
	assert.equal(oxlintLoadsPlugin(fixture()), true, 'no config at all: init writes one that loads it');
	const ts = `export default {\n  overrides: [{ files: ["src/**/*.ts"] }],\n  jsPlugins: ["./tools/oxlint/anti-slop/index.ts"],\n  ignorePatterns: ["**/dist"],\n};\n`;
	assert.equal(oxlintLoadsPlugin(fixture(OXLINT_DEPS, { 'oxlint.config.ts': ts })), true, 'js config: glob strings must not eat the entry');
	const note = 'export default {\n  // "./tools/oxlint/anti-slop/index.ts"\n  jsPlugins: [],\n};\n';
	assert.equal(oxlintLoadsPlugin(fixture(OXLINT_DEPS, { 'oxlint.config.ts': note })), false, 'js config: a comment is not a load');
});

test('init --dry-run on a host whose json config loads the plugin and holds globs: no merge note, slop-check kept', () => {
	const dir = fixture(OXLINT_DEPS, { '.oxlintrc.json': LOADS_WITH_GLOBS });
	const out = run(dir, 'init', '--dry-run');
	assert.doesNotMatch(out, /does not load the anti-slop plugin|WITHHELD/);
	assert.match(out, /slop-check\s+npx oxlint/);
});

test('an oxlint config that is not JSON: the note says it could not be read, not that the plugin is missing', () => {
	const mine = '{ "rules": {\n';
	const dir = fixture(OXLINT_DEPS, { '.oxlintrc.json': mine });
	const out = run(dir, 'init', '--force');
	assert.equal(read(dir, '.oxlintrc.json'), mine);
	assert.match(out, /could not be read as JSON, so the installer cannot tell/);
	assert.match(out, /`slop-check` gate is WITHHELD/);
	assert.doesNotMatch(out, /does not load the anti-slop plugin/);
	assert.doesNotMatch(out, /slop-check\s+npx oxlint/);
});

test('merging the keys and re-running init adds the withheld gate', () => {
	const dir = fixture(OXLINT_DEPS, { '.oxlintrc.json': '{ "rules": {} }\n' });
	assert.match(run(dir, 'init'), /WITHHELD/);
	assert.doesNotMatch(read(dir, 'scripts/gates.sh'), /slop-check/);
	writeFileSync(join(dir, '.oxlintrc.json'), readFileSync(join(PAYLOAD, '.oxlintrc.json'), 'utf8'));
	const out = run(dir, 'init', '--force');
	assert.doesNotMatch(out, /WITHHELD/);
	assert.match(read(dir, 'scripts/gates.sh'), /NAMES=\(slop-check oxlint-check ci-skips test\)/);
});

test('the Effect sub-plugin lands only with effect as a dependency, and is not registered', () => {
	const dir = fixture({ ...OXLINT_DEPS, effect: '3.0.0' });
	const out = run(dir, 'init');
	assert.ok(existsSync(join(dir, PLUGIN, 'effect/index.ts')));
	assert.ok(existsSync(join(dir, PLUGIN, 'effect/rules/no-service-constructor-imports.ts')));
	assert.match(out, /anti-slop-effect\/no-service-constructor-imports/);
	assert.doesNotMatch(read(dir, '.oxlintrc.json'), /effect/);
});

test('the installer says so when a prerequisite is half-met: unequal pins, no src/', () => {
	const dir = fixture({ oxlint: '1.82.0', '@oxlint/plugins': '1.80.0' });
	rmSync(join(dir, 'src'), { recursive: true });
	const out = run(dir, 'init');
	assert.match(out, /oxlint \(1\.82\.0\) and @oxlint\/plugins \(1\.80\.0\) are not pinned/);
	assert.match(out, /this repo has no\n\s+src\/ directory, so those four check NOTHING/);
});

test('the shipped config names exactly the rules the shipped plugin registers', () => {
	const index = readFileSync(join(PAYLOAD, PLUGIN, 'index.ts'), 'utf8');
	const registered = [...index.matchAll(/^\t\t"([a-z-]+)":/gm)].map((m) => m[1]).sort();
	assert.equal(registered.length, 15);
	const cfg = JSON.parse(readFileSync(join(PAYLOAD, '.oxlintrc.json'), 'utf8'));
	assert.deepEqual(
		Object.keys(cfg.rules).sort(),
		registered.map((r) => `anti-slop/${r}`),
		'every rule has a written-out disposition, and no rule is named that does not ship',
	);
	for (const o of cfg.overrides) {
		for (const r of Object.keys(o.rules)) assert.ok(r in cfg.rules, `override names ${r}, which the plugin does not register`);
	}
	// One rule file per registered rule, and no orphan rule file.
	const ruleFiles = readdirSync(join(PAYLOAD, PLUGIN, 'rules'))
		.map((f) => f.replace(/\.ts$/, ''))
		.sort();
	assert.deepEqual(ruleFiles, registered);
});

test('every relative import in the shipped plugin resolves to a shipped file', () => {
	const files = walk(join(PAYLOAD, PLUGIN));
	let seen = 0;
	for (const f of files) {
		for (const m of readFileSync(f, 'utf8').matchAll(/from\s+"(\.[^"]+)"/g)) {
			seen += 1;
			assert.ok(existsSync(join(dirname(f), m[1])), `${relative(PAYLOAD, f)} imports ${m[1]}, which is not shipped`);
		}
	}
	assert.ok(seen > 15, 'the import scan matched nothing, so it proved nothing');
});

test('the upstream product rule is absent everywhere, and nothing upstream-specific came with the port', () => {
	const shipped = [...walk(join(PAYLOAD, 'tools')), join(PAYLOAD, '.oxlintrc.json'), join(HERE, '..', 'lib', 'oxlint.js')];
	for (const f of shipped) {
		assert.doesNotMatch(readFileSync(f, 'utf8'), /libpdf|\bpdf\b|\bbun run\b/i, relative(join(HERE, '..'), f));
	}
	assert.ok(!shipped.some((f) => /libpdf/.test(f)));
});

test('every shipped oxlint file is a core manifest row, and the gate recipe sits on the plugin entry', () => {
	const rows = loadManifest();
	const ox = rows.filter((r) => r.payload.startsWith('tools/oxlint/') || r.payload === '.oxlintrc.json');
	assert.equal(ox.length, walk(join(PAYLOAD, 'tools')).length + 1);
	for (const r of ox) assert.equal(r.layer, 'core', r.payload);
	const gateRows = ox.filter((r) => r.gate);
	assert.deepEqual(
		gateRows.map((r) => r.payload),
		[`${PLUGIN}/index.ts`],
	);
	assert.match(gateRows[0].prove.expectRed, /anti-slop\(no-chained-type-assertions\)/);
});

// ------------------------------------------------- real oxlint, borrowed ---

const { dir: UPSTREAM_MODULES, skip } = borrow(['oxlint/bin/oxlint', '@oxlint/plugins']);

/** Make `npx oxlint` resolve locally, with no network, the way an installed host would. */
function lendOxlint(dir) {
	mkdirSync(join(dir, 'node_modules/@oxlint'), { recursive: true });
	mkdirSync(join(dir, 'node_modules/.bin'));
	symlinkSync(join(UPSTREAM_MODULES, 'oxlint'), join(dir, 'node_modules/oxlint'));
	symlinkSync(join(UPSTREAM_MODULES, '@oxlint/plugins'), join(dir, 'node_modules/@oxlint/plugins'));
	symlinkSync('../oxlint/bin/oxlint', join(dir, 'node_modules/.bin/oxlint'));
}
// oxlint prints a finding in one of two shapes, chosen by its environment: ONE line,
// `path:1:26: error rule: message`, when an AI-agent variable (AI_AGENT, CLAUDECODE) is
// set, and the graphical report, the rule id first and the path two lines down on its
// `,-[path:1:26]` frame, otherwise (measured on macOS and on Linux). A test that pinned
// the one-line shape passed only when the suite itself ran under an agent. Both shapes
// carry the path and the rule id of the one finding these fixtures plant, in either order.
const ONE_FINDING = (path, rule) => {
	const [p, r] = [path, rule].map((x) => x.replace(/[.()/]/g, '\\$&'));
	return new RegExp(`${p}[\\s\\S]*${r}|${r}[\\s\\S]*${p}`);
};
const gatesOf = (dir) => {
	try {
		return { ok: true, out: execFileSync('bash', ['scripts/gates.sh'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }) };
	} catch (e) {
		return { ok: false, out: `${e.stdout}${e.stderr}` };
	}
};
const commitAll = (dir, msg) => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', msg);
};

test('slop-check inversion: a chained assertion under src/ is RED with the rule id, and green once removed', { skip }, () => {
	const dir = fixture();
	lendOxlint(dir);
	run(dir, 'init');
	commitAll(dir, 'gates');

	const clean = gatesOf(dir);
	assert.ok(clean.ok, clean.out);
	assert.match(clean.out, /slop-check\s+ok/);

	writeFileSync(join(dir, 'src/planted.ts'), 'export const laundered = {} as unknown as number;\n');
	commitAll(dir, 'plant');
	const red = gatesOf(dir);
	assert.ok(!red.ok, 'the gate set passed with a chained assertion in src/');
	assert.match(red.out, /gates FAILED at 'slop-check'/);
	assert.match(red.out, ONE_FINDING('src/planted.ts', 'anti-slop(no-chained-type-assertions)'));

	rmSync(join(dir, 'src/planted.ts'));
	commitAll(dir, 'unplant');
	const green = gatesOf(dir);
	assert.ok(green.ok, green.out);
	assert.match(green.out, /slop-check\s+ok/);
});

test('slop-check inversion for a rule enforced everywhere: Reflect.get outside src/', { skip }, () => {
	const dir = fixture();
	lendOxlint(dir);
	run(dir, 'init');
	writeFileSync(join(dir, 'tool.js'), 'export const read = (o) => Reflect.get(o, "k");\n');
	commitAll(dir, 'plant');
	const red = gatesOf(dir);
	assert.ok(!red.ok);
	assert.match(red.out, ONE_FINDING('tool.js', 'anti-slop(no-reflect-get)'));
	rmSync(join(dir, 'tool.js'));
	commitAll(dir, 'unplant');
	assert.ok(gatesOf(dir).ok);
});

test('a full --all install is green under slop-check: the payload does not trip its own linter', { skip }, () => {
	const dir = fixture({ ...OXLINT_DEPS, effect: '3.0.0' });
	lendOxlint(dir);
	run(dir, 'init', '--all');
	commitAll(dir, 'gates');
	const out = execFileSync(join(dir, 'node_modules/.bin/oxlint'), [], { cwd: dir, encoding: 'utf8' });
	assert.doesNotMatch(out, /anti-slop\(/);
});

test('the Effect sub-plugin loads and fires once registered the way the installer note says', { skip }, () => {
	const dir = fixture({ ...OXLINT_DEPS, effect: '3.0.0' });
	lendOxlint(dir);
	run(dir, 'init');
	const cfg = JSON.parse(read(dir, '.oxlintrc.json'));
	cfg.jsPlugins.push({ name: 'anti-slop-effect', specifier: `./${PLUGIN}/effect/index.ts` });
	cfg.rules['anti-slop-effect/no-service-constructor-imports'] = 'error';
	writeFileSync(join(dir, '.oxlintrc.json'), JSON.stringify(cfg));
	writeFileSync(join(dir, 'src/svc.ts'), 'export const makeThing = (): number => 1;\n');
	writeFileSync(join(dir, 'src/use.ts'), 'import { makeThing } from "./svc.ts";\nexport const t = makeThing();\n');
	assert.throws(
		() => execFileSync(join(dir, 'node_modules/.bin/oxlint'), [], { cwd: dir, stdio: 'pipe' }),
		(e) => ONE_FINDING('src/use.ts', 'anti-slop-effect(no-service-constructor-imports)').test(`${e.stdout}`),
	);
});

test('a jsPlugins that is a string, an object, a number or a boolean (oxlint 1.82.0 rejects the whole file): the note says it is not a list', () => {
	for (const value of ['"./tools/oxlint/anti-slop/index.ts"', '{}', '5', 'true']) {
		const dir = fixture(OXLINT_DEPS, { '.oxlintrc.json': `{ "jsPlugins": ${value} }\n` });
		const out = run(dir, 'init', '--force').replace(/\s+/g, ' ');
		assert.match(out, /`jsPlugins` is not a list, so the installer cannot tell whether it loads the anti-slop plugin, and oxlint itself rejects the file/, value);
		assert.match(out, /`slop-check` gate is WITHHELD/, value);
		assert.doesNotMatch(out, /does not load the anti-slop plugin/, value);
	}
});

// ---------------------------------------------------- host lint ---
// Installed files are plain copies in the payload's style. A host's own oxlint
// config lints them with its own rules, so the note names what to keep out.
// A strict-JSON `.oxlintrc.json` gets the entries inserted (`added` / `WOULD add`); any other config
// gets the same entries as a note (`NOT edited`). Either way the host-files line carries them.
const NOTE = /^ {4}(?:\.oxlintrc\.jsonc?|oxlint\.config\.[cm]?[jt]s): (?:added|WOULD add|NOT edited) /m;
const LINTABLE = /\.[cm]?[jt]sx?$/;
const PLUGIN_GLOB = `${PLUGIN}/**`;
const HOST_RULES = '{ "rules": { "no-debugger": "error" } }\n';
const wroteOf = (out) => [...out.matchAll(/^ {4}\+ (\S+)/gm)].map((m) => m[1]);
/** The entries the note prints, from the lines of quoted strings inside it. */
const entriesOf = (out) => {
	const block = /^ {4}(?:\.oxlintrc\.jsonc?|oxlint\.config\.[cm]?[jt]s): (?:added|WOULD add|NOT edited) .*$(?:\n {6,}\S.*)*/m.exec(out)?.[0] ?? '';
	return [...block.slice(block.indexOf('`ignorePatterns` +=') + 1).matchAll(/"([^"\n]+)"/g)].map((m) => m[1]);
};
/** What the entries must hold for a dry run: its written scripts and tests, and the plugin directory when it lands. */
const wantedFor = (out) => {
	const wrote = wroteOf(out);
	const own = wrote.filter((f) => LINTABLE.test(f) && !f.startsWith('tools/'));
	return [...own, ...(wrote.some((f) => f.startsWith(`${PLUGIN}/`)) ? [PLUGIN_GLOB] : [])];
};
const payloadLintable = () =>
	walk(PAYLOAD)
		.map((p) => relative(PAYLOAD, p).split('\\').join('/'))
		.filter((f) => LINTABLE.test(f) && !f.startsWith('tools/'));

test('a host with its own oxlint config gets the note, and its entries hold every lintable file the run writes', () => {
	const shipped = readFileSync(join(PAYLOAD, '.oxlintrc.json'), 'utf8').replace('"off"', '"warn"');
	const hosts = [
		['.oxlintrc.json', HOST_RULES, false],
		['oxlint.config.ts', 'export default { rules: {} };\n', false],
		['.oxlintrc.json', shipped, true],
	];
	for (const [name, text, loads] of hosts) {
		const dir = fixture(OXLINT_DEPS, { [name]: text });
		const out = run(dir, 'init', '--with-lanes', '--with-drift', '--dry-run');
		assert.match(out, NOTE, name);
		const how = name === 'oxlint.config.ts' ? /NOT edited \(oxlint\.config\.ts is code/ : /: WOULD add `ignorePatterns`/;
		assert.match(out, how, `${name}: a JSON config is edited, code is a note`);
		const entries = entriesOf(out);
		const wanted = wantedFor(out).filter((w) => !(loads && w === PLUGIN_GLOB)); // the shipped config already ignores the plugin
		assert.ok(wanted.length > 5, `a dry run with lanes and drift writes several lintable files: ${wanted.length}`);
		assert.deepEqual(
			wanted.filter((w) => !entries.includes(w)),
			[],
			`${name}: a file the run writes is not covered`,
		);
		// The entries are installer paths only; the ones this run writes are a subset (the rest need a layer or runner this host lacks).
		const known = new Set([...payloadLintable(), PLUGIN_GLOB]);
		assert.deepEqual(
			entries.filter((e) => !known.has(e)),
			[],
			`${name}: an entry that is not an installer path`,
		);
		assert.equal(new Set(entries).size, entries.length, 'no entry twice');
	}
	const bare = run(fixture({ oxlint: '1.82.0' }, { '.oxlintrc.json': HOST_RULES }), 'init', '--dry-run');
	assert.match(bare, NOTE, 'oxlint without @oxlint/plugins: the host config lints the installed files too');
});

test("a host with no oxlint config does not get the note, nor on the re-run where the config is the installer's own", () => {
	assert.match(run(fixture(OXLINT_DEPS, { '.oxlintrc.json': HOST_RULES }), 'init', '--dry-run'), NOTE, 'the same host with a config of its own gets it');
	const dir = fixture();
	assert.doesNotMatch(run(dir, 'init', '--dry-run'), NOTE);
	assert.doesNotMatch(run(dir, 'init'), NOTE);
	assert.ok(existsSync(join(dir, '.oxlintrc.json')), 'the installer wrote the config itself');
	assert.doesNotMatch(run(dir, 'init'), NOTE, 're-run: the config on disk is the one the installer wrote');
});

test('a host config that already holds the entries (exact strings in a JSON config) does not get the note; a glob, a JS config, or one that cannot be read does', () => {
	const entries = entriesOf(run(fixture(OXLINT_DEPS, { '.oxlintrc.json': HOST_RULES }), 'init', '--dry-run'));
	assert.ok(entries.length > 20 && entries.includes(PLUGIN_GLOB), `the first run prints entries: ${entries.length}`);
	const forms = {
		'listed one by one': JSON.stringify({ ignorePatterns: entries }),
		'listed, with a comment and a trailing comma': `{\n // mine\n "ignorePatterns": [${entries.map((e) => `"${e}"`).join(', ')},],\n}\n`,
	};
	for (const [label, text] of Object.entries(forms)) {
		const out = run(fixture(OXLINT_DEPS, { '.oxlintrc.json': text }), 'init', '--dry-run');
		assert.doesNotMatch(out, NOTE, label);
	}
	const globs = JSON.stringify({ ignorePatterns: ['scripts/**', 'tests/', `/${PLUGIN}`] });
	assert.match(run(fixture(OXLINT_DEPS, { '.oxlintrc.json': globs }), 'init', '--dry-run'), NOTE, 'by glob: globs are not judged, the note stays');
	const partial = JSON.stringify({ ignorePatterns: entries.slice(1) });
	assert.match(run(fixture(OXLINT_DEPS, { '.oxlintrc.json': partial }), 'init', '--dry-run'), NOTE, 'one entry missing: the note comes back');
	assert.match(run(fixture(OXLINT_DEPS, { '.oxlintrc.json': '{ "ignorePatterns": [\n' }), 'init', '--dry-run'), NOTE, 'unreadable: the note is printed');
});

test("the host's own files under scripts/ and tests/ are not in the entries, even one named like an installed file", () => {
	const dir = fixture(OXLINT_DEPS, { '.oxlintrc.json': HOST_RULES });
	for (const d of ['scripts', 'scripts/lib', 'tests', 'tests/helpers']) mkdirSync(join(dir, d));
	const own = ['scripts/deploy.mjs', 'scripts/lib/util.mjs', 'tests/app.test.ts', 'tests/helpers/db.ts', 'scripts/check-ci-skips.mjs'];
	for (const f of own) writeFileSync(join(dir, f), 'export const x = 1;\n');
	const out = run(dir, 'init', '--dry-run');
	const entries = entriesOf(out);
	assert.match(out, NOTE);
	assert.ok(entries.length > 20, 'the installer files still have entries');
	assert.deepEqual(
		entries.filter((e) => own.includes(e)),
		[],
		'a host file is listed',
	);
	assert.deepEqual(
		entries.filter((e) => /[*?]/.test(e) && e !== PLUGIN_GLOB),
		[],
		"a glob would take in the host's own files",
	);
	assert.ok(!wroteOf(out).includes('scripts/check-ci-skips.mjs'), "the host's same-named file is kept, not written");
});

// ---------------------------------------------------- host lint: real runs ---
// The dry-run tests above see an empty host. A real run copies a few files
// before the oxlint plan runs, and a re-run finds every installed file on disk.
const LAYERS = ['--with-lanes', '--with-drift'];
const TS_CONFIG = "export default { rules: { 'no-debugger': 'error' } };\n";
/** A host with its own oxlint config and a `.beads/` dir, so the board layer lands as on a real host. */
const lintHost = (config = HOST_RULES, name = '.oxlintrc.json') => {
	const dir = fixture(OXLINT_DEPS, { [name]: config });
	mkdirSync(join(dir, '.beads'));
	return dir;
};
const missingFrom = (out, entries) => wantedFor(out).filter((w) => !entries.includes(w));

test('fix a: a REAL init covers every lintable file in its own wrote: list', { skip: bdSkip() }, () => {
	const out = run(lintHost(), 'init', ...LAYERS, '--with-board');
	assert.match(out, NOTE);
	assert.ok(wantedFor(out).length > 15, `a real run with lanes and drift writes many lintable files: ${wantedFor(out).length}`);
	assert.ok(wroteOf(out).includes('scripts/lib/gate-names.mjs'), 'the file the installer copies before the oxlint plan is in the list');
	assert.deepEqual(missingFrom(out, entriesOf(out)), [], 'a file the run wrote is not covered by the note');
});

test('fix b: the dry run prints the entries the real run prints', () => {
	const real = entriesOf(run(lintHost(), 'init', ...LAYERS));
	const dry = entriesOf(run(lintHost(), 'init', ...LAYERS, '--dry-run'));
	assert.ok(real.length > 15, `the real run prints entries: ${real.length}`);
	assert.deepEqual(real, dry);
});

test('fix c: a re-run before a config the installer cannot edit is edited lists every installed lintable file again; a JSON config the first run edited says present', () => {
	const dir = lintHost(TS_CONFIG, 'oxlint.config.ts');
	const first = run(dir, 'init', ...LAYERS);
	const again = run(dir, 'init', ...LAYERS);
	assert.match(again, NOTE, "re-run: the config is still the host's own and the files are still not in it");
	assert.deepEqual(missingFrom(first, entriesOf(again)), [], "a file the first run installed is missing from the re-run's note");
	assert.deepEqual(entriesOf(again), entriesOf(first));
	const json = lintHost();
	run(json, 'init', ...LAYERS);
	assert.match(run(json, 'init', ...LAYERS), /^ {4}\.oxlintrc\.json: present \(\d+ installer paths already in ignorePatterns\)$/m);
});

test('fix d: installed and committed without the config edit (a config the installer cannot edit): the note lists every installed lintable file', () => {
	const dir = lintHost(TS_CONFIG, 'oxlint.config.ts');
	const first = run(dir, 'init', ...LAYERS);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install');
	for (const f of wantedFor(first).filter((w) => w !== PLUGIN_GLOB)) git(dir, 'cat-file', '-e', `HEAD:${f}`); // every one is tracked at HEAD now
	const again = run(dir, 'init', ...LAYERS);
	assert.deepEqual(missingFrom(first, entriesOf(again)), [], "tracked at HEAD is not the same as the host's own");
	assert.deepEqual(entriesOf(again), entriesOf(first));
});

test("fix d2: a file the host committed at a payload path stays the host's on a real run; a host with no commit yet does not crash", () => {
	const dir = fixture(OXLINT_DEPS, { '.oxlintrc.json': HOST_RULES });
	mkdirSync(join(dir, 'scripts'));
	writeFileSync(join(dir, 'scripts/check-mirrors.mjs'), 'export const mine = 1;\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'own file');
	const out = run(dir, 'init', ...LAYERS);
	assert.ok(entriesOf(out).length > 15 && !entriesOf(out).includes('scripts/check-mirrors.mjs'), "the host's own file is not an entry");
	const bare = mkdtempSync(join(tmpdir(), 'repo-gates-oxlint-'));
	writeFileSync(join(bare, 'package.json'), JSON.stringify({ name: 'fx', type: 'module', devDependencies: OXLINT_DEPS }));
	writeFileSync(join(bare, '.oxlintrc.json'), HOST_RULES);
	git(bare, 'init', '-q');
	assert.match(run(bare, 'init', '--dry-run'), NOTE, 'no HEAD yet: the note is printed');
});

test('fix e: an entry counts as covered only as an exact string in a JSON array with no later negation; globs are not judged', () => {
	const notes = (ignorePatterns) => entriesOf(run(lintHost(JSON.stringify({ ignorePatterns })), 'init', ...LAYERS, '--dry-run'));
	const all = entriesOf(run(lintHost(), 'init', ...LAYERS, '--dry-run'));
	const mirrors = 'scripts/check-mirrors.mjs';
	assert.ok(all.includes(mirrors) && all.includes('tests/drift-referents.test.ts'));
	assert.deepEqual(notes(all), [], 'the exact strings, no negation: no note');
	assert.deepEqual(notes([...all, '!x']), all, 'a `!` element after them: every entry comes back');
	assert.deepEqual(notes([...all, `!${mirrors}`]), all);
	assert.deepEqual(notes([`!${mirrors}`, ...all]), [], 'a `!` before the entries does not undo them');
	assert.deepEqual(notes(['scripts/**', 'tests/']), all, 'globs are not judged');
	assert.deepEqual(notes(['./scripts/**']), all);
	assert.deepEqual(notes(['scripts/**/']), all, 'scripts/**/ leaves the top-level scripts linted');
	assert.deepEqual(notes(['scripts/**', `!${mirrors}`]), all);
	assert.deepEqual(notes(all.slice(1)), [all[0]], 'some entries only: exactly the others are listed');
	const ts = (list) => `export default { ignorePatterns: [${list.map((e) => `'${e}'`).join(', ')}] };\n`;
	const jsNotes = (text) => entriesOf(run(fixture(OXLINT_DEPS, { 'oxlint.config.ts': text }), 'init', ...LAYERS, '--dry-run'));
	assert.deepEqual(jsNotes(ts(all)), all, 'a js config cannot be read: every entry is printed even when its array holds them');
	const files = `export default { overrides: [{ files: [${all.map((e) => `'${e}'`).join(', ')}], rules: { 'no-console': 'off' } }] };\n`;
	assert.deepEqual(jsNotes(files), all, 'the paths in overrides[].files are not an ignore');
	assert.match(run(lintHost(), 'init', ...LAYERS, '--dry-run').replace(/\s+/g, ' '), /edited or reformatted since the install is not listed/);
});
