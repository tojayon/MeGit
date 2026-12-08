import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, FolderOpen, Hammer, Play, RotateCw, Save, Square } from 'lucide-react';
import type {
  LocalServiceAction,
  LocalServiceState,
  LocalServiceTarget,
  LocalTaskKind,
} from '../../shared/local-service';
import { request } from '../lib/api';
import { formatError } from '../lib/messages';
import { Button } from './Button';
import { Dialog } from './Dialogs';
import { Field } from './Field';
import type { Repository } from '../../shared/types';

const sample: LocalServiceState = {
  available: true,
  config: { kind: 'npm', directory: '.', entry: 'dev', port: 5173, revision: 'preview' },
  status: 'running',
  log: '> npm run dev\n\n  http://127.0.0.1:5173',
};

const defaultTarget: LocalServiceTarget = { kind: 'npm', directory: '.', entry: 'dev', port: null };
const actionIcons = { start: Play, stop: Square, restart: RotateCw };

function LocalServiceHeading({
  name,
  state,
  mode = 'service',
}: {
  name: string;
  state?: LocalServiceState;
  mode?: LocalTaskKind;
}) {
  const { t } = useTranslation();
  const config = state?.config;
  const entry = config?.kind === 'npm' ? `npm run ${config.entry}` : config?.entry;
  return (
    <div className="local-service-heading">
      <span className="local-service-name" title={name}>
        {name}
      </span>
      {state?.available && config && (
        <div className="local-service-summary">
          <strong role="status" data-status={state.status}>
            {t(
              mode === 'build'
                ? state.exitCode === 0
                  ? 'localBuild.succeeded'
                  : `localBuild.status.${state.status}`
                : `localService.status.${state.status}`,
            )}
          </strong>
          {entry && <code title={entry}>{entry}</code>}
          {config.port != null && (
            <span className="local-service-port">
              {t('localService.listenPort', { port: config.port })}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function LocalServiceOutput({ log, mode = 'service' }: { log: string; mode?: LocalTaskKind }) {
  const { t } = useTranslation();
  const output = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  useLayoutEffect(() => {
    const element = output.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [log]);

  return (
    <pre
      ref={output}
      className="local-service-output"
      data-empty={!log || undefined}
      tabIndex={0}
      aria-label={t(mode === 'build' ? 'localBuild.log' : 'localService.log')}
      onScroll={({ currentTarget }) => {
        const { scrollHeight, scrollTop, clientHeight } = currentTarget;
        follow.current = scrollHeight - scrollTop - clientHeight <= 2;
      }}
    >
      {log || t('localService.noLog')}
    </pre>
  );
}

function LocalServiceButton({
  action,
  mode = 'service',
  busy,
  disabled,
  onClick,
}: {
  action: LocalServiceAction;
  mode?: LocalTaskKind;
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const Icon = mode === 'build' && action === 'start' ? Hammer : actionIcons[action];
  return (
    <Button
      variant={action === 'stop' ? 'danger' : 'primary'}
      className={action === 'stop' ? 'local-service-stop' : undefined}
      size="compact"
      icon={<Icon size={16} />}
      busy={busy}
      disabled={disabled}
      onClick={onClick}
    >
      {t(
        mode === 'build' && action !== 'restart'
          ? `localBuild.${action}`
          : `localService.${action}`,
      )}
    </Button>
  );
}

function LocalServiceOpen({ port }: { port?: number }) {
  const { t } = useTranslation();
  const icon = <ArrowUpRight size={16} aria-hidden="true" />;
  return port === undefined ? (
    <Button size="compact" className="local-service-open" icon={icon} disabled>
      {t('localService.open')}
    </Button>
  ) : (
    <a
      className="button compact local-service-open"
      href={`http://127.0.0.1:${port}`}
      target="_blank"
      rel="noopener noreferrer"
    >
      <span className="button-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="button-label">{t('localService.open')}</span>
    </a>
  );
}

function BuildOutputButton({
  busy,
  disabled,
  onClick,
}: {
  busy?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Button
      size="compact"
      className="local-service-open"
      icon={<FolderOpen size={16} />}
      busy={busy}
      disabled={disabled}
      onClick={onClick}
    >
      {t('localBuild.openOutput')}
    </Button>
  );
}

export function LocalServiceExample({
  name = 'MeGit',
  onClose,
  mode = 'service',
  built = false,
  onBuild,
}: {
  name?: string;
  onClose?: () => void;
  mode?: LocalTaskKind;
  built?: boolean;
  onBuild?: () => void;
}) {
  const { t } = useTranslation();
  const buildSample: LocalServiceState = {
    available: true,
    config: {
      kind: 'npm', entry: 'build', directory: '.', port: null, outputDirectory: 'dist', revision: 'preview',
    },
    status: 'stopped',
    exitCode: built ? 0 : undefined,
    log: built ? '> npm run build\n\n  dist/' : '',
  };
  const [serviceState, setServiceState] = useState(sample);
  const state = mode === 'build' ? buildSample : serviceState;
  const title = t(mode === 'build' ? 'localBuild.title' : 'localService.title');
  const running = state.status === 'running';
  const controls = (
    <footer className="dialog-footer">
      {mode === 'build' && state.config?.outputDirectory && <BuildOutputButton disabled />}
      {running ? (
        <>
          <LocalServiceOpen />
          <LocalServiceButton
            action="stop"
            onClick={() => setServiceState({ ...sample, status: 'stopped' })}
          />
          <LocalServiceButton action="restart" onClick={() => setServiceState(sample)} />
        </>
      ) : (
        <LocalServiceButton
          action="start"
          mode={mode}
          onClick={() => (mode === 'build' ? onBuild?.() : setServiceState(sample))}
        />
      )}
    </footer>
  );
  if (onClose)
    return (
      <Dialog
        title={title}
        titleDetail={<LocalServiceHeading name={name} state={state} mode={mode} />}
        className="local-service-dialog local-service-console"
        onClose={onClose}
      >
        <div className="local-service-console-body">
          <LocalServiceOutput log={state.log} mode={mode} />
        </div>
        {controls}
      </Dialog>
    );

  return (
    <section className="design-card local-service-example" aria-label={t('localService.title')}>
      <div className="local-service-preview">
        <header className="dialog-header">
          <div className="dialog-title-context">
            <h2>{t('localService.title')}</h2>
            <LocalServiceHeading name={name} state={state} />
          </div>
        </header>
        <LocalServiceOutput log={state.log} />
        {controls}
      </div>
    </section>
  );
}

export function LocalServiceDialog({
  repo,
  onClose,
  mode = 'service',
}: {
  repo: Repository;
  onClose: () => void;
  mode?: LocalTaskKind;
}) {
  const { t } = useTranslation();
  const build = mode === 'build';
  const defaultEntry = build ? 'build' : 'dev';
  const endpoint = `/repositories/${encodeURIComponent(repo.id)}/local-${mode}`;
  const [state, setState] = useState<LocalServiceState>();
  const [problem, setProblem] = useState<unknown>(null);
  const [readProblem, setReadProblem] = useState<unknown>(null);
  const [draft, setDraft] = useState<LocalServiceTarget | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [busy, setBusy] = useState<LocalServiceAction | 'save' | 'open-output' | null>(null);
  const [readVersion, setReadVersion] = useState(0);
  const formId = useId();
  const active =
    state?.status === 'starting' || state?.status === 'running' || state?.status === 'stopping';

  useEffect(() => {
    if (busy || draft) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await request<LocalServiceState>(endpoint, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setState(next);
          setReadProblem(null);
        }
      } catch (error) {
        if (!controller.signal.aborted) setReadProblem(error);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 1000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [endpoint, draft, busy, readVersion]);

  function configure() {
    setProblem(null);
    setTrusted(false);
    const config = state?.config;
    setDraft(
      config
        ? {
            kind: config.kind,
            directory: config.directory,
            entry: config.entry,
            port: config.port,
            outputDirectory: config.outputDirectory,
          }
        : { ...defaultTarget, entry: defaultEntry },
    );
  }

  async function operate(action: LocalServiceAction | 'save', input: object) {
    setBusy(action);
    setProblem(null);
    try {
      const next = await request<LocalServiceState>(endpoint, {
        method: action === 'save' ? 'PUT' : 'POST',
        body: JSON.stringify(input),
      });
      setState(next);
      if (action === 'save') setDraft(null);
    } catch (error) {
      setProblem(error);
    } finally {
      setBusy(null);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft && trusted && !busy) {
      const { port, outputDirectory, ...target } = draft;
      void operate('save', {
        ...target,
        ...(!build && { port }),
        ...(build && outputDirectory?.trim() && { outputDirectory: outputDirectory.trim() }),
        revision: state?.config?.revision ?? null,
        trusted,
      });
    }
  }

  async function openOutput() {
    if (!state?.config || busy) return;
    setBusy('open-output');
    setProblem(null);
    try {
      await request(`${endpoint}/open-output`, {
        method: 'POST',
        body: JSON.stringify({ revision: state.config.revision }),
      });
    } catch (error) {
      setProblem(error);
    } finally {
      setBusy(null);
    }
  }

  function action(name: LocalServiceAction) {
    if (state?.config && !busy)
      void operate(name, { action: name, revision: state.config.revision });
  }

  return (
    <Dialog
      title={t(build ? 'localBuild.title' : 'localService.title')}
      titleDetail={
        <LocalServiceHeading name={repo.name} state={draft ? undefined : state} mode={mode} />
      }
      className={draft ? 'local-service-dialog' : 'local-service-dialog local-service-console'}
      onClose={onClose}
      busy={busy !== null}
    >
      <div className={draft ? 'dialog-body' : 'local-service-console-body'}>
        {!state && !readProblem && (
          <p className="local-service-message" role="status">
            {t('localService.loading')}
          </p>
        )}
        {state && !state.available && (
          <p className="error-message local-service-message" role="alert">
            {t(build ? 'errors.localBuildUnavailable' : 'errors.localServiceUnavailable')}
          </p>
        )}
        {state?.available && !draft && !state.config && (
          <p className="local-service-message">
            {t(build ? 'localBuild.unconfigured' : 'localService.unconfigured')}
          </p>
        )}
        {build && !draft && state?.exitCode != null && state.exitCode !== 0 && (
          <p className="error-message local-service-message" role="alert">
            {t('localBuild.exitCode', { code: state.exitCode })}
          </p>
        )}
        {build && !draft && state?.exitCode === 0 && !state.config?.outputDirectory && (
          <p className="local-service-message">{t('localBuild.outputUnconfigured')}</p>
        )}
        {!draft && state?.error && (
          <div className="error-message local-service-message" role="alert">
            <p>{formatError(state.error)}</p>
            {state.ownerPid != null && (
              <p>{t('localService.portOwner', { pid: state.ownerPid })}</p>
            )}
          </div>
        )}
        {draft && (
          <form id={formId} onSubmit={save} className="local-service-form">
            <div className="two-fields">
              <Field label={t('localService.kind')}>
                <select
                  value={draft.kind}
                  disabled={!!busy}
                  onChange={(event) => {
                    const kind = event.target.value === 'powershell' ? 'powershell' : 'npm';
                    setDraft({ ...draft, kind, entry: kind === 'npm' ? defaultEntry : '' });
                  }}
                >
                  <option value="npm">{t('localService.npm')}</option>
                  <option value="powershell">{t('localService.powershell')}</option>
                </select>
              </Field>
              {!build && (
                <Field label={t('localService.port')}>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={draft.port ?? ''}
                    disabled={!!busy}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        port: event.target.value ? event.target.valueAsNumber : null,
                      })
                    }
                  />
                </Field>
              )}
            </div>
            <Field label={t('localService.directory')} hint={t('localService.directoryHint')}>
              <input
                required
                maxLength={500}
                value={draft.directory}
                disabled={!!busy}
                onChange={(event) => setDraft({ ...draft, directory: event.target.value })}
              />
            </Field>
            <Field
              label={t(
                draft.kind === 'npm' ? 'localService.scriptName' : 'localService.scriptPath',
              )}
            >
              <input
                required
                maxLength={500}
                value={draft.entry}
                disabled={!!busy}
                placeholder={
                  draft.kind === 'npm'
                    ? defaultEntry
                    : build
                      ? 'scripts/build-local.ps1'
                      : 'scripts/dev.ps1'
                }
                onChange={(event) => setDraft({ ...draft, entry: event.target.value })}
              />
            </Field>
            {build && (
              <Field
                label={t('localBuild.outputDirectory')}
                hint={t('localBuild.outputDirectoryHint')}
              >
                <input
                  maxLength={500}
                  value={draft.outputDirectory ?? ''}
                  disabled={!!busy}
                  onChange={(event) => setDraft({ ...draft, outputDirectory: event.target.value })}
                />
              </Field>
            )}
            <label className="local-service-trust">
              <input
                type="checkbox"
                checked={trusted}
                disabled={!!busy}
                onChange={(event) => setTrusted(event.target.checked)}
              />
              <span>{t(build ? 'localBuild.trust' : 'localService.trust')}</span>
            </label>
          </form>
        )}
        {problem != null && (
          <p className="error-message local-service-message" role="alert">
            {formatError(problem)}
          </p>
        )}
        {readProblem != null && (
          <p className="error-message local-service-message" role="alert">
            {formatError(readProblem)}
          </p>
        )}
        {!draft && state?.available && state.config && (
          <LocalServiceOutput log={state.log} mode={mode} />
        )}
      </div>
      <footer className="dialog-footer">
        {build &&
          !draft &&
          readProblem == null &&
          state?.available &&
          state.config?.outputDirectory && (
            <BuildOutputButton
              busy={busy === 'open-output'}
              disabled={!!busy}
              onClick={() => void openOutput()}
            />
          )}
        {!build &&
          !draft &&
          !busy &&
          readProblem == null &&
          state?.available &&
          state.status === 'running' &&
          state.config?.port != null && <LocalServiceOpen port={state.config.port} />}
        {readProblem != null && !draft && (
          <Button
            size="compact"
            onClick={() => {
              setReadVersion((version) => version + 1);
            }}
          >
            {t('repository.retry')}
          </Button>
        )}
        {draft ? (
          <>
            <Button
              size="compact"
              disabled={!!busy}
              onClick={() => {
                setDraft(null);
                setProblem(null);
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              size="compact"
              form={formId}
              type="submit"
              variant="primary"
              icon={<Save size={16} />}
              busy={busy === 'save'}
              disabled={!trusted}
            >
              {t('localService.save')}
            </Button>
          </>
        ) : (
          state?.available && (
            <>
              {!active && (
                <Button size="compact" disabled={!!busy} onClick={configure}>
                  {t(build ? 'localBuild.configure' : 'localService.configure')}
                </Button>
              )}
              {state.config && active && (
                <LocalServiceButton
                  action="stop"
                  mode={mode}
                  busy={busy === 'stop'}
                  disabled={!!busy || state.status === 'stopping'}
                  onClick={() => action('stop')}
                />
              )}
              {!build && state.config && state.status === 'running' && (
                <LocalServiceButton
                  action="restart"
                  busy={busy === 'restart'}
                  disabled={!!busy}
                  onClick={() => action('restart')}
                />
              )}
              {state.config && !active && (
                <LocalServiceButton
                  action="start"
                  mode={mode}
                  busy={busy === 'start'}
                  disabled={!!busy}
                  onClick={() => action('start')}
                />
              )}
            </>
          )
        )}
      </footer>
    </Dialog>
  );
}
