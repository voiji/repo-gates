// Which layers an install turns on, decided once, before any file is written.
//
// Core is always on. lanes-e2e, board and ai are each on by their own flag, or because the layer is already on
// disk (found by its marker file): a re-run keeps what an earlier run installed and never removes it.
// Detection (Playwright, bd and .beads) no longer turns anything on; it only decides what the printed line says.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { boardFor } from './plan.js';

/**
 * One file per layer that the layer's install writes and nothing else writes, so finding it means the layer is on disk.
 *   lanes-e2e  scripts/e2e-lease.sh: written by `--with-lanes` and, under the old defaults, by Playwright detection alone.
 *   board      scripts/board-sync.mjs: only the board layer.
 *   ai         .claude/skills/earn-the-green/SKILL.md: every ai install writes the four skills; `--with-verify-owed` alone
 *              writes the hook, not a skill, so the hook is no marker.
 * All three are rows of payload/MANIFEST.json under that layer (test/layers.test.js holds it).
 */
export const MARKERS = {
	'lanes-e2e': 'scripts/e2e-lease.sh',
	board: 'scripts/board-sync.mjs',
	ai: '.claude/skills/earn-the-green/SKILL.md',
};

/** The lanes-e2e files that are the lane tooling itself, not the Playwright parts: `--with-lanes` writes them, Playwright detection never did. */
export const LANE_PARTS = ['scripts/lane.sh', 'scripts/git-guard.sh', 'LANES.md'];

/**
 * One line of each process-section part that no other part holds: the heading, or the bold lead-in, that opens it.
 * An existing process section that carries the line already holds the part, whatever the host's files say. The layer
 * markers of payload/docs/PROCESS.md are resolved away on install, so the text itself is what is left to read.
 * test/layers.test.js holds each against the payload.
 */
export const DOC_ANCHORS = {
	lanes: '## Parallel lanes (when given several independent tasks)',
	e2e: '**What the gate set does and does not cover in the browser.**',
	board: '## Open work — read before picking up anything new',
};

/** What `--with-lanes` leaves out where Playwright is not detected, named for the line that says so. */
export const NEEDS_PLAYWRIGHT = [
	'scripts/e2e-integrity.sh',
	'scripts/e2e-full.sh',
	'scripts/check-e2e-freshness.mjs',
	'scripts/check-red-arms.mjs and the red-arm recorder',
	'tests/e2e/lease-check.ts',
];

/** What a kept lanes-e2e layer leaves out when `scripts/lane.sh` was not on disk: the lane tooling `--with-lanes` adds. */
const LANE_TOOLING_LEFT_OUT = ['scripts/lane.sh', 'scripts/git-guard.sh', 'LANES.md', 'the lane-first-guard hook'];

/** What the ai layer leaves out when the lane parts are not installed: the hook that sends an agent's edit to scripts/lane.sh. */
export const LANE_FIRST_GUARD = 'scripts/hooks/lane-first-guard.mjs';

/** The flag that turns each layer on. */
export const LAYER_FLAGS = { lanes: '--with-lanes', board: '--with-board', ai: '--with-ai', drift: '--with-drift', docledger: '--with-docledger' };

/** The file whose presence says the drift guard is on disk (no layer of lib/layers.js: drift is never kept from disk, only reported). */
export const DRIFT_MARKER = 'tests/drift-referents.test.ts';

/** The drift guard's on-disk fact, in the shape of each layer's `onDisk`: one place for plan-json and the inference. */
export const driftOnDisk = (root) => ({ found: existsSync(join(root, DRIFT_MARKER)), marker: DRIFT_MARKER });

/**
 * The heading of the section that the docledger layer plants in LANES.md. A LANES.md that holds this line holds the
 * layer. The layer markers of payload/LANES.md are resolved away on install, so the heading is what is left to read.
 */
export const DOCLEDGER_MARKER = '## Last step of a lane: docledger';

/**
 * The script of the old docledger layer, a gate row that ran `docledger-check --verify-receipt`. docledger dropped that
 * flag. A host that still has the script installed the old layer: a re-run keeps the layer on and names what to remove.
 */
export const OLD_DOCLEDGER_SCRIPT = 'scripts/check-docledger.mjs';

/** Where the docledger section goes, and why it needs the lane parts: the prerequisite of the layer. */
const DOCLEDGER_NEEDS = 'its section goes in LANES.md, and the lane parts are not installed; add --with-lanes';

/** The docledger layer on disk: its heading in LANES.md, else the script of the old layer. */
function docledgerOnDisk(root) {
	const lanes = join(root, 'LANES.md');
	if (existsSync(lanes) && readFileSync(lanes, 'utf8').split('\n').includes(DOCLEDGER_MARKER)) return { found: true, marker: `LANES.md (${DOCLEDGER_MARKER})` };
	if (existsSync(join(root, OLD_DOCLEDGER_SCRIPT))) return { found: true, marker: OLD_DOCLEDGER_SCRIPT };
	return { found: false, marker: `LANES.md (${DOCLEDGER_MARKER})` };
}

