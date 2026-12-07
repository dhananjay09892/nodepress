import type { TemplateProps } from '@nodepress/core';
import { translatorFor } from './i18n.js';
import { Layout } from './layout.js';

export default function NotFound(page: TemplateProps) {
  const { t } = translatorFor(page);
  return (
    <Layout page={page} title={t('notFound.title')}>
      <article class="np-aurora-article">
        <h1>{t('notFound.title')}</h1>
        <p>
          {t('notFound.intro')} <code>{page.path}</code>. <a href="/">{t('notFound.home')}</a>.
        </p>
      </article>
    </Layout>
  );
}
