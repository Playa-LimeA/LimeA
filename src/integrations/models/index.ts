// 目录查询复用独立包的公开入口，不维护第二份模型名单或能力解析器。
export {
  CATALOG,
  findOfferings,
  getModel,
  getOffering,
  getOfferingsOfProvider,
  getProvider,
  listProviders,
} from '@playa0v0/model-catalog';
export type {
  CapabilityPath,
  ModelOffering,
  ProviderDefinition,
  ResolvedModel,
  Support,
} from '@playa0v0/model-catalog';
export { createModelBinding, ModelConfigurationError } from './model-factory.ts';
export type {
  ModelBinding,
  ModelCallSettings,
  ModelConfigurationErrorCode,
  ModelConnection,
  ModelFactoryDependencies,
} from './model-factory.ts';
export { streamModelText } from './text-stream.ts';
export type {
  ModelStreamErrorCode,
  ModelTextEvent,
  ModelTextRequest,
  ModelTokenUsage,
} from './text-stream.ts';
