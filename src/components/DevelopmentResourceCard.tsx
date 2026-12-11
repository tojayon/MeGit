import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Clipboard, Database, Eye, EyeOff, KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CredentialResource } from '../../shared/development-resources';
import { request } from '../lib/api';
import { formatError } from '../lib/messages';
import { copyTextWithExpiry } from '../lib/temporary-clipboard';
import { IconButton } from './IconButton';

export interface ResourceCardSummary {
  category: 'storage' | 'credentials';
  title: string;
  detail?: string;
  status?: string;
}

export function DevelopmentResourceCard({
  summary,
  selected,
  expanded = false,
  onToggle,
  onOpen,
  credential,
  revision,
}: {
  summary: ResourceCardSummary;
  selected?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  onOpen?: () => void;
  credential?: CredentialResource;
  revision?: string;
}) {
  const { t } = useTranslation();
  const detailsId = useId();
  const Icon = summary.category === 'storage' ? Database : KeyRound;
  return (
    <article
      className={`development-resource-card${selected ? ' is-selected' : ''}`}
      data-testid="development-resource-node"
      data-expanded={expanded}
    >
      <IconButton
        className="development-resource-card-trigger"
        label={summary.title}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          onToggle?.();
        }}
      >
        <Icon size={20} aria-hidden="true" />
      </IconButton>
      {expanded && (
        <div className="development-resource-card-detail nodrag nopan" id={detailsId}>
          <div className="development-resource-card-heading">
            <h3 title={summary.title}>{summary.title}</h3>
            {onOpen && (
              <IconButton
                className="nodrag nopan"
                label={t('developmentResources.openCardResource', { name: summary.title })}
                size="small"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpen();
                }}
              >
                <ArrowUpRight size={16} />
              </IconButton>
            )}
          </div>
          <div className="development-resource-card-body nowheel">
            {summary.detail && <p title={summary.detail}>{summary.detail}</p>}
            {credential && revision ? (
              <ResourceCredentialFields
                key={revision}
                credential={credential}
                revision={revision}
              />
            ) : (
              summary.status && <p className="muted">{summary.status}</p>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

function ResourceCredentialFields({
  credential,
  revision,
}: {
  credential: CredentialResource;
  revision: string;
}) {
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState<{ id: string; value: string }>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<unknown>();
  const operation = useRef<AbortController | null>(null);
  const noticeVersion = useRef(0);
  useLayoutEffect(
    () => () => {
      operation.current?.abort();
      noticeVersion.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(undefined), 30_000);
    return () => clearTimeout(timer);
  }, [revealed]);

  async function act(fieldId: string, label: string, purpose: 'view' | 'copy') {
    if (operation.current) return;
    if (purpose === 'view' && revealed?.id === fieldId) {
      setRevealed(undefined);
      return;
    }
    const controller = new AbortController();
    operation.current = controller;
    const version = ++noticeVersion.current;
    setPending(true);
    setError(undefined);
    setNotice('');
    try {
      const { value } = await request<{ value: string }>('/development-resources', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          action: 'credential-reveal',
          revision,
          id: credential.id,
          fieldId,
          purpose,
        }),
      });
      if (controller.signal.aborted) return;
      if (purpose === 'view') setRevealed({ id: fieldId, value });
      else {
        try {
          const { cleanup } = await copyTextWithExpiry(value);
          if (controller.signal.aborted) return;
          setNotice(t('developmentResources.copied', { name: label, seconds: 30 }));
          void cleanup.then((status) => {
            if (noticeVersion.current !== version) return;
            setNotice(
              t(
                status === 'cleared'
                  ? 'developmentResources.clipboardCleared'
                  : status === 'changed'
                    ? 'developmentResources.clipboardChanged'
                    : 'developmentResources.clipboardUnavailable',
              ),
            );
          });
        } catch {
          if (!controller.signal.aborted) setNotice(t('developmentResources.clipboardWriteFailed'));
        }
      }
    } catch (problem) {
      if (!controller.signal.aborted) setError(problem);
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <>
      <ul className="development-resource-card-fields">
        {credential.fields.map((field) => {
          const visible = revealed?.id === field.id;
          return (
            <li key={field.id}>
              <div>
                <strong>{field.label}</strong>
                <span>
                  {visible
                    ? revealed.value
                    : field.hasValue
                      ? '••••••••'
                      : t('developmentResources.noValue')}
                </span>
              </div>
              {field.hasValue && (
                <IconButton
                  size="small"
                  disabled={pending}
                  label={t(
                    visible ? 'developmentResources.hideValue' : 'developmentResources.showValue',
                    { name: field.label },
                  )}
                  onClick={() => void act(field.id, field.label, 'view')}
                >
                  {visible ? <EyeOff size={15} /> : <Eye size={15} />}
                </IconButton>
              )}
              {field.hasValue && field.copyAllowed && (
                <IconButton
                  size="small"
                  disabled={pending}
                  label={t('developmentResources.copyValue', { name: field.label })}
                  onClick={() => void act(field.id, field.label, 'copy')}
                >
                  <Clipboard size={15} />
                </IconButton>
              )}
            </li>
          );
        })}
      </ul>
      {notice && <p role="status">{notice}</p>}
      {Boolean(error) && <p role="alert">{formatError(error)}</p>}
    </>
  );
}
