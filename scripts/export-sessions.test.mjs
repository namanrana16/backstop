import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeProjectPath, isInsideProject, matchProjectFolders } from './export-sessions.mjs';
import { redactString, redactText } from './redact.mjs';

const SCRIPT = fileURLToPath(new URL('./export-sessions.mjs', import.meta.url));
// Fake secrets are concatenated so this file never trips a secret scanner.
const body = 'a1B2c3D4'.repeat(5);
const hex = '0a1b2c3d'.repeat(4);
const pem = ['-----BEGIN ', 'RSA PRIVATE KEY-----\n', body, '\n-----END ', 'RSA PRIVATE KEY-----'].join('');

const SECRETS = {
  'stripe live': 'sk_' + 'live_' + body,
  'stripe restricted': 'rk_' + 'test_' + body,
  webhook: 'whsec' + '_' + body,
  'github classic': 'ghp' + '_' + body,
  'github fine-grained': 'github' + '_pat_' + body,
  'shopify admin': 'shpat' + '_' + hex,
  'shopify secret': 'shpss' + '_' + hex,
  anthropic: 'sk-' + 'ant-api03-' + body,
  openai: 'sk-' + 'proj-' + body,
  slack: 'xox' + 'b-1234567890-' + body,
  'slack webhook': 'https://hooks.' + 'slack.com/services/T000/B000/' + body,
  aws: 'AKIA' + 'ABCDEFGH12345678',
  jwt: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0In0', body].join('.'),
  bearer: body + '.zz',
  pem,
};

