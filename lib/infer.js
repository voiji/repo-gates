// The plan the installer would infer from the repository, and the host's own answers to it.
//
// ONE place decides which layers an owner who answers nothing gets, and why. `init --plan-json` carries the result as
// `inferred`; the setup skill shows it and asks one question. The skill has no copy of these rules, so a skill and an
// installer cannot disagree about what "inferred" means (test/choices.test.js pins every rule below, and runs the
// flag list it hands back through --dry-run).
//
// The rules (the table of the brief, owner-approved 2026-12-03):
//   lanes  on when Playwright is detected         evidence: its config file, or the @playwright/test dependency
//   board  on when `.beads/` exists in the host   evidence: `.beads/`; and only where `bd` is on the PATH
//   ai     on when CLAUDE.md or `.claude/` exists evidence: the path found
//   drift  on when vitest is detected             evidence: its config file, or the vitest dependency
// A layer already on disk is on, with its marker file as the evidence: a re-run keeps it whatever is said here. Nothing
// is inferred on whose prerequisite is not met. The host's `.repo-gates.json` (below) answers over a rule.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LAYER_FLAGS, NEEDS_PLAYWRIGHT } from './layers.js';
import { addCommand } from './pkg-json.js';
import { boardFor } from './plan.js';

/** The host file an owner may commit to answer the inference once: layer on or off, each missing package install, skip or self. */
export const HOST_CHOICES_FILE = '.repo-gates.json';
export const LAYER_ANSWERS = ['on', 'off'];
/** `install`: the skill runs the row's command. `skip`: the part it brings back stays out. `self`: the owner adds it. */
export const PACKAGE_ANSWERS = ['install', 'skip', 'self'];

const LAYERS = Object.keys(LAYER_FLAGS);
/** The layers a re-run keeps from disk whatever the flags say (lib/layers.js); drift is never kept, so an answer of `off` holds for it. */
const KEPT_FROM_DISK = ['lanes', 'board', 'ai'];

/** Can the owner take this layer out of the plan? Not one the installer keeps from disk: it never removes a layer. */
export const removable = (name, onDisk) => !(KEPT_FROM_DISK.includes(name) && onDisk.found);

/**
 * Read the host's `.repo-gates.json`. Only `--plan-json` calls this: a plain install never reads the file.
 * @returns {{ choices: null | { file: string, layers: Record<string, string>, packages: Record<string, string> }, error: null | { code: string, message: string } }}
 *   no file: `choices` is null. A file that is not JSON, or holds a key or a value this does not know: `error`.
 */
