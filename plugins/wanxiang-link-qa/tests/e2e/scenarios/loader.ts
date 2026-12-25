// 统一测试场景读取、索引、查询与下游四模块契约投影（直接解析 qa-kb/<platform>/<slug>/scenarios.adoc 单一事实源）
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { EXPECTED_TOTAL_SKILLS, getTestsRepoRoot } from './schema-catalog.ts';
import type {
  CoverageStats,
  DataPrepContract,
  ExecutionScheduleContract,
  LoadedScenario,
  LoadedSkillSpec,
  ParamGenContract,
  Platform,
  ResultAcceptanceContract,
  ScenarioKind,
  ScenarioQueryFilter,
  SkillScenarioSpec,
} from './types.ts';

const PLATFORMS: Platform[] = ['wechat', 'dy', 'xhs', 'sph'];
const SPEC_TAG_NAME = 'scenario-spec';

export type ParseAdocScenarioResult = {
  spec: SkillScenarioSpec;
  headerTitle: string;
  links: string[];
  rawJson: string;
};

/**
 * 从 AsciiDoc 场景文件解析内嵌的唯一结构化场景定义（// tag::scenario-spec[] ... [source,json] ---- ... ---- // end::scenario-spec[]）
 */
export function parseScenarioAdoc(content: string, filePath: string): ParseAdocScenarioResult {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const titleMatch = normalized.match(/^=\s+(.+)$/m);
  const headerTitle = titleMatch ? titleMatch[1].trim() : '';

  const links: string[] = [];
  for (const m of normalized.matchAll(/link:([^\[\]\s]+)\[/g)) {
    links.push(m[1].trim());
  }

  const tagRegex = new RegExp(
    `//\\s*tag::${SPEC_TAG_NAME}\\[\\]\\n([\\s\\S]*?)\\n//\\s*end::${SPEC_TAG_NAME}\\[\\]`,
    'm',
  );
  const tagMatch = normalized.match(tagRegex);
  if (!tagMatch) {
    throw new Error(`场景文件缺少 // tag::${SPEC_TAG_NAME}[] 区块: ${filePath}`);
  }

  const block = tagMatch[1];
  const fenceMatch = block.match(/\[source,\s*json\]\s*\n----\n([\s\S]*?)\n----/);
  if (!fenceMatch) {
    throw new Error(`场景文件 tag::${SPEC_TAG_NAME}[] 内缺少 [source,json] 代码块: ${filePath}`);
  }

  const rawJson = fenceMatch[1].trim();
  let spec: SkillScenarioSpec;
  try {
    spec = JSON.parse(rawJson) as SkillScenarioSpec;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`场景 JSON 解析失败 (${filePath}): ${msg}`);
  }

  return { spec, headerTitle, links, rawJson };
}

