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
const bucketCredentialsSchema = z.strictObject({
  accessKeyId: z.string().regex(/^[a-zA-Z0-9_+=,.@-]{1,512}$/),
  secretAccessKey: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[\x21-\x7e]+$/),
});
const inputSchema = bucketSchema.extend({
  id: z.uuid().optional(),
  credentials: bucketCredentialsSchema.optional(),
  credentialRef: z
    .strictObject({
      resourceId: z.uuid(),
      accessKeyFieldId: z.uuid(),
      secretKeyFieldId: z.uuid(),
    })
    .optional(),
});
const savedSchema = bucketSchema.extend({
  id: z.uuid(),
  encrypted: z.string().min(1).max(24000).optional(),
  credentialRef: inputSchema.shape.credentialRef,
  check: z.strictObject({ ok: z.boolean(), at: z.number() }).optional(),
});
const credentialFieldInputSchema = z.strictObject({
  id: z.uuid(),
  key: z
    .string()
    .trim()
    .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),
  label: z.string().trim().min(1).max(100),
  type: z.enum(['text', 'url', 'password']),
  sensitive: z.boolean(),
  copyAllowed: z.boolean(),
  value: z.string().max(8192).optional(),
});
const credentialInputSchema = z.strictObject({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(100),
  provider: z.string().trim().max(100),
  fields: z.array(credentialFieldInputSchema).min(1).max(64),
});
const savedCredentialSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  provider: z.string().trim().max(100),
  fields: z
    .array(credentialFieldInputSchema.omit({ value: true }).extend({ hasValue: z.boolean() }))
    .max(64),
  encryptedValues: z.string().max(524288),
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
  credentials: z.array(savedCredentialSchema).max(256).default([]),
  bindings: z.record(z.string(), z.array(bindingSchema).max(16)),
});
type Store = z.infer<typeof storeSchema>;
type Credentials = z.infer<typeof bucketCredentialsSchema>;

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
        return { revision: 'initial', resources: [], credentials: [], bindings: {} };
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
    const bindings = root ? (store.bindings[repoKey(root)] ?? []) : [];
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
          hasCredentials: !!encrypted || !!resource.credentialRef,
          repositories: boundOnly
            ? []
            : Object.entries(store.bindings)
                .filter(([, items]) => items.some((item) => item.resourceId === resource.id))
                .map(([repo]) => repo),
        })),
      credentials: store.credentials
        .filter(
          ({ id }) =>
            !boundOnly ||
            store.resources.some(
              (resource) =>
                resource.credentialRef?.resourceId === id &&
                bindings.some((binding) => binding.resourceId === resource.id),
            ),
        )
        .map((credential) => ({
          id: credential.id,
          name: credential.name,
          provider: credential.provider,
          fields: credential.fields,
        })),
    };
  }

  async saveCredential(revision: unknown, input: unknown) {
    const parsed = credentialInputSchema.safeParse(input);
    if (
      !parsed.success ||
      new Set(parsed.data.fields.map(({ id }) => id)).size !== parsed.data.fields.length ||
      new Set(parsed.data.fields.map(({ key }) => key.toLowerCase())).size !==
        parsed.data.fields.length
    )
      throw new AppError('developmentResourcesInvalid');
    const { id = randomUUID(), ...config } = parsed.data;
    const next = await this.change(revision, async (store) => {
      const index = store.credentials.findIndex((credential) => credential.id === id);
      const previous = store.credentials[index];
      if ((!previous && store.credentials.length >= 256) || (parsed.data.id && !previous))
        throw new AppError('developmentResourcesInvalid');
      const referencedFields = store.resources
        .filter((resource) => resource.credentialRef?.resourceId === id)
        .flatMap((resource) => [
          resource.credentialRef!.accessKeyFieldId,
          resource.credentialRef!.secretKeyFieldId,
        ]);
      if (referencedFields.some((fieldId) => !config.fields.some((field) => field.id === fieldId)))
        throw new AppError('developmentResourceInUse', 409);
      const oldValues = previous ? await this.credentialValues(previous) : {};
      const values: Record<string, string> = {};
      for (const field of config.fields) {
        if (field.value !== undefined && field.value !== '') values[field.id] = field.value;
        else if (Object.hasOwn(oldValues, field.id)) values[field.id] = oldValues[field.id];
      }
      const encryptedValues = Object.keys(values).length
        ? await this.protect(Buffer.from(JSON.stringify(values)).toString('base64'))
        : '';
      if (encryptedValues.length > 524288) throw new AppError('developmentResourcesInvalid');
      const credential = {
        id,
        name: config.name,
        provider: config.provider,
        fields: config.fields.map(({ value: _value, ...field }) => ({
          ...field,
          hasValue: Object.hasOwn(values, field.id),
        })),
        encryptedValues,
      };
      if (previous) store.credentials[index] = credential;
      else store.credentials.push(credential);
      for (const resource of store.resources) {
        const ref = resource.credentialRef;
        if (ref?.resourceId !== id) continue;
        if (
          !bucketCredentialsSchema.safeParse({
            accessKeyId: values[ref.accessKeyFieldId],
            secretAccessKey: values[ref.secretKeyFieldId],
          }).success
        )
          throw new AppError('developmentResourcesInvalid');
        if (
          values[ref.accessKeyFieldId] !== oldValues[ref.accessKeyFieldId] ||
          values[ref.secretKeyFieldId] !== oldValues[ref.secretKeyFieldId]
        )
          delete resource.check;
      }
    });
    return { id, revision: next };
  }

  async removeCredential(revision: unknown, id: unknown) {
    return this.change(revision, (store) => {
      if (!store.credentials.some((credential) => credential.id === id))
        throw new AppError('developmentResourcesInvalid');
      if (store.resources.some((resource) => resource.credentialRef?.resourceId === id))
        throw new AppError('developmentResourceInUse', 409);
      store.credentials = store.credentials.filter((credential) => credential.id !== id);
    });
  }

  async revealCredentialField(
    revision: unknown,
    id: unknown,
    fieldId: unknown,
    purpose: unknown = 'view',
  ) {
    const store = await this.read();
    if (store.revision !== revision) throw new AppError('developmentResourcesChanged', 409);
    const credential = store.credentials.find((item) => item.id === id);
    const field = credential?.fields.find((item) => item.id === fieldId);
    if (!credential || !field) throw new AppError('developmentResourcesInvalid');
    if (purpose !== 'view' && purpose !== 'copy') throw new AppError('developmentResourcesInvalid');
    if (purpose === 'copy' && !field.copyAllowed)
      throw new AppError('developmentResourcesCopyDenied', 403);
    const values = await this.credentialValues(credential);
    if (!Object.hasOwn(values, field.id)) throw new AppError('developmentResourcesInvalid');
    return { value: values[field.id], copyAllowed: field.copyAllowed, sensitive: field.sensitive };
  }

  private async credentialValues(
    credential: Store['credentials'][number],
  ): Promise<Record<string, string>> {
    if (!credential.encryptedValues) return {};
    try {
      const decrypted = await this.protect(credential.encryptedValues, true);
      const values = z
        .record(z.string(), z.string())
        .parse(JSON.parse(Buffer.from(decrypted, 'base64').toString('utf8')));
      return values;
    } catch {
      throw new AppError('developmentResourcesStorage', 503);
    }
  }

  async save(revision: unknown, input: unknown) {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) throw new AppError('developmentResourcesInvalid');
    const { id = randomUUID(), credentials, credentialRef, ...config } = parsed.data;
    if (credentials && credentialRef) throw new AppError('developmentResourcesInvalid');
    const next = await this.change(revision, async (store) => {
      const index = store.resources.findIndex((resource) => resource.id === id);
      const previous = store.resources[index];
      if (
        (!previous && !credentials && !parsed.data.credentialRef) ||
        (parsed.data.id && !previous) ||
        (!previous && store.resources.length >= 256)
      )
        throw new AppError('developmentResourcesInvalid');
      if (previous && previous.endpoint !== config.endpoint && !credentials && !credentialRef)
        throw new AppError('developmentResourcesInvalid');
      if (credentialRef) {
        const credential = store.credentials.find((item) => item.id === credentialRef.resourceId);
        if (!credential || credentialRef.accessKeyFieldId === credentialRef.secretKeyFieldId)
          throw new AppError('developmentResourcesInvalid');
        const values = await this.credentialValues(credential);
        if (
          !bucketCredentialsSchema.safeParse({
            accessKeyId: values[credentialRef.accessKeyFieldId],
            secretAccessKey: values[credentialRef.secretKeyFieldId],
          }).success
        )
          throw new AppError('developmentResourcesInvalid');
      }
      const encrypted = credentials
        ? await this.protect(Buffer.from(JSON.stringify(credentials)).toString('base64'))
        : credentialRef
          ? undefined
          : previous?.encrypted;
      const resource = {
        ...config,
        id,
        encrypted,
        credentialRef: encrypted ? undefined : (credentialRef ?? previous?.credentialRef),
      };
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

  private async bucketCredentials(
    store: Store,
    resource: Store['resources'][number],
  ): Promise<Credentials> {
    if (resource.credentialRef) {
      const credential = store.credentials.find(
        ({ id }) => id === resource.credentialRef?.resourceId,
      );
      if (!credential) throw new AppError('developmentResourcesStorage', 503);
      const values = await this.credentialValues(credential);
      const accessKeyId = values[resource.credentialRef.accessKeyFieldId];
      const secretAccessKey = values[resource.credentialRef.secretKeyFieldId];
      return bucketCredentialsSchema.parse({ accessKeyId, secretAccessKey });
    }
    if (!resource.encrypted) throw new AppError('developmentResourcesStorage', 503);
    const decrypted = await this.protect(resource.encrypted, true);
    return bucketCredentialsSchema.parse(
      JSON.parse(Buffer.from(decrypted, 'base64').toString('utf8')),
    );
  }

  async test(revision: unknown, id: unknown) {
    const store = await this.read();
    if (store.revision !== revision) throw new AppError('developmentResourcesChanged', 409);
    const resource = store.resources.find((item) => item.id === id);
    if (!resource) throw new AppError('developmentResourcesInvalid');
    const credentials = await this.bucketCredentials(store, resource);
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
      const credentials = await this.bucketCredentials(store, resource);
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
