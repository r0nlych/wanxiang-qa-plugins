// 自动备数模块公共类型与接口契约（唯一类型来源）
// 与测试场景模块的 DataPrepContract 保持结构兼容，但不导入其实现，避免模块相互依赖。

export type Platform = 'wechat' | 'dy' | 'xhs' | 'sph';
export type SkillDriver = 'browser' | 'desktop' | 'video' | 'python' | 'node';
export type ScenarioKind = 'normal' | 'negative' | 'boundary';

export type AssetUsage =
  | 'offline-prototype'
  | 'keywords'
  | 'filters'
  | 'edge-cases'
  | 'import-workbook'
  | 'export-fixture'
  | 'media-asset'
  | 'copywriting'
  | 'template'
  | 'task-result-fixture'
  | string;

export type AssetRef = {
  repo: 'wanxiang-qa-assets' | 'worker3-tests';
  path: string;
  tag?: string;
  caseKey?: string;
  usage: string;
};

export type DynamicBindingSlot = {
  slot: string;
  kind: string;
  required: boolean;
  selectionRule: string;
  controlGroups?: string[];
  authScope?: string;
};

/** 与测试场景模块 getDataPrepSpec 输出一致的下游契约（结构类型，不依赖实现）。 */
export type DataPrepContract = {
  contractType: 'data-prep';
  schemaVersion: '1.0';
  scenarioId: string;
  skillId: string;
  slug: string;
  skillName: string;
  platform: Platform;
  driver: SkillDriver;
  kind: ScenarioKind;
  offlineOnly: boolean;
  authScopes: string[];
  dataPrerequisites: string[];
  baselineRequired: string[];
  blockingConditions: string[];
  assetRefs: AssetRef[];
  dynamicBindings: DynamicBindingSlot[];
};

export type DataPrepTarget = {
  /** 目标设备标识，如 local、test-pc。 */
  device: string;
  /** 目标主机名（若已解析）。 */
  host?: string;
  environment: 'dev' | 'test' | string;
  /** 现场微信安装目录（微信多开技能使用）。 */
  wechatInstallDir?: string;
  /** 浏览器档案绑定：键为槽位名或技能名，值为浏览器档案标识。 */
  browserProfiles?: Record<string, string>;
  /** 微信账号到唤醒快捷键的映射；未配置时不编造快捷键。 */
  wechatHotkeys?: Record<string, string>;
  /** 已配置的测试收件邮箱；真实环境缺少时返回缺失原因。 */
  emailRecipient?: string;
  /** 目标机产物目录；仅作为绑定值返回，不在本机创建。 */
  outputDir?: string;
  draftDir?: string;
};

export type DataPrepRuntime = {
  /** worker3-tests 工作区根；默认按本文件位置推导。 */
  workspaceRoot?: string;
  /** wanxiang-qa-assets 根；未提供时读 WANXIANG_QA_ASSETS 或默认缓存路径。 */
  assetsRoot?: string;
  /** 运行时私有目录：原始快照、生成文件唯一允许的写入根。 */
  privateRoot: string;
  /** 本次生成文件目录；默认 <privateRoot>/runs/<runId>/<scenarioId>。 */
  outputDir?: string;
  /** Python 可执行文件；默认依次尝试 QA_LOCAL_PYTHON、python、py -3。 */
  pythonBin?: string;
  /** 固定时钟（ISO），用于确定性测试。 */
  now?: string;
  /** 仅做校验与选材，不写快照/文件。 */
  dryRun?: boolean;
};

export type WechatAccount = {
  accountId: string;
  wechatId?: string;
  wxid?: string;
  nickname?: string;
  loggedIn?: boolean;
  desktop?: string;
  sessionId?: number | null;
};

export type WechatContact = {
  inventoryRef?: string;
  wechatId?: string;
  wxid?: string;
  nickname?: string;
  remark?: string;
  labels?: string[];
  type?: string;
  [key: string]: unknown;
};

export type WechatChatroom = {
  inventoryRef?: string;
  chatroomId: string;
  name: string;
  remark?: string;
  memberCount?: number | null;
  [key: string]: unknown;
};

export type WechatDataPage = {
  complete?: boolean;
  filtered?: boolean;
  account: {
    accountId: string;
    wechatId?: string;
    wxid?: string;
    desktop?: string;
    sessionId?: number | null;
  };
  observedAt: string;
  inventoryScope?: string;
  taskUid?: string;
  cached?: boolean;
  total: number;
  items: unknown[];
  next: number | null;
};

