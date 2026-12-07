import { link, lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectDelivery } from '../server/assistant-project.js';
import { fixture, git } from './fixtures.js';
import { LocalServices } from '../server/local-service.js';
import type { ProjectGrant } from '../shared/assistant-project.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const model = { endpoint: 'http://127.0.0.1:8888/v1/chat/completions', model: 'fixture' };
const input = {
  repositoryId: 'repo',
  conversationId: randomUUID(),
  ...model,
  approved: true,
};
const newFile = { path: 'scripts/dev.ps1', content: "& node 'server.js'\nexit $LASTEXITCODE\n" };
const target = { kind: 'powershell', entry: newFile.path, directory: '.', port: 8090 };

async function setup(outputs: unknown[], onRequest?: () => void) {
  const { root, repo, cleanup } = await fixture();
  const approval = { ...input, repositoryPath: repo };
  const services = new LocalServices(path.join(root, 'data'));
  const builds = new LocalServices(path.join(root, 'data'), 'build');
  cleanups.push(cleanup, () => services.close(), () => builds.close());
  await mkdir(path.join(repo, 'scripts'));
  await writeFile(path.join(repo, 'README.md'), '# Example\n');
  await writeFile(path.join(repo, '.env'), 'TOKEN=never-send-this');
  await writeFile(path.join(repo, '.gitignore'), 'ignored.txt\n');
  await writeFile(path.join(repo, 'ignored.txt'), 'ignore-me');
  const requests: string[] = [];
  const settings = { ...model, key: 'revision-one', enabled: true };
  const repository = { id: 'repo', path: repo, name: 'Example', archived: false };
  const project = new ProjectDelivery({
    repository: async () => repository,
    settings: async () => settings,
    complete: async (_settings, messages) => {
      requests.push(JSON.stringify(messages));
      onRequest?.();
      return JSON.stringify(outputs.shift());
    },
    services,
    builds,
  });
  const messages = [{ role: 'user' as const, content: 'Generate a local launch script' }];
  const grants = new Map<string, ProjectGrant>();
  const delivery = {
    async prepare(body: unknown) {
      const grant = await project.authorize(body);
      const { plan } = await project.respond(grant, messages);
      if (!plan) throw new Error('Missing fixture plan');
      grants.set(plan.id, grant);
      return plan;
    },
    apply(id: string, body: { configure: boolean; trusted?: boolean }) {
      return project.apply(id, { ...body, grant: grants.get(id) });
    },
  };
  return {
    repo,
    root,
    delivery,
    project,
    messages,
    services,
    builds,
    requests,
    settings,
    approval,
    repository,
  };
}

it.skipIf(process.platform !== 'win32')('saves an approved AI build entry without running it or changing the service', async () => {
  const file = { path: 'scripts/build-local.ps1', content: 'exit 0\n' };
  const build = { kind: 'powershell', directory: '.', entry: file.path };
  const { repo, delivery, approval, builds, services, requests } = await setup([
    { summary: 'Prepare build', files: [file], build },
  ]);
  const plan = await delivery.prepare(approval);
  expect(plan).toMatchObject({ build, buildAvailable: true });
  expect(requests[0]).toContain('propagate native tool exit codes');
  await expect(delivery.apply(plan.id, { configure: true })).rejects.toMatchObject({ code: 'projectInvalid' });
  await expect(readFile(path.join(repo, file.path))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await delivery.apply(plan.id, { configure: true, trusted: true })).toMatchObject({
    configured: true, configuredBuild: true, written: [file.path],
  });
  expect(await builds.state(repo)).toMatchObject({ config: build, status: 'stopped', log: '' });
  expect((await services.state(repo)).config).toBeNull();
});

