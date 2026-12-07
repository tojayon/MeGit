import { createHash } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  conflictTextLimit,
  containsConflictMarkers,
  type ConflictRead,
  type ConflictSave,
} from '../shared/relation-conflicts.js';
import { isRepositoryTextPath } from '../shared/repository-files.js';
import { AppError } from './errors.js';
import { runGit } from './git.js';
import { readRepositoryText, stageTextWrite, unsafeText } from './repository-files.js';

const unsupported = () => new AppError('relationConflictUnsupported', 409);
const changed = () => new AppError('relationConflictChanged', 409);
const normalize = (value: string) => value.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
const local = (repo: string, args: string[], limit?: number) =>
  runGit(repo, ['-c', 'core.fsmonitor=false', ...args], false, false, limit, false, undefined, true);

async function readConflict(repo: string, edit: ConflictRead, includeVersions: boolean) {
  if (!isRepositoryTextPath(edit.path)) throw unsupported();
  const [entries, attributes] = await Promise.all([
    local(repo, ['ls-files', '--unmerged', '-z', '--', edit.path], 4096),
    local(repo, ['check-attr', '-z', 'filter', 'working-tree-encoding', '--', edit.path], 4096),
  ]);
  if (!entries.stdout) throw changed();
  const attributeParts = attributes.stdout.split('\0');
  if (attributeParts.length !== 7 || [2, 5].some((index) =>
    !['unset', 'unspecified'].includes(attributeParts[index]))) throw unsupported();
  const blobs = new Map<number, string>();
  const modes = new Set<string>();
  for (const line of entries.stdout.split('\0').filter(Boolean)) {
    const entry = /^(100644|100755) ([0-9a-f]{40}|[0-9a-f]{64}) ([123])\t(.+)$/.exec(line);
    if (!entry || entry[4] !== edit.path || blobs.has(Number(entry[3]))) throw unsupported();
    modes.add(entry[1]);
    blobs.set(Number(entry[3]), entry[2]);
  }
  if (modes.size !== 1 || !blobs.has(2) || !blobs.has(3)) throw unsupported();
  const file = (() => {
    try {
      return readRepositoryText(path.resolve(repo), edit.path, conflictTextLimit);
    } catch (error) {
      if (error instanceof AppError && error.status === 409) throw changed();
      throw unsupported();
    }
  })();
  const withoutCrLf = file.content.replaceAll('\r\n', '');
  if (withoutCrLf.includes('\r') || (file.content.includes('\r\n') && withoutCrLf.includes('\n')))
    throw unsupported();
  const revision = createHash('sha256')
    .update(JSON.stringify([edit.session, entries.stdout, attributes.stdout, file.key]))
    .digest('hex');

  async function version(stage: number) {
    const hash = blobs.get(stage);
    if (!hash) return null;
    const { stdout: size } = await local(repo, ['cat-file', '-s', hash], 128);
    if (!/^\d+\s*$/.test(size) || Number(size) > conflictTextLimit) throw unsupported();
    const { stdout } = await local(repo, ['cat-file', 'blob', hash], conflictTextLimit);
    if (Buffer.byteLength(stdout) > conflictTextLimit || stdout.includes('\uFFFD') || unsafeText(stdout))
      throw unsupported();
    return normalize(stdout);
  }
  const [base, target, source] = includeVersions
    ? await Promise.all([version(1), version(2), version(3)])
    : [null, null, null];
  return { file, snapshot: { path: edit.path, revision, base, target: target ?? '', source: source ?? '', value: normalize(file.content) } };
}

export async function inspectRelationConflict(repo: string, edit: ConflictRead) {
  return (await readConflict(repo, edit, true)).snapshot;
}

export async function writeRelationConflict(repo: string, edit: ConflictSave, verify: () => Promise<void>, signal?: AbortSignal) {
  const { file, snapshot } = await readConflict(repo, edit, true);
  if (edit.revision !== snapshot.revision) throw changed();
  const value = normalize(edit.value);
  if (unsafeText(value) || value !== Buffer.from(value).toString('utf8')) throw unsupported();
  if (containsConflictMarkers(value)) throw new AppError('relationConflictMarkers', 409);
  const bom = file.content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const lineEnding = file.content.includes('\r\n') ? '\r\n' : '\n';
  const content = bom + value.replaceAll('\n', lineEnding);
  if (Buffer.byteLength(content) > conflictTextLimit) throw unsupported();
  const temporary = content === file.content ? undefined : stageTextWrite(file, content);
  let written = false;
  try {
    await verify();
    const current = await readConflict(repo, edit, false);
    if (current.snapshot.revision !== edit.revision) throw changed();
    signal?.throwIfAborted();
    if (temporary) {
      await rename(temporary, file.filename);
      written = true;
    }
    await local(repo, ['add', '--', edit.path]);
  } catch (error) {
    if (written) throw new AppError('relationConflictStageFailed', 409);
    throw error;
  } finally {
    if (temporary) await rm(temporary, { force: true }).catch(() => undefined);
  }
}