export type WechatReplyBase = {
  ok?: boolean;
  tool?: string;
  host?: string;
  environment?: string;
  code?: string;
  message?: string;
  rejectedBy?: string;
  data?: unknown;
};

/** 微信只读数据源。真实实现走受控 MCP；离线验证注入合成实现或本地快照。 */
export interface WechatDataSource {
  readonly kind: 'mcp' | 'provided' | 'fixture';
  listAccounts(opts?: { desktop?: 'host' | 'shadow' }): Promise<WechatReplyBase>;
  contacts(accountId: string, opts?: { refresh?: boolean }): Promise<WechatReplyBase>;
  chatrooms(accountId: string, opts?: { refresh?: boolean }): Promise<WechatReplyBase>;
}

export type SocialEntity = {
  kind: 'author' | 'work' | 'user' | 'comment' | 'item';
  platform: Platform;
  id: string;
  url?: string;
  authorUrl?: string;
  authorId?: string;
  workUrl?: string;
  nickname?: string;
  title?: string;
  text?: string;
  publishedAt?: string;
  commentCount?: number;
  hasComments?: boolean;
  tags?: string[];
  raw?: Record<string, unknown>;
};

export type TaskResultRecord = {
  taskUid: string;
  skillSlug?: string;
  skillId?: string;
  platform: Platform;
  status?: string;
  completed?: boolean;
  observedAt?: string;
  host?: string;
  environment?: string;
  entities: SocialEntity[];
  tables?: Record<string, Record<string, unknown>[]>;
  source?: DataSourceRef;
};

export interface TaskResultSource {
  load(query: { platform?: Platform; taskUid?: string; skillSlug?: string }): Promise<TaskResultRecord[]>;
}

export type ProvidedInput = {
  /** 显式提供的原始快照（与插件 --wechat 输出同形，或本地来源对象约定）。 */
  wechat?: {
    accounts?: WechatAccount[];
    contacts?: Record<string, WechatReplyBase | WechatContact[]>;
    chatrooms?: Record<string, WechatReplyBase | WechatChatroom[]>;
    meta?: { host?: string; environment?: string; observedAt?: string; taskUid?: string; inventoryScope?: string };
  };
  /** 人工明确授权的对象标识（inventoryRef 或等价稳定标识），不是业务目标。 */
  approvedRefs?: string[];
  /** 获准目标池或显式提供的对象，按平台分组。 */
  targets?: Partial<Record<Platform, SocialEntity[]>>;
  /** 任务结果数据（标准化记录或报告 JSON 原文）。 */
  taskResults?: unknown[];
  /** 已有任务结果目录/文件（受控读取）。 */
  taskResultFiles?: string[];
  /** 显式提供的输入文件（例如导出用工作簿、上一任务结果表、授权媒体）。 */
  files?: Record<string, string | string[]>;
  /** 显式提供的合成或授权文案。 */
  copy?: Record<string, unknown>;
  /** 显式提供的文本/语料。 */
  text?: Record<string, string | string[]>;
  /** 结构化补充字段，如群名、月份、时间窗、备注值、标签值等。 */
  fields?: Record<string, unknown>;
  /** 显式提供的收件邮箱（真实环境必须由调用方给出）。 */
  email?: string;
};

export type DataPrepProviders = {
  wechat?: WechatDataSource;
  taskResults?: TaskResultSource;
};

export type DataPrepOptions = {
  /** offline 使用共享离线素材与 provided 合成数据；live 使用真实数据源/私有数据。默认 offlineOnly ? offline : live。 */
  mode?: 'offline' | 'live';
  /** 重新盘点（仅微信 MCP 数据源）。 */
  refresh?: boolean;
  /** 运行标识，决定私有输出子目录；测试可固定。 */
  runId?: string;
  /** 允许写入私有快照与生成文件；dryRun 时忽略。 */
  allowWrite?: boolean;
  /** 指定实际业务模板文件以提取表头（仍会校验必需列）。 */
  templatePath?: string;
  /** 仅校验与选材，不写入快照/生成文件（等同 runtime.dryRun）。 */
  dryRun?: boolean;
  /** 禁止读取共享离线素材用于 live 模式，默认 true。 */
  forbidOfflineAssetsInLive?: boolean;
};

