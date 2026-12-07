// `repo-gates init --plan-json`: the plan the installer computed, as ONE JSON object on stdout, so the
// setup skill reads facts instead of parsing the report's prose.
//
// Nothing here decides anything. Every value is one the installer already computed to print its report or to
// write a file (the inferred plan is computed once, in lib/infer.js, from those same values): bin/repo-gates.js runs the whole install as a dry run and hands the results to `planJson`.
// A fact that used to live only inside a print statement has a function below (detectedFacts, driftFacts,
// pnpmBuildsBlocked, nodeTypesFiles) that the printer and this object both call; a copy of such a decision
// here would be a second place for it to drift.
//
// Shape (schema 3; test/planjson.test.js and test/choices.test.js hold it):
//   schema, source{version,sha,uncommitted,reason,line}, root,
//   packageManager{name,lockfile,exec,run,lockfiles,managers,declared,yarnPnp}, stack{verdict,reasons},
//   detected{...,tsconfig}, layers{lanes,board,ai,drift,docledger: {flag,on,removable,line?,onDisk{found,marker},prerequisites{met,reason},partsLeftOut}},
//   inferred{lanes,board,ai,drift,docledger: {on,evidence},packages[{id,part,answer,evidence}],flags[]}, hostChoices{file,layers,packages,unused[],unusedWhy{}} (or null),
//   missingPackages[{id,part,layers,packages,command (null on an `after` row),before?,leaves?,then?,needs?,fix?,after?}], hostFiles[{file,status,line,...}], gates[{name,cmd}], notes[]
// A refusal is `{ schema, refusal: { code, message } }` on stdout and exit 1: no plan, nothing written.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LAYER_FLAGS, driftOnDisk } from './layers.js';
import { inferPlan, playwrightRow, removable, unusedPackageAnswers, unusedPackageReasons } from './infer.js';
import { PARSER_GATES, PMS } from './plan.js';
import { sourceLineOf } from './source.js';

export const SCHEMA = 3;

/** What `detected` of the text report names, in its order: the tools the installer looks for in the host. */
export function detectedFacts(d) {
	return {
		biome: d.biome,
		eslint: d.eslint,
		prettier: d.prettier,
		oxfmt: d.oxfmt,
		typescript: d.typescript,
		vitest: d.vitest,
		playwright: d.playwright,
		oxlint: d.oxlintTool,
		lefthook: d.lefthook,
	};
}

/** The one `detected` line of the report: the true names of `detectedFacts`, or `nothing`. */
export const detectedLine = (d) =>
	Object.entries(detectedFacts(d))
		.filter(([, on]) => on)
		.map(([name]) => name)
		.join(', ') || 'nothing';

/**
 * What the drift guard needs and what it leaves out. vitest runs the guard test; `oxc-parser`, at the version
 * the printer is measured against (see driftParserFor in lib/plan.js), is what mirrors, test-clones and
 * type-laundering import. `ratchet` is why those three are in or out: 'ok' or 'no-parser'. Without the parser
 * a gate whose script an earlier install left on disk is `kept` (its row stays, its files are not refreshed);
 * the rest are `leftOut`. `keptFailing` are the kept ones that fail now: all of them, but a script from the payload
 * before the parser (it imports `typescript`) where that typescript still has the JS compiler API. `breakpoints`
 * needs neither.
 */
export function driftFacts(d) {
	const ratchet = d.driftParser.on ? 'ok' : 'no-parser';
	const kept = ratchet === 'ok' ? [] : PARSER_GATES.filter((g) => d.parserGatesKept.includes(g));
	// A kept gate fails now unless it is one that imports `typescript` and this typescript still has the JS compiler API.
	const keptFailing = kept.filter((g) => !(d.parserGatesOnTypescript.includes(g) && d.tsApi.on));
	return { vitest: d.vitest, ratchet, kept, keptFailing, leftOut: ratchet === 'ok' ? [] : PARSER_GATES.filter((g) => !kept.includes(g)) };
}

/** The `pnpm-workspace.yaml` entry that clears ERR_PNPM_IGNORED_BUILDS for lefthook's postinstall. */
export const PNPM_ALLOW_BUILDS = ['allowBuilds:', '  lefthook: false'];

/**
 * Does pnpm refuse to install lefthook here, because pnpm-workspace.yaml has no lefthook key under `allowBuilds`?
 * Only a lefthook key inside the top-level allowBuilds block counts.
 * Understood: CRLF and bare CR line ends (each is one line break), a quoted allowBuilds key.
 * Not understood: anchors, multi-document files, a flow map spread over several lines.
 */
