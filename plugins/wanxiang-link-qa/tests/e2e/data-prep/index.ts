// 自动备数模块公共入口：供测试场景模块、参数生成模块、执行调度模块与结果验收模块直接调用。
export type * from './types.ts';
export {
  prepareData,
  computeCoverage,
  listRecipes,
  validateCatalog,
  WORKBOOK_TEMPLATES,
  EXPECTED_PLATFORM_COUNTS,
  EXPECTED_TOTAL_SKILLS,
  type SkillCoverageItem,
} from './prepare.ts';
export { getRecipe, requireRecipe, RECIPES } from './catalog.ts';
export {
  resolveAssetRef,
  resolveCopyKey,
  resolveCopyText,
  matchMedia,
  resolveTemplateRef,
  readAdocTagFile,
  parseAdocTag,
  loadSharedCatalog,
  resolveRoots,
  defaultWorkspaceRoot,
  type MaterialRoots,
  type MaterialContext,
  type ResolvedAsset,
} from './materials.ts';
export {
  validateFile,
  assertPrivateOutput,
  assertNotSharedPath,
  safeResolveInside,
  sha256File,
  sha256Buffer,
  detectMagic,
} from './files.ts';
export {
  validateTemplateHeader,
  parseCsv,
  formatCsv,
  writeCsv,
  writeWorkbook,
  readWorkbook,
  resolvePython,
} from './workbooks.ts';
export {
  parseSelectionRule,
  applyContactSelector,
  checkWechatIdentity,
  parseContactsReply,
  parseChatroomsReply,
  parseAccountsReply,
  createProvidedWechatSource,
  createMcpWechatSource,
  prepareWechat,
  resolveGenericBinding,
} from './wechat.ts';
export { prepareSocial } from './social.ts';
export {
  TaskResultPool,
  normalizeTaskResult,
  taskResultsFromDocument,
  selectSourceTask,
  loadSyntheticTaskResults,
  loadTaskResultsFromFiles,
  dedupTargetItems,
} from './task-results.ts';
export {
  makeOfflineContract,
  makeOfflineRequest,
  syntheticSocialTargets,
  syntheticWechatProvided,
  SYNTHETIC_ACCOUNTS,
  SYNTHETIC_CONTACTS_A,
  SYNTHETIC_CONTACTS_B,
  SYNTHETIC_CONTACTS_C,
  SYNTHETIC_CHATROOMS_A,
  SYNTHETIC_CHATROOMS_B,
  SYNTHETIC_NOW,
  SYNTHETIC_RUN_ID,
} from './fixtures.ts';
