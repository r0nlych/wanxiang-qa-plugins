// 测试场景模块核心类型与下游四模块数据契约（唯一类型来源）

export type Platform = 'wechat' | 'dy' | 'xhs' | 'sph';
export type SkillDriver = 'browser' | 'desktop' | 'video' | 'python' | 'node';
export type ScenarioKind = 'normal' | 'negative' | 'boundary';
export type ParamIntent = 'normal' | 'negative' | 'boundary' | 'preflight';
export type EntryMode = 'market' | 'role' | 'schedule';

export type ExecutionMode =
  | 'one-shot'
  | 'bounded-multi-round'
  | 'continuous-monitor'
  | 'continuous-watch'
  | 'pause-resume'
  | 'scheduled-trigger'
  | 'multi-process-launch'
  | 'preflight-only';

export type AuthScope =
  | 'read-only'
  | 'publish'
  | 'delete'
  | 'comment'
  | 'like'
  | 'follow'
  | 'dm'
  | 'message-send'
  | 'friend-add'
  | 'group-invite'
  | 'contact-mutate'
  | 'email-notify'
  | 'paid-ai'
  | 'approval-submit'
  | 'process-launch';

export type ResourceType = 'browser' | 'desktop' | 'video' | 'python' | 'local';

export type ResourceRequirement = {
  type: ResourceType;
  exclusive?: boolean;
  requirement: string;
};

export type ScenarioPreconditions = {
  environment: string[];
  resources: ResourceRequirement[];
  authScopes: AuthScope[];
  dataPrerequisites: string[];
  baselineRequired: string[];
  blockingConditions: string[];
};

export type LinkageRuleType =
  | 'active-when'
  | 'mutually-exclusive'
  | 'hidden-must-not-submit'
  | 'derived-from-file'
  | 'ordering-constraint'
  | 'type-constraint'
  | 'cross-field-quota'
  | 'switch-default-guard';

export type FieldLinkageRule = {
  ruleType: LinkageRuleType;
  description: string;
  whenField?: string;
  whenValues?: (string | number | boolean)[];
  targetFields: string[];
  forbiddenFields?: string[];
  constraint?: string;
};

export type RejectStage =
  | 'form_preflight'
  | 'client_submit'
  | 'plan_adapter'
  | 'runtime_execution'
  | 'normalized_not_rejected';

export type ExpectedValidationSpec = {
  rejectStage: RejectStage;
  targetField: string;
  expectedErrorHint: string;
};

export type ScenarioParamsSpec = {
  intent: ParamIntent;
  assignments: Record<string, unknown>;
  omittedKeys: string[];
  linkageRules: FieldLinkageRule[];
  expectedValidation?: ExpectedValidationSpec;
};

export type AssetRepo = 'wanxiang-qa-assets' | 'worker3-tests';

export type AssetUsage =
  | 'offline-prototype'
  | 'keywords'
  | 'filters'
  | 'edge-cases'
  | 'import-workbook'
  | 'export-fixture'
  | 'media-asset'
  | 'copywriting';

export type AssetRef = {
  repo: AssetRepo;
  path: string;
  tag?: string;
  caseKey?: string;
  usage: AssetUsage;
};

export type DynamicBindingKind =
  | 'browser-profile'
  | 'wechat-account'
  | 'wechat-contact'
  | 'wechat-group'
  | 'social-author-url'
  | 'social-work-url'
  | 'source-task'
  | 'workbook-file'
  | 'media-file'
  | 'email-address'
  | 'knowledge-base'
  | 'output-dir'
  | 'wechat-install-dir'
  | 'draft-dir'
  | 'time-window'
  | 'hotkey';

export type DynamicBindingSlot = {
  slot: string;
  kind: DynamicBindingKind;
  required: boolean;
  selectionRule: string;
  controlGroups?: string[];
  authScope?: AuthScope;
};

export type ScenarioTestData = {
  offlineOnly: boolean;
  assetRefs: AssetRef[];
  dynamicBindings: DynamicBindingSlot[];
};

export type TriggerType = 'manual' | 'schedule' | 'watch-probe' | 'preflight';

