#!/usr/bin/env node
// Copies this project's Claude Code and Codex transcripts into ai/sessions/, redacting secrets.
// Usage: node scripts/export-sessions.mjs [--dry-run] [--check] [--include <folder>]
//        [--project <path>] [--home <path>] [--out <path>]
// --out is the parent folder (default ai/sessions) that receives claude-code/ and codex/.
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { redactText } from './redact.mjs';

// session_meta can carry long instructions, but a longer first line than this is not one.
const MAX_FIRST_LINE = 4 * 1024 * 1024;

export const encodeProjectPath = (path) => path.replace(/[^A-Za-z0-9]/g, '-');

/** Splits folder names into this project's own and look-alikes that need --include. */
export function matchProjectFolders(folders, projectPath) {
  const wanted = encodeProjectPath(projectPath).toLowerCase();
  return {
    exact: folders.filter((name) => name.toLowerCase() === wanted),
    similar: folders.filter((name) => name.toLowerCase().startsWith(`${wanted}-`)),
  };
}

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return listFiles(path);
      return entry.isFile() ? [path] : [];
    }),
  );
  return nested.flat().sort();
}

function readOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'dry-run': { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      include: { type: 'string', multiple: true, default: [] },
      project: { type: 'string' },
      home: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const given = values.project ?? join(dirname(fileURLToPath(import.meta.url)), '..');
  // A Windows path must not be resolved against a POSIX cwd (e.g. when run from WSL).
  const project = /^[A-Za-z]:[\\/]/.test(given) ? given.replace(/[\\/]+$/, '') : resolve(given);
  const home = values.home ? resolve(values.home) : homedir();
  const out = resolve(values.out ?? join(project, 'ai', 'sessions'));
  return { ...values, project, home, out, dryRun: values['dry-run'] };
}

/** One spelling per location, so D:\\x, d:/x/, /mnt/d/x and /d/x compare equal. */
function normalizePath(path) {
  const slashed = path
    .replace(/\\/g, '/')
    .replace(/^\/\/\?\//, '') // Windows long-path prefix
    .replace(/^\/(?:mnt\/)?([a-z])(?=\/|$)/i, '$1:');
  const clean = posix.normalize(slashed).replace(/(.)\/+$/, '$1');
  return /^[a-z]:/i.test(clean) ? clean.toLowerCase() : clean;
}

export function isInsideProject(cwd, project) {
  const child = normalizePath(cwd);
  const parent = normalizePath(project);
  return child === parent || child.startsWith(`${parent}/`);
}

/** Reads no further than needed: the rest of a session may belong to another project. */
async function readFirstLine(path) {
  const handle = await open(path);
  try {
    const chunks = [];
    for (let size = 0; size <= MAX_FIRST_LINE; ) {
      const chunk = Buffer.alloc(16 * 1024);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length);
      const end = chunk.subarray(0, bytesRead).indexOf('\n');
      chunks.push(chunk.subarray(0, end === -1 ? bytesRead : end));
      if (end !== -1 || !bytesRead) return Buffer.concat(chunks).toString('utf8');
      size += bytesRead;
    }
    return '';
  } finally {
    await handle.close();
  }
}

/** The folder a Codex session ran in, or undefined if it cannot be told. */
async function readSessionCwd(path) {
  try {
    const { type, payload } = JSON.parse(await readFirstLine(path));
    return type === 'session_meta' && typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : undefined;
  } catch {
    return undefined; // The error text could name another project's session, so drop it.
  }
}

async function findCodexFiles({ home, project, out }) {
  const found = { files: [], otherProjects: 0, unreadable: 0 };
  for (const [folder, prefix] of [['sessions', ''], ['archived_sessions', 'archived']]) {
    const root = join(home, '.codex', folder);
    if (!existsSync(root)) continue;
    for (const from of await listFiles(root)) {
      if (!/^rollout-.*\.jsonl$/.test(basename(from))) continue;
      const cwd = await readSessionCwd(from);
      if (cwd === undefined) found.unreadable += 1;
      else if (!isInsideProject(cwd, project)) found.otherProjects += 1;
      else found.files.push({ from, to: join(out, 'codex', prefix, relative(root, from)) });
    }
  }
  return found;
}

