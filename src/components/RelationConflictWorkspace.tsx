import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { FileWarning, Save, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  conflictTextLimit,
  containsConflictMarkers,
  type ConflictBatchResult,
  type ConflictRead,
  type ConflictSave,
  type ConflictSnapshot,
  type PendingMerge,
} from '../../shared/relation-conflicts';
import { formatError } from '../lib/messages';
import { Button } from './Button';
import { Field } from './Field';

const CodeEditor = lazy(() => import('./RepositoryCodeEditor'));

export function RelationConflictWorkspace({
  pending, read, save, resolve, refresh, onBusy, onDirty, onChange, disabled,
}: {
  pending: PendingMerge;
  read: (edit: ConflictRead, signal: AbortSignal) => Promise<ConflictSnapshot>;
  save: (edit: ConflictSave) => Promise<PendingMerge>;
  resolve?: (guidance: string, signal: AbortSignal) => Promise<ConflictBatchResult>;
  refresh?: () => Promise<void>;
  onBusy?: (busy: boolean) => void;
  onDirty?: (dirty: boolean) => void;
  onChange: (pending: PendingMerge) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const request = useRef<AbortController>(null);
  const [selected, setSelected] = useState('');
  const [file, setFile] = useState<ConflictSnapshot>();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [active, setActive] = useState<'load' | 'save' | 'ai'>();
  const [consent, setConsent] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [report, setReport] = useState<ConflictBatchResult>();
  const dirty = !!file && pending.conflicts.includes(file.path) && draft !== file.value;
  const markers = containsConflictMarkers(draft);
  const busy = !!active || !!disabled;
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  const editText = useCallback((value: string) => setDraft(value), []);
  const current = file && pending.conflicts.includes(file.path) ? file : undefined;

  async function run(task: typeof active, action: (signal: AbortSignal) => Promise<void>) {
    if (busy || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setActive(task);
    onBusy?.(true);
    setError(null);
    try {
      await action(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (task === 'ai') await refresh?.().catch(() => undefined);
      request.current = null;
      setActive(undefined);
      onBusy?.(false);
    }
  }

  function open(path: string) {
    void run('load', async (signal) => {
      setSelected(path);
      setFile(undefined);
      const next = await read({ path, session: pending.session }, signal);
      if (signal.aborted) return;
      setFile(next);
      setDraft(next.value);
    });
  }

  if (!pending.conflicts.length && !report) return null;
  return (
    <section className="relation-merge-conflicts" aria-label={t('relation.merge.conflicts')}>
      {pending.conflicts.length > 0 && <>
        <h3>{t('relation.merge.conflicts')}</h3>
        <div className="relation-conflict-workspace">
          <nav aria-label={t('relation.merge.conflicts')} className="relation-conflict-files">
            {pending.conflicts.map((path) => (
              <Button key={path} size="compact" aria-pressed={selected === path} title={path}
                disabled={busy || dirty} onClick={() => open(path)} icon={<FileWarning size={15} />}>
                <code>{path}</code>
              </Button>
            ))}
          </nav>
          <div className="relation-conflict-editor" aria-busy={!!active}>
            {active === 'load' && <p role="status">{t('common.loading')}</p>}
            {!selected && <p className="muted">{t('relation.merge.conflictHelp')}</p>}
            {current && <>
              <div className="relation-conflict-versions">
                {(['target', 'source'] as const).map((side) => (
                  <section aria-label={t(`relation.conflict.${side}`)} key={side}>
                    <div className="relation-conflict-heading">
                      <h4>{t(`relation.conflict.${side}`)}</h4>
                      <Button size="compact" disabled={busy} onClick={() => editText(current[side])}>
                        {t(`relation.conflict.use_${side}`)}
                      </Button>
                    </div>
                    <pre tabIndex={0}>{current[side]}</pre>
                  </section>
                ))}
              </div>
              {current.base !== null && <details className="relation-conflict-base">
                <summary>{t('relation.conflict.base')}</summary>
                <pre tabIndex={0}>{current.base}</pre>
              </details>}
              <div className="relation-conflict-heading"><h4>{t('relation.conflict.result')}</h4></div>
              <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
                <CodeEditor key={current.revision} path={current.path} label={t('relation.conflict.result')}
                  maxLength={conflictTextLimit} value={draft} disabled={busy} onChange={editText} />
              </Suspense>
              <div className="relation-conflict-actions">
                {markers && <span className="muted">{t('relation.conflict.markers')}</span>}
                {dirty && <Button size="compact" disabled={busy} onClick={() => setDraft(current.value)}>
                  {t('relation.conflict.discard')}
                </Button>}
                <Button size="compact" variant="primary" icon={<Save size={15} />} disabled={busy || markers}
                  onClick={() => void run('save', async () => {
                    const next = await save({ path: current.path, session: pending.session, revision: current.revision, value: draft });
                    setFile(undefined);
                    setSelected('');
                    onChange(next);
                  })}>
                  {t('relation.conflict.save')}
                </Button>
              </div>
            </>}
            {error != null && <p role="alert" className="error-message">{formatError(error)}</p>}
          </div>
        </div>
        {resolve && <div className="relation-conflict-ai">
          {consent && <Field label={t('relation.merge.auto.guidance')}>
            <textarea rows={2} maxLength={2000} value={guidance} disabled={busy}
              onChange={(event) => setGuidance(event.target.value)} />
          </Field>}
          {consent && <p role="status">{t('relation.conflict.aiConsent')}</p>}
          {active === 'ai' && <p role="status">{t('relation.conflict.aiWorking')}</p>}
          <div className="relation-conflict-actions">
            {active === 'ai' && <Button size="compact" onClick={() => request.current?.abort()}>
              {t('relation.merge.auto.stop')}
            </Button>}
            {consent && <Button size="compact" disabled={busy} onClick={() => setConsent(false)}>{t('common.cancel')}</Button>}
            {active !== 'ai' && <Button size="compact" icon={<Sparkles size={15} />} disabled={busy || dirty}
              onClick={() => consent ? void run('ai', async (signal) => {
                setConsent(false);
                setFile(undefined);
                setSelected('');
                const next = await resolve(guidance, signal);
                if (signal.aborted) return;
                setReport(next);
                onChange(next.pending);
              }) : setConsent(true)}>
              {t(consent ? 'relation.conflict.aiConfirm' : 'relation.conflict.ai')}
            </Button>}
          </div>
        </div>}
      </>}
      {report && <div role="status">
        <p>{t('relation.conflict.aiResult', { count: report.resolved.length })}</p>
        {report.paused.some(({ path }) => pending.conflicts.includes(path)) && <ul>
          {report.paused.filter(({ path }) => pending.conflicts.includes(path)).map(({ path, detail, reason }) => (
            <li key={path}><code>{path}</code> {detail ?? t(`relation.conflict.reasons.${reason}`)}</li>
          ))}
        </ul>}
      </div>}
    </section>
  );
}