export type ObservationStrategy =
  | 'wait-terminal'
  | 'observe-rounds-then-stop'
  | 'observe-probe-idle-work-then-stop'
  | 'post-exit-process-watch'
  | 'submit-reject-only'
  | 'pause-midrun-then-resume';

export type ScenarioExecutionSpec = {
  mode: ExecutionMode;
  entryMode: EntryMode;
  interaction: {
    requiresConfirmation: boolean;
    supportsPause: boolean;
    supportsCheckpoint: boolean;
    desktopInputLock: boolean;
    hostCooldownBetweenRounds: boolean;
    watchProtocol: boolean;
  };
  trigger: {
    type: TriggerType;
    maxRounds?: number;
    intervalField?: string;
    scheduleRule?: string;
    watchAuthLimitHours?: number;
  };
  observation: {
    strategy: ObservationStrategy;
    postCompletionObserveSec?: number;
    checkpoints: string[];
  };
  noAutoRetryOnUnknown: true;
};

export type TaskSubmissionOutcome =
  | 'accepted'
  | 'rejected'
  | 'accepted-then-fail'
  | 'scheduled'
  | 'preflight-only';

export type TaskIntermediateState =
  | 'queued'
  | 'running'
  | 'syncing'
  | 'paused'
  | 'queued(waitReason=cooldown)'
  | 'running(watchPhase=probe)'
  | 'running(watchPhase=run)'
  | 'waiting(idle_gate)'
  | 'awaiting-human-action'
  | 'awaiting-human-review';

export type TaskTerminalState =
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'cancelled'
  | 'needs_review'
  | 'rejected'
  | 'scheduled-active';

export type ExpectedTaskStatus = {
  submission: TaskSubmissionOutcome;
  intermediateStates: TaskIntermediateState[];
  terminalStates: TaskTerminalState[];
  forbiddenStates: TaskTerminalState[];
  completionIsNotPass: true;
  completionIsNotPassReason: string;
};

export type OutputTableCheck = {
  table: string;
  requiredColumns: string[];
  checkRule: string;
};

export type EvidenceLayerType =
  | 'submission-receipt'
  | 'task-output-table'
  | 'exported-document'
  | 'sender-local-db'
  | 'receiver-side'
  | 'external-platform-view'
  | 'out-of-scope-control'
  | 'process-and-window'
  | 'before-after-snapshot';

export type EvidenceLayerCheck = {
  layer: EvidenceLayerType;
  required: boolean;
  assertion: string;
};

export type ScenarioAcceptanceSpec = {
  primaryOutputField: string;
  outputTables: OutputTableCheck[];
  exportedDocuments: boolean;
  evidenceLayers: EvidenceLayerCheck[];
  violationCounters: string[];
  passCriteria: string[];
  failCriteria: string[];
  unverifiedConditions: string[];
  blockedConditions: string[];
};

export type StopAction =
  | 'natural-exit'
  | 'explicit-stop-task'
  | 'pause-then-stop'
  | 'cancel-schedule'
  | 'none-rejected';

export type DataRestorePolicy =
  | 'none'
  | 'restore-from-before-snapshot-with-conflict-check'
  | 'irreversible-dedicated-account-only'
  | 'manual-review-required';

export type ScenarioCleanupSpec = {
  stopAction: StopAction;
  resourceRelease: string[];
  dataRestore: DataRestorePolicy;
  cleanupChecks: string[];
  preserveArtifacts: string[];
};

export type TestScenario = {
  id: string;
  kind: ScenarioKind;
  isDefault: boolean;
  title: string;
  purpose: string;
  riskTags: string[];
  kbRefs: string[];
  preconditions: ScenarioPreconditions;
  params: ScenarioParamsSpec;
  testData: ScenarioTestData;
  execution: ScenarioExecutionSpec;
  expectedTaskStatus: ExpectedTaskStatus;
  acceptance: ScenarioAcceptanceSpec;
  cleanup: ScenarioCleanupSpec;
};

