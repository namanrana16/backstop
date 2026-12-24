#!/usr/bin/env node
// Checks that this computer is ready to build. Changes nothing.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { homedir } from 'node:os';

const MIN_NODE = [22, 12];
const results = [];
const report = (level, name, detail) => results.push({ level, name, detail });

function run(command) {
  const result = spawnSync(command, { shell: true, encoding: 'utf8', timeout: 20_000 });
  return result.status === 0 ? result.stdout.trim().split('\n')[0] : null;
}

function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const ok = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  report(ok ? 'ok' : 'fix', 'Node', ok ? process.versions.node : `${process.versions.node}. Install 22.12 or newer`);
}

function checkCommands() {
  const git = run('git --version');
  report(git ? 'ok' : 'fix', 'Git', git ?? 'Not found. Install Git for Windows; it includes Git Bash');
  const claude = run('claude --version');
  report(claude ? 'ok' : 'fix', 'Claude Code', claude ?? 'Not found. npm install -g @anthropic-ai/claude-code');
  const docker = run('docker --version');
  report(docker ? 'ok' : 'later', 'Docker', docker ?? 'Not found. Only Paxel needs it. See docs/PLAN.md');
  if (docker && !run('docker info --format "{{.ServerVersion}}"')) {
    report('later', 'Docker engine', 'Installed but not running. Start Docker Desktop before using Paxel');
  }
}

async function checkDisks() {
  for (const [name, path] of [['Project drive', process.cwd()], ['Home drive', homedir()]]) {
    const { bavail, bsize } = await statfs(path);
    const free = (bavail * bsize) / 1024 ** 3;
    report(free > 3 ? 'ok' : 'fix', name, `${free.toFixed(1)} GB free`);
  }
}

function checkProject() {
  report(existsSync('node_modules/next') ? 'ok' : 'fix', 'Packages', existsSync('node_modules/next') ? 'Installed' : 'Run: npm ci');
  const history = existsSync('.git') && run('git rev-list --count HEAD');
  report(history ? 'ok' : 'fix', 'Git history', history ? `${history} commit(s)` : 'No commits yet. The history is part of the submission');
  const agents = existsSync('.claude/agents') && readdirSync('.claude/agents').some((file) => file.startsWith('goldfish-'));
  report(agents ? 'ok' : 'fix', 'Reviewer agents', agents ? 'In .claude/agents' : 'Run: node scripts/setup.mjs');
  const chat = existsSync('ai/sessions/claude-ai') && readdirSync('ai/sessions/claude-ai').some((file) => file !== '.gitkeep');
  report(chat ? 'ok' : 'fix', 'First session', chat ? 'Saved' : 'Save the claude.ai planning chat into ai/sessions/claude-ai');
}

async function checkDatabases() {
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');
  const urls = ['DATABASE_URL', 'DATABASE_URL_DIRECT', 'TEST_DATABASE_URL'].map((name) => [name, process.env[name]]);
  for (const [name, url] of urls) {
    if (!url) report('fix', name, 'Not set. Add it to .env.local');
    else await checkDatabase(name, url);
  }
  report(process.env.VISITOR_SALT ? 'ok' : 'later', 'VISITOR_SALT', process.env.VISITOR_SALT ? 'Set' : 'Not set. The live site needs it. See .env.example');
  const [site, worker, test] = urls.map(([, url]) => url);
  const { sameDatabase } = await import('../lib/connection.mjs');
  if (test && [site, worker].some((live) => live && sameDatabase(test, live))) {
    report('fix', 'Test database', 'Same as the live one, or an address can’t be read. Tests wipe their database');
  }
}

async function checkDatabase(name, connectionString) {
  let client;
  try {
    const { default: pg } = await import('pg');
    const { connectionOptions } = await import('../lib/connection.mjs');
    client = new pg.Client({ ...connectionOptions(connectionString), connectionTimeoutMillis: 8000 });
    await client.connect();
    const start = performance.now();
    const { rows } = await client.query("select current_setting('server_version_num')::int as version");
    const ms = Math.round(performance.now() - start);
    const major = Math.floor(rows[0].version / 10_000);
    report(major >= 15 ? 'ok' : 'fix', name, `Postgres ${major}, ${ms} ms a query from this computer`);
  } catch (error) {
    // The message can hold the host name but never the password.
    report('fix', name, `Can't connect: ${error.code ?? error.message}`);
  } finally {
    await client?.end().catch(() => {});
  }
}

checkNode();
checkCommands();
await checkDisks();
checkProject();
await checkDatabases();

const LABEL = { ok: 'ok   ', fix: 'FIX  ', later: 'later' };
for (const { level, name, detail } of results) console.log(`${LABEL[level]}  ${name.padEnd(20)} ${detail}`);
const fixes = results.filter(({ level }) => level === 'fix').length;
console.log(fixes ? `\n${fixes} thing(s) to fix.` : '\nReady to build.');
process.exitCode = fixes ? 1 : 0;
