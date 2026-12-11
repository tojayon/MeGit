import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import type {
  BucketConfiguration,
  DevelopmentResourceView,
} from '../shared/development-resources.js';
import { AppError } from './errors.js';
import { protectWindowsData } from './windows-protected-data.js';

const bucketSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  endpoint: z
    .string()
    .trim()
    .max(500)
    .transform((value, ctx) => {
      const url = URL.parse(value);
      if (
        url &&
        value.replace(/\/$/, '') === url.origin &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))
      )
        return url.origin;
      ctx.addIssue({ code: 'custom', message: 'Invalid storage endpoint' });
      return z.NEVER;
    }),
  region: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{1,64}$/),
  bucket: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .refine((value) => !value.includes('..')),
  prefix: z
    .string()
    .trim()
    .max(240)
    .refine(
      (value) =>
        value === '' ||
        value
          .split('/')
          .every((part) => /^[a-zA-Z0-9._-]{1,100}$/.test(part) && part !== '.' && part !== '..'),
    ),
  forcePathStyle: z.boolean(),
});
const credentialSchema = z.strictObject({
  accessKeyId: z.string().regex(/^[a-zA-Z0-9_+=,.@-]{1,512}$/),
  secretAccessKey: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[\x21-\x7e]+$/),
});
const inputSchema = bucketSchema.extend({
  id: z.uuid().optional(),
  credentials: credentialSchema.optional(),
});
const savedSchema = bucketSchema.extend({
  id: z.uuid(),
  encrypted: z.string().min(1).max(24000),
  check: z.strictObject({ ok: z.boolean(), at: z.number() }).optional(),
});
const bindingSchema = z.strictObject({
  resourceId: z.uuid(),
  purpose: z.string().trim().min(1).max(100),
  variablePrefix: z
    .string()
    .regex(/^(?:[A-Z][A-Z0-9_]{0,60}_)?S3$/)
    .refine((value) => !value.startsWith('MEGIT_')),
});
const storeSchema = z.strictObject({
  revision: z.union([z.literal('initial'), z.uuid()]),
  resources: z.array(savedSchema).max(256),
  bindings: z.record(z.string(), z.array(bindingSchema).max(16)),
});
type Store = z.infer<typeof storeSchema>;
type Credentials = z.infer<typeof credentialSchema>;

async function checkBucket(bucket: BucketConfiguration, credentials: Credentials) {
  const client = new S3Client({
    endpoint: bucket.endpoint,
    region: bucket.region,
    forcePathStyle: bucket.forcePathStyle,
    credentials,
    maxAttempts: 1,
    followRegionRedirects: false,
  });
  try {
    await client.send(
      new ListObjectsV2Command({
        Bucket: bucket.bucket,
        Prefix: bucket.prefix ? bucket.prefix + '/' : undefined,
        MaxKeys: 0,
      }),
      { abortSignal: AbortSignal.timeout(8000) },
    );
  } finally {
    client.destroy();
  }
}

const repoKey = (root: string) => path.resolve(root).replaceAll('\\', '/').toLowerCase();