export function pnpmBuildsBlocked(d, root) {
	const wsYml = join(root, 'pnpm-workspace.yaml');
	const wsText = (existsSync(wsYml) ? readFileSync(wsYml, 'utf8') : '').replace(/\r\n?/g, '\n').replace(/(^|[ \t])#.*/gm, '$1');
	const allowBlock = wsText.match(/^(['"]?)allowBuilds\1[ \t]*:.*(?:\n(?:[ \t].*)?)*/m)?.[0] ?? '';
	return d.pm.name === 'pnpm' && !/(^|[\s{,])(['"]?)lefthook\2[ \t]*:/.test(allowBlock);
}

/** The installed TypeScript files that import `node:` modules, when the host is TypeScript; else []. */
export function nodeTypesTests(d, done) {
	return d.typescript ? done.filter((f) => /^tests\/.*\.ts$/.test(f)) : [];
}

/** The same files, when the host is also without node types: the files the `node-types` missing-package row names; else []. */
export const nodeTypesFiles = (d, done) => (d.nodeTypes ? [] : nodeTypesTests(d, done));

/**
 * The hooks owner and the hook-receipts decision, from the values the report's `hooks` line and the install read:
 * `owner` (default, lefthook, bd, other), `action` (what the install does about git hooks), `layout` (bd's, or null),
 * `summary` (the report's line), and `receipts`: `on`, `reason` (why off: no-lefthook-flag, lefthook-not-dependency,
 * commit-msg-block; null when on), `cutoff` (the pinned commit, or null: the gate derives it from the install commit),
 * `publishedRef` (null when off).
 */
export function hooksFacts(hooks, receipts) {
	return {
		owner: hooks.owner,
		action: hooks.action,
		layout: hooks.layout ?? null,
		summary: hooks.summary,
		receipts: { on: receipts.on, reason: receipts.off, cutoff: receipts.on ? receipts.cutoff || null : null, publishedRef: receipts.on ? receipts.publishedRef : null },
	};
}

/**
 * The note-shape host-file row for the pnpm-workspace.yaml entry that clears ERR_PNPM_IGNORED_BUILDS where lefthook is
 * already a dependency (where it is not, the entry is `before` of the missing package). repo-gates never edits the file:
 * it may hold other keys, and what a build script may run is the owner's decision.
 */
export function pnpmWorkspaceEdit(root) {
	const [key, value] = PNPM_ALLOW_BUILDS.map((l) => l.trim().replace(/:$/, ''));
	return {
		file: 'pnpm-workspace.yaml',
		abs: join(root, 'pnpm-workspace.yaml'),
		status: 'note',
		reason: 'repo-gates does not edit it: it may hold other keys, and what a build script may run is yours to decide',
		entry: `\`${key}\` += \`${value}\` (create the file if it is absent)`,
	};
}

/** What the lefthook row of `missingPackages` leaves out, and the one line the setup skill's table prints for it. */
export const HOOKS_INACTIVE = {
	leaves: ['the local git hooks', 'the hook receipts'],
	line: 'the hooks are installed inactive, with no local hook and no receipts, until lefthook is installed',
};

/**
 * Is this a repository the installer supports, and if not, is that a refusal or a stop? The rule the setup skill's old `node -e`
 * held, in code. The reasons are its texts. `refused`: the stack is wrong and nothing is installed. `stop`: the one
 * reason is that no lockfile exists yet, so the owner installs and the run starts over. `supported`: no reason.
 * @param {ReturnType<typeof packageManagerFacts>} pm
 * @param {{ typescriptPackage: boolean, tsconfig: boolean }} d
 */
export function stackVerdict(pm, d) {
	const reasons = [];
	if (pm.yarnPnp) reasons.push('yarn Plug-n-Play host (no node_modules, so plain node and CI cannot import typescript): the owner sets nodeLinker: node-modules in .yarnrc.yml and reinstalls');
	if (pm.managers.length > 1) reasons.push(`lockfiles of more than one package manager are present: ${pm.lockfiles.join(', ')}`);
	if (!d.typescriptPackage) reasons.push('typescript is not a dependency');
	if (!d.tsconfig) reasons.push('no tsconfig.json');
	if (!pm.managers.length) {
		const named = /^(bun|pnpm|yarn|npm)@/.exec(pm.declared ?? '')?.[1];
		reasons.push(
			named
				? `packageManager is ${named} but there is no lockfile yet (repo-gates picks the package manager by lockfile): the owner runs ${named} install, then start over`
				: pm.declared
					? `packageManager is ${pm.declared}, which is not bun, pnpm, yarn or npm, and there is no lockfile: the owner installs with a supported package manager first, then start over`
					: 'no lockfile and no packageManager field: the owner installs with their package manager first, then start over',
		);
	}
	return { verdict: reasons.length ? (reasons.length === 1 && !pm.managers.length ? 'stop' : 'refused') : 'supported', reasons };
}

/**
 * The package manager and what the skill's stack check used to compute with its own `node -e`: every lockfile found (in
 * PMS order), the managers they belong to, the `packageManager` field package.json declares (or null), and whether this is a
 * yarn Plug-n-Play host (a .pnp file and no node_modules: plain node and CI cannot import typescript there).
 */
export function packageManagerFacts(d, root) {
	const lockfiles = PMS.flatMap((p) => p.locks.filter((f) => existsSync(join(root, f))));
	const managers = PMS.filter((p) => p.locks.some((f) => existsSync(join(root, f)))).map((p) => p.name);
	const pnp = ['.pnp.cjs', '.pnp.loader.mjs'].some((f) => existsSync(join(root, f)));
	return {
		name: d.pm.name,
		lockfile: d.lock ?? null,
		exec: d.pm.exec,
		run: d.pm.run,
		lockfiles,
		managers,
		declared: typeof d.pkg.packageManager === 'string' ? d.pkg.packageManager : null,
		yarnPnp: managers.includes('yarn') && pnp && !existsSync(join(root, 'node_modules')),
	};
}

/**
 * @param {object} p  what the installer computed: d, layers (lib/layers.js), drift (on?), source (sourceFacts), root,
 *   gates, hostEdits (HostEdit[]), hostLines (their report lines), missing (entries), notes
 */
export function planJson({ d, root, source, layers, hooks, receipts, drift, gates, hostEdits, hostLines, missing, notes, hostChoices }) {
	const driftNeeds = driftFacts(d);
	const packageManager = packageManagerFacts(d, root);
	// Every row carries its `id` (the package names, what `.repo-gates.json` answers by). Without Playwright the host also lacks
	// the package the lanes layer's e2e parts need.
	const rows = [...missing, ...(d.playwright ? [] : [playwrightRow(d)])].map((m) => ({ id: m.packages.join(' '), ...m }));
	const driftOnDiskAndNeeds = {
		onDisk: driftOnDisk(root),
		prerequisites: { met: driftNeeds.vitest, reason: driftNeeds.vitest ? null : 'vitest not detected: the drift guard is a vitest test and will not run' },
	};
	const {
		layers: inferredLayers,
		packages: inferredPackages,
		flags: inferredFlags,
	} = inferPlan({
		d,
		onDisk: { lanes: layers.detail.lanes.onDisk, board: layers.detail.board.onDisk, ai: layers.detail.ai.onDisk, drift: driftOnDiskAndNeeds.onDisk, docledger: layers.detail.docledger.onDisk },
		boardMissing: layers.boardMissing,
		hostChoices,
		missing: rows,
	});
	return {
		schema: SCHEMA,
		source: { ...source, line: sourceLineOf(source) },
		root,
		packageManager,
		stack: stackVerdict(packageManager, { typescriptPackage: d.typescriptDep, tsconfig: Boolean(d.tsconfig) }),
		hooks: hooksFacts(hooks, receipts),
		detected: {
			...detectedFacts(d),
			bd: d.bd,
			beads: d.beads,
			effect: d.effect,
			typescriptPackage: d.typescriptDep,
			tsconfig: Boolean(d.tsconfig),
			nodeTypes: d.nodeTypes ?? null,
			// The package is there AND this TypeScript loads it (TypeScript 6 does not by default): what the installed tests need.
			nodeTypesLoaded: d.nodeTypesLoad.loaded,
			typescriptCompilerApi: d.tsApi.on,
			// mirrors, test-clones and type-laundering parse with it; true only at the version they are measured against.
			oxcParser: d.driftParser.on,
		},
		layers: {
			lanes: { flag: LAYER_FLAGS.lanes, on: layers.lanes, removable: removable('lanes', layers.detail.lanes.onDisk), ...layers.detail.lanes },
			board: { flag: LAYER_FLAGS.board, on: layers.board, removable: removable('board', layers.detail.board.onDisk), ...layers.detail.board },
			ai: { flag: LAYER_FLAGS.ai, on: layers.ai, removable: removable('ai', layers.detail.ai.onDisk), ...layers.detail.ai },
			drift: {
				flag: LAYER_FLAGS.drift,
				on: drift,
				removable: removable('drift', driftOnDiskAndNeeds.onDisk),
				...driftOnDiskAndNeeds,
				partsLeftOut: driftNeeds.leftOut,
			},
			docledger: { flag: LAYER_FLAGS.docledger, on: layers.docledger, removable: removable('docledger', layers.detail.docledger.onDisk), ...layers.detail.docledger },
		},
		inferred: { ...inferredLayers, packages: inferredPackages, flags: inferredFlags },
		hostChoices: hostChoices ? { ...hostChoices, unused: unusedPackageAnswers(hostChoices, rows), unusedWhy: unusedPackageReasons(hostChoices, rows) } : null,
		missingPackages: rows,
		hostFiles: hostEdits.map((e, i) => ({
			file: e.file,
			status: e.status,
			...(e.status === 'present' ? { what: e.what } : { entry: e.entry }),
			...(e.status === 'note' ? { reason: e.reason } : {}),
			line: hostLines[i],
		})),
		gates: gates.map(({ name, cmd }) => ({ name, cmd })),
		notes,
	};
}

/** A refusal: the installer would exit 1 with nothing written. `code` is for a program, `message` for a person. */
export const refusalJson = (code, message) => ({ schema: SCHEMA, refusal: { code, message: message.trim() } });
