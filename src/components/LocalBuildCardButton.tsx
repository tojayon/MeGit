import { useState } from 'react';
import { Check, Hammer, LoaderCircle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LocalServiceCardState } from '../../shared/local-service';
import { formatError } from '../lib/messages';
import { IconButton } from './IconButton';

export function LocalBuildCardButton({
  build,
  pending,
  readProblem,
  onStart,
  onOpen,
}: {
  build: LocalServiceCardState;
  pending?: boolean;
  readProblem?: unknown;
  onStart: (revision: string) => Promise<void>;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const [issue, setIssue] = useState<{ revision: string; error: unknown }>();
  const { revision, status, exitCode } = build;
  const active = status === 'starting' || status === 'running' || status === 'stopping';
  const failed = status === 'failed';
  const succeeded = exitCode === 0;
  const error = readProblem ?? (issue?.revision === revision ? issue?.error : null) ?? build.error;
  const label = t(
    active || pending
      ? 'localBuild.progressLog'
      : failed
        ? 'localBuild.failedLog'
        : succeeded
          ? 'localBuild.successLog'
          : 'localBuild.start',
  );
  async function click() {
    if (!revision || pending || readProblem) return;
    if (active || failed || succeeded) {
      onOpen();
      return;
    }
    setIssue(undefined);
    try {
      await onStart(revision);
    } catch (error) {
      setIssue({ revision, error });
    }
  }
  return (
    <>
      {revision && (
        <div
          className="local-build-card-tray local-service-card-tray nodrag nopan"
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <div
            className="local-service-card-controls local-build-card-controls"
            data-build-state={failed ? 'failed' : succeeded ? 'succeeded' : undefined}
          >
            <IconButton
              size="small"
              label={label}
              placement="right"
              disabled={pending || !!readProblem}
              onClick={() => void click()}
            >
              {active || pending ? (
                <LoaderCircle className="spin" size={15} />
              ) : failed ? (
                <X size={15} />
              ) : succeeded ? (
                <Check size={15} />
              ) : (
                <Hammer size={15} />
              )}
            </IconButton>
            <span role="status" className="local-service-card-status">
              {active
                ? t('localBuild.status.running')
                : failed
                  ? t('localBuild.status.failed')
                  : succeeded
                    ? t('localBuild.succeeded')
                    : ''}
            </span>
          </div>
        </div>
      )}
      {error != null && (
        <p role="alert" className="local-service-card-error nodrag nopan">
          {formatError(error)}
        </p>
      )}
    </>
  );
}
