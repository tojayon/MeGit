import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { autoMerge } from '../server/relation-auto-merge.js';
import { commitFile, fixture, git } from './fixtures.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup() {
  const { root, repo: source, cleanup } = await fixture();
  cleanups.push(cleanup);
  await commitFile(source, 'shared.txt', 'base\n');
  const target = path.join(root, 'target');
  await git(root, 'clone', '--', source, target);
  await git(target, 'remote', 'remove', 'origin');
  await git(target, 'config', 'user.name', 'MeGit Test');
  await git(target, 'config', 'user.email', 'test@example.invalid');
  const sourceHead = await commitFile(source, 'shared.txt', 'source\n');
  const targetHead = await commitFile(target, 'shared.txt', 'target\n');
  const selection = {
    source: 'a',
    target: 'b',
    sourceRepo: 'source',
    targetRepo: 'target',
    sourceRef: 'refs/heads/main',
    targetRef: 'refs/heads/main',
    sourceHead,
    targetHead,
  };
  const context = {
    source,
    target,
    dataDirectory: path.join(root, 'data'),
    validate: async () => {},
  };
  return { selection, context, target };
}

it('resolves text in isolation, independently reviews it, then makes a local merge commit', async () => {
  const { context, selection, target } = await setup();
  const complete = vi.fn(async () => {
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(selection.targetHead);
    expect(await git(target, 'status', '--porcelain')).toBe('');
    return complete.mock.calls.length === 1
      ? JSON.stringify({
          status: 'resolved',
          files: [{ path: 'shared.txt', content: 'target\nsource\n' }],
        })
      : JSON.stringify({
          status: 'approved',
          summary: 'Kept both changes',
          message: 'Merge local changes',
        });
  });
  const result = await autoMerge(context, selection, complete, AbortSignal.timeout(30000));
  expect(result).toMatchObject({
    phase: 'committed',
    resolved: ['shared.txt'],
    summary: 'Kept both changes',
  });
  expect(complete).toHaveBeenCalledTimes(2);
  expect(await git(target, 'show', '-s', '--format=%P', 'HEAD')).toBe(
    `${selection.targetHead} ${selection.sourceHead}`,
  );
  expect(await git(target, 'show', 'HEAD:shared.txt')).toBe('target\nsource');
  expect((await readFile(path.join(target, 'shared.txt'), 'utf8')).replaceAll('\r\n', '\n')).toBe(
    'target\nsource\n',
  );
  expect(await git(target, 'remote')).toBe('');
  expect(await git(target, 'status', '--porcelain')).toBe('');
}, 45000);

it('leaves the target untouched when AI flags ambiguity', async () => {
  const { context, selection, target } = await setup();
  const result = await autoMerge(
    context,
    selection,
    async () => JSON.stringify({ status: 'paused', detail: 'Conflicting requirements' }),
    AbortSignal.timeout(30000),
  );
  expect(result).toMatchObject({
    phase: 'paused',
    reason: 'model',
    detail: 'Conflicting requirements',
    paths: ['shared.txt'],
  });
  expect(await git(target, 'rev-parse', 'HEAD')).toBe(selection.targetHead);
  expect(await git(target, 'status', '--porcelain')).toBe('');
}, 45000);

it('preserves pre-push hooks and processes large independent changes without sending binary contents', async () => {
  const { context, selection, target } = await setup();
  const hook = path.join(target, '.git', 'hooks', 'pre-push');
  await writeFile(hook, '#!/bin/sh\nexit 1\n');
  await commitFile(context.source, 'large.txt', 'large independent change\n'.repeat(4000));
  await writeFile(path.join(context.source, 'image.bin'), Buffer.from([0, 1, 2, 3]));
  await git(context.source, 'add', '--', 'image.bin');
  await git(context.source, 'commit', '-m', 'Add binary');
  selection.sourceHead = await git(context.source, 'rev-parse', 'HEAD');
  const complete = vi.fn(async (prompt: string, evidence: unknown) => {
    expect(Buffer.byteLength(JSON.stringify(evidence))).toBeLessThanOrEqual(48000);
    if (prompt.includes('Resolve only'))
      return JSON.stringify({
        status: 'resolved',
        files: [{ path: 'shared.txt', content: 'target\nsource\n' }],
      });
    return JSON.stringify({
      status: 'approved',
      summary: 'Reviewed text',
      message: 'Merge changes',
    });
  });
  expect(await autoMerge(context, selection, complete, AbortSignal.timeout(30000))).toMatchObject({
    phase: 'committed',
    resolved: ['shared.txt'],
  });
  expect(await readFile(hook, 'utf8')).toBe('#!/bin/sh\nexit 1\n');
  expect(await readFile(path.join(target, 'image.bin'))).toEqual(Buffer.from([0, 1, 2, 3]));
}, 45000);

