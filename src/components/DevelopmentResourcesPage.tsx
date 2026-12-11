import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  ArrowUpRight,
  Clipboard,
  Database,
  Eye,
  EyeOff,
  FlaskConical,
  Pencil,
  Plus,
  SquarePlus,
  Save,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  BucketConfiguration,
  BucketResource,
  CredentialField,
  CredentialResource,
  DevelopmentResourceView,
  DevelopmentResourceReference,
  ResourceBinding,
} from '../../shared/development-resources';
import type { FlowResourceCard } from '../../shared/types';
import { request } from '../lib/api';
import { formatError } from '../lib/messages';
import { Button } from './Button';
import { DevelopmentResourceHelp, ResourceField } from './DevelopmentResourceHelp';
import { IconButton } from './IconButton';
import { copyTextWithExpiry } from '../lib/temporary-clipboard';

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
type Draft = BucketConfiguration & { id?: string };
type CredentialFieldDraft = CredentialField & { value: string };
function newCredentialField(): CredentialFieldDraft {
  return {
    id: crypto.randomUUID(),
    key: '',
    label: '',
    type: 'password',
    sensitive: true,
    copyAllowed: false,
    hasValue: false,
    value: '',
  };
}
type CredentialDraft = {
  id?: string;
  name: string;
  provider: string;
  fields: CredentialFieldDraft[];
};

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
  category = 'storage',
  active = true,
  navigation,
  example,
  targetId,
  onAddCard,
  resourceCards,
  addBlocked,
}: {
  repository?: { id: string; name: string };
  category?: 'storage' | 'credentials';
  active?: boolean;
  navigation?: ReactNode;
  example?: DevelopmentResourceView;
  targetId?: string;
  onAddCard?: (reference: DevelopmentResourceReference) => void;
  resourceCards?: FlowResourceCard[];
  addBlocked?: 'locked' | 'full';
}) {
  const { t, i18n } = useTranslation();
  const endpoint = repository
    ? `/repositories/${encodeURIComponent(repository.id)}/development-resources`
    : '/development-resources';
  const formId = useId();
  const [view, setView] = useState(example);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const targetRow = useRef<HTMLLIElement>(null);
  const [draft, setDraft] = useState<Draft>();
  const [credentialDraft, setCredentialDraft] = useState<CredentialDraft>();
  const [binding, setBinding] = useState<ResourceBinding>();
  const [editingIndex, setEditingIndex] = useState(-1);
  const [confirmed, setConfirmed] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [clipboardNotice, setClipboardNotice] = useState('');
  const copyVersion = useRef(0);
  const revealRequest = useRef<AbortController | null>(null);
  const revealTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const resource = view?.resources.find(({ id }) => id === draft?.id);
  const selectedCredential = view?.credentials.find(
    ({ id }) => id === draft?.credentialRef?.resourceId,
  );
  const hasInlineCredential = !!resource?.hasCredentials && !resource.credentialRef;
  const configuredCredential = !!draft?.credentialRef || hasInlineCredential;
  const viewOnly = !!example || !view?.available;
  const editing = !!draft || !!binding || !!credentialDraft;

  useEffect(() => {
    if (active && targetId && !editing)
      targetRow.current?.scrollIntoView({ block: 'nearest' });
  }, [active, editing, targetId, view]);

  function cardAction(item: { id: string; name: string }) {
    if (!onAddCard) return null;
    const existing = resourceCards?.some(
      (card) => card.category === category && card.resourceId === item.id,
    );
    return (
      <IconButton
        label={t(existing ? 'developmentResources.showCard' : 'developmentResources.addCard', { name: item.name })}
        help={!existing && addBlocked ? t(addBlocked === 'locked' ? 'developmentResources.cardLocked' : 'developmentResources.cardFull') : undefined}
        disabled={!existing && !!addBlocked}
        onClick={() => onAddCard({ category, resourceId: item.id })}
      >
        {existing ? <ArrowUpRight size={15} /> : <SquarePlus size={15} />}
      </IconButton>
    );
  }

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

  useLayoutEffect(() => {
    if (!active) return;
    const timers = revealTimers.current;
    return () => {
      revealRequest.current?.abort();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      setRevealed({});
    };
  }, [active]);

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
    setRevealed({});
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
      credentialRef: item?.credentialRef,
    });
  }

  function editCredential(item?: CredentialResource) {
    setError(null);
    setRevealed({});
    setCredentialDraft(
      item
        ? {
            id: item.id,
            name: item.name,
            provider: item.provider,
            fields: item.fields.map((field) => ({ ...field, value: '' })),
          }
        : {
            name: '',
            provider: '',
            fields: [newCredentialField()],
          },
    );
  }

  function revealTimerKey(credentialId: string, fieldId: string) {
    return `${credentialId}:${fieldId}`;
  }

  async function revealField(
    credentialId: string,
    field: CredentialField,
    purpose: 'view' | 'copy',
  ) {
    if (!view || busy || !active) return;
    const controller = new AbortController();
    revealRequest.current = controller;
    setBusy(true);
    setError(null);
    setClipboardNotice('');
    try {
      const result = await request<{ value: string; copyAllowed: boolean; sensitive: boolean }>(
        endpoint,
        {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({
            action: 'credential-reveal',
            revision: view.revision,
            id: credentialId,
            fieldId: field.id,
            purpose,
          }),
        },
      );
      if (controller.signal.aborted) return;
      if (purpose === 'copy') {
        const version = ++copyVersion.current;
        const { cleanup } = await copyTextWithExpiry(result.value).catch(() => {
          setClipboardNotice(t('developmentResources.clipboardWriteFailed'));
          return { cleanup: undefined };
        });
        if (!cleanup) return;
        setClipboardNotice(t('developmentResources.copied', { name: field.label, seconds: 30 }));
        void cleanup.then((status) => {
          if (copyVersion.current !== version) return;
          setClipboardNotice(
            t(
              `developmentResources.clipboard${status === 'cleared' ? 'Cleared' : status === 'changed' ? 'Changed' : 'Unavailable'}`,
            ),
          );
        });
        return;
      }
      const key = revealTimerKey(credentialId, field.id);
      const previous = revealTimers.current.get(key);
      if (previous) clearTimeout(previous);
      setRevealed((values) => ({ ...values, [key]: result.value }));
      revealTimers.current.set(
        key,
        setTimeout(() => {
          setRevealed((values) => {
            const next = { ...values };
            delete next[key];
            return next;
          });
          revealTimers.current.delete(key);
        }, 30_000),
      );
    } catch (problem) {
      if (!controller.signal.aborted) setError(problem);
    } finally {
      if (revealRequest.current === controller) revealRequest.current = null;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (credentialDraft) {
      void apply(
        'credential-save',
        {
          credential: {
            id: credentialDraft.id,
            name: credentialDraft.name,
            provider: credentialDraft.provider,
            fields: credentialDraft.fields.map(({ hasValue: _hasValue, ...field }) => field),
          },
        },
        () => setCredentialDraft(undefined),
      );
    } else if (draft) {
      const config = draft;
      if (resource?.repositories.length && !confirmed) return;
      void apply('save', { resource: config }, () => setDraft(undefined));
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
      data-category={category}
      aria-labelledby={`${formId}-title`}
      hidden={!active}
    >
      <header className="development-resource-header">
        <div className="field-label-row">
          <h2 id={`${formId}-title`}>
            {t(
              category === 'credentials'
                ? 'developmentResources.credentials'
                : 'developmentResources.storage',
            )}
          </h2>
          <DevelopmentResourceHelp topic={category === 'credentials' ? 'credentials' : 'storage'} />
        </div>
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
        {category === 'credentials' && credentialDraft ? (
          <section className="development-resource-section credential-editor">
            <ResourceField topic="credentialName">
              <input
                value={credentialDraft.name}
                required
                maxLength={100}
                disabled={busy}
                onChange={(event) =>
                  setCredentialDraft({ ...credentialDraft, name: event.target.value })
                }
              />
            </ResourceField>
            <ResourceField topic="provider">
              <input
                value={credentialDraft.provider}
                maxLength={100}
                disabled={busy}
                onChange={(event) =>
                  setCredentialDraft({ ...credentialDraft, provider: event.target.value })
                }
              />
            </ResourceField>
            <div className="field-label-row">
              <h3>{t('developmentResources.fields')}</h3>
              <DevelopmentResourceHelp topic="fields" />
            </div>
            {credentialDraft.fields.map((field, index) => (
              <div className="credential-field-editor" key={field.id}>
                <ResourceField topic="fieldKey">
                  <input
                    value={field.key}
                    required
                    maxLength={64}
                    disabled={busy}
                    onChange={(event) =>
                      setCredentialDraft({
                        ...credentialDraft,
                        fields: credentialDraft.fields.map((item, at) =>
                          at === index ? { ...item, key: event.target.value } : item,
                        ),
                      })
                    }
                  />
                </ResourceField>
                <ResourceField topic="fieldLabel">
                  <input
                    value={field.label}
                    required
                    maxLength={100}
                    disabled={busy}
                    onChange={(event) =>
                      setCredentialDraft({
                        ...credentialDraft,
                        fields: credentialDraft.fields.map((item, at) =>
                          at === index ? { ...item, label: event.target.value } : item,
                        ),
                      })
                    }
                  />
                </ResourceField>
                <ResourceField topic="fieldType">
                  <select
                    value={field.type}
                    disabled={busy}
                    onChange={(event) =>
                      setCredentialDraft({
                        ...credentialDraft,
                        fields: credentialDraft.fields.map((item, at) =>
                          at === index
                            ? { ...item, type: event.target.value as CredentialField['type'] }
                            : item,
                        ),
                      })
                    }
                  >
                    <option value="text">{t('developmentResources.textType')}</option>
                    <option value="url">{t('developmentResources.urlType')}</option>
                    <option value="password">{t('developmentResources.passwordType')}</option>
                  </select>
                </ResourceField>
                <ResourceField
                  topic="value"
                  label={
                    field.hasValue
                      ? t('developmentResources.replaceValue')
                      : t('developmentResources.value')
                  }
                >
                  <input
                    type={field.sensitive ? 'password' : 'text'}
                    autoComplete="off"
                    value={field.value}
                    placeholder={
                      field.hasValue ? t('developmentResources.keepCredentials') : undefined
                    }
                    disabled={busy}
                    onChange={(event) =>
                      setCredentialDraft({
                        ...credentialDraft,
                        fields: credentialDraft.fields.map((item, at) =>
                          at === index ? { ...item, value: event.target.value } : item,
                        ),
                      })
                    }
                  />
                </ResourceField>
                <div className="field-label-row">
                  <label className="branch-checkbox">
                    <input
                      type="checkbox"
                      checked={field.sensitive}
                      onChange={(event) =>
                        setCredentialDraft({
                          ...credentialDraft,
                          fields: credentialDraft.fields.map((item, at) =>
                            at === index ? { ...item, sensitive: event.target.checked } : item,
                          ),
                        })
                      }
                    />
                    {t('developmentResources.sensitive')}
                  </label>
                  <DevelopmentResourceHelp topic="sensitive" />
                </div>
                <div className="field-label-row">
                  <label className="branch-checkbox">
                    <input
                      type="checkbox"
                      checked={field.copyAllowed}
                      onChange={(event) =>
                        setCredentialDraft({
                          ...credentialDraft,
                          fields: credentialDraft.fields.map((item, at) =>
                            at === index ? { ...item, copyAllowed: event.target.checked } : item,
                          ),
                        })
                      }
                    />
                    {t('developmentResources.allowCopy')}
                  </label>
                  <DevelopmentResourceHelp topic="allowCopy" />
                </div>
                <IconButton
                  label={t('developmentResources.removeField')}
                  disabled={
                    credentialDraft.fields.length === 1 ||
                    !!view?.resources.some(
                      (resource) =>
                        resource.credentialRef?.resourceId === credentialDraft.id &&
                        [
                          resource.credentialRef?.accessKeyFieldId,
                          resource.credentialRef?.secretKeyFieldId,
                        ].includes(field.id),
                    )
                  }
                  onClick={() =>
                    setCredentialDraft({
                      ...credentialDraft,
                      fields: credentialDraft.fields.filter((_, at) => at !== index),
                    })
                  }
                >
                  <Trash2 size={15} />
                </IconButton>
              </div>
            ))}
            <Button
              size="compact"
              icon={<Plus size={15} />}
              onClick={() =>
                setCredentialDraft({
                  ...credentialDraft,
                  fields: [...credentialDraft.fields, newCredentialField()],
                })
              }
            >
              {t('developmentResources.addField')}
            </Button>
          </section>
        ) : category === 'credentials' ? (
          <section className="development-resource-section">
            {!view?.credentials.length && (
              <p className="muted">{t('developmentResources.emptyCredentials')}</p>
            )}
            {clipboardNotice && <p role="status">{clipboardNotice}</p>}
            {clipboardNotice && (
              <p className="muted">{t('developmentResources.clipboardHistory')}</p>
            )}
            <ul className="development-resource-list">
              {view?.credentials.map((credential) => (
                <li className="credential-resource-row" key={credential.id}
                  ref={targetId === credential.id ? targetRow : undefined}
                  data-resource-target={targetId === credential.id || undefined}>
                  <header>
                    <strong>{credential.name}</strong>
                    <span>{credential.provider}</span>
                    {cardAction(credential)}
                    <IconButton
                      label={t('developmentResources.editCredential', { name: credential.name })}
                      disabled={busy}
                      onClick={() => editCredential(credential)}
                    >
                      <Pencil size={15} />
                    </IconButton>
                    <IconButton
                      label={t('developmentResources.removeCredential', { name: credential.name })}
                      variant="danger"
                      disabled={busy}
                      onClick={() => void apply('credential-remove', { id: credential.id })}
                    >
                      <Trash2 size={15} />
                    </IconButton>
                  </header>
                  {credential.fields.map((field) => {
                    const key = revealTimerKey(credential.id, field.id);
                    const value = revealed[key];
                    return (
                      <div className="credential-value-row" key={field.id}>
                        <div>
                          <strong>{field.label}</strong>
                          <code>{field.key}</code>
                          <span>
                            {field.hasValue
                              ? (value ??
                                (field.sensitive
                                  ? '••••••••'
                                  : t('developmentResources.valueSaved')))
                              : t('developmentResources.noValue')}
                          </span>
                        </div>
                        {field.hasValue && (
                          <IconButton
                            disabled={viewOnly || busy}
                            label={t(
                              value
                                ? 'developmentResources.hideValue'
                                : 'developmentResources.showValue',
                              { name: field.label },
                            )}
                            onClick={() => {
                              if (value) {
                                const timer = revealTimers.current.get(key);
                                if (timer) clearTimeout(timer);
                                revealTimers.current.delete(key);
                                setRevealed((values) => {
                                  const next = { ...values };
                                  delete next[key];
                                  return next;
                                });
                              } else void revealField(credential.id, field, 'view');
                            }}
                          >
                            {value ? <EyeOff size={15} /> : <Eye size={15} />}
                          </IconButton>
                        )}
                        {field.hasValue && field.copyAllowed && (
                          <IconButton
                            disabled={viewOnly || busy}
                            label={t('developmentResources.copyValue', { name: field.label })}
                            onClick={() => void revealField(credential.id, field, 'copy')}
                          >
                            <Clipboard size={15} />
                          </IconButton>
                        )}
                      </div>
                    );
                  })}
                </li>
              ))}
            </ul>
            <Button
              size="compact"
              icon={<Plus size={15} />}
              disabled={viewOnly || busy}
              onClick={() => editCredential()}
            >
              {t('developmentResources.addCredential')}
            </Button>
          </section>
        ) : draft ? (
          <>
            {(['name', 'endpoint', 'region', 'bucket', 'prefix'] as const).map((key) => (
              <ResourceField key={key} topic={key}>
                <input
                  value={draft[key]}
                  required={key !== 'prefix'}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                />
              </ResourceField>
            ))}
            <div className="field-label-row">
              <label className="branch-checkbox">
                <input
                  type="checkbox"
                  checked={draft.forcePathStyle}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...draft, forcePathStyle: event.target.checked })}
                />
                {t('developmentResources.pathStyle')}
              </label>
              <DevelopmentResourceHelp topic="pathStyle" />
            </div>
            <ResourceField topic="credentialReference">
              <select
                value={draft.credentialRef?.resourceId ?? ''}
                disabled={busy}
                required={!hasInlineCredential}
                onChange={(event) => {
                  const selected = view?.credentials.find(({ id }) => id === event.target.value);
                  setDraft({
                    ...draft,
                    credentialRef: selected
                      ? {
                          resourceId: selected.id,
                          accessKeyFieldId:
                            selected.fields.find(
                              (field) => field.key === 'accessKeyId' && field.hasValue,
                            )?.id ?? '',
                          secretKeyFieldId:
                            selected.fields.find(
                              (field) => field.key === 'secretAccessKey' && field.hasValue,
                            )?.id ?? '',
                        }
                      : undefined,
                  });
                }}
              >
                <option value="" disabled={!hasInlineCredential}>
                  {hasInlineCredential
                    ? t('developmentResources.inlineCredential')
                    : t('developmentResources.chooseCredential')}
                </option>
                {view?.credentials.map((credential) => (
                  <option key={credential.id} value={credential.id}>
                    {credential.name}
                  </option>
                ))}
              </select>
            </ResourceField>
            {selectedCredential &&
              draft.credentialRef &&
              (
                [
                  ['accessKeyFieldId', 'accessKeyField'],
                  ['secretKeyFieldId', 'secretKeyField'],
                ] as const
              ).map(([property, label]) => (
                <ResourceField key={property} topic={label}>
                  <select
                    required
                    value={draft.credentialRef?.[property] ?? ''}
                    disabled={busy}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        credentialRef: { ...draft.credentialRef!, [property]: event.target.value },
                      })
                    }
                  >
                    <option value="">{t('developmentResources.chooseCredentialField')}</option>
                    {selectedCredential.fields
                      .filter((field) => field.hasValue)
                      .map((field) => (
                        <option key={field.id} value={field.id}>
                          {field.label} ({field.key})
                        </option>
                      ))}
                  </select>
                </ResourceField>
              ))}
            {!view?.credentials.length && (
              <p className="muted">{t('developmentResources.emptyCredentials')}</p>
            )}
            {!!resource?.repositories.length && (
              <div>
                <ul className="development-resource-list">
                  {resource.repositories.map((repo) => (
                    <li key={repo}>{repo}</li>
                  ))}
                </ul>
                <div className="field-label-row">
                  <label className="branch-checkbox">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      disabled={busy}
                      onChange={(event) => setConfirmed(event.target.checked)}
                    />
                    {t('developmentResources.confirmShared')}
                  </label>
                  <DevelopmentResourceHelp topic="confirmShared" />
                </div>
              </div>
            )}
          </>
        ) : binding ? (
          <>
            <ResourceField topic="purpose">
              <input
                value={binding.purpose}
                required
                maxLength={100}
                disabled={busy}
                onChange={(event) => setBinding({ ...binding, purpose: event.target.value })}
              />
            </ResourceField>
            <ResourceField topic="bucketResource">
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
            </ResourceField>
            <ResourceField topic="variablePrefix">
              <input
                value={binding.variablePrefix}
                required
                maxLength={64}
                disabled={busy}
                onChange={(event) => setBinding({ ...binding, variablePrefix: event.target.value })}
              />
            </ResourceField>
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
                    <li key={item.id} className="development-resource-row"
                      ref={targetId === item.id ? targetRow : undefined}
                      data-resource-target={targetId === item.id || undefined}>
                      <div>
                        <strong>{item.name}</strong>
                        <div>
                          {item.bucket} · {item.endpoint}
                        </div>
                        <div>
                          {item.credentialRef
                            ? view.credentials.find(
                                ({ id }) => id === item.credentialRef?.resourceId,
                              )?.name
                            : item.hasCredentials
                              ? t('developmentResources.inlineCredential')
                              : t('developmentResources.noValue')}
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
                      {cardAction(item)}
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
      {(draft || binding || credentialDraft) && (
        <footer className="development-resource-footer">
          <Button
            disabled={busy}
            onClick={() => {
              setDraft(undefined);
              setCredentialDraft(undefined);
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
            disabled={
              (!!resource?.repositories.length && !confirmed) || (!!draft && !configuredCredential)
            }
          >
            {t('common.save')}
          </Button>
        </footer>
      )}
    </section>
  );
}