export type DataPrepRequest = {
  contract: DataPrepContract;
  target: DataPrepTarget;
  runtime: DataPrepRuntime;
  providers?: DataPrepProviders;
  provided?: ProvidedInput;
  options?: DataPrepOptions;
};

export type FileScope = 'shared-asset' | 'runtime-private' | 'provided';
export type FileKind =
  | 'workbook'
  | 'csv'
  | 'txt'
  | 'template'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'copy'
  | 'keywords'
  | 'filters'
  | 'edge'
  | 'link-list'
  | 'snapshot';

export type DataSourceRef = {
  type:
    | 'shared-asset'
    | 'runtime-snapshot'
    | 'task-result'
    | 'provided-input'
    | 'generated'
    | 'device-config'
    | 'mcp';
  id?: string;
  path?: string;
  tag?: string;
  caseKey?: string;
  taskUid?: string;
  accountId?: string;
  observedAt?: string;
  offlineOnly?: boolean;
  sha256?: string;
  detail?: string;
};

export type FileRef = {
  id: string;
  kind: FileKind;
  path: string;
  relativePath?: string;
  scope: FileScope;
  format?: string;
  size?: number;
  sha256?: string;
  rows?: number;
  columns?: string[];
  template?: string;
  usage?: string;
  source: DataSourceRef;
  offlineOnly?: boolean;
  verified?: boolean;
};

export type SnapshotRef = {
  id: string;
  kind: 'wechat-accounts' | 'wechat-contacts' | 'wechat-chatrooms' | 'task-result' | 'baseline';
  path: string;
  sha256: string;
  bytes: number;
  observedAt: string;
  scope: 'runtime-private';
  itemCount?: number;
  owner?: {
    host?: string;
    environment?: string;
    accountId?: string;
    wxid?: string;
    taskUid?: string;
    inventoryScope?: string;
  };
};

export type BindingValue = {
  slot: string;
  kind: string;
  required: boolean;
  value: unknown;
  status: 'resolved' | 'missing';
  source: DataSourceRef;
  selection?: {
    rule: string;
    matched: number;
    candidates: number;
    selectedBy: string;
    groups?: Record<string, number>;
  };
  /** 原始值/基线，供验收与恢复使用。 */
  baseline?: unknown;
};

export type MissingReason = {
  code: string;
  message: string;
  required: boolean;
  blocking: boolean;
  slot?: string;
  detail?: Record<string, unknown>;
};

export type VerificationInfo = {
  scope: 'offline-verification' | 'real-environment-preparation';
  realEnvironment: boolean;
  businessExecutionVerified: false;
  note: string;
};

export type DataPrepResult = {
  contractType: 'data-prep-result';
  schemaVersion: '1.0';
  scenarioId: string;
  skillId: string;
  slug: string;
  skillName: string;
  platform: Platform;
  driver: SkillDriver;
  kind: ScenarioKind;
  offlineOnly: boolean;
  status: 'READY' | 'BLOCKED';
  mode: 'offline' | 'live';
  verification: VerificationInfo;
  runId: string;
  generatedAt: string;
  data: Record<string, unknown>;
  bindings: Record<string, BindingValue>;
  files: FileRef[];
  sources: DataSourceRef[];
  snapshots: SnapshotRef[];
  missing: MissingReason[];
  warnings: string[];
  /** 本技能的数据获取方式/无需备数说明，供其他 Agent 与验收直接读取。 */
  coverage: {
    acquisition: string[];
    noPrep: boolean;
    noPrepReason?: string;
  };
};

export type ContactState = 'hasRemark' | 'emptyRemark' | 'hasLabels' | 'emptyLabels';

export type ContactSelector = {
  raw: string;
  predicates: Array<{ key: string; op: string; value?: unknown }>;
  states: ContactState[];
  requiresApproval: boolean;
  allowAny: boolean;
  recognized: boolean;
  minCount?: number;
  maxCount?: number;
  groupName?: string;
  explicitRefs?: string[];
};

export type WorkbookSpec = {
  templateId: string;
  filename: string;
  headers: string[];
  rows: (string | number | null)[][];
  textColumns?: string[];
  sheetName?: string;
  offlineOnly?: boolean;
};
