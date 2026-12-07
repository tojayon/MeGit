import { useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProjectPlan, ProjectResult } from '../../shared/assistant-project';
import { formatError } from '../lib/messages';
import { Button } from './Button';
import { AssistantCapability } from './AssistantCapability';

function DirectoryList({ directories, label }: { directories: string[]; label: string }) {
  if (!directories.length) return null;
  return (
    <div className="assistant-project-directories">
      <strong>{label}</strong>
      <ul>
        {directories.map((name) => (
          <li key={name}>
            <code>{name}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ProjectReview({
  plan,
  apply,
  busy,
  locked,
  reviewRef,
  showSummary = true,
  repositoryName,
}: {
  plan: ProjectPlan;
  apply: (configure: boolean) => void;
  busy: boolean;
  locked: boolean;
  reviewRef?: Ref<HTMLElement>;
  showSummary?: boolean;
  repositoryName?: string;
}) {
  const { t } = useTranslation();
  const [trusted, setTrusted] = useState(false);
  const target = plan.build ?? plan.service;
  const available = plan.build ? plan.buildAvailable : plan.serviceAvailable;
  return (
    <section
      ref={reviewRef}
      tabIndex={reviewRef ? -1 : undefined}
      className="assistant-project-review"
      aria-label={t('projectDelivery.review')}
    >
      <h3>{t('projectDelivery.review')}</h3>
      {repositoryName && (
        <p>
          {t('projectDelivery.repository')}: <strong>{repositoryName}</strong>
        </p>
      )}
      {showSummary && <p>{plan.summary}</p>}
      {plan.read.length > 0 && (
        <details>
          <summary>{t('projectDelivery.sentFiles', { count: plan.read.length })}</summary>
          <ul>
            {plan.read.map((name) => (
              <li key={name}>
                <code>{name}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
      <DirectoryList
        directories={plan.directories}
        label={t('projectDelivery.plannedDirectories')}
      />
      {plan.files.map((file) => (
        <details key={file.path}>
          <summary>
            <span>
              {t(file.before === null ? 'projectDelivery.create' : 'projectDelivery.edit')}
            </span>{' '}
            <code>{file.path}</code>
          </summary>
          {file.before !== null && (
            <>
              <p>{t('projectDelivery.before')}</p>
              <pre tabIndex={0} aria-label={t('projectDelivery.before')}>
                {file.before}
              </pre>
            </>
          )}
          <p>{t('projectDelivery.after')}</p>
          <pre tabIndex={0} aria-label={t('projectDelivery.after')}>
            {file.content}
          </pre>
        </details>
      ))}
      {target && (
        <div className="assistant-project-config">
          <strong>{t(plan.build ? 'localBuild.title' : 'projectDelivery.service')}</strong>
          <p>
            <code>{target.entry}</code>
          </p>
          <p>
            {t('localService.directory')}: <code>{target.directory}</code>
            {plan.service && (
              <>
                {' '}
                ·{' '}
                {plan.service.port == null
                  ? t('projectDelivery.portNone')
                  : t('localService.listenPort', { port: plan.service.port })}
              </>
            )}
          </p>
          {(plan.replacesService || plan.replacesBuild) && (
            <p className="muted">
              {t(plan.build ? 'localBuild.configReplaces' : 'projectDelivery.configReplaces')}
            </p>
          )}
          {available ? (
            <label className="assistant-diff-option">
              <input
                type="checkbox"
                checked={trusted}
                disabled={busy || locked}
                onChange={(event) => setTrusted(event.target.checked)}
              />
              <span>{t(plan.build ? 'localBuild.trust' : 'projectDelivery.trust')}</span>
            </label>
          ) : (
            <p className="muted">
              {t(plan.build ? 'errors.localBuildUnavailable' : 'errors.localServiceUnavailable')}
            </p>
          )}
        </div>
      )}
      {!locked && (
        <div className="settings-actions">
          <Button
            variant={available ? 'default' : 'primary'}
            disabled={busy}
            onClick={() => apply(false)}
          >
            {t('projectDelivery.filesOnly')}
          </Button>
          {available && (
            <Button variant="primary" disabled={!trusted || busy} onClick={() => apply(true)}>
              {t(plan.build ? 'localBuild.saveConfig' : 'projectDelivery.saveConfig')}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

export function ProjectOutcome({
  result,
  busy,
  error,
}: {
  result?: ProjectResult;
  busy: boolean;
  error?: unknown;
}) {
  const { t } = useTranslation();
  const hasChanges =
    result &&
    (result.written.length > 0 || result.createdDirectories.length > 0 || result.configured);
  return (
    <>
      {busy && <p role="status">{t('projectDelivery.applying')}</p>}
      {result && hasChanges && (
        <div role="status" className="assistant-project-config">
          <DirectoryList
            directories={result.createdDirectories}
            label={t('projectDelivery.createdDirectories')}
          />
          {result.written.length > 0 && (
            <>
              <strong>{t('projectDelivery.written', { count: result.written.length })}</strong>
              <ul>
                {result.written.map((name) => (
                  <li key={name}>
                    <code>{name}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
          {result.configured && (
            <p>
              {t(result.configuredBuild ? 'localBuild.configured' : 'projectDelivery.configured')}
            </p>
          )}
        </div>
      )}
      {!!(error || result?.error) && (
        <p role="alert" className="error-message">
          {formatError(error || result?.error)}
        </p>
      )}
    </>
  );
}

export function AssistantProjectExample() {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<boolean>();
  const [writeEnabled, setWriteEnabled] = useState(false);
  const repository = { id: 'example', name: 'Example Wiki', path: 'C:\\Projects\\Example-Wiki' };
  const entry = 'scripts/start.ps1';
  return (
    <section className="design-card">
      <h2>{t('projectDelivery.title')}</h2>
      <AssistantCapability
        settings={{
          endpoint: 'http://127.0.0.1:8080/v1/chat/completions',
          model: 'local-model',
          hasApiKey: false,
          projectDelivery: true,
        }}
        repository={repository}
        referenceCount={1}
        writable={writeEnabled}
        busy={false}
        onGrant={async () => setWriteEnabled(true)}
        onRevoke={async () => setWriteEnabled(false)}
      />
      <ProjectReview
        plan={{
          id: 'example',
          summary: t('projectDelivery.example'),
          read: ['README.md'],
          directories: ['scripts'],
          files: [
            { path: entry, before: null, content: "& node 'server.js'\nexit $LASTEXITCODE\n" },
          ],
          service: { kind: 'powershell', directory: '.', entry, port: null },
          serviceAvailable: true,
        }}
        apply={setSelected}
        busy={false}
        locked={selected !== undefined}
      />
      {selected !== undefined && (
        <ProjectOutcome
          busy={false}
          result={{ written: [entry], createdDirectories: ['scripts'], configured: selected }}
        />
      )}
    </section>
  );
}