for (const [name, secret] of Object.entries(SECRETS)) {
  test(`redacts ${name}`, () => {
    const input = name === 'bearer' ? `Authorization: Bearer ${secret}` : `value ${secret} end`;
    const out = redactString(input);
    assert.ok(!out.includes(body) && !out.includes(hex) && !out.includes(secret), out);
    assert.match(out, /\[REDACTED:/);
  });
}

test('redacts URL credentials but keeps the host', () => {
  for (const scheme of ['postgresql', 'mysql', 'redis', 'mongodb+srv']) {
    const out = redactString(`${scheme}://admin:${'hunter' + '22'}@db.host.io:5432/app`);
    assert.equal(out, `${scheme}://[REDACTED:url-credentials]@db.host.io:5432/app`);
  }
});

test('redacts env assignments and secret-looking JSON keys', () => {
  const value = 'abc123' + 'def456';
  for (const input of [
    `SHOPIFY_API_SECRET=${value}`,
    `export TOKEN="${value}"`,
    `DB_PASSWORD=${value};x)\nNEXT=1`,
    `{"API_KEY":"${value}"}`,
    `{"env":{"apiKey":"${value}"}}`,
    JSON.stringify({ out: JSON.stringify({ client_secret: value }) }),
    `PASSWORD=${value}\\nPORT=3000`,
  ]) {
    assert.ok(!redactText(input).includes(value), input);
  }
});

test('redacts emails and usernames, sparing safe ones', () => {
  assert.equal(redactString('mail jane' + '@corp.io now'), 'mail [REDACTED:email] now');
  for (const safe of ['a@example.com', 'a@shop.test', 'noreply@anthropic.com', 'git@github.com:o/r.git', 'icon@2x.png']) {
    assert.equal(redactString(safe), safe);
  }
  const paths = [
    ['C:\\Users\\alice\\x', 'C:\\Users\\<user>\\x'],
    ['C:\\\\Users\\\\alice\\\\x', 'C:\\\\Users\\\\<user>\\\\x'],
    ['/Users/alice/x', '/Users/<user>/x'],
    ['/home/alice/x', '/home/<user>/x'],
    ['/mnt/c/Users/alice/x', '/mnt/c/Users/<user>/x'],
    ['C--Users-alice-code', 'C--Users-<user>-code'],
  ];
  for (const [input, expected] of paths) assert.equal(redactString(input), expected);
  assert.equal(redactString('C:\\Users\\Jane Doe\\x', undefined, 'Jane Doe'), 'C:\\Users\\<user>\\x');
});

test('leaves harmless content byte-for-byte alone', () => {
  const lines = [
    '{"usage":{"input_tokens":1234,"max_tokens":"4096"},"uuid":"5f0c-11","sessionId":"abc-123","tool_use_id":"toolu_01ABCdef"}',
    'const API_KEY = process.env.API_KEY;',
    'API_KEY=${API_KEY} SECRET=<your-secret> TOKEN= PASSWORD="your-key-here"',
    '"jsonwebtoken": "^9.0.2", "password": "string"',
    'const token = await getToken(); Bearer authentication; GET /users/42',
    'postgres://user:${DB_PASS}@localhost/db',
    '{ "a" : 1 }',
  ];
  const text = lines.join('\n') + '\n';
  assert.equal(redactText(text), text);
});

test('JSON lines stay valid after redaction, and redaction is idempotent', () => {
  const password = 'p4ss' + 'w0rd99';
  const line = JSON.stringify({
    content: `API_KEY=${password}\nSECRET="${password}"\n"C:\\Users\\alice\\" \\n`,
    literal: `TOKEN=${password}\\nOTHER=1`,
    key: pem,
    env: { STRIPE_SECRET: password },
  });
  const out = redactText(`${line}\r\n${line}\n`);
  assert.ok(!out.includes(password) && !out.includes(body));
  for (const row of out.split('\n').filter(Boolean)) assert.doesNotThrow(() => JSON.parse(row));
  assert.equal(redactText(out), out);
});

test('reports line numbers, including after a multi-line key', () => {
  const hits = [];
  redactText(`intro\n${pem}\nx ${SECRETS.aws}\n`, (kind, line) => hits.push([kind, line]));
  assert.deepEqual(hits, [['private-key', 2], ['aws-key', 5]]);
});

test('matches the project folder case-insensitively and flags look-alikes', () => {
  assert.equal(encodeProjectPath('D:\\Work\\shopify-assignment'), 'D--Work-shopify-assignment');
  const folders = ['d--work-Shopify-Assignment', 'D--Work-shopify-assignment-old', 'other'];
  assert.deepEqual(matchProjectFolders(folders, 'D:\\Work\\shopify-assignment'), {
    exact: [folders[0]],
    similar: [folders[1]],
  });
});

test('end to end: dry run, export, include, check, missing folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'export-'));
  const home = join(root, 'home');
  const project = 'D:\\Work\\shopify-assignment';
  const projects = join(home, '.claude', 'projects');
  const main = join(projects, 'D--Work-shopify-assignment');
  const sibling = 'D--Work-shopify-assignment-old';
  mkdirSync(join(main, 's1', 'subagents'), { recursive: true });
  mkdirSync(join(projects, sibling));
  const line = JSON.stringify({ text: `key ${SECRETS['stripe live']}` }) + '\n';
  for (const file of [join(main, 's1.jsonl'), join(main, 's1', 'subagents', 'a.jsonl'), join(projects, sibling, 'o.jsonl')]) {
    writeFileSync(file, line);
  }
  const repo = join(root, 'repo');
  const sessions = join(repo, 'ai', 'sessions');
  const out = join(sessions, 'claude-code');
  const args = ['--home', home, '--project', project, '--out', sessions];
  const run = (...extra) => execFileSync(process.execPath, [SCRIPT, ...args, ...extra], { encoding: 'utf8' });

  assert.match(run('--dry-run'), /Claude Code sessions to copy: 2[\s\S]*Codex sessions to copy: 0/);
  assert.ok(!existsSync(out));
  const summary = run();
  assert.match(summary, /Claude Code sessions copied: 2[\s\S]*stripe-key: 2/);
  assert.match(summary, /skipped, similar name/);
  assert.match(readFileSync(join(out, 's1', 'subagents', 'a.jsonl'), 'utf8'), /REDACTED:stripe-key/);
  assert.match(run('--include', sibling), /Claude Code sessions copied: 3/);
  assert.ok(existsSync(join(out, sibling, 'o.jsonl')));
  const check = execFileSync(process.execPath, [SCRIPT, '--project', repo, '--check'], { encoding: 'utf8' });
  assert.match(check, /Checked 3 file\(s\): 0 unredacted/);

  // --check also scans hand-exported transcripts anywhere under <project>/ai.
  writeFileSync(join(repo, 'ai', 'pasted.md'), `notes\n${SECRETS.aws}\n`);
  const failed = spawnSync(process.execPath, [SCRIPT, '--project', repo, '--check'], { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /pasted\.md:2: aws-key/);
  assert.ok(!failed.stdout.includes(SECRETS.aws));

  const missing = spawnSync(process.execPath, [SCRIPT, '--home', home, '--project', 'D:\\nope'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /D--nope[\s\S]*D--Work-shopify-assignment[\s\S]*claude\.ai/);
});

test('matches Codex working folders across path spellings', () => {
  const project = 'D:\\Naman\\shopify-assignment';
  for (const cwd of [
    project,
    'd:\\naman\\SHOPIFY-ASSIGNMENT\\',
    'D:/Naman/shopify-assignment/app',
    '/mnt/d/Naman/shopify-assignment',
    '/d/Naman/shopify-assignment/',
    '\\\\?\\D:\\Naman\\shopify-assignment',
  ]) {
    assert.ok(isInsideProject(cwd, project), cwd);
    assert.ok(isInsideProject(project, cwd.replace(/[\\/]app$/, '')), cwd);
  }
  for (const cwd of [
    'D:\\Naman\\shopify-assignment-old',
    'D:\\Naman',
    'C:\\Naman\\shopify-assignment',
    'D:\\Naman\\shopify-assignment\\..\\private',
  ]) {
    assert.ok(!isInsideProject(cwd, project), cwd);
  }
  assert.ok(!isInsideProject('/home/a/App', '/home/a/app'));
});

test('end to end: Codex sessions only, without leaking other projects', () => {
  const root = mkdtempSync(join(tmpdir(), 'export-codex-'));
  const home = join(root, 'home');
  const project = join(root, 'shopify-assignment');
  const sessions = join(root, 'sessions');
  const day = join(home, '.codex', 'sessions', '2026', '01', '02');
  const archive = join(home, '.codex', 'archived_sessions');
  mkdirSync(day, { recursive: true });
  mkdirSync(archive, { recursive: true });
  const meta = (cwd) => JSON.stringify({ type: 'session_meta', payload: { id: 'x', cwd, pad: 'p'.repeat(40000) } });
  const body = JSON.stringify({ text: `key ${SECRETS['stripe live']}` });
  const write = (dir, name, first) => writeFileSync(join(dir, name), `${first}\n${body}\n`);
  write(day, 'rollout-mine.jsonl', meta(project));
  write(archive, 'rollout-old.jsonl', meta(join(project, 'app')));
  write(day, 'rollout-private.jsonl', meta(`${project}-old`));
  write(day, 'rollout-broken.jsonl', '{not json');
  write(day, 'rollout-nocwd.jsonl', JSON.stringify({ type: 'session_meta', payload: {} }));

  const args = [SCRIPT, '--home', home, '--project', project, '--out', sessions];
  const run = (...extra) => execFileSync(process.execPath, [...args, ...extra], { encoding: 'utf8' });
  const counts = /left out: 1 from other projects, 2 without a readable cwd/;
  const hidden = /private|broken|nocwd|assignment-old/;

  const preview = run('--dry-run');
  assert.match(preview, /Codex sessions to copy: 2/);
  assert.match(preview, counts);
  assert.doesNotMatch(preview, hidden);
  assert.ok(!existsSync(sessions));

  const summary = run();
  assert.match(summary, /Claude Code sessions copied: 0[\s\S]*Codex sessions copied: 2/);
  assert.doesNotMatch(summary, hidden);
  for (const file of [join('2026', '01', '02', 'rollout-mine.jsonl'), join('archived', 'rollout-old.jsonl')]) {
    assert.match(readFileSync(join(sessions, 'codex', file), 'utf8'), /REDACTED:stripe-key/);
  }
  assert.ok(!existsSync(join(sessions, 'codex', '2026', '01', '02', 'rollout-private.jsonl')));
  assert.match(run('--check'), /Checked 2 file\(s\): 0 unredacted/);

  const none = spawnSync(process.execPath, [SCRIPT, '--home', home, '--project', 'D:\\nope'], { encoding: 'utf8' });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /No Claude Code or Codex sessions[\s\S]*3 from other projects/);
  assert.doesNotMatch(none.stderr, /rollout-|shopify/);
});