export function discoverScenarioFiles(kbRoot: string): string[] {
  const files: string[] = [];
  for (const platform of PLATFORMS) {
    const platDir = resolve(kbRoot, platform);
    if (!existsSync(platDir)) continue;
    for (const entry of readdirSync(platDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = resolve(platDir, entry.name, 'scenarios.adoc');
      if (existsSync(candidate)) files.push(candidate);
    }
  }
  return files.sort();
}

export class ScenarioRegistry {
  readonly testsRoot: string;
  readonly kbRoot: string;
  readonly skills: LoadedSkillSpec[];
  readonly scenarios: LoadedScenario[];

  private readonly bySlug = new Map<string, LoadedSkillSpec>();
  private readonly byLookupKey = new Map<string, LoadedSkillSpec>();
  private readonly byScenarioId = new Map<string, LoadedScenario>();

  constructor(testsRoot: string, kbRoot: string, skills: LoadedSkillSpec[]) {
    this.testsRoot = testsRoot;
    this.kbRoot = kbRoot;
    this.skills = [...skills].sort((a, b) =>
      a.platform === b.platform ? a.slug.localeCompare(b.slug) : a.platform.localeCompare(b.platform),
    );
    this.scenarios = [];

    for (const skill of this.skills) {
      this.bySlug.set(skill.slug, skill);
      const keys = [
        skill.slug,
        skill.skillId,
        skill.qaSkillName,
        skill.name,
        ...(skill.aliases ?? []),
      ];
      for (const k of keys) {
        if (!k) continue;
        this.byLookupKey.set(k.toLowerCase(), skill);
      }
      for (const sc of skill.scenarios ?? []) {
        const loaded: LoadedScenario = {
          ...sc,
          skillSlug: skill.slug,
          skillId: skill.skillId,
          skillName: skill.name,
          platform: skill.platform,
          driver: skill.driver,
          sourceFile: skill.sourceFile,
          runtimeProfile: skill.runtimeProfile,
        };
        this.scenarios.push(loaded);
        if (!this.byScenarioId.has(sc.id)) {
          this.byScenarioId.set(sc.id, loaded);
        }
      }
    }
  }

  /** 按 slug、skillId、qaSkillName、中文名或别名查询技能规格 */
  getSkill(skillRef: string): LoadedSkillSpec | undefined {
    return this.bySlug.get(skillRef) ?? this.byLookupKey.get(skillRef.trim().toLowerCase());
  }

  /** 强制按标识获取技能规格，未找到时抛出清晰错误 */
  requireSkill(skillRef: string): LoadedSkillSpec {
    const skill = this.getSkill(skillRef);
    if (!skill) {
      throw new Error(`未找到技能场景定义: ${skillRef}`);
    }
    return skill;
  }

  /** 按平台/驱动/调度或暂停能力列出技能 */
  listSkills(filter?: {
    platform?: Platform;
    driver?: LoadedSkillSpec['driver'];
    supportSchedule?: boolean;
    supportsPause?: boolean;
  }): LoadedSkillSpec[] {
    return this.skills.filter((s) => {
      if (filter?.platform && s.platform !== filter.platform) return false;
      if (filter?.driver && s.driver !== filter.driver) return false;
      if (
        filter?.supportSchedule !== undefined &&
        s.runtimeProfile.supportSchedule !== filter.supportSchedule
      )
        return false;
      if (
        filter?.supportsPause !== undefined &&
        s.runtimeProfile.supportsPause !== filter.supportsPause
      )
        return false;
      return true;
    });
  }

  /** 按场景唯一标识获取场景 */
  getScenarioById(scenarioId: string): LoadedScenario | undefined {
    return this.byScenarioId.get(scenarioId);
  }

  requireScenarioById(scenarioId: string): LoadedScenario {
    const scenario = this.getScenarioById(scenarioId);
    if (!scenario) {
      throw new Error(`未找到测试场景: ${scenarioId}`);
    }
    return scenario;
  }

  /** 获取某技能的默认执行场景 */
  getDefaultScenario(skillRef: string): LoadedScenario {
    const skill = this.requireSkill(skillRef);
    const found =
      this.getScenarioById(skill.defaultScenarioId) ??
      this.scenarios.find((s) => s.skillSlug === skill.slug && s.isDefault);
    if (!found) {
      throw new Error(`技能 ${skill.slug} 缺少默认执行场景 (${skill.defaultScenarioId})`);
    }
    return found;
  }

  /** 获取某技能的全部或按条件筛选后的场景 */
  getSkillScenarios(
    skillRef: string,
    filter?: Omit<ScenarioQueryFilter, 'skillRef'>,
  ): LoadedScenario[] {
    const skill = this.requireSkill(skillRef);
    return this.queryScenarios({ ...filter, skillRef: skill.slug });
  }

  /** 多维结构化查询（无需大模型参与） */
  queryScenarios(filter: ScenarioQueryFilter = {}): LoadedScenario[] {
    const resolvedSkill = filter.skillRef ? this.getSkill(filter.skillRef) : undefined;
    if (filter.skillRef && !resolvedSkill) return [];

    return this.scenarios.filter((sc) => {
      if (resolvedSkill && sc.skillSlug !== resolvedSkill.slug) return false;
      if (filter.platform && sc.platform !== filter.platform) return false;
      if (filter.driver && sc.driver !== filter.driver) return false;
      if (filter.kind && sc.kind !== filter.kind) return false;
      if (filter.executionMode && sc.execution.mode !== filter.executionMode) return false;
      if (filter.isDefault !== undefined && sc.isDefault !== filter.isDefault) return false;
      if (filter.riskTag && !sc.riskTags.includes(filter.riskTag)) return false;
      if (filter.authScope && !sc.preconditions.authScopes.includes(filter.authScope)) return false;
      if (
        filter.supportSchedule !== undefined &&
        sc.runtimeProfile.supportSchedule !== filter.supportSchedule
      )
        return false;
      if (
        filter.supportsPause !== undefined &&
        sc.runtimeProfile.supportsPause !== filter.supportsPause
      )
        return false;
      return true;
    });
  }

  /** 下游接口 1：自动备数模块数据契约 */
  getDataPrepSpec(scenarioId: string): DataPrepContract {
    const sc = this.requireScenarioById(scenarioId);
    return {
      contractType: 'data-prep',
      schemaVersion: '1.0',
      scenarioId: sc.id,
      skillId: sc.skillId,
      slug: sc.skillSlug,
      skillName: sc.skillName,
      platform: sc.platform,
      driver: sc.driver,
      kind: sc.kind,
      offlineOnly: sc.testData.offlineOnly,
      authScopes: [...sc.preconditions.authScopes],
      dataPrerequisites: [...sc.preconditions.dataPrerequisites],
      baselineRequired: [...sc.preconditions.baselineRequired],
      blockingConditions: [...sc.preconditions.blockingConditions],
      assetRefs: structuredClone(sc.testData.assetRefs),
      dynamicBindings: structuredClone(sc.testData.dynamicBindings),
    };
  }

  /** 下游接口 2：参数生成模块数据契约 */
  getParamGenSpec(scenarioId: string): ParamGenContract {
    const sc = this.requireScenarioById(scenarioId);
    return {
      contractType: 'param-gen',
      schemaVersion: '1.0',
      scenarioId: sc.id,
      skillId: sc.skillId,
      slug: sc.skillSlug,
      skillName: sc.skillName,
      platform: sc.platform,
      kind: sc.kind,
      intent: sc.params.intent,
      assignments: structuredClone(sc.params.assignments),
      omittedKeys: [...sc.params.omittedKeys],
      linkageRules: structuredClone(sc.params.linkageRules),
      ...(sc.params.expectedValidation
        ? { expectedValidation: structuredClone(sc.params.expectedValidation) }
        : {}),
      dynamicBindingSlots: sc.testData.dynamicBindings.map((b) => b.slot),
      runtimeProfile: structuredClone(sc.runtimeProfile),
    };
  }

  /** 下游接口 3：执行调度模块数据契约 */
  getExecutionSpec(scenarioId: string): ExecutionScheduleContract {
    const sc = this.requireScenarioById(scenarioId);
    return {
      contractType: 'execution-schedule',
      schemaVersion: '1.0',
      scenarioId: sc.id,
      skillId: sc.skillId,
      slug: sc.skillSlug,
      skillName: sc.skillName,
      platform: sc.platform,
      driver: sc.driver,
      kind: sc.kind,
      isDefault: sc.isDefault,
      environment: [...sc.preconditions.environment],
      resources: structuredClone(sc.preconditions.resources),
      authScopes: [...sc.preconditions.authScopes],
      execution: structuredClone(sc.execution),
      expectedTaskStatus: structuredClone(sc.expectedTaskStatus),
      cleanup: structuredClone(sc.cleanup),
      runtimeProfile: structuredClone(sc.runtimeProfile),
    };
  }

  /** 下游接口 4：结果验收模块数据契约 */
  getAcceptanceSpec(scenarioId: string): ResultAcceptanceContract {
    const sc = this.requireScenarioById(scenarioId);
    return {
      contractType: 'result-acceptance',
      baselineRequired: [...sc.preconditions.baselineRequired],
      schemaVersion: '1.0',
      scenarioId: sc.id,
      skillId: sc.skillId,
      slug: sc.skillSlug,
      skillName: sc.skillName,
      platform: sc.platform,
      driver: sc.driver,
      kind: sc.kind,
      title: sc.title,
      purpose: sc.purpose,
      expectedTaskStatus: structuredClone(sc.expectedTaskStatus),
      acceptance: structuredClone(sc.acceptance),
      cleanupChecks: [...sc.cleanup.cleanupChecks],
      dataRestore: sc.cleanup.dataRestore,
    };
  }

  /** 覆盖率统计 */
  getCoverageStats(): CoverageStats {
    const byPlatform: CoverageStats['byPlatform'] = {
      wechat: { skills: 0, scenarios: 0, defaults: 0 },
      dy: { skills: 0, scenarios: 0, defaults: 0 },
      xhs: { skills: 0, scenarios: 0, defaults: 0 },
      sph: { skills: 0, scenarios: 0, defaults: 0 },
    };
    const byKind: Record<ScenarioKind, number> = { normal: 0, negative: 0, boundary: 0 };
    const byExecutionMode: Record<string, number> = {};
    const byDriver: Record<string, number> = {};

    for (const s of this.skills) {
      if (byPlatform[s.platform]) {
        byPlatform[s.platform].skills += 1;
      }
      byDriver[s.driver] = (byDriver[s.driver] ?? 0) + 1;
    }

    for (const sc of this.scenarios) {
      if (byPlatform[sc.platform]) {
        byPlatform[sc.platform].scenarios += 1;
        if (sc.isDefault) byPlatform[sc.platform].defaults += 1;
      }
      if (sc.kind in byKind) byKind[sc.kind] += 1;
      byExecutionMode[sc.execution.mode] = (byExecutionMode[sc.execution.mode] ?? 0) + 1;
    }

    return {
      totalSkills: this.skills.length,
      expectedSkills: EXPECTED_TOTAL_SKILLS,
      byPlatform,
      totalScenarios: this.scenarios.length,
      byKind,
      byExecutionMode,
      byDriver,
    };
  }
}

export function loadScenarioRegistry(options?: {
  testsRoot?: string;
  kbRoot?: string;
}): ScenarioRegistry {
  const testsRoot = options?.testsRoot ?? getTestsRepoRoot();
  const kbRoot = options?.kbRoot ?? resolve(testsRoot, 'docs/qa-kb');
  const files = discoverScenarioFiles(kbRoot);

  const specs: LoadedSkillSpec[] = files.map((filePath) => {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = parseScenarioAdoc(raw, filePath);
    return {
      ...parsed.spec,
      sourceFile: relative(testsRoot, filePath).replace(/\\/g, '/'),
    };
  });

  return new ScenarioRegistry(testsRoot, kbRoot, specs);
}