it('reviews a large conflicting file section by section, repairs its first proposal and preserves other lines', async () => {
  const { context, selection, target } = await setup();
  const prefix = 'unchanged surrounding text\n'.repeat(2500);
  const tail = 'end of file\n';
  const base = await commitFile(context.source, 'large-shared.txt', prefix + 'base\n' + tail);
  await git(target, 'fetch', '--', context.source, base);
  await git(context.source, 'switch', '-c', 'large-source', base);
  await git(target, 'switch', '-c', 'large-target', base);
  selection.sourceRef = 'refs/heads/large-source';
  selection.targetRef = 'refs/heads/large-target';
  selection.sourceHead = await commitFile(
    context.source,
    'large-shared.txt',
    prefix + 'source\n' + tail,
  );
  selection.targetHead = await commitFile(target, 'large-shared.txt', prefix + 'target\n' + tail);
  let resolves = 0;
  let reviews = 0;
  const complete = vi.fn(async (prompt: string, evidence: unknown) => {
    expect(Buffer.byteLength(JSON.stringify(evidence))).toBeLessThanOrEqual(48000);
    if (prompt.includes('Resolve only')) {
      resolves++;
      return JSON.stringify({
        status: 'resolved',
        files: [
          {
            path: 'large-shared.txt',
            content: resolves === 1 ? 'target\n' : 'target\nsource\n',
          },
        ],
      });
    }
    reviews++;
    return reviews === 1
      ? JSON.stringify({ status: 'revise', detail: 'Preserve the source line too' })
      : JSON.stringify({ status: 'approved', summary: 'Kept both lines', message: 'Merge notes' });
  });
  expect(await autoMerge(context, selection, complete, AbortSignal.timeout(30000))).toMatchObject({
    phase: 'committed',
    resolved: ['large-shared.txt'],
    partialReviewed: ['large-shared.txt'],
  });
  expect(resolves).toBe(2);
  expect(reviews).toBe(2);
  expect(
    (await readFile(path.join(target, 'large-shared.txt'), 'utf8')).replaceAll('\r\n', '\n'),
  ).toBe(prefix + 'target\nsource\n' + tail);
}, 45000);

it('allows the model to request bounded context from fixed commits and continue without human input', async () => {
  const { context, selection, target } = await setup();
  selection.sourceHead = await commitFile(
    context.source,
    'guide.txt',
    'Keep the target and source lines.\n',
  );
  const complete = vi.fn(async (_prompt: string, evidence: unknown) => {
    if (complete.mock.calls.length === 1)
      return JSON.stringify({
        status: 'read',
        path: 'guide.txt',
        version: 'source',
        start: 1,
        lines: 10,
      });
    if (complete.mock.calls.length === 2) {
      expect(evidence).toMatchObject({
        additionalContext: [{ path: 'guide.txt', content: 'Keep the target and source lines.\n' }],
      });
      return JSON.stringify({
        status: 'resolved',
        files: [{ path: 'shared.txt', content: 'target\nsource\n' }],
      });
    }
    return JSON.stringify({
      status: 'approved',
      summary: 'Kept both changes',
      message: 'Merge changes',
    });
  });
  expect(await autoMerge(context, selection, complete, AbortSignal.timeout(30000))).toMatchObject({
    phase: 'committed',
    resolved: ['shared.txt'],
  });
  expect(complete).toHaveBeenCalledTimes(3);
  expect(await git(target, 'show', 'HEAD:shared.txt')).toBe('target\nsource');
}, 45000);