export type SkillRuntimeProfile = {
  supportsPause: boolean;
  supportsCheckpoint: boolean;
  supportSchedule: boolean;
  supportsWatch: boolean;
  requiresConfirmation: boolean;
  exportedDocuments: boolean;
  supportedExecutionModes: ExecutionMode[];
};

export type SkillScenarioSpec = {
  schemaVersion: '1.0';
  slug: string;
  skillId: string;
  qaSkillName: string;
  name: string;
  aliases: string[];
  platform: Platform;
  driver: SkillDriver;
  businessCategory: string;
  knowledgeDoc: string;
  commonDoc: string;
  defaultScenarioId: string;
  runtimeProfile: SkillRuntimeProfile;
  scenarios: TestScenario[];
};

export type LoadedSkillSpec = SkillScenarioSpec & {
  sourceFile: string;
};

export type LoadedScenario = TestScenario & {
  skillSlug: string;
  skillId: string;
  skillName: string;
  platform: Platform;
  driver: SkillDriver;
  sourceFile: string;
  runtimeProfile: SkillRuntimeProfile;
};

// 下游四模块显式只读契约（需求 9）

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
  authScopes: AuthScope[];
  dataPrerequisites: string[];
  baselineRequired: string[];
  blockingConditions: string[];
  assetRefs: AssetRef[];
  dynamicBindings: DynamicBindingSlot[];
};

export type ParamGenContract = {
  contractType: 'param-gen';
  schemaVersion: '1.0';
  scenarioId: string;
  skillId: string;
  slug: string;
  skillName: string;
  platform: Platform;
  kind: ScenarioKind;
  intent: ParamIntent;
  assignments: Record<string, unknown>;
  omittedKeys: string[];
  linkageRules: FieldLinkageRule[];
  expectedValidation?: ExpectedValidationSpec;
  dynamicBindingSlots: string[];
  runtimeProfile: SkillRuntimeProfile;
};

export type ExecutionScheduleContract = {
  contractType: 'execution-schedule';
  schemaVersion: '1.0';
  scenarioId: string;
  skillId: string;
  slug: string;
  skillName: string;
  platform: Platform;
  driver: SkillDriver;
  kind: ScenarioKind;
  isDefault: boolean;
  environment: string[];
  resources: ResourceRequirement[];
  authScopes: AuthScope[];
  execution: ScenarioExecutionSpec;
  expectedTaskStatus: ExpectedTaskStatus;
  cleanup: ScenarioCleanupSpec;
  runtimeProfile: SkillRuntimeProfile;
};

export type ResultAcceptanceContract = {
  contractType: 'result-acceptance';
  baselineRequired: string[];
  schemaVersion: '1.0';
  scenarioId: string;
  skillId: string;
  slug: string;
  skillName: string;
  platform: Platform;
  driver: SkillDriver;
  kind: ScenarioKind;
  title: string;
  purpose: string;
  expectedTaskStatus: ExpectedTaskStatus;
  acceptance: ScenarioAcceptanceSpec;
  cleanupChecks: string[];
  dataRestore: DataRestorePolicy;
};

export type ScenarioQueryFilter = {
  skillRef?: string;
  platform?: Platform;
  driver?: SkillDriver;
  kind?: ScenarioKind;
  executionMode?: ExecutionMode;
  isDefault?: boolean;
  riskTag?: string;
  authScope?: AuthScope;
  supportSchedule?: boolean;
  supportsPause?: boolean;
};

export type ValidationSeverity = 'error' | 'warning';

export type ValidationIssue = {
  severity: ValidationSeverity;
  code: string;
  slug?: string;
  scenarioId?: string;
  file?: string;
  message: string;
};

export type CoverageStats = {
  totalSkills: number;
  expectedSkills: number;
  byPlatform: Record<Platform, { skills: number; scenarios: number; defaults: number }>;
  totalScenarios: number;
  byKind: Record<ScenarioKind, number>;
  byExecutionMode: Record<string, number>;
  byDriver: Record<string, number>;
};

export type ValidationReport = {
  ok: boolean;
  checkedSkills: number;
  checkedScenarios: number;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  stats: CoverageStats;
};