export class DevelopmentResources {
  private readonly filename: string;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly directory: string,
    private readonly protect = (value: string, decrypt = false) =>
      protectWindowsData(value, decrypt, 'developmentResourcesStorage'),
    private readonly probe: typeof checkBucket = checkBucket,
  ) {
    this.filename = path.join(directory, 'development-resources.json');
  }

  private async read(): Promise<Store> {
    try {
      return storeSchema.parse(JSON.parse(await readFile(this.filename, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { revision: 'initial', resources: [], bindings: {} };
      throw new AppError('developmentResourcesStorage', 503);
    }
  }

  private async change(revision: unknown, update: (store: Store) => void | Promise<void>) {
    const result = this.pending.then(async () => {
      const store = await this.read();
      if (revision !== store.revision) throw new AppError('developmentResourcesChanged', 409);
      await update(store);
      store.revision = randomUUID();
      const temporary = `${this.filename}.${randomUUID()}.tmp`;
      try {
        await mkdir(this.directory, { recursive: true });
        await writeFile(temporary, JSON.stringify(store), { flag: 'wx', mode: 0o600 });
        await rename(temporary, this.filename);
      } catch {
        throw new AppError('developmentResourcesStorage', 503);
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
      return store.revision;
    });
    this.pending = result.catch(() => {});
    return result;
  }

  async describe(root?: string, boundOnly = false): Promise<DevelopmentResourceView> {
    const store = await this.read();
    const bindings = root ? store.bindings[repoKey(root)] ?? [] : [];
    return {
      revision: store.revision,
      available: process.platform === 'win32',
      bindings,
      resources: store.resources
        .filter(
          (resource) => !boundOnly || bindings.some((item) => item.resourceId === resource.id),
        )
        .map(({ encrypted, ...resource }) => ({
          ...resource,
          hasCredentials: !!encrypted,
          repositories: boundOnly
            ? []
            : Object.entries(store.bindings)
                .filter(([, items]) => items.some((item) => item.resourceId === resource.id))
                .map(([repo]) => repo),
        })),
    };
  }

  async save(revision: unknown, input: unknown) {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) throw new AppError('developmentResourcesInvalid');
    const { id = randomUUID(), credentials, ...config } = parsed.data;
    const next = await this.change(revision, async (store) => {
      const index = store.resources.findIndex((resource) => resource.id === id);
      const previous = store.resources[index];
      if (
        (!previous && !credentials) ||
        (parsed.data.id && !previous) ||
        (!previous && store.resources.length >= 256)
      )
        throw new AppError('developmentResourcesInvalid');
      if (previous && previous.endpoint !== config.endpoint && !credentials)
        throw new AppError('developmentResourcesInvalid');
      const encrypted = credentials
        ? await this.protect(Buffer.from(JSON.stringify(credentials)).toString('base64'))
        : previous.encrypted;
      const resource = { ...config, id, encrypted };
      if (previous) store.resources[index] = resource;
      else store.resources.push(resource);
    });
    return { id, revision: next };
  }

  async bind(root: string, revision: unknown, input: unknown) {
    const parsed = z.array(bindingSchema).max(16).safeParse(input);
    if (
      !parsed.success ||
      new Set(parsed.data.map((item) => item.variablePrefix)).size !== parsed.data.length
    )
      throw new AppError('developmentResourcesInvalid');
    return this.change(revision, (store) => {
      const key = repoKey(root);
      if (
        parsed.data.some((binding) => !store.resources.some(({ id }) => id === binding.resourceId))
      )
        throw new AppError('developmentResourcesInvalid');
      if (parsed.data.length) store.bindings[key] = parsed.data;
      else delete store.bindings[key];
    });
  }

  async remove(revision: unknown, id: unknown) {
    return this.change(revision, (store) => {
      if (!store.resources.some((resource) => resource.id === id))
        throw new AppError('developmentResourcesInvalid');
      if (
        Object.values(store.bindings).some((items) => items.some((item) => item.resourceId === id))
      )
        throw new AppError('developmentResourceInUse', 409);
      store.resources = store.resources.filter((resource) => resource.id !== id);
    });
  }

  private async credentials(encrypted: string) {
    try {
      const value = await this.protect(encrypted, true);
      return credentialSchema.parse(JSON.parse(Buffer.from(value, 'base64').toString('utf8')));
    } catch {
      throw new AppError('developmentResourcesStorage', 503);
    }
  }

  async test(revision: unknown, id: unknown) {
    const store = await this.read();
    if (store.revision !== revision) throw new AppError('developmentResourcesChanged', 409);
    const resource = store.resources.find((item) => item.id === id);
    if (!resource) throw new AppError('developmentResourcesInvalid');
    const credentials = await this.credentials(resource.encrypted);
    const ok = await this.probe(resource, credentials).then(
      () => true,
      () => false,
    );
    await this.change(revision, (latest) => {
      const target = latest.resources.find((item) => item.id === id);
      if (target) target.check = { at: Date.now(), ok };
    });
    return { ok };
  }

  async environment(root: string) {
    const store = await this.read();
    const env: Record<string, string> = {};
    for (const { resourceId, variablePrefix } of store.bindings[repoKey(root)] ?? []) {
      const resource = store.resources.find(({ id }) => id === resourceId);
      if (!resource) throw new AppError('developmentResourcesStorage', 503);
      const credentials = await this.credentials(resource.encrypted);
      for (const [key, value] of Object.entries({
        ENDPOINT: resource.endpoint,
        REGION: resource.region,
        BUCKET: resource.bucket,
        PREFIX: resource.prefix,
        FORCE_PATH_STYLE: String(resource.forcePathStyle),
        ACCESS_KEY_ID: credentials.accessKeyId,
        SECRET_ACCESS_KEY: credentials.secretAccessKey,
      }))
        env[`${variablePrefix}_${key}`] = value;
    }
    return env;
  }
}
