/**
 * @nodepress/sdk — the public API for NodePress plugin and theme authors.
 *
 * ```ts
 * import { definePlugin } from '@nodepress/sdk';
 *
 * export default definePlugin({
 *   name: 'hello',
 *   setup({ hooks, logger }) {
 *     hooks.addAction('core:ready', () => logger.info('Hello from my plugin!'));
 *   },
 * });
 * ```
 */
export {
  definePlugin,
  type PluginDefinition,
  type PluginContext,
  type ScopedHooks,
  type ActionMap,
  type FilterMap,
  type ListenerOptions,
  type Unsubscribe,
  type Logger,
} from '@nodepress/core';
export {
  checkCatalog,
  createTranslator,
  formatMessage,
  localeDirection,
  normalizeLocale,
  placeholders,
  type Catalog,
  type MessageParams,
  type Translator,
  type TranslatorOptions,
} from './i18n.js';
export type {
  AdminMenuItemDefinition,
  AdminPageDefinition,
  AdminPanelDefinition,
  AdminPostFieldDefinition,
  AdminReportDefinition,
  PanelField,
  ScopedAdmin,
} from '@nodepress/core';
export type {
  ContentTypeDefinition,
  FieldDefinition,
  TextField,
  RichTextField,
  NumberField,
  BooleanField,
  DateField,
  SelectField,
  MediaField,
  RelationField,
  GroupField,
  RepeaterField,
} from '@nodepress/core';
export type { Content, MetaTags, MetaTagsContext } from '@nodepress/core';
