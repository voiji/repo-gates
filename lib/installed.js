/**
 * THE RECORD OF WHAT WAS INSTALLED — `scripts/repo-gates-files.json` in the host.
 *
 * A re-run keeps every file that exists (without --force), so a host installed by an
 * older repo-gates keeps the older copy of a script, and the run used to say nothing
 * about it. The installed file cannot be compared with the payload byte for byte: the
 * host's formatter rewrites it, and the skill's tailor step edits some on purpose. So
 * the record keeps, per installed file, a hash of the payload TEMPLATE it was written
 * from. A re-run compares that hash with its own template: a different hash means the
 * payload changed since that file was installed, whatever the host did to the file.
 *
 * Data files (`.json`, `.jsonl`: seeded allowlists, baselines, the board snapshot) are
 * not tracked. The host fills them, and taking a newer template would wipe that data.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const RECORD = 'scripts/repo-gates-files.json';

const ABOUT =
	'What repo-gates installed: for each file, a hash of the payload template it was written from. ' +
	'A re-run compares these with its own payload to name the kept files that are older than it. ' +
	'repo-gates rewrites this file; do not edit it by hand.';

/** @param {string} text a payload template, before its placeholders are filled */
export const templateHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

/** A data file the host fills is not tracked; see the header. */
export const tracked = (dest) => !/\.jsonl?$/.test(dest);

/**
 * Equal once formatting is set aside: whitespace, quote characters, semicolons, commas
 * and parentheses removed. Only for a file with no record entry (a host installed
 * before the record existed), where nothing better is known.
 */
export function looseEqual(a, b) {
	const norm = (s) => s.replace(/[\s'"`;,()]/g, '');
	return norm(a) === norm(b);
}

/**
 * The record in the host, or null when there is none or it does not read as one.
 * @returns {Record<string, string> | null} installed path → template hash
 */
export function readRecord(root) {
	try {
		const j = JSON.parse(readFileSync(join(root, RECORD), 'utf8'));
		return j && typeof j.files === 'object' && j.files !== null ? j.files : null;
	} catch {
		return null;
	}
}

/** @param {Record<string, string>} files */
export function recordText(files) {
	const sorted = {};
	for (const k of Object.keys(files).sort()) sorted[k] = files[k];
	return `${JSON.stringify({ _: ABOUT, files: sorted }, null, '\t')}\n`;
}

/** True when the two maps hold the same entries. */
export function sameFiles(a, b) {
	const ka = Object.keys(a);
	return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}
