import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Database, FlaskConical, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  BucketConfiguration,
  BucketResource,
  DevelopmentResourceView,
  ResourceBinding,
} from '../../shared/development-resources';
import { request } from '../lib/api';
import { formatError } from '../lib/messages';
import { Button } from './Button';
import { Field } from './Field';
import { IconButton } from './IconButton';

const emptyBucket: BucketConfiguration = {
  name: '',
  endpoint: '',
  region: 'us-east-1',
  bucket: '',
  prefix: 'mewiki/attachments',
  forcePathStyle: true,
};
const emptyBinding: ResourceBinding = {
  resourceId: '',
  purpose: '',
  variablePrefix: 'MEWIKI_SERVER_S3',
};
type Draft = BucketConfiguration & { id?: string; accessKeyId: string; secretAccessKey: string };

export function DevelopmentResourcesButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <IconButton
      className="nodrag nopan"
      size="small"
      label={t('developmentResources.title')}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      <Database size={15} />
    </IconButton>
  );
}

export function DevelopmentResourcesPage({
  repository,
  active = true,
  navigation,
  example,
}: {
  repository?: { id: string; name: string };
  active?: boolean;
  navigation?: ReactNode;
  example?: DevelopmentResourceView;
}) {
  const { t, i18n } = useTranslation();
  const endpoint = repository
    ? `/repositories/${encodeURIComponent(repository.id)}/development-resources`
    : '/development-resources';
  const formId = useId();
  const [view, setView] = useState(example);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [binding, setBinding] = useState<ResourceBinding>();
  const [editingIndex, setEditingIndex] = useState(-1);
  const [confirmed, setConfirmed] = useState(false);
  const resource = view?.resources.find(({ id }) => id === draft?.id);
  const needsCredentials =
    !resource || resource.endpoint !== draft?.endpoint.trim().replace(/\/$/, '');
  const viewOnly = !!example || !view?.available;
  const editing = !!draft || !!binding;

  useEffect(() => {
    if (example || !active || editing || busy) return;
    const controller = new AbortController();
    void request<DevelopmentResourceView>(endpoint, { signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) setView(next);
      })
      .catch((problem: unknown) => {
        if (!controller.signal.aborted) setError(problem);
      });
    return () => controller.abort();
  }, [endpoint, example, active, editing, busy]);

  async function reload() {
    setBusy(true);
    setError(null);
    try {
      setView(await request<DevelopmentResourceView>(endpoint));
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy(false);
    }
  }

  async function apply(action: string, payload: object, onSaved?: () => void) {
    if (viewOnly || busy || !view) return;
    setBusy(true);
    setError(null);
    try {
      setView(
        await request<DevelopmentResourceView>(endpoint, {
          method: 'POST',
          body: JSON.stringify({ action, revision: view.revision, ...payload }),
        }),
      );
      onSaved?.();
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy(false);
    }
  }

  function edit(item?: BucketResource) {
    const { name, endpoint, region, bucket, prefix, forcePathStyle } = item ?? emptyBucket;
    setError(null);
    setConfirmed(false);
    setDraft({
      id: item?.id,
      name,
      endpoint,
      region,
      bucket,
      prefix,
      forcePathStyle,
      accessKeyId: '',
      secretAccessKey: '',
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft) {
      const { accessKeyId, secretAccessKey, ...config } = draft;
      if (resource?.repositories.length && !confirmed) return;
      void apply(
        'save',
        {
          resource: {
            ...config,
            ...(accessKeyId || secretAccessKey
              ? { credentials: { accessKeyId, secretAccessKey } }
              : {}),
          },
        },
        () => setDraft(undefined),
      );
    } else if (binding && view && repository) {
      const bindings = [...view.bindings];
      if (editingIndex < 0) bindings.push(binding);
      else bindings[editingIndex] = binding;
      void apply('bind', { bindings }, () => setBinding(undefined));
    }
  }

  return (
    <section
      className="development-resource-page"
      aria-labelledby={`${formId}-title`}
      hidden={!active}
    >
      <header className="development-resource-header">
        <h2 id={`${formId}-title`}>{t('developmentResources.storage')}</h2>
        {navigation}
      </header>
      <form id={formId} className="dialog-body" onSubmit={submit}>
        {error != null && (
          <div>
            <p className="error-message" role="alert">
              {formatError(error)}
            </p>
            <Button size="compact" disabled={busy} onClick={() => void reload()}>
              {t('repository.retry')}
            </Button>
          </div>
        )}
        {!view && error == null && <p role="status">{t('localService.loading')}</p>}
        {view && !view.available && <p role="status">{t('developmentResources.windowsOnly')}</p>}
        {draft ? (
          <>
            {(['name', 'endpoint', 'region', 'bucket', 'prefix'] as const).map((key) => (
              <Field key={key} label={t(`developmentResources.${key}`)}>
                <input
                  value={draft[key]}
                  required={key !== 'prefix'}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                />
              </Field>
            ))}
            <label className="branch-checkbox">
              <input
                type="checkbox"
                checked={draft.forcePathStyle}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, forcePathStyle: event.target.checked })}
              />
              {t('developmentResources.pathStyle')}
            </label>
            {(['accessKeyId', 'secretAccessKey'] as const).map((key) => (
              <Field
                key={key}
                label={t(`developmentResources.${key}`)}
                hint={
                  !needsCredentials && key === 'accessKeyId'
                    ? t('developmentResources.keepCredentials')
                    : undefined
                }
              >
                <input
                  type="password"
                  autoComplete="off"
                  value={draft[key]}
                  disabled={busy}
                  required={needsCredentials || !!draft.accessKeyId || !!draft.secretAccessKey}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                />
              </Field>
            ))}
            {!!resource?.repositories.length && (
              <div>
                <ul className="development-resource-list">
                  {resource.repositories.map((repo) => (
                    <li key={repo}>{repo}</li>
                  ))}
                </ul>
                <label className="branch-checkbox">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={busy}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  {t('developmentResources.confirmShared')}
                </label>
              </div>
            )}
          </>
        ) : binding ? (
          <>
            <Field label={t('developmentResources.purpose')}>
              <input
                value={binding.purpose}
                required
                maxLength={100}
                disabled={busy}
                onChange={(event) => setBinding({ ...binding, purpose: event.target.value })}
              />
            </Field>
            <Field label={t('developmentResources.bucketResource')}>
              <select
                required
                value={binding.resourceId}
                disabled={busy}
                onChange={(event) => setBinding({ ...binding, resourceId: event.target.value })}
              >
                <option value="">{t('developmentResources.chooseResource')}</option>
                {view?.resources.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.bucket}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('developmentResources.variablePrefix')}>
              <input
                value={binding.variablePrefix}
                required
                maxLength={64}
                disabled={busy}
                onChange={(event) => setBinding({ ...binding, variablePrefix: event.target.value })}
              />
            </Field>
          </>
        ) : (
          view?.available && (
            <>
              {repository && (
                <section className="development-resource-section">
                  <h3>
                    {t('developmentResources.bindings')} · {repository.name}
                  </h3>
                  {!view.bindings.length && (
                    <p className="muted">{t('developmentResources.noBindings')}</p>
                  )}
                  <ul className="development-resource-list">
                    {view.bindings.map((item, index) => (
                      <li key={item.variablePrefix} className="development-resource-row">
                        <div>
                          <strong>{item.purpose}</strong>
                          <div>{view.resources.find(({ id }) => id === item.resourceId)?.name}</div>
                          <code>{item.variablePrefix}</code>
                        </div>
                        <IconButton
                          label={t('developmentResources.editBinding', { name: item.purpose })}
                          disabled={viewOnly || busy}
                          onClick={() => {
                            setError(null);
                            setEditingIndex(index);
                            setBinding(item);
                          }}
                        >
                          <Pencil size={15} />
                        </IconButton>
                        <IconButton
                          label={t('developmentResources.removeBinding', { name: item.purpose })}
                          disabled={viewOnly || busy}
                          onClick={() =>
                            void apply('bind', {
                              bindings: view.bindings.filter((_, at) => at !== index),
                            })
                          }
                        >
                          <Trash2 size={15} />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                  <Button
                    size="compact"
                    icon={<Plus size={15} />}
                    disabled={viewOnly || busy || !view.resources.length}
                    onClick={() => {
                      setError(null);
                      setEditingIndex(-1);
                      setBinding(emptyBinding);
                    }}
                  >
                    {t('developmentResources.addBinding')}
                  </Button>
                </section>
              )}
              <section className="development-resource-section">
                <h3>{t('developmentResources.bucketResources')}</h3>
                <ul className="development-resource-list">
                  {view.resources.map((item) => (
                    <li key={item.id} className="development-resource-row">
                      <div>
                        <strong>{item.name}</strong>
                        <div>
                          {item.bucket} · {item.endpoint}
                        </div>
                        {item.check && (
                          <div role="status">
                            {t(
                              item.check.ok
                                ? 'developmentResources.checkPassed'
                                : 'developmentResources.checkFailed',
                            )}
                            {' · '}
                            {new Intl.DateTimeFormat(i18n.language, {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            }).format(item.check.at)}
                          </div>
                        )}
                      </div>
                      <IconButton
                        label={t('developmentResources.test', { name: item.name })}
                        disabled={viewOnly || busy}
                        onClick={() => void apply('test', { id: item.id })}
                      >
                        <FlaskConical size={15} />
                      </IconButton>
                      <IconButton
                        label={t('developmentResources.editResource', { name: item.name })}
                        disabled={viewOnly || busy}
                        onClick={() => edit(item)}
                      >
                        <Pencil size={15} />
                      </IconButton>
                      <IconButton
                        label={t('developmentResources.removeResource', { name: item.name })}
                        variant="danger"
                        disabled={viewOnly || busy || !!item.repositories.length}
                        onClick={() => void apply('remove', { id: item.id })}
                      >
                        <Trash2 size={15} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
                <Button
                  size="compact"
                  icon={<Plus size={15} />}
                  disabled={viewOnly || busy}
                  onClick={() => edit()}
                >
                  {t('developmentResources.addResource')}
                </Button>
              </section>
            </>
          )
        )}
      </form>
      {(draft || binding) && (
        <footer className="development-resource-footer">
          <Button
            disabled={busy}
            onClick={() => {
              setDraft(undefined);
              setBinding(undefined);
              setError(null);
            }}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            icon={<Save size={16} />}
            busy={busy}
            disabled={!!resource?.repositories.length && !confirmed}
          >
            {t('common.save')}
          </Button>
        </footer>
      )}
    </section>
  );
}
