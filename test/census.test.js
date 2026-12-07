import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// The shipped files carry no vocabulary of the project the gate set was first built in. These terms are distinctive to it; the leak
// guards in the tests below name them to forbid them, so those lines are the allow-list entries.
const TERMS = /libpdf|objectsInRect|selective-strip|save==live|same-line\.ts|edit-text/i;
const SHIPPED = /^(bin|lib|payload|skill|test)\/|^README\.md$/;
const ALLOWED_LINES = {
	'test/ai.test.js': [/\bUPSTREAM_TERMS\b = /, "the leak guard's forbidden-terms list"],
	'test/oxlint.test.js': [/doesNotMatch\(readFileSync\(f, 'utf8'\), \/libpdf\||shipped\.some\(\(f\) => \/libpdf\/\.test\(f\)\)/, 'a leak guard over the shipped oxlint rules and their file names'],
	'test/census.test.js': [/^const TERMS = |^\t'test\/[\w.-]+': \[/, 'this list, and the allow-list entries that name a term to allow it'],
};

test("census: the first project's vocabulary appears in no shipped file outside the allow-list", (t) => {
	let files;
	try {
		files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
			.split('\n')
			.filter(Boolean);
	} catch {
		return t.skip('not a git checkout: no tracked files to scan');
	}
	const hits = [];
	for (const f of files) {
		if (!SHIPPED.test(f)) continue;
		let text;
		try {
			text = readFileSync(join(ROOT, f), 'utf8');
		} catch {
			continue;
		}
		text.split('\n').forEach((line, i) => {
			if (!TERMS.test(line)) return;
			if (ALLOWED_LINES[f]?.[0].test(line)) return;
			hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
		});
	}
	console.log(`census allows lines in: ${Object.keys(ALLOWED_LINES).join(', ')}`);
	assert.deepEqual(hits, [], `the first project's vocabulary appears outside the allow-list:\n${hits.join('\n')}`);
});
