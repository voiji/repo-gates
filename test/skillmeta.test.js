// Every SKILL.md in this repository is read by a strict YAML parser somewhere:
// `npx skills add` skips a skill whose frontmatter does not parse, and hosts get
// the payload skills. Claude Code reads such a file without complaint, so only a
// test sees it. In a plain (unquoted) YAML value, ": " starts a nested mapping and
// " #" starts a comment. A value that holds either must be quoted or a block (>-).
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = execFileSync('git', ['ls-files', '*SKILL.md'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);

test('the repository holds SKILL.md files to check', () => {
	assert.ok(SKILLS.includes('skills/setup-gates/SKILL.md'), SKILLS.join(', '));
	assert.ok(
		SKILLS.some((f) => f.startsWith('payload/skills/')),
		SKILLS.join(', '),
	);
});

for (const file of SKILLS) {
	test(`${file}: no plain frontmatter value holds ": " or " #"`, () => {
		const text = readFileSync(join(ROOT, file), 'utf8');
		const m = text.match(/^---\n([\s\S]*?)\n---\n/);
		assert.ok(m, `${file} starts with a --- frontmatter block`);
		for (const line of m[1].split('\n')) {
			const kv = line.match(/^([A-Za-z_-]+):\s+(.*)$/);
			if (!kv || /^["'|>]/.test(kv[2])) continue;
			assert.doesNotMatch(kv[2], /: | #/, `${file}: the value of ${kv[1]} needs quotes or a >- block`);
		}
	});
}
