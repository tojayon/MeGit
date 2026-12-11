import type { ComponentProps } from 'react';
import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type zhCN from '../i18n/locales/zh-CN';
import { Field } from './Field';
import { Tooltip } from './Tooltip';

type Topic = keyof typeof zhCN.developmentResources.help;

export function DevelopmentResourceHelp({ topic }: { topic: Topic }) {
  const { t } = useTranslation();
  const title = t(`developmentResources.${topic}`);
  return (
    <Tooltip
      detailed
      toggleOnClick
      content={
        <span className="git-help-content">
          <strong>{title}</strong>
          <span>{t(`developmentResources.help.${topic}`)}</span>
        </span>
      }
    >
      <button
        type="button"
        className="icon-button small help-tip"
        aria-label={t('gitHelp.about', { name: title })}
      >
        <Info size={15} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

export function ResourceField({
  topic,
  label,
  children,
}: {
  topic: Topic;
  label?: string;
  children: ComponentProps<typeof Field>['children'];
}) {
  const { t } = useTranslation();
  return (
    <Field
      label={label ?? t(`developmentResources.${topic}`)}
      labelAction={<DevelopmentResourceHelp topic={topic} />}
    >
      {children}
    </Field>
  );
}
