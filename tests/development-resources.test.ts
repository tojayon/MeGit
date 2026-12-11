import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { DevelopmentResources } from '../server/development-resources.js';
import { fixture } from './fixtures.js';

it('switches a repository binding independently and keeps credentials out of summaries', async () => {
  const example = await fixture();
  try {
    const protection = vi.fn(async (value: string) =>
      Buffer.from(value, 'base64').reverse().toString('base64'),
    );
    const checkBucket = vi.fn(async () => {});
    const resources = new DevelopmentResources(example.root, protection, checkBucket);
    const first = await resources.describe(example.repo);
    const input = {
      name: 'Development attachments',
      endpoint: 'https://storage.example.test',
      region: 'us-east-1',
      bucket: 'wiki-dev',
      prefix: 'wiki/attachments',
      forcePathStyle: true,
      credentials: { accessKeyId: 'fixture-access', secretAccessKey: 'fixture-secret' },
    };
    const a = await resources.save(first.revision, input);
    const b = await resources.save(a.revision, { ...input, bucket: 'wiki-other', name: 'Other' });
    const binding = {
      resourceId: a.id,
      purpose: 'Attachments',
      variablePrefix: 'MEWIKI_SERVER_S3',
    };
    const bound = await resources.bind(example.repo, b.revision, [binding]);
    const other = path.join(example.root, 'other');
    const both = await resources.bind(other, bound, [binding]);
    await expect(resources.bind(example.repo, bound, [])).rejects.toMatchObject({
      code: 'developmentResourcesChanged',
    });
    const switched = await resources.bind(example.repo, both, [{ ...binding, resourceId: b.id }]);
    await resources.test(switched, b.id);
    expect(checkBucket).toHaveBeenCalledOnce();
    const reopened = new DevelopmentResources(example.root, protection);
    expect(await reopened.environment(example.repo)).toMatchObject({
      MEWIKI_SERVER_S3_BUCKET: 'wiki-other',
      MEWIKI_SERVER_S3_SECRET_ACCESS_KEY: 'fixture-secret',
    });
    expect(await reopened.environment(other)).toMatchObject({
      MEWIKI_SERVER_S3_BUCKET: 'wiki-dev',
    });
    const summary = await reopened.describe(example.repo);
    expect(summary.resources.find((resource) => resource.id === b.id)).toMatchObject({
      hasCredentials: true,
      check: { ok: true },
    });
    expect(JSON.stringify(summary)).not.toMatch(/fixture-secret|fixture-access|encrypted/);
    const disk = await readFile(path.join(example.root, 'development-resources.json'), 'utf8');
    expect(disk).not.toMatch(/fixture-secret|fixture-access/);
  } finally {
    await example.cleanup();
  }
});

it('encrypts credential fields, reveals only an explicitly requested field and resolves bucket references', async () => {
  const example = await fixture();
  try {
    const protection = vi.fn(async (value: string) =>
      Buffer.from(value, 'base64').reverse().toString('base64'),
    );
    const resources = new DevelopmentResources(example.root, protection);
    const created = await resources.saveCredential('initial', {
      name: 'Development account',
      provider: 'MeAccount',
      fields: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          key: 'accessKeyId',
          label: 'Access key',
          type: 'text',
          sensitive: false,
          copyAllowed: true,
          value: 'fixture-access',
        },
        {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          key: 'secretAccessKey',
          label: 'Secret key',
          type: 'password',
          sensitive: true,
          copyAllowed: true,
          value: 'fixture-secret',
        },
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          key: 'blocked',
          label: 'Blocked',
          type: 'password',
          sensitive: true,
          copyAllowed: false,
          value: 'never-copy',
        },
      ],
    });
    const summary = await resources.describe();
    expect(summary.credentials).toMatchObject([
      {
        id: created.id,
        fields: [
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            hasValue: true,
            sensitive: false,
            copyAllowed: true,
          },
          {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            hasValue: true,
            sensitive: true,
            copyAllowed: true,
          },
          {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            hasValue: true,
            sensitive: true,
            copyAllowed: false,
          },
        ],
      },
    ]);
    expect(JSON.stringify(summary)).not.toMatch(/fixture-access|fixture-secret/);
    expect(
      await resources.revealCredentialField(
        summary.revision,
        created.id,
        'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      ),
    ).toMatchObject({ value: 'fixture-secret', copyAllowed: true });
    await expect(
      resources.revealCredentialField(
        summary.revision,
        created.id,
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        'copy',
      ),
    ).rejects.toMatchObject({ code: 'developmentResourcesCopyDenied' });

    const bucket = await resources.save(summary.revision, {
      name: 'Development bucket',
      endpoint: 'https://storage.example.test',
      region: 'us-east-1',
      bucket: 'wiki-dev',
      prefix: '',
      forcePathStyle: false,
      credentialRef: {
        resourceId: created.id,
        accessKeyFieldId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        secretKeyFieldId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      },
    });
    await resources.bind(example.repo, bucket.revision, [
      {
        resourceId: bucket.id,
        purpose: 'Attachments',
        variablePrefix: 'MEWIKI_SERVER_S3',
      },
    ]);
    expect(await resources.environment(example.repo)).toMatchObject({
      MEWIKI_SERVER_S3_ACCESS_KEY_ID: 'fixture-access',
      MEWIKI_SERVER_S3_SECRET_ACCESS_KEY: 'fixture-secret',
    });
    expect(protection).toHaveBeenCalled();
  } finally {
    await example.cleanup();
  }
});