/**
 * @param {{ lanes: boolean, board: boolean, ai: boolean, docledger?: boolean, noAi: boolean, all: boolean }} flags
 * @param {{ playwright: boolean, bd: boolean, beads: boolean }} d  detect()'s answer
 * @param {string} root
 * @param {string} [section]  the process section an earlier install left in the doc (between its marker comments), or ''
 * @returns {{ refusal: string | null, refusalCode: string | null, detail: Record<'lanes' | 'board' | 'ai' | 'docledger', { onDisk: { found: boolean, marker: string }, prerequisites: { met: boolean, reason: string | null }, partsLeftOut: string[], line: string }>, lanes: boolean, laneParts: boolean, board: boolean, ai: boolean, docledger: boolean, oldDocledger: boolean, doc: { lanes: boolean, e2e: boolean, board: boolean }, boardMissing: string[], lines: string[] }}
 *   `lanes` is the layer (its Playwright parts follow it); `laneParts` is lane.sh, git-guard.sh, LANES.md and the lane-first-guard hook.
 *   A kept layer keeps what is on disk and adds no part that was not there: a host installed under the old defaults
 *   (Playwright wrote scripts/e2e-lease.sh, no lane.sh) gets its e2e parts back and no lane part until `--with-lanes`.
 *   `doc` says which parts the process section in CLAUDE.md describes: those the layer being on says (its flag, or its marker
 *   kept), OR those the existing section already holds (DOC_ANCHORS), so a marker deleted by hand does not take the text away.
 *   A host's own file at a manifest path (LANES.md, docs/PARKED.md) turns no part on: only the layer or the section does.
 *   The one exception is a LANES.md that holds DOCLEDGER_MARKER: that is the docledger layer on disk.
 *   `lines` are the layer lines of the report, in layer order.
 *   `docledger` is the docledger section of LANES.md: its flag, or the layer on disk (its heading, or the old script). It needs
 *   the lane parts, which write LANES.md: without them it is off, and its line says so. `--all` leaves it out: owner ruling
 *   2026-12-06, it is opt-in only, because the step it adds runs a model, which costs money. `oldDocledger` says that the
 *   script of the old layer is on disk.
 */
