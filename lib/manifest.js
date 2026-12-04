// The manifest is the payload's inventory: one row per payload file, saying which
// layer it belongs to, whether it is a gate, and (for a gate) the inversion
// recipe that proves it. This is data plus the rules that keep the data honest.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {{
 *   payload: string,
 *   layer: 'core' | 'board' | 'lanes-e2e' | 'ai',
 *   gate: boolean,
 *   prove?: { plant: string, expectRed: string },
 *   unproven?: string,
 * }} ManifestRow */

const LAYERS = ['core', 'board', 'lanes-e2e', 'ai'];
// Provenance keys the manifest used to carry; a row with one is refused so a pin cannot quietly come back.
const REMOVED_KEYS = ['source', 'pin', 'digest', 'origin', 'divergence'];

/** Absolute path to payload/MANIFEST.json. */
export const MANIFEST_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'payload', 'MANIFEST.json');

/** @returns {ManifestRow[]} throws on a parse error */
export function loadManifest(path = MANIFEST_PATH) {
	const rows = JSON.parse(readFileSync(path, 'utf8'));
	if (!Array.isArray(rows)) throw new Error(`${path}: manifest must be a JSON array of rows, got ${rows === null ? 'null' : typeof rows}`);
	return rows;
}

/**
 * One message per problem, each naming the payload path; [] means none.
 * Every rule is its own check with no early return, so one run lists them all.
 * @param {ManifestRow[]} rows
 * @param {string[]} payloadFiles posix paths under payload/, MANIFEST.json excluded
 * @returns {string[]}
 */
export function validateManifest(rows, payloadFiles) {
	const problems = [];
	const present = new Set(payloadFiles);
	const seen = new Set();
	for (const row of rows) {
		const p = row.payload;
		if (seen.has(p)) problems.push(`${p}: duplicate manifest row`);
		seen.add(p);
		if (!present.has(p)) problems.push(`${p}: manifest row names a payload file that does not exist`);
		for (const k of REMOVED_KEYS) if (k in row) problems.push(`${p}: row carries '${k}'; the manifest is an inventory, not provenance`);
		if (row.gate && !row.prove && !row.unproven) {
			problems.push(`${p}: gate row has neither prove nor unproven`);
		}
		if (!LAYERS.includes(row.layer)) problems.push(`${p}: layer '${row.layer}' is not one of ${LAYERS.join(', ')}`);
	}
	for (const f of payloadFiles) {
		if (!seen.has(f)) problems.push(`${f}: payload file has no manifest row`);
	}
	return problems;
}
