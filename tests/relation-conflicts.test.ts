import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { localRelationConflict, localRelationMerge, saveLocalRelationConflict } from '../server/relation-merge.js';
import { resolvePendingConflicts } from '../server/relation-conflict-ai.js';
import { commitFile, fixture, git } from './fixtures.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function prepare(prefix = '') {
  const { root, repo: source, cleanup } = await fixture();
  cleanups.push(cleanup);
  await commitFile(source, 'shared.txt', prefix + 'base\n');
  const target = path.join(root, 'target');
  await git(root, 'clone', '--', source, target);
  await git(target, 'config', 'user.name', 'MeGit Test');
  await git(target, 'config', 'user.email', 'test@example.invalid');
  const sourceHead = await commitFile(source, 'shared.txt', prefix + 'source\n');
  const targetHead = await commitFile(target, 'shared.txt', prefix + 'target\n');
  const selection = {
    source: 'a', target: 'b', sourceRepo: 'source', targetRepo: 'target',
    sourceRef: 'refs/heads/main', targetRef: 'refs/heads/main', sourceHead, targetHead,
  };
  const context = {
    boardId: 'board', edgeId: 'link', source, target: target.replaceAll('\\', '/'),
    dataDirectory: path.join(root, 'data'), validate: async () => {},
  };
  const pending = await localRelationMerge(context, { ...selection, step: 'prepare' });
  if (pending.phase !== 'pending') throw new Error('Expected a pending merge');
  return { selection, target, context, pending };
}

it('blocks Git markers, stale worktree bytes, and paths outside current conflict stages', async () => {
  const { selection, target, context, pending } = await prepare();
  const edit = { session: pending.session, path: 'shared.txt' };
  const snapshot = await localRelationConflict(context, selection, edit);
  expect(snapshot).toMatchObject({ base: 'base\n', source: 'source\n', target: 'target\n' });
  await expect(saveLocalRelationConflict(context, selection, { ...edit, revision: snapshot.revision, value: snapshot.value }))
    .rejects.toMatchObject({ code: 'relationConflictMarkers' });
  await expect(localRelationConflict(context, selection, { ...edit, path: '../shared.txt' }))
    .rejects.toMatchObject({ code: 'relationConflictUnsupported' });
  const filename = path.join(target, edit.path);
  await writeFile(filename, 'External editor resolution\n');
  await expect(saveLocalRelationConflict(context, selection, { ...edit, revision: snapshot.revision, value: 'Would overwrite\n' }))
    .rejects.toMatchObject({ code: 'relationConflictChanged' });
  expect(await readFile(filename, 'utf8')).toBe('External editor resolution\n');
  const updated = await localRelationConflict(context, selection, edit);
  const staged = await saveLocalRelationConflict(context, selection, { ...edit, revision: updated.revision, value: updated.value });
  expect(staged).toMatchObject({ conflicts: [], ready: true });
  expect(await git(target, 'show', ':shared.txt')).toBe('External editor resolution');
  expect(await git(target, 'rev-parse', 'HEAD')).toBe(selection.targetHead);
}, 30000);

it('revises a large merge region after review and stages it without changing the surrounding content or HEAD', async () => {
  const prefix = 'untouched context line\n'.repeat(3600);
  const { selection, target, context, pending } = await prepare(prefix);
  const responses = [
    { status: 'resolved', value: 'target\n' },
    { status: 'revise', detail: 'Preserve the source line.' },
    { status: 'resolved', value: 'target\nsource\n' },
    { status: 'approved' },
  ];
  const complete = vi.fn(async (prompt: string, evidence: unknown) => {
    expect(JSON.stringify(evidence).length).toBeLessThan(48_000);
    if (complete.mock.calls.length === 3) expect(evidence).toHaveProperty('feedback', 'Preserve the source line.');
    if (complete.mock.calls.length % 2) expect(prompt).toContain('replacement text for this region only');
    return JSON.stringify(responses[complete.mock.calls.length - 1]);
  });
  const result = await resolvePendingConflicts({
    pending,
    read: (edit) => localRelationConflict(context, selection, edit),
    save: (edit) => saveLocalRelationConflict(context, selection, edit),
    complete,
    signal: AbortSignal.timeout(20000),
  });
  expect(result).toMatchObject({ resolved: ['shared.txt'], paused: [], pending: { ready: true } });
  expect(complete).toHaveBeenCalledTimes(4);
  expect(await git(target, 'show', ':shared.txt')).toBe(prefix + 'target\nsource');
  expect(await git(target, 'rev-parse', 'HEAD')).toBe(selection.targetHead);
}, 30000);