it('can retain both large document insertions verbatim without sending entire sections', async () => {
  const { context, selection, target } = await setup();
  const base = await commitFile(context.source, 'history.md', '# History\n');
  await git(target, 'fetch', '--', context.source, base);
  await git(context.source, 'switch', '-c', 'doc-source', base);
  await git(target, 'switch', '-c', 'doc-target', base);
  const history = 'A long target entry.\n'.repeat(2600);
  const incoming = 'Incoming entry.\n';
  selection.sourceRef = 'refs/heads/doc-source';
  selection.targetRef = 'refs/heads/doc-target';
  selection.sourceHead = await commitFile(context.source, 'history.md', '# History\n' + incoming);
  selection.targetHead = await commitFile(target, 'history.md', '# History\n' + history);
  const complete = vi.fn(async (prompt: string, evidence: unknown) => {
    expect(Buffer.byteLength(JSON.stringify(evidence))).toBeLessThan(48000);
    expect(JSON.stringify(evidence)).not.toContain(history);
    return prompt.includes('retain both insertions verbatim')
      ? JSON.stringify({ status: 'retainBoth', first: 'target' })
      : JSON.stringify({ status: 'approved', summary: 'Kept both entries', message: 'Merge history' });
  });
  expect(await autoMerge(context, selection, complete, AbortSignal.timeout(30000))).toMatchObject({
    phase: 'committed',
    resolved: ['history.md'],
    partialReviewed: ['history.md'],
  });
  expect(await git(target, 'show', 'HEAD:history.md')).toBe(
    ('# History\n' + history + '\n' + incoming).trimEnd(),
  );
  expect(complete).toHaveBeenCalledTimes(2);
}, 45000);

it('rejects a model output that tries to change a path outside the conflict', async () => {
  const { context, selection, target } = await setup();
  const result = await autoMerge(
    context,
    selection,
    async () =>
      JSON.stringify({
        status: 'resolved',
        files: [{ path: '../outside.txt', content: 'unexpected\n' }],
      }),
    AbortSignal.timeout(30000),
  );
  expect(result).toMatchObject({ phase: 'paused', reason: 'output', paths: ['shared.txt'] });
  expect(await git(target, 'rev-parse', 'HEAD')).toBe(selection.targetHead);
  expect(await git(target, 'status', '--porcelain')).toBe('');
}, 45000);

it('revalidates target state after model review and preserves intervening edits', async () => {
  const { context, selection, target } = await setup();
  const complete = vi.fn(async () => {
    if (complete.mock.calls.length === 1)
      return JSON.stringify({
        status: 'resolved',
        files: [{ path: 'shared.txt', content: 'combined\n' }],
      });
    await commitFile(target, 'intervening.txt', 'work completed while AI was running\n');
    return JSON.stringify({
      status: 'approved',
      summary: 'Combined',
      message: 'Merge local changes',
    });
  });
  await expect(
    autoMerge(context, selection, complete, AbortSignal.timeout(30000)),
  ).rejects.toMatchObject({ code: 'relationActionChanged' });
  expect(await git(target, 'show', '-s', '--format=%P', 'HEAD')).toBe(selection.targetHead);
  expect(await git(target, 'show', 'HEAD:shared.txt')).toBe('target');
  expect(await git(target, 'status', '--porcelain')).toBe('');
}, 45000);

it('pauses on a modify/delete conflict without sending its contents to AI', async () => {
  const { context, selection, target } = await setup();
  await git(context.source, 'rm', '--', 'shared.txt');
  await git(context.source, 'commit', '-m', 'delete shared file');
  selection.sourceHead = await git(context.source, 'rev-parse', 'HEAD');
  const complete = vi.fn();
  expect(await autoMerge(context, selection, complete, AbortSignal.timeout(30000))).toMatchObject({
    phase: 'paused',
    reason: 'unsupported',
    paths: ['shared.txt'],
  });
  expect(complete).not.toHaveBeenCalled();
  expect(await git(target, 'rev-parse', 'HEAD')).toBe(selection.targetHead);
}, 45000);

it('does not publish an AI resolution that fails the Git diff check', async () => {
  const { context, selection, target } = await setup();
  const complete = vi.fn(async () =>
    JSON.stringify({
      status: 'resolved',
      files: [{ path: 'shared.txt', content: 'combined  \n' }],
    }),
  );
  expect(await autoMerge(context, selection, complete, AbortSignal.timeout(30000))).toMatchObject({
    phase: 'paused',
    reason: 'checks',
    paths: ['shared.txt'],
  });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(await git(target, 'status', '--porcelain')).toBe('');
  expect(await git(target, 'rev-parse', 'HEAD')).toBe(selection.targetHead);
}, 45000);