export function readHostChoices(root) {
	const path = join(root, HOST_CHOICES_FILE);
	if (!existsSync(path)) return { choices: null, error: null };
	const bad = (code, why) => ({ choices: null, error: { code, message: `${HOST_CHOICES_FILE}: ${why}` } });
	let value;
	try {
		value = JSON.parse(readFileSync(path, 'utf8'));
	} catch (e) {
		return bad('host-choices-unreadable', `not valid JSON (${e.message}). Fix it or delete it; a plain \`init\` never reads it.`);
	}
	const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
	if (!isObject(value)) return bad('host-choices-invalid', 'must be a JSON object with `layers` and `packages` keys.');
	for (const k of Object.keys(value)) if (!['layers', 'packages'].includes(k)) return bad('host-choices-invalid', `unknown key \`${k}\`; the keys are \`layers\` and \`packages\`.`);
	const layers = value.layers ?? {};
	const packages = value.packages ?? {};
	if (!isObject(layers)) return bad('host-choices-invalid', '`layers` must be an object of layer name to `on` or `off`.');
	if (!isObject(packages)) return bad('host-choices-invalid', '`packages` must be an object of package name to `install`, `skip` or `self`.');
	for (const [name, answer] of Object.entries(layers)) {
		if (!LAYERS.includes(name)) return bad('host-choices-invalid', `unknown layer \`${name}\` in \`layers\`; the layers are ${LAYERS.map((l) => `\`${l}\``).join(', ')}.`);
		if (!LAYER_ANSWERS.includes(answer)) return bad('host-choices-invalid', `layer \`${name}\` is ${JSON.stringify(answer)}; the answers are \`on\` and \`off\`.`);
	}
	for (const [name, answer] of Object.entries(packages)) {
		if (!PACKAGE_ANSWERS.includes(answer)) return bad('host-choices-invalid', `package \`${name}\` is ${JSON.stringify(answer)}; the answers are ${PACKAGE_ANSWERS.map((a) => `\`${a}\``).join(', ')}.`);
	}
	return { choices: { file: HOST_CHOICES_FILE, layers: { ...layers }, packages: { ...packages } }, error: null };
}

/**
 * The missing-package row for Playwright (owner ruling 2026-12-04): the lanes layer's e2e parts need it. `leaves` is the
 * list the lanes layer's own line names (NEEDS_PLAYWRIGHT, lib/layers.js), not a second list.
 * @param {{ pm: { name: string, exec: string } }} d
 */
export function playwrightRow(d) {
	return {
		part: 'lanes',
		layers: ['lanes'],
		packages: ['@playwright/test'],
		command: addCommand(d.pm, ['@playwright/test']),
		leaves: NEEDS_PLAYWRIGHT,
		then: { command: `${d.pm.exec} playwright install`, note: 'downloads the browsers: a few hundred MB' },
		needs: 'the host still needs a Playwright config and specs before the red-arms gate leaves skip',
	};
}

/**
 * The inferred plan, from facts the installer already holds. Pure: it reads nothing but its argument.
 * @param {object} f
 * @param {object} f.d  detect()'s answer: playwright, playwrightWhy, vitest, vitestWhy, beads, bd, claudeMd, claudeDir
 * @param {Record<string, { found: boolean, marker: string }>} f.onDisk  per layer, as the plan's `onDisk` says
 * @param {string[]} f.boardMissing  what the board layer lacks (`bd` on the PATH, a `.beads` directory): empty when its prerequisites hold
 * @param {null | { file: string, layers: Record<string, string>, packages: Record<string, string> }} f.hostChoices
 * @param {{ id: string }[]} f.missing  the plan's missing-package rows
 * @returns {{ layers: Record<string, { on: boolean, evidence: string }>, packages: { id: string, part: string, answer: string, evidence: string }[], flags: string[] }}
 *   (`init --plan-json` carries it as `inferred`: each layer beside `packages` and `flags`)
 */
export function inferPlan({ d, onDisk, boardMissing, hostChoices, missing }) {
	const rule = {
		lanes: d.playwright ? { on: true, evidence: d.playwrightWhy } : { on: false, evidence: 'Playwright not detected' },
		// boardFor (lib/plan.js) decides the prerequisite, and its words are the evidence: the board layer's own line says the same.
		board: boardFor(d).on ? { on: true, evidence: '.beads/' } : { on: false, evidence: boardFor(d).missing.join(', and ') },
		ai: d.claudeMd || d.claudeDir ? { on: true, evidence: d.claudeMd ? 'CLAUDE.md' : '.claude/' } : { on: false, evidence: 'no CLAUDE.md and no .claude/ directory' },
		drift: d.vitest ? { on: true, evidence: d.vitestWhy } : { on: false, evidence: 'vitest not detected' },
	};
	const layers = {};
	for (const name of LAYERS) {
		const asked = hostChoices?.layers[name];
		const disk = onDisk[name];
		// `on` for the board where its prerequisite fails is the one answer the installer would refuse (--with-board exits 1): it is
		// not inferred on, and the evidence says why. Lanes without Playwright and drift without vitest are partial installs the
		// installer states, so those answers stand.
		if (asked === 'on' && name === 'board' && boardMissing.length && !disk.found) layers[name] = { on: false, evidence: `${hostChoices.file} says on, but ${boardMissing.join(', and ')}` };
		else if (asked && !(disk.found && KEPT_FROM_DISK.includes(name))) layers[name] = { on: asked === 'on', evidence: hostChoices.file };
		else if (disk.found) {
			const note = asked === 'off' ? ` (on disk: a layer is never removed, so \`off\` in ${hostChoices.file} is not honoured)` : '';
			layers[name] = { on: true, evidence: `${disk.marker}${note}` };
		} else layers[name] = rule[name];
	}
	// A kept board whose prerequisite fails is kept without its flag: the flag would be a refusal, and the layer stays either way.
	const flags = LAYERS.filter((l) => layers[l].on && !(l === 'board' && onDisk.board.found && boardMissing.length)).map((l) => LAYER_FLAGS[l]);
	const packages = missing.map((m) => {
		const asked = hostChoices?.packages[m.id];
		return { id: m.id, part: m.part, answer: asked ?? 'skip', evidence: asked ? hostChoices.file : 'inferred mode never installs a package' };
	});
	return { layers, packages, flags };
}

/** The answers of the host file that name no package the host lacks now (a stale answer, kept so the file may stay as it is). */
export const unusedPackageAnswers = (hostChoices, missing) => Object.keys(hostChoices?.packages ?? {}).filter((k) => !missing.some((m) => m.id === k));