export function resolveLayers(flags, d, root, section = '') {
	const boardMissing = boardFor(d).missing;
	const found = (layer) => (existsSync(join(root, MARKERS[layer])) ? MARKERS[layer] : null);
	// What each layer reports besides on/off: where its marker is, whether its prerequisite is met, what a partial install leaves out.
	const onDisk = (layer) => ({ found: Boolean(found(layer)), marker: MARKERS[layer] });
	const detail = {
		lanes: { onDisk: onDisk('lanes-e2e'), prerequisites: { met: d.playwright, reason: d.playwright ? null : 'Playwright not detected' }, partsLeftOut: d.playwright ? [] : NEEDS_PLAYWRIGHT, line: '' },
		board: { onDisk: onDisk('board'), prerequisites: { met: !boardMissing.length, reason: boardMissing.length ? boardMissing.join(', and ') : null }, partsLeftOut: [], line: '' },
		ai: { onDisk: onDisk('ai'), prerequisites: { met: true, reason: null }, partsLeftOut: [], line: '' },
		docledger: { onDisk: docledgerOnDisk(root), prerequisites: { met: true, reason: null }, partsLeftOut: [], line: '' },
	};
	const off = {
		refusal: null,
		refusalCode: null,
		detail,
		lanes: false,
		laneParts: false,
		board: false,
		ai: false,
		docledger: false,
		oldDocledger: false,
		doc: { lanes: false, e2e: false, board: false },
		boardMissing,
		lines: [],
	};

	// A flag whose layer cannot be installed whole is refused, not installed in part. Only board's prerequisite refuses:
	// lanes without Playwright is a stated partial install, and docledger without the lane parts a stated line, below.
	if (flags.ai && flags.noAi) return { ...off, refusalCode: 'ai-contradiction', refusal: '--with-ai and --no-ai contradict each other; give one.' };
	if (flags.board && boardMissing.length) {
		return {
			...off,
			refusalCode: 'board-prerequisite',
			refusal: `--with-board: ${boardMissing.join(', and ')}. The board layer is not installed in part, so repo-gates wrote nothing. Fix that, or drop --with-board.`,
		};
	}

	// lanes-e2e
	const lanesFlag = flags.all || flags.lanes;
	const lanesFound = found('lanes-e2e');
	const lanes = lanesFlag || Boolean(lanesFound);
	// A kept layer adds a lane part only where scripts/lane.sh is already there (a `--with-lanes` install).
	const laneParts = lanesFlag || (Boolean(lanesFound) && existsSync(join(root, 'scripts/lane.sh')));
	if (lanesFlag) {
		detail.lanes.line = d.playwright ? 'lanes-e2e: installed' : `lanes-e2e: installed without the parts that need Playwright (not detected): ${NEEDS_PLAYWRIGHT.join(', ')}`;
	} else if (lanesFound) {
		// What a kept layer leaves out: the parts that need Playwright (the list `--with-lanes` names, and the Playwright row of the
		// plan), then the lane tooling `--with-lanes` adds where scripts/lane.sh is not on disk.
		const needsPlaywright = d.playwright ? [] : NEEDS_PLAYWRIGHT;
		detail.lanes.partsLeftOut = [...needsPlaywright, ...(laneParts ? [] : LANE_TOOLING_LEFT_OUT)];
		const out = [
			needsPlaywright.length ? `${needsPlaywright.join(', ')} (Playwright not detected)` : '',
			laneParts ? '' : 'scripts/lane.sh, scripts/git-guard.sh, LANES.md and the lane-first-guard hook (--with-lanes adds them)',
		].filter(Boolean);
		detail.lanes.line = `lanes-e2e: kept, found ${lanesFound}${out.length ? `; left out: ${out.join(', and ')}` : ''}`;
	} else {
		detail.lanes.line = `lanes-e2e: not installed${d.playwright ? ' (Playwright is detected)' : ''}; add --with-lanes to install it`;
	}

	// board
	const boardFlag = flags.board || (flags.all && !boardMissing.length);
	const boardFound = found('board');
	const board = boardFlag || Boolean(boardFound);
	if (boardFlag) {
		detail.board.line = 'board: installed';
	} else if (boardFound) {
		detail.board.line = `board: kept, found ${boardFound}${boardMissing.length ? `; ${boardMissing.join(', and ')}, so board-sync fails until that is fixed` : ''}`;
	} else if (flags.all) {
		detail.board.line = `board: left out of --all (${boardMissing.join(', and ')})`;
	} else if (boardMissing.length) {
		detail.board.line = `board: not installed (${boardMissing.join(', and ')}); --with-board adds it once that is fixed`;
	} else {
		detail.board.line = 'board: not installed (`bd` and a .beads directory are here); add --with-board to install it';
	}

	// ai. --no-ai is kept so old commands run: it never turns the layer on, never removes it, and on a host that
	// has it leaves its files as they are for this run (the process section is not refreshed).
	const aiFlag = flags.ai || (flags.all && !flags.noAi);
	const aiFound = found('ai');
	const ai = !flags.noAi && (aiFlag || Boolean(aiFound));
	if (flags.noAi && aiFound) {
		detail.ai.line = `ai: kept, found ${aiFound} (--no-ai: its files are left as they are this run, not refreshed)`;
	} else if (flags.noAi) {
		detail.ai.line = flags.all ? 'ai: left out of --all (--no-ai)' : 'ai: not installed; --no-ai: the ai layer is off by default, so this flag changes nothing';
	} else if (aiFlag) {
		detail.ai.line = 'ai: installed';
	} else if (aiFound) {
		detail.ai.line = `ai: kept, found ${aiFound}`;
	} else {
		detail.ai.line = 'ai: not installed; add --with-ai to install it';
	}

	// The ai layer's lane-first-guard hook needs the lane tooling it sends an agent to.
	if (ai && !laneParts) detail.ai.partsLeftOut = [LANE_FIRST_GUARD];

	// docledger: its flag only (never --all), or kept from disk. Its section goes in LANES.md, so it needs the lane parts.
	const docledgerAsked = Boolean(flags.docledger) || detail.docledger.onDisk.found;
	const docledger = docledgerAsked && laneParts;
	if (!laneParts) detail.docledger.prerequisites = { met: false, reason: 'the lane parts are not installed: the section goes in LANES.md' };
	if (docledgerAsked && !laneParts) {
		detail.docledger.line = `docledger: ${flags.docledger ? '' : `found ${detail.docledger.onDisk.marker}, but `}not installed: ${DOCLEDGER_NEEDS}`;
	} else if (flags.docledger) detail.docledger.line = 'docledger: installed';
	else if (detail.docledger.onDisk.found) detail.docledger.line = `docledger: kept, found ${detail.docledger.onDisk.marker}`;
	else detail.docledger.line = 'docledger: not installed; add --with-docledger to install it';
	const oldDocledger = existsSync(join(root, OLD_DOCLEDGER_SCRIPT));

	const lines = ['core: installed', detail.lanes.line, detail.board.line, detail.ai.line, detail.docledger.line];
	const doc = {
		lanes: laneParts || section.includes(DOC_ANCHORS.lanes),
		e2e: Boolean(d.playwright && lanes) || section.includes(DOC_ANCHORS.e2e),
		board: board || section.includes(DOC_ANCHORS.board),
	};
	return { refusal: null, refusalCode: null, detail, lanes, laneParts, board, ai, docledger, oldDocledger, doc, boardMissing, lines };
}