it('requires the same conversation grant to read or apply, and invalidates plans after revoke', async () => {
  const { repo, project, approval, messages, requests } = await setup([
    { summary: 'Ready', files: [newFile] },
  ]);
  const grant = await project.authorize(approval);
  expect(() => project.checkReference(grant, ['repo'])).not.toThrow();
  for (const ids of [[], ['other'], ['repo', 'other']]) {
    expect(() => project.checkReference(grant, ids)).toThrow(
      expect.objectContaining({ code: 'projectPermission' }),
    );
  }
  await expect(
    project.respond({ ...grant, conversationId: randomUUID() }, messages),
  ).rejects.toMatchObject({ code: 'projectPermission' });
  expect(requests).toHaveLength(0);
  const { plan } = await project.respond(grant, messages);
  const other = await project.authorize({ ...approval, conversationId: randomUUID() });
  await expect(project.apply(plan!.id, { configure: false, grant: other })).rejects.toMatchObject({
    code: 'projectPermission',
  });
  project.revoke(grant);
  await expect(project.apply(plan!.id, { configure: false, grant })).rejects.toMatchObject({
    code: 'projectPermission',
  });
  await expect(project.respond(grant, messages)).rejects.toMatchObject({
    code: 'projectPermission',
  });
  await expect(readFile(path.join(repo, newFile.path))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('does not disclose more content after the selected repository is archived', async () => {
  const archive = vi.fn();
  const { delivery, approval, requests, repository } = await setup(
    [{ read: ['README.md'] }, { summary: 'Ready', files: [newFile] }],
    archive,
  );
  archive.mockImplementation(() => {
    repository.archived = true;
  });
  await expect(delivery.prepare(approval)).rejects.toMatchObject({ code: 'projectChanged' });
  expect(requests).toHaveLength(1);
});

it.skipIf(process.platform !== 'win32')(
  'does not bind running permissions to a branch switched during configuration',
  async () => {
    const { repo, delivery, approval, services } = await setup([
      { summary: 'Ready', files: [newFile], service: target },
    ]);
    const plan = await delivery.prepare(approval);
    const save = services.save.bind(services);
    vi.spyOn(services, 'save').mockImplementation(async (...args) => {
      await git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/other');
      return save(...args);
    });
    expect(await delivery.apply(plan.id, { configure: true, trusted: true })).toMatchObject({
      written: [newFile.path],
      configured: false,
      error: { code: 'localServiceReview' },
    });
    expect((await services.state(repo)).config).toBeNull();
  },
);

it('lists safe files, reads only requested text, and applies only a reviewed plan once', async () => {
  const { repo, delivery, requests, approval } = await setup([
    { read: ['README.md'] },
    { summary: 'Ready', files: [newFile, { path: 'README.md', content: '# Updated\n' }] },
  ]);
  const plan = await delivery.prepare(approval);
  expect(plan.read).toEqual(['README.md']);
  expect(requests[0]).toContain('README.md');
  expect(requests[0]).not.toContain('# Example');
  expect(requests.join()).not.toMatch(/\.env|ignored\.txt|never-send-this/);
  expect(requests[1]).toContain('# Example');
  expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('# Example\n');
  await expect(readFile(path.join(repo, newFile.path))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await delivery.apply(plan.id, { configure: false })).toMatchObject({
    written: [newFile.path, 'README.md'],
    configured: false,
  });
  expect(await readFile(path.join(repo, newFile.path), 'utf8')).toBe(newFile.content);
  expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('# Updated\n');
  await expect(delivery.apply(plan.id, { configure: false })).rejects.toMatchObject({
    code: 'projectPlanMissing',
  });
});

it('rejects unapproved providers and disables both preparation and application when access is off', async () => {
  const { delivery, requests, settings, approval, root } = await setup([
    { summary: 'Ready', files: [newFile] },
  ]);
  await expect(delivery.prepare({ ...approval, model: 'other' })).rejects.toMatchObject({
    code: 'projectChanged',
  });
  await expect(delivery.prepare({ ...approval, repositoryPath: root })).rejects.toMatchObject({
    code: 'projectChanged',
  });
  expect(requests).toHaveLength(0);
  const plan = await delivery.prepare(approval);
  settings.enabled = false;
  await expect(delivery.apply(plan.id, { configure: false })).rejects.toMatchObject({
    code: 'projectDisabled',
  });
  await expect(delivery.prepare(approval)).rejects.toMatchObject({ code: 'projectDisabled' });
});

it('detects edits made after review before writing any file', async () => {
  const { repo, delivery, approval } = await setup([
    { read: ['README.md'] },
    { summary: 'Ready', files: [newFile, { path: 'README.md', content: '# Updated\n' }] },
  ]);
  const plan = await delivery.prepare(approval);
  await writeFile(path.join(repo, 'README.md'), '# User wrote this\n');
  await expect(delivery.apply(plan.id, { configure: false })).rejects.toMatchObject({
    code: 'projectChanged',
  });
  expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('# User wrote this\n');
  await expect(readFile(path.join(repo, newFile.path))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('previews shared missing parent directories and creates them only when applied', async () => {
  const entry = { ...newFile, path: 'launch/windows/start.ps1' };
  const notes = { path: 'launch/windows/README.md', content: '# Startup\n' };
  const { repo, delivery, approval } = await setup([{ summary: 'Ready', files: [entry, notes] }]);
  const plan = await delivery.prepare(approval);
  expect(plan).toMatchObject({ directories: ['launch', 'launch/windows'] });
  await expect(lstat(path.join(repo, 'launch'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await delivery.apply(plan.id, { configure: false })).toMatchObject({
    createdDirectories: ['launch', 'launch/windows'],
    written: [entry.path, notes.path],
  });
  expect(await readFile(path.join(repo, entry.path), 'utf8')).toBe(entry.content);
  expect(await readFile(path.join(repo, notes.path), 'utf8')).toBe(notes.content);
});

it.each(['directory', 'junction'] as const)(
  'rejects a planned directory replaced by a %s after review, without writing any file',
  async (kind) => {
    const { root, repo, delivery, approval } = await setup([
      { summary: 'Ready', files: [newFile, { ...newFile, path: 'launch/windows/start.ps1' }] },
    ]);
    const plan = await delivery.prepare(approval);
    const destination = path.join(repo, 'launch');
    const external = path.join(root, 'outside');
    if (kind === 'directory') await mkdir(destination);
    else {
      await mkdir(external);
      await symlink(external, destination, 'junction');
    }
    await expect(delivery.apply(plan.id, { configure: false })).rejects.toMatchObject({
      code: 'projectChanged',
    });
    await expect(lstat(path.join(external, 'windows'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(path.join(repo, newFile.path))).rejects.toMatchObject({ code: 'ENOENT' });
  },
);

it('rejects a path used as both a file and a new directory', async () => {
  const { repo, delivery, approval } = await setup([
    {
      summary: 'Conflict',
      files: [
        { path: 'launch.txt', content: 'Notes' },
        { ...newFile, path: 'launch.txt/start.ps1' },
      ],
    },
  ]);
  await expect(delivery.prepare(approval)).rejects.toMatchObject({ code: 'projectPath' });
  await expect(lstat(path.join(repo, 'launch.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rejects creating a directory ignored by Git', async () => {
  const { repo, delivery, approval } = await setup([
    { summary: 'Ignored', files: [{ ...newFile, path: 'ignored/start.ps1' }] },
  ]);
  await writeFile(path.join(repo, '.gitignore'), '/ignored/\n');
  await expect(delivery.prepare(approval)).rejects.toMatchObject({ code: 'projectPath' });
  await expect(lstat(path.join(repo, 'ignored'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each([
  '../outside.txt',
  'C:/outside.txt',
  'scripts/NUL.txt',
  '.git/hooks/run.ps1',
  'credentials.json',
  'ignored.txt',
])('rejects a proposed target outside the allowed scope: %s', async (unsafe) => {
  const { delivery, approval } = await setup([
    { summary: 'Unsafe', files: [{ ...newFile, path: unsafe }] },
  ]);
  await expect(delivery.prepare(approval)).rejects.toMatchObject({ code: 'projectPath' });
});

it('does not send content from a directory junction', async () => {
  const { root, repo, delivery, requests, approval } = await setup([
    { read: ['external/secret.txt'] },
  ]);
  const external = path.join(root, 'external');
  await mkdir(external);
  await writeFile(path.join(external, 'secret.txt'), 'private contents');
  await symlink(external, path.join(repo, 'external'), 'junction');
  await expect(delivery.prepare(approval)).rejects.toMatchObject({ code: 'projectPath' });
  expect(requests.join()).not.toContain('private contents');
});

it('rejects known credential contents and does not forward them to the model', async () => {
  const { repo, delivery, requests, approval } = await setup([{ read: ['settings.json'] }]);
  await writeFile(
    path.join(repo, 'settings.json'),
    JSON.stringify({ apiKey: 'never-forward-this' }),
  );
  await expect(delivery.prepare(approval)).rejects.toMatchObject({ code: 'projectPath' });
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toContain('never-forward-this');
});

it('rejects hard-linked files even when the visible path is inside the repository', async () => {
  const { root, repo, delivery, requests, approval } = await setup([{ read: ['shared.txt'] }]);
  const source = path.join(root, 'outside.txt');
  await writeFile(source, 'outside text');
  await link(source, path.join(repo, 'shared.txt'));
  await expect(delivery.prepare(approval)).rejects.toMatchObject({ code: 'projectPath' });
  expect(requests.join()).not.toContain('shared.txt');
});

it.skipIf(process.platform !== 'win32')(
  'uses explicit trust to save the generated entry without starting it',
  async () => {
    const { repo, delivery, services, approval } = await setup([
      { summary: 'Ready', files: [newFile], service: target },
    ]);
    const plan = await delivery.prepare(approval);
    await expect(delivery.apply(plan.id, { configure: true })).rejects.toMatchObject({
      code: 'projectInvalid',
    });
    expect(await delivery.apply(plan.id, { configure: true, trusted: true })).toEqual({
      written: [newFile.path],
      createdDirectories: [],
      configured: true,
    });
    expect(await services.state(repo)).toMatchObject({
      status: 'stopped',
      config: target,
      log: '',
    });
  },
);
