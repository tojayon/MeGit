import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { RelationAutoMergeResult } from '../../shared/types';
import { formatError } from '../lib/messages';
import { Button } from './Button';
import { Field } from './Field';

export function RelationAutoMerge({
  run,
  onBusy,
  onCommitted,
  disabled,
  example,
}: {
  run: (guidance: string, signal: AbortSignal) => Promise<RelationAutoMergeResult>;
  onBusy?: (busy: boolean) => void;
  onCommitted?: (result: Extract<RelationAutoMergeResult, { phase: 'committed' }>) => void;
  disabled?: boolean;
  example?: boolean;
}) {
  const { t } = useTranslation();
  const active = useRef<AbortController>(null);
  const section = useRef<HTMLElement>(null);
  const consentText = useRef<HTMLParagraphElement>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [result, setResult] = useState<RelationAutoMergeResult>();
  const [error, setError] = useState<unknown>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (consent) consentText.current?.focus();
  }, [consent]);

  function restoreTrigger() {
    requestAnimationFrame(() =>
      section.current?.querySelector<HTMLButtonElement>('[data-auto-merge-trigger]')?.focus(),
    );
  }

  async function execute() {
    if (active.current || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    setConsent(false);
    setBusy(true);
    setCancelled(false);
    setError(null);
    onBusy?.(true);
    try {
      const next = await run(guidance, controller.signal);
      if (controller.signal.aborted) return;
      setResult(next);
      if (next.phase === 'committed') onCommitted?.(next);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setBusy(false);
        onBusy?.(false);
        restoreTrigger();
      }
    }
  }

  function stop() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    setCancelled(true);
    onBusy?.(false);
    restoreTrigger();
  }

  return (
    <section
      ref={section}
      className="relation-merge-ai"
      aria-label={t('relation.merge.auto.title')}
    >
      {result?.phase !== 'committed' && (
        <div className="relation-merge-section-heading">
          <h3>
            <Sparkles size={16} aria-hidden="true" />
            {t('relation.merge.auto.title')}
          </h3>
          {busy ? (
            <Button size="compact" onClick={stop}>
              {t('relation.merge.auto.stop')}
            </Button>
          ) : (
            !consent && (
              <Button
                size="compact"
                data-auto-merge-trigger
                variant="primary"
                busy={busy}
                disabled={disabled}
                onClick={() => setConsent(true)}
              >
                {t(result ? 'relation.merge.auto.retry' : 'relation.merge.auto.start')}
              </Button>
            )
          )}
        </div>
      )}
      {result?.phase === 'committed' && <RelationAutoMergeSummary result={result} />}
      {busy && <p role="status">{t('relation.merge.auto.working')}</p>}
      {cancelled && <p role="status">{t('relation.merge.auto.cancelled')}</p>}
      {result?.phase === 'paused' && !busy && (
        <>
          <div role="alert" className="relation-merge-ai-result">
            <strong>{t('relation.merge.auto.paused')}</strong>
            <p>{t(`relation.merge.auto.reasons.${result.reason}`)}</p>
            {result.detail && <p>{result.detail}</p>}
            <MergeFileList paths={result.paths} />
          </div>
          {result.reason === 'model' && (
            <Field label={t('relation.merge.auto.guidance')}>
              <textarea
                rows={2}
                maxLength={2000}
                value={guidance}
                disabled={busy}
                onChange={(event) => setGuidance(event.target.value)}
              />
            </Field>
          )}
        </>
      )}
      {error != null && (
        <p role="alert" className="error-message">
          {formatError(error)}
        </p>
      )}
      {consent && (
        <>
          <p ref={consentText} tabIndex={-1}>
            {t(example ? 'relation.merge.auto.exampleConsent' : 'relation.merge.auto.consent')}
          </p>
          <div className="relation-merge-ai-actions">
            <Button
              size="compact"
              onClick={() => {
                setConsent(false);
                restoreTrigger();
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              size="compact"
              variant="primary"
              disabled={disabled}
              onClick={() => void execute()}
            >
              {t('relation.merge.auto.confirm')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function MergeFileList({ paths }: { paths: string[] }) {
  return (
    paths.length > 0 && (
      <ul className="relation-merge-auto-files">
        {paths.map((name) => (
          <li key={name}>
            <code>{name}</code>
          </li>
        ))}
      </ul>
    )
  );
}

export function RelationAutoMergeSummary({
  result,
}: {
  result: Extract<RelationAutoMergeResult, { phase: 'committed' }>;
}) {
  const { t } = useTranslation();
  return (
    <div role="status" className="relation-merge-ai-result">
      <strong>{t('relation.merge.auto.committed')}</strong>
      <p>{result.summary}</p>
      <p>
        <code>{result.state.head?.slice(0, 12)}</code>
      </p>
      <MergeFileList paths={result.resolved} />
      {!!result.gitOnlyCount && (
        <p>{t('relation.merge.auto.gitOnly', { count: result.gitOnlyCount })}</p>
      )}
      {!!result.partialReviewed?.length && (
        <>
          <p>{t('relation.merge.auto.partialReview')}</p>
          <MergeFileList paths={result.partialReviewed} />
        </>
      )}
      <p>{t('relation.merge.auto.checked')}</p>
    </div>
  );
}
