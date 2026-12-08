import { Check, Hammer, LoaderCircle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LocalServiceCardState } from '../../shared/local-service';
import { formatError } from '../lib/messages';
import { IconButton } from './IconButton';

export function LocalBuildCardButton({
  build,
  readProblem,
  onOpen,
}: {
  build: LocalServiceCardState;
  readProblem?: unknown;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { revision, status, exitCode } = build;
  const active = status === 'starting' || status === 'running' || status === 'stopping';
  const failed = status === 'failed';
  const succeeded = exitCode === 0;
  const error = readProblem ?? build.error;
  const label = t(
    active
      ? 'localBuild.progressLog'
      : failed
        ? 'localBuild.failedLog'
        : succeeded
          ? 'localBuild.successLog'
          : 'localBuild.open',
  );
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
              aria-haspopup="dialog"
              onClick={onOpen}
            >
              {active ? (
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