async function findClaudeFiles({ home, project, include, out }) {
  const root = join(home, '.claude', 'projects');
  const folders = existsSync(root)
    ? (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
    : [];
  const { exact, similar } = matchProjectFolders(folders, project);
  const unknown = include.filter((name) => !folders.includes(name));
  if (unknown.length) throw new Error(`--include folder not found: ${unknown.join(', ')}`);

  const files = [];
  for (const name of new Set([...exact, ...include])) {
    const dir = join(root, name);
    // Extra folders get their own subfolder so file names cannot collide.
    const prefix = exact.includes(name) ? '' : name;
    for (const from of (await listFiles(dir)).filter((path) => path.endsWith('.jsonl'))) {
      files.push({ from, to: join(out, 'claude-code', prefix, relative(dir, from)) });
    }
  }
  return { files, skipped: similar.filter((name) => !include.includes(name)), root, folders };
}

const leftOut = ({ otherProjects, unreadable }) =>
  `left out: ${otherProjects} from other projects, ${unreadable} without a readable cwd`;

function noSessionsMessage({ home, project }, claude, codex) {
  return [
    `No Claude Code or Codex sessions found for ${project}`,
    `Looked in: ${join(claude.root, encodeProjectPath(project))}`,
    `Looked in: ${join(home, '.codex')} (${leftOut(codex)})`,
    `Available Claude Code project folders:${claude.folders.map((name) => `\n  ${name}`).join('') || ' (none)'}`,
    'Use --include <folder-name> or --project <path> to pick another one.',
    'Sessions held in claude.ai or another tool must be exported by hand to ai/sessions/.',
  ].join('\n');
}

async function copyRedacted(files, { home, dryRun }, onHit) {
  for (const { from, to } of files) {
    const clean = redactText(await readFile(from, 'utf8'), onHit, basename(home));
    if (dryRun) {
      console.log(`would copy ${from} -> ${to}`);
    } else {
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, clean);
    }
  }
}

async function exportSessions(options) {
  const claude = await findClaudeFiles(options);
  const codex = await findCodexFiles(options);
  if (!claude.files.length && !codex.files.length) {
    throw new Error(noSessionsMessage(options, claude, codex));
  }
  const counts = {};
  const onHit = (kind) => (counts[kind] = (counts[kind] ?? 0) + 1);
  await copyRedacted([...claude.files, ...codex.files], options, onHit);

  for (const name of claude.skipped) console.log(`skipped, similar name: ${name} (add with --include ${name})`);
  const verb = options.dryRun ? 'to copy' : 'copied';
  console.log(`\nClaude Code sessions ${verb}: ${claude.files.length} (to ${join(options.out, 'claude-code')})`);
  console.log(`Codex sessions ${verb}: ${codex.files.length} (to ${join(options.out, 'codex')}; ${leftOut(codex)})`);
  console.log('Redactions:', Object.keys(counts).length ? '' : 'none');
  for (const [kind, count] of Object.entries(counts).sort()) console.log(`  ${kind}: ${count}`);
  console.log('Automatic redaction is not perfect. Skim the files before committing.');
  return 0;
}

async function checkFolder({ project, home, out }) {
  const ai = resolve(project, 'ai');
  const roots = [ai, out].filter((dir) => existsSync(dir) && (dir === ai || !dir.startsWith(ai + sep)));
  const files = (await Promise.all(roots.map(listFiles))).flat();
  let found = 0;
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    if (text.includes('\0')) continue; // binary
    redactText(text, (kind, line) => {
      found += 1;
      console.log(`${file}:${line}: ${kind}`);
    }, basename(home));
  }
  console.log(`Checked ${files.length} file(s): ${found} unredacted secret(s).`);
  return found ? 1 : 0;
}

export async function main(argv) {
  try {
    const options = readOptions(argv);
    return await (options.check ? checkFolder(options) : exportSessions(options));
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
