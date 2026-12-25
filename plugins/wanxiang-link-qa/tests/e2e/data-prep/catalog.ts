// 42 个业务技能的自动备数目录（唯一事实来源）。
// 每个技能都明确声明数据获取方式，或说明无需备数的原因；真实目标只允许来自授权私有数据或已有任务结果。
import type { AssetRef, Platform, SkillDriver } from './types.ts';

export type MaterialNeed = {
  kind: 'image' | 'video' | 'copywriting' | 'template' | 'file' | 'keywords' | 'filters' | 'edge' | 'task-result';
  usage: string;
  count?: number;
  required?: boolean;
  keys?: string[];
  tags?: string[];
  note?: string;
};

export type WechatRecipe = {
  kind: 'contacts' | 'accounts' | 'workbook' | 'copy' | 'device' | 'local-skill' | 'fixture-export' | 'media-fields';
  needsContacts?: boolean;
  contactsRequired?: boolean;
  needsChatrooms?: boolean;
  accountMode?: 'single' | 'multi' | 'none';
  minAccounts?: number;
  maxAccounts?: number;
  workbook?: string;
  copyKeys?: string[];
  media?: Array<'image' | 'video'>;
  actions?: string[];
  defaultSelector?: string;
  requiresApproval?: boolean;
  syncAccountToWorkbook?: boolean;
};

export type SocialRecipe = {
  mode: 'keywords' | 'targets' | 'task' | 'keywords+copy' | 'targets+email' | 'task+copy' | 'targets+copy';
  targetKind?: 'author' | 'work' | 'task' | 'none';
  needsCopy?: boolean;
  needsEmail?: boolean;
  acceptsImportFile?: boolean;
  authScopes?: string[];
  boundaryValues?: Record<string, number[]>;
};

export type SkillRecipe = {
  slug: string;
  skillId: string;
  qaSkillName: string;
  name: string;
  platform: Platform;
  driver: SkillDriver;
  acquisition: string[];
  noPrep: boolean;
  noPrepReason?: string;
  defaultAssets?: AssetRef[];
  materialNeeds?: MaterialNeed[];
  wechat?: WechatRecipe;
  social?: SocialRecipe;
  legacyAssets?: string[];
  interfaceNeeds?: string[];
};

export const EXPECTED_PLATFORM_COUNTS: Record<Platform, number> = { wechat: 18, dy: 9, xhs: 8, sph: 7 };
export const EXPECTED_TOTAL_SKILLS = 42;

export const WORKBOOK_TEMPLATES: Record<string, { headers: string[]; textColumns: string[]; filename: string; templatePath: string; note: string }> = {
  'wechat-remark': {
    headers: ['好友微信号/备注/昵称', '备注'],
    textColumns: ['好友微信号/备注/昵称'],
    filename: 'wechat-remark.xlsx',
    templatePath: 'templates/wechat-remark.xlsx',
    note: '对应普通名单修改备注模板；另支持微信号、昵称、原备注身份列',
  },
  'wechat-tags': {
    headers: ['微信号', '昵称', '标签'],
    textColumns: ['微信号'],
    filename: 'wechat-tags.xlsx',
    templatePath: 'templates/wechat-tags.xlsx',
    note: '微信号必填，标签支持多分隔符与统一标签覆盖',
  },
  'wechat-invite': {
    headers: ['微信号', '显示/隐藏窗口快捷键', '群名', '好友微信号'],
    textColumns: ['微信号', '好友微信号'],
    filename: 'wechat-invite.xlsx',
    templatePath: 'templates/wechat-invite.xlsx',
    note: '操作账号可为空表示沿用上一行，群名与好友微信号逐组填写',
  },
  'wechat-message': {
    headers: ['昵称', '微信号', '备注', '消息1', '消息2（非必填）', '消息3（非必填）', '消息4（非必填）'],
    textColumns: ['微信号'],
    filename: 'wechat-message.xlsx',
    templatePath: 'templates/wechat-message.xlsx',
    note: '活动表支持仅三列基础表；每行逐条消息可为文字或附件路径',
  },
  'wechat-moments': {
    headers: ['好友微信号（选填）', '微信昵称 / 备注名（选填）', '微信标签（选填）'],
    textColumns: ['好友微信号（选填）'],
    filename: 'wechat-moments.xlsx',
    templatePath: 'templates/wechat-moments.xlsx',
    note: '两版朋友圈激活共用导入列名，仅填标签会命中该标签全部好友',
  },
  'wechat-friend-check-remark': {
    headers: ['昵称', '微信号', '备注名', '好友状态'],
    textColumns: ['微信号', '备注名'],
    filename: 'wechat-friend-check-remark.xlsx',
    templatePath: 'templates/wechat-friend-check-remark.xlsx',
    note: '异常好友修改备注的输入来自上一任务发送结果表',
  },
  'wechat-add': {
    headers: ['微信号/或手机号', '备注', '备注前缀'],
    textColumns: ['微信号/或手机号', '备注', '备注前缀'],
    filename: 'wechat-add.xlsx',
    templatePath: 'templates/wechat-add.xlsx',
    note: '首列支持微信号或手机号，备注与前缀可为空',
  },
  'link-import': {
    headers: ['链接'],
    textColumns: ['链接'],
    filename: 'link-import.xlsx',
    templatePath: 'templates/link-import.xlsx',
    note: '首列“链接”表头，每行一个链接；实际下载模板可能带装饰符，按包含“链接”校验',
  },
};

const KW = (tag: string, usage = 'keywords'): AssetRef => ({ repo: 'wanxiang-qa-assets', path: 'common/keywords.adoc', tag, usage });
const FILTER = (tag: string): AssetRef => ({ repo: 'wanxiang-qa-assets', path: 'common/filters.adoc', tag, usage: 'filters' });
const EDGE: AssetRef = { repo: 'wanxiang-qa-assets', path: 'common/edge.adoc', usage: 'edge-cases' };

const SOCIAL_KEYWORD_ASSETS: AssetRef[] = [KW('outdoor'), FILTER('intent-price'), FILTER('intent-buy'), FILTER('content'), FILTER('name'), FILTER('region'), EDGE];
const SOCIAL_KEYWORD_NEEDS: MaterialNeed[] = [
  { kind: 'keywords', usage: '行业检索词', tags: ['outdoor'], required: true, note: '契约 assetRefs 的 tag 优先；未指定时默认户外行业' },
  { kind: 'filters', usage: '意向触发词/屏蔽词/地区', tags: ['intent-price', 'intent-buy', 'content', 'name', 'region'], required: false },
  { kind: 'edge', usage: '边界与冲突对照', tags: ['edge'], required: false },
];

export const RECIPES: SkillRecipe[] = [
  // ================= 微信 18 =================
  {
    slug: 'wxauto-add', skillId: 'com.wanfan.wxauto-add', qaSkillName: 'wechat-auto-add-qa', name: '精准客资自动添加', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号（wechat_accounts）', '显式名单或默认表 wxauto-add/targets.xlsx，保留输入顺序与重复行', '无需好友快照，关系仅按已有证据标记', '生成 微信号/备注/备注前缀 导入表', '共享文案 add_hello'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/tables/add.xlsx', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/wechat-add.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'copywriting', usage: '申请验证语', keys: ['add_hello'], required: true }, { kind: 'template', usage: '导入模板', keys: ['wechat-add'], required: true }],
    wechat: { kind: 'workbook', accountMode: 'single', needsContacts: false, contactsRequired: false, workbook: 'wechat-add', requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/tables/add.xlsx'],
  },
  {
    slug: 'wx-batch-contact-tags', skillId: 'com.wanfan.wx-batch-contact-tags', qaSkillName: 'wx-batch-contact-tags-qa', name: '批量客资标签标记', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号与完整好友快照（wechat_contacts --all）', '按有标签/无标签/指定标签/未选对照筛选好友并保留原标签基线', '生成 微信号/昵称/标签 导入表', '共享合成工作簿用于离线边界对照'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'targets', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'wechat/tables/tags.xlsx', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/wechat-tags.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'template', usage: '标签导入模板', keys: ['wechat-tags'], required: true }],
    wechat: { kind: 'workbook', accountMode: 'single', needsContacts: true, contactsRequired: true, workbook: 'wechat-tags', requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/tables/tags.xlsx', 'wechat/export/'],
  },
  {
    slug: 'wx-batch-remark-edit', skillId: 'com.wanfan.wx-batch-remark-edit', qaSkillName: 'wx-batch-remark-edit-qa', name: '批量客资备注修改', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号、完整好友快照与原始备注/标签基线', '按备注状态筛选并生成 好友微信号/备注/昵称 + 备注 导入表与恢复表', '仅导出分支使用共享异常名单素材 wechat/export（按 cases.json 对照）'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'targets', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'wechat/export/index.adoc', tag: 'wx-export', usage: 'export-fixture' }, { repo: 'wanxiang-qa-assets', path: 'templates/wechat-remark.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'template', usage: '备注导入模板', keys: ['wechat-remark'], required: true }, { kind: 'copywriting', usage: '备注文案', keys: ['remark_overwrite', 'remark_prepend', 'remark_append'], required: false }],
    wechat: { kind: 'workbook', accountMode: 'single', needsContacts: true, contactsRequired: false, workbook: 'wechat-remark', actions: ['contacts', 'remark', 'export'], requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/export/cases.json', 'wechat/tables/remark.xlsx'],
  },
  {
    slug: 'wx-batch-timeline', skillId: 'com.wanfan.wx-batch-timeline', qaSkillName: 'wx-batch-timeline-qa', name: '矩阵朋友圈分发', platform: 'wechat', driver: 'desktop',
    acquisition: ['两个已登录微信账号（wechat_accounts，要求互异）', '共享文案 moments_text/moments_gallery 与多图素材', '组合为账号列表与两条朋友圈内容；多图组按顺序匹配共享图片'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'accounts', usage: 'targets' }],
    materialNeeds: [{ kind: 'copywriting', usage: '朋友圈文字与多图文案', keys: ['moments_text', 'moments_gallery'], required: true }, { kind: 'image', usage: '多图朋友圈配图', count: 2, required: false }],
    wechat: { kind: 'copy', accountMode: 'multi', minAccounts: 2, maxAccounts: 2, copyKeys: ['moments_text', 'moments_gallery'], media: ['image'], requiresApproval: false },
    legacyAssets: ['wechat/accounts.adoc#wx-publish'],
  },
  {
    slug: 'wx-customer-intent', skillId: 'com.wanfan.wx-customer-intent', qaSkillName: 'wx-customer-intent-qa', name: '微信客户意向智能分级', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号与自然月时间窗（由本模块计算已结束月份或取显式月份）', '三档判定规则文案取共享合成文案 intent_kw_a/b/c', '会话内容由技能运行时读取本地微信库，无需外部导入；可保留账号好友基线快照'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'accounts', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'common/copywriting.json', usage: 'copywriting' }],
    materialNeeds: [{ kind: 'copywriting', usage: '三档意向判定标准', keys: ['intent_kw_a', 'intent_kw_b', 'intent_kw_c'], required: true }],
    wechat: { kind: 'local-skill', accountMode: 'single', needsContacts: true, contactsRequired: false, copyKeys: ['intent_kw_a', 'intent_kw_b', 'intent_kw_c'], requiresApproval: false },
    legacyAssets: ['wechat/accounts.adoc#wx-intent'],
    interfaceNeeds: ['会话数据由技能本地读取；若后续需备数侧预检对话，需要只读 MCP 提供会话计数/月份范围接口'],
  },
  {
    slug: 'wx-delete-moments', skillId: 'com.wanfan.wx-delete-moments', qaSkillName: 'wx-delete-moments-qa', name: '朋友圈周期清理', platform: 'wechat', driver: 'desktop',
    acquisition: ['专用微信账号（wechat_accounts）与明确日期区间数组', '共享离线对照 wechat/accounts.adoc#wx-clean', '朋友圈列表基线需只读快照接口（当前 MCP 未提供，记录接口需求）；无快照时仅返回账号与时间窗并标注未验证'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'accounts', usage: 'targets' }],
    materialNeeds: [],
    wechat: { kind: 'local-skill', accountMode: 'single', needsContacts: false, requiresApproval: false },
    legacyAssets: ['wechat/accounts.adoc#wx-clean'],
    interfaceNeeds: ['需要只读朋友圈快照接口（按账号与时间窗列出动态唯一标识/时间/内容水印）用于基线与恢复校验；当前受控 MCP 仅提供好友与群聊只读工具'],
  },
  {
    slug: 'wx-follow-timeline', skillId: 'com.wanfan.wx-follow-timeline', qaSkillName: 'wx-follow-timeline-qa', name: '朋友圈智能跟发', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号、来源好友（好友快照筛选）与起止时间窗', '共享离线对照 wechat/accounts.adoc#wx-feed', '来源好友与时间窗写入结构化数据；朋友圈动态基线需只读快照接口'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'targets', usage: 'targets' }],
    materialNeeds: [],
    wechat: { kind: 'contacts', accountMode: 'single', needsContacts: true, contactsRequired: true, requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/accounts.adoc#wx-feed'],
    interfaceNeeds: ['需要只读朋友圈快照接口（来源好友动态时间窗与动态标识）用于基线记录和重复跟发核对'],
  },
  {
    slug: 'wx-friend-check', skillId: 'com.wanfan.wechat-friend-check', qaSkillName: 'wx-friend-check-qa', name: '导出异常好友', platform: 'wechat', driver: 'desktop',
    acquisition: ['仅导出分支：共享异常名单对照 wechat/export（cases.json 指定输入与期望）', '修改备注分支：需要上一任务发送结果表（调用方提供私有文件），实时好友状态无法由通讯录快照推断'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/export/index.adoc', tag: 'wx-export', usage: 'export-fixture' }, { repo: 'wanxiang-qa-assets', path: 'wechat/export/cases.json', usage: 'export-fixture' }, { repo: 'wanxiang-qa-assets', path: 'templates/wechat-friend-check-remark.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'file', usage: '异常名单导出输入', keys: ['exportFixture'], required: false }, { kind: 'template', usage: '异常好友备注模板', keys: ['wechat-friend-check-remark'], required: false }],
    wechat: { kind: 'fixture-export', accountMode: 'single', needsContacts: false, workbook: 'wechat-friend-check-remark', actions: ['export', 'remark'], requiresApproval: false },
    legacyAssets: ['wechat/export/cases.json', 'wechat/tables/remark.xlsx'],
  },
  {
    slug: 'wx-invite-to-group', skillId: 'com.wanfan.wx-invite-to-group', qaSkillName: 'wx-invite-to-group-qa', name: '客群批量拉新助手', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号、群聊快照（wechat_chatrooms）精确匹配目标群与好友快照', '生成 微信号/显示隐藏快捷键/群名/好友微信号 导入表', '共享离线对照 wx-people + wx-invite（含 41 人分片边界与跨群对照）'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'groups', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'wechat/tables/invite.xlsx', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/wechat-invite.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'template', usage: '邀请名单模板', keys: ['wechat-invite'], required: true }],
    wechat: { kind: 'workbook', accountMode: 'single', needsContacts: true, contactsRequired: true, needsChatrooms: true, workbook: 'wechat-invite', requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/tables/invite.xlsx', 'wechat/tables/invite.xlsx'],
  },
  {
    slug: 'wx-kefu', skillId: 'com.wanfan.wx-kefu', qaSkillName: 'wx-kefu-qa', name: 'AI客服助手', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号与独占备注好友（避免误回非测试联系人）', '共享固定问答规则 kefu_triggers 与可选图片/视频欢迎语素材', '会话记录与时间线由技能本地读取；共享离线对照 wx-dialog'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'targets', usage: 'targets' }],
    materialNeeds: [{ kind: 'copywriting', usage: '关键词自动回复规则', keys: ['kefu_triggers'], required: true }, { kind: 'image', usage: '欢迎语图片（可选）', count: 1, required: false }, { kind: 'video', usage: '欢迎语视频（可选）', count: 1, required: false }],
    wechat: { kind: 'contacts', accountMode: 'single', needsContacts: true, contactsRequired: true, copyKeys: ['kefu_triggers'], media: ['image'], requiresApproval: false, defaultSelector: 'type=好友;hasRemark=true' },
    legacyAssets: ['wechat/accounts.adoc#wx-dialog'],
  },
  {
    slug: 'wx-moments-activate-new', skillId: 'com.wanfan.wx-activate', qaSkillName: 'wx-moments-activate-new-qa', name: '微信朋友圈客资激活', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号与测试目标好友（按微信号/昵称/备注/标签筛选）', '生成 好友微信号（选填）/微信昵称备注名（选填）/微信标签（选填） 模板表', '保留原备注与标签基线，按需匹配共享图片/视频素材（仅显式启用视觉时）'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'targets', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'wechat/tables/moments.xlsx', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/wechat-moments.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'template', usage: '朋友圈激活导入模板', keys: ['wechat-moments'], required: true }, { kind: 'image', usage: '视觉识别测试图（可选）', count: 1, required: false }],
    wechat: { kind: 'workbook', accountMode: 'single', needsContacts: true, contactsRequired: true, workbook: 'wechat-moments', requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/tables/moments.xlsx', 'wechat/accounts.adoc#wx-feed'],
  },
  {
    slug: 'wx-moments-activate', skillId: 'com.wanfan.wx-moments-activate', qaSkillName: 'wx-moments-activate-qa', name: '朋友圈客资智能激活', platform: 'wechat', driver: 'desktop',
    acquisition: ['旧版客户端要求的 微信账号+唤醒快捷键 绑定', '好友快照筛选目标并生成 好友微信号/昵称备注/标签 导入表', '共享离线对照 wx-feed 与 wx-legacy（旧版时间选项单独核对）'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'accounts', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/wechat-moments.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'template', usage: '朋友圈激活导入模板', keys: ['wechat-moments'], required: true }, { kind: 'image', usage: '视觉识别测试图（可选）', count: 1, required: false }],
    wechat: { kind: 'workbook', accountMode: 'single', needsContacts: true, contactsRequired: true, workbook: 'wechat-moments', requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/tables/moments.xlsx', 'wechat/accounts.adoc#wx-legacy'],
  },
  {
    slug: 'wx-overlap-detect', skillId: 'com.wanfan.wx-overlap-detect', qaSkillName: 'wx-overlap-detect-qa', name: '多账号客资去重检测', platform: 'wechat', driver: 'desktop',
    acquisition: ['2 至 20 个互异的已登录微信账号（wechat_accounts + 逐账号完整好友快照）', '按稳定身份 inventoryRef 计算并集/至少两簿重叠/共同交集，返回多账号快照与对照候选', '共享离线对照 wx-people（最小子集、两簿、三簿、空交集与重复账号）'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'accounts', usage: 'targets' }],
    materialNeeds: [],
    wechat: { kind: 'accounts', accountMode: 'multi', minAccounts: 2, maxAccounts: 20, needsContacts: true, contactsRequired: true, requiresApproval: false },
    legacyAssets: ['wechat/accounts.adoc#wx-people', 'tests/e2e/_support/link-qa/wechat_data.py overlap'],
  },
  {
    slug: 'wx-reply-status', skillId: 'com.wanfan.wechat-reply-status', qaSkillName: 'wx-reply-status-qa', name: '微信客户回复状态', platform: 'wechat', driver: 'python',
    acquisition: ['已登录微信账号与时间窗口（time_value + time_unit）', '会话最后发言信息由技能本地读取微信库；无需外部导入文件', '共享离线对照 wx-dialog；可保留账号好友基线快照'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'targets', usage: 'targets' }],
    materialNeeds: [],
    wechat: { kind: 'local-skill', accountMode: 'single', needsContacts: true, contactsRequired: false, requiresApproval: false },
    legacyAssets: ['wechat/accounts.adoc#wx-dialog'],
    interfaceNeeds: ['会话最后发言人与时间由技能本地库读取；如需备数侧预检，需只读 MCP 暴露会话时间窗统计'],
  },
  {
    slug: 'wechat-multi-launch', skillId: 'com.wanfan.wechat-multi-launch', qaSkillName: 'wechat-multi-launch-qa', name: '微信多开助手', platform: 'wechat', driver: 'node',
    acquisition: ['无需业务素材与联系人数据', '仅绑定目标设备微信安装目录（wechat-install-dir）与启动数量；进程基线采样由执行模块负责'],
    noPrep: true, noPrepReason: '仅需目标设备微信安装目录与启动数量，无需准备好友、文案或导入文件；本模块只返回设备绑定和采样接口提示',
    defaultAssets: [], materialNeeds: [],
    wechat: { kind: 'device', accountMode: 'none' },
    legacyAssets: ['tests/e2e/_support/link-qa/wechat_data.py check_launch'],
    interfaceNeeds: ['启动后进程与窗口存活采样由执行/验收模块提供，不在备数阶段执行'],
  },
  {
    slug: 'wxcontacts-db-msg', skillId: 'com.wanfan.wechat-msg-sender', qaSkillName: 'wxcontacts-db-msg-qa', name: '存量客户激活', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号、完整好友快照与测试目标', '生成 昵称/微信号/备注/消息1..消息4 导入表；支持文字、图片、文件与追加消息', '共享文案 dm_short/dm_long/dm_special/dm_media_begin/dm_media_end 与编号图片', '共享离线对照 wx-message（缺消息、兜底、追加、图文顺序）'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'targets', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'wechat/tables/message.xlsx', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/wechat-message.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'copywriting', usage: '短/长/特殊/图文文案', keys: ['dm_short', 'dm_long', 'dm_special', 'dm_media_begin', 'dm_media_end'], required: true }, { kind: 'image', usage: '图文消息配图', count: 1, required: false }, { kind: 'template', usage: '消息导入模板', keys: ['wechat-message'], required: true }],
    wechat: { kind: 'workbook', accountMode: 'single', needsContacts: true, contactsRequired: true, workbook: 'wechat-message', copyKeys: ['dm_short', 'dm_media_begin', 'dm_media_end'], media: ['image'], requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/tables/message.xlsx', 'wechat/tables/message-fallback.xlsx'],
  },
  {
    slug: 'wxcontacts-db', skillId: 'com.wanfan.wechat-contacts-export', qaSkillName: 'wxcontacts-db-qa', name: '私域客资盘点', platform: 'wechat', driver: 'desktop',
    acquisition: ['微信当前登录账号（wechat_accounts）', '通过 wechat_contacts --all 与 wechat_chatrooms --all 获取完整好友、群聊、备注、标签并保存原始快照', '按包含/排除备注与标签条件预检筛选结果，供后续导出验收对照'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'accounts', usage: 'targets' }],
    materialNeeds: [],
    wechat: { kind: 'contacts', accountMode: 'single', needsContacts: true, contactsRequired: true, needsChatrooms: true, requiresApproval: false },
    legacyAssets: ['wechat/accounts.adoc#wx-people'],
  },
  {
    slug: 'wxsubmit', skillId: 'com.wanfan.wxsubmit', qaSkillName: 'wxsubmit-qa', name: '微信聊天记录生成钉钉工单', platform: 'wechat', driver: 'python',
    acquisition: ['微信当前登录账号与客户对象（好友快照按精确标识/备注/昵称匹配，同名歧义直接报缺失）', '信息提取/草稿分支：共享合成字段与共享图片用于聊天截图；提交分支的付款凭证、资质、合同必须由调用方提供原件，禁止伪造', '共享离线对话样例 wx-order'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'wechat/accounts.adoc', tag: 'targets', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'common/copywriting.json', usage: 'copywriting' }],
    materialNeeds: [{ kind: 'copywriting', usage: '工单合成字段与字段映射', keys: ['order_info'], required: false }, { kind: 'image', usage: '合成聊天截图素材', count: 1, required: false }],
    wechat: { kind: 'media-fields', accountMode: 'single', needsContacts: true, contactsRequired: true, requiresApproval: false, defaultSelector: 'type=好友;allowAny' },
    legacyAssets: ['wechat/accounts.adoc#wx-order'],
  },
  // ================= 抖音 9 =================
  {
    slug: 'dy-action', skillId: 'com.wanfan.dy-action', qaSkillName: 'dy-action-qa', name: '抖音Agent互动助手', platform: 'dy', driver: 'browser',
    acquisition: ['来源任务模式复用已完成业务任务结果（source-task 绑定，筛选明确目标项）', '手动/导入模式使用真实目标池或 链接 导入表', '评论文案/私信文案语料优先用调用方文案，缺省复用共享语料；共享离线格式见 douyin/targets.adoc'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'douyin/targets.adoc', tag: 'authors', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/link-import.xlsx', usage: 'template' }, { repo: 'wanxiang-qa-assets', path: 'common/comment-corpus.txt', usage: 'copywriting' }, { repo: 'wanxiang-qa-assets', path: 'common/msg-corpus.txt', usage: 'copywriting' }],
    materialNeeds: [{ kind: 'copywriting', usage: '互动评论与私信语料', keys: ['comment-corpus', 'msg-corpus'], required: false }, { kind: 'template', usage: '链接导入模板', keys: ['link-import'], required: false }],
    social: { mode: 'task', targetKind: 'task', needsCopy: true, acceptsImportFile: true, authScopes: ['like', 'follow', 'comment', 'dm'] },
    legacyAssets: ['douyin/targets.adoc', 'douyin/tables/'],
  },
  {
    slug: 'dy-author', skillId: 'com.wanfan.dy-author', qaSkillName: 'dy-author-qa', name: '抖音作者作品意向匹配', platform: 'dy', driver: 'browser',
    acquisition: ['作者主页链接池（长链/短链/sec_uid/分享口令）或 链接 导入表', '共享检索词与过滤词来自 common/keywords.adoc 与 common/filters.adoc', '真实作者来自真实目标池或已有任务结果，共享仓另提供离线占位格式'],
    noPrep: false,
    defaultAssets: [KW('outdoor'), FILTER('content'), FILTER('name'), FILTER('intent-price'), EDGE, { repo: 'wanxiang-qa-assets', path: 'douyin/targets.adoc', tag: 'authors', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/link-import.xlsx', usage: 'template' }],
    materialNeeds: [...SOCIAL_KEYWORD_NEEDS, { kind: 'template', usage: '作者链接导入模板', keys: ['link-import'], required: false }],
    social: { mode: 'targets', targetKind: 'author', acceptsImportFile: true },
    legacyAssets: ['douyin/targets.adoc#authors-format', 'douyin/tables/'],
  },
  {
    slug: 'dy-keyword-author', skillId: 'com.wanfan.dy-keyword-author', qaSkillName: 'dy-keyword-author-qa', name: '抖音行业词作者集', platform: 'dy', driver: 'browser',
    acquisition: ['无需文件或真实目标；从共享词表 common/keywords.adoc 选行业词与特征词', '屏蔽昵称词取自 common/filters.adoc name，边界对照取 common/edge.adoc'],
    noPrep: false, defaultAssets: SOCIAL_KEYWORD_ASSETS, materialNeeds: SOCIAL_KEYWORD_NEEDS,
    social: { mode: 'keywords', targetKind: 'none', boundaryValues: { keywords: [0, 1, 2, 299, 300, 301], targetCount: [1, 5000] } },
    legacyAssets: ['common/keywords.adoc', 'common/filters.adoc'],
  },
  {
    slug: 'dy-keyword-user', skillId: 'com.wanfan.dy-keyword-user', qaSkillName: 'dy-keyword-user-qa', name: '抖音行业词用户集', platform: 'dy', driver: 'browser',
    acquisition: ['无需文件或真实目标；共享行业词、昵称屏蔽词与地区候选', '用户认证类型/粉丝区间由参数生成模块选值，素材侧提供边界说明与离线特征矩阵引用'],
    noPrep: false, defaultAssets: [...SOCIAL_KEYWORD_ASSETS, { repo: 'wanxiang-qa-assets', path: 'douyin/profiles.adoc', usage: 'filters' }], materialNeeds: SOCIAL_KEYWORD_NEEDS,
    social: { mode: 'keywords', targetKind: 'none', boundaryValues: { keywords: [0, 1, 2, 299, 300, 301], targetCount: [1, 5000], followerRange: [0, 1, 2, 3, 4, 5], userType: [0, 1, 2, 3] } },
    legacyAssets: ['douyin/profiles.adoc'],
  },
  {
    slug: 'dy-keyword', skillId: 'com.wanfan.dy-keyword', qaSkillName: 'dy-keyword-qa', name: '抖音行业词作品意向匹配', platform: 'dy', driver: 'browser',
    acquisition: ['无需文件或真实目标；共享行业词与意向/评论/昵称屏蔽词', '按需求选择行业标签与特征标签，边界组合来自 common/edge.adoc'],
    noPrep: false, defaultAssets: SOCIAL_KEYWORD_ASSETS, materialNeeds: SOCIAL_KEYWORD_NEEDS,
    social: { mode: 'keywords', targetKind: 'none', boundaryValues: { keywords: [0, 1, 2, 299, 300, 301], targetCount: [1, 20, 4999, 5000] } },
    legacyAssets: ['common/edge.adoc'],
  },
  {
    slug: 'dy-monitor-user', skillId: 'com.wanfan.dy-monitor-user', qaSkillName: 'dy-monitor-user-qa', name: '抖音作者新评速递', platform: 'dy', driver: 'browser',
    acquisition: ['单个作者主页/分享口令/sec_uid（来自真实目标池或已有行业词作者集任务结果）', '监控首轮基线由首次任务结果记录；通知邮箱为可选绑定，必须来自调用方配置'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'douyin/targets.adoc', tag: 'authors', usage: 'targets' }, FILTER('content'), FILTER('name')],
    materialNeeds: [{ kind: 'task-result', usage: '作者首轮作品/评论基线', required: false }, { kind: 'filters', usage: '触发词与屏蔽词', tags: ['intent-price', 'content', 'name'], required: false }],
    social: { mode: 'targets', targetKind: 'author', needsEmail: false },
    legacyAssets: ['douyin/targets.adoc#authors-format'],
  },
  {
    slug: 'dy-monitor', skillId: 'com.wanfan.dy-monitor', qaSkillName: 'dy-monitor-qa', name: '抖音新评速递', platform: 'dy', driver: 'browser',
    acquisition: ['单个作品链接（视频或图文，来自真实目标池或已有任务结果）', '监控基线评论由首轮任务结果提供；通知邮箱可选，必须由调用方配置'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'douyin/targets.adoc', tag: 'works', usage: 'targets' }, FILTER('content'), FILTER('name')],
    materialNeeds: [{ kind: 'task-result', usage: '作品首轮评论基线', required: false }, { kind: 'filters', usage: '触发词与屏蔽词', tags: ['intent-price', 'content', 'name'], required: false }],
    social: { mode: 'targets', targetKind: 'work', needsEmail: false },
    legacyAssets: ['douyin/targets.adoc#works-format'],
  },
  {
    slug: 'dy-video-comment', skillId: 'com.douyin.video-comment', qaSkillName: 'dy-video-comment-qa', name: '抖音行业词作品评论助手', platform: 'dy', driver: 'browser',
    acquisition: ['搜索来源使用共享行业词与屏蔽词；导入来源使用作品链接或共享离线 链接 模板', '评论文案优先用调用方文案，缺省复用共享语料', '共享离线导入夹具 douyin/tables 与 common/comment-corpus*.txt'],
    noPrep: false,
    defaultAssets: [KW('outdoor'), FILTER('content'), FILTER('name'), EDGE, { repo: 'wanxiang-qa-assets', path: 'common/comment-corpus.txt', usage: 'copywriting' }, { repo: 'wanxiang-qa-assets', path: 'templates/link-import.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'copywriting', usage: '评论文案', keys: ['comment-corpus'], required: true }, { kind: 'template', usage: '作品链接导入模板', keys: ['link-import'], required: false }, { kind: 'keywords', usage: '行业词', tags: ['outdoor'], required: false }],
    social: { mode: 'keywords+copy', targetKind: 'work', needsCopy: true, acceptsImportFile: true, authScopes: ['comment'] },
    legacyAssets: ['douyin/tables/', 'common/comment-corpus.txt'],
  },
  {
    slug: 'dy-video', skillId: 'com.wanfan.dy-video', qaSkillName: 'dy-video-qa', name: '抖音精准作品意向匹配', platform: 'dy', driver: 'browser',
    acquisition: ['作品链接池（视频与图文、长短链/分享口令/作品 ID）或 链接 导入表', '共享触发词/屏蔽词与离线异常格式对照 douyin/targets.adoc#abnormal', '真实作品来自真实目标池或已有任务结果'],
    noPrep: false,
    defaultAssets: [KW('outdoor'), FILTER('intent-price'), FILTER('intent-buy'), FILTER('content'), FILTER('name'), EDGE, { repo: 'wanxiang-qa-assets', path: 'douyin/targets.adoc', tag: 'works', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/link-import.xlsx', usage: 'template' }],
    materialNeeds: [...SOCIAL_KEYWORD_NEEDS, { kind: 'template', usage: '作品链接导入模板', keys: ['link-import'], required: false }],
    social: { mode: 'targets', targetKind: 'work', acceptsImportFile: true },
    legacyAssets: ['douyin/targets.adoc#works-format', 'douyin/tables/'],
  },
  // ================= 小红书 8 =================
  {
    slug: 'xhs-action', skillId: 'com.worker3.xhs-action', qaSkillName: 'xhs-action-qa', name: '小红书Agent互动助手', platform: 'xhs', driver: 'browser',
    acquisition: ['来源任务模式复用已完成小红书任务结果（作者集/评论用户）并选择目标项', '手动/导入模式使用作者主页链接池或 链接 导入表', '评论/私信模板优先用调用方文案，缺省复用共享语料；离线格式见 xiaohongshu/targets.adoc'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'xiaohongshu/targets.adoc', tag: 'authors', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/link-import.xlsx', usage: 'template' }],
    materialNeeds: [{ kind: 'copywriting', usage: '评论与私信模板', required: false }, { kind: 'template', usage: '链接导入模板', keys: ['link-import'], required: false }],
    social: { mode: 'task', targetKind: 'task', needsCopy: true, acceptsImportFile: true, authScopes: ['like', 'comment', 'follow', 'dm'] },
    legacyAssets: ['xiaohongshu/targets.adoc', 'tests/e2e/xhs-keyword/samples.ts'],
  },
  {
    slug: 'xhs-author', skillId: 'com.worker3.xhs-author', qaSkillName: 'xhs-author-qa', name: '小红书作者作品意向匹配', platform: 'xhs', driver: 'browser',
    acquisition: ['作者主页链接池或 链接 导入表', '共享触发词与屏蔽词来自 common/keywords.adoc 与 common/filters.adoc', '共享离线占位见 xiaohongshu/targets.adoc#authors'],
    noPrep: false,
    defaultAssets: [KW('outdoor'), FILTER('content'), FILTER('name'), FILTER('intent-price'), EDGE, { repo: 'wanxiang-qa-assets', path: 'xiaohongshu/targets.adoc', tag: 'authors', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/link-import.xlsx', usage: 'template' }],
    materialNeeds: [...SOCIAL_KEYWORD_NEEDS, { kind: 'template', usage: '作者链接导入模板', keys: ['link-import'], required: false }],
    social: { mode: 'targets', targetKind: 'author', acceptsImportFile: true },
    legacyAssets: ['xiaohongshu/targets.adoc#authors'],
  },
  {
    slug: 'xhs-keyword-author', skillId: 'com.worker3.xhs-keyword-author', qaSkillName: 'xhs-keyword-author-qa', name: '小红书行业词作者集', platform: 'xhs', driver: 'browser',
    acquisition: ['无需文件或真实目标；共享行业词与屏蔽词（支持统一/分开两种屏蔽模式）', '默认行业词可从手冲咖啡/露营装备等共同词表取用，边界对照取 common/edge.adoc'],
    noPrep: false, defaultAssets: SOCIAL_KEYWORD_ASSETS, materialNeeds: SOCIAL_KEYWORD_NEEDS,
    social: { mode: 'keywords', targetKind: 'none', boundaryValues: { keywords: [0, 1, 2, 299, 300, 301], end_num: [1, 2, 5000] } },
    legacyAssets: ['xiaohongshu/skills.adoc', 'xiaohongshu/targets.adoc'],
  },
  {
    slug: 'xhs-keyword-comment', skillId: 'com.worker3.xhs-keyword-comment', qaSkillName: 'xhs-keyword-comment-qa', name: '小红书笔记评论助手', platform: 'xhs', driver: 'browser',
    acquisition: ['共享行业词与评论/昵称屏蔽词', '评论文案优先用调用方文案，缺省复用共享语料', '共享离线筛选对照见 shipinhao/targets.adoc#social-comments'],
    noPrep: false,
    defaultAssets: [KW('outdoor'), FILTER('content'), FILTER('name'), { repo: 'wanxiang-qa-assets', path: 'shipinhao/targets.adoc', tag: 'works', usage: 'targets' }],
    materialNeeds: [{ kind: 'copywriting', usage: '评论文案', required: true }, { kind: 'keywords', usage: '行业词', tags: ['outdoor'], required: false }, { kind: 'filters', usage: '评论与昵称屏蔽词', tags: ['content', 'name'], required: false }],
    social: { mode: 'keywords+copy', targetKind: 'work', needsCopy: true, authScopes: ['comment'] },
    legacyAssets: ['shipinhao/targets.adoc#social-comments'],
  },
  {
    slug: 'xhs-keyword', skillId: 'com.worker3.xhs-keyword', qaSkillName: 'xhs-keyword-qa', name: '小红书行业作品意向匹配', platform: 'xhs', driver: 'browser',
    acquisition: ['无需文件或真实目标；共享行业词、触发词与屏蔽词', '边界值见目标人数 1-5000、关键词最多 300；离线样本复用 tests/e2e/xhs-keyword/samples.ts'],
    noPrep: false, defaultAssets: [...SOCIAL_KEYWORD_ASSETS, { repo: 'wanxiang-qa-assets', path: 'xiaohongshu/skills.adoc', usage: 'filters' }], materialNeeds: SOCIAL_KEYWORD_NEEDS,
    social: { mode: 'keywords', targetKind: 'none', boundaryValues: { keywords: [0, 1, 2, 299, 300, 301], targetCount: [0, 1, 20, 4999, 5000, 5001] } },
    legacyAssets: ['tests/e2e/xhs-keyword/samples.ts'],
  },
  {
    slug: 'xhs-monitor-user', skillId: 'com.worker3.xhs-monitor-user', qaSkillName: 'xhs-monitor-user-qa', name: '小红书作者动态速递', platform: 'xhs', driver: 'browser',
    acquisition: ['单个作者主页链接（真实目标池或已有任务结果）', '首轮作品与评论基线来自首次任务结果；通知邮箱可选，必须由调用方配置'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'xiaohongshu/targets.adoc', tag: 'authors', usage: 'targets' }, FILTER('content'), FILTER('name')],
    materialNeeds: [{ kind: 'task-result', usage: '作者首轮作品/评论基线', required: false }, { kind: 'filters', usage: '触发与屏蔽词', tags: ['intent-price', 'content', 'name'], required: false }],
    social: { mode: 'targets', targetKind: 'author', needsEmail: false },
    legacyAssets: ['xiaohongshu/targets.adoc#authors'],
  },
  {
    slug: 'xhs-monitor-video', skillId: 'com.worker3.xhs-monitor-video', qaSkillName: 'xhs-monitor-video-qa', name: '小红书新评速递', platform: 'xhs', driver: 'browser',
    acquisition: ['单个笔记完整链接（真实目标池或已有任务结果）', '首轮历史评论与新评基线来自首次任务结果；通知邮箱可选，必须由调用方配置'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'xiaohongshu/targets.adoc', tag: 'notes', usage: 'targets' }],
    materialNeeds: [{ kind: 'task-result', usage: '笔记首轮评论基线', required: false }],
    social: { mode: 'targets', targetKind: 'work', needsEmail: false },
    legacyAssets: ['xiaohongshu/targets.adoc#notes'],
  },
  {
    slug: 'xhs-video', skillId: 'com.worker3.xhs-video', qaSkillName: 'xhs-video-qa', name: '小红书精准作品意向匹配', platform: 'xhs', driver: 'browser',
    acquisition: ['笔记链接池（长链/短链/笔记 ID）或 链接 导入表', '共享触发词与屏蔽词；真实笔记来自真实目标池或已有任务结果'],
    noPrep: false,
    defaultAssets: [KW('outdoor'), FILTER('intent-price'), FILTER('content'), FILTER('name'), EDGE, { repo: 'wanxiang-qa-assets', path: 'xiaohongshu/targets.adoc', tag: 'notes', usage: 'targets' }, { repo: 'wanxiang-qa-assets', path: 'templates/link-import.xlsx', usage: 'template' }],
    materialNeeds: [...SOCIAL_KEYWORD_NEEDS, { kind: 'template', usage: '笔记链接导入模板', keys: ['link-import'], required: false }],
    social: { mode: 'targets', targetKind: 'work', acceptsImportFile: true },
    legacyAssets: ['xiaohongshu/targets.adoc#notes'],
  },
  // ================= 视频号 7 =================
  {
    slug: 'sph-action', skillId: 'com.wanfan.sph-action', qaSkillName: 'sph-action-qa', name: '视频号批量互动助手', platform: 'sph', driver: 'video',
    acquisition: ['必须复用已完成来源任务结果（task_source 必填），按来源任务条目筛选明确目标项', '互动文案 content 必须由调用方提供；共享离线对照公共素材 social-action'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'shipinhao/targets.adoc', tag: 'authors', usage: 'targets' }],
    materialNeeds: [{ kind: 'task-result', usage: '来源任务与目标条目', required: true }, { kind: 'copywriting', usage: '互动文案', required: true }],
    social: { mode: 'task+copy', targetKind: 'task', needsCopy: true, authScopes: ['like', 'follow', 'dm'] },
    legacyAssets: ['shipinhao/targets.adoc#social-action'],
  },
  {
    slug: 'sph-author', skillId: 'com.wanfan.sph-author', qaSkillName: 'sph-author-qa', name: '视频号作者作品意向匹配', platform: 'sph', driver: 'video',
    acquisition: ['视频号作者主页链接池（真实目标池或已有任务结果）', '共享触发词与屏蔽词；活跃时间/属地由参数生成模块选择'],
    noPrep: false,
    defaultAssets: [KW('outdoor'), FILTER('content'), FILTER('name'), FILTER('intent-price'), EDGE, { repo: 'wanxiang-qa-assets', path: 'shipinhao/targets.adoc', tag: 'authors', usage: 'targets' }],
    materialNeeds: [...SOCIAL_KEYWORD_NEEDS],
    social: { mode: 'targets', targetKind: 'author' },
    legacyAssets: ['shipinhao/targets.adoc#social-search'],
  },
  {
    slug: 'sph-keyword', skillId: 'com.wanfan.sph-keyword', qaSkillName: 'sph-keyword-qa', name: '视频号行业词作品意向匹配', platform: 'sph', driver: 'video',
    acquisition: ['无需文件或真实目标；共享行业词、购买意向词、屏蔽词与属地候选', '离线搜索/评论对照见 shipinhao/targets.adoc#social-search 与 social-comments'],
    noPrep: false, defaultAssets: [...SOCIAL_KEYWORD_ASSETS, { repo: 'wanxiang-qa-assets', path: 'shipinhao/targets.adoc', tag: 'authors', usage: 'targets' }], materialNeeds: SOCIAL_KEYWORD_NEEDS,
    social: { mode: 'keywords', targetKind: 'none', boundaryValues: { keywords: [0, 1, 2, 299, 300, 301], end_num: [1, 2, 5000] } },
    legacyAssets: ['shipinhao/targets.adoc#social-search'],
  },
  {
    slug: 'sph-monitor', skillId: 'com.wanfan.sph-monitor', qaSkillName: 'sph-monitor-qa', name: '视频号新评速递', platform: 'sph', driver: 'video',
    acquisition: ['作品链接列表（url_origin）与测试收件邮箱（email 必填）', '首轮历史评论与新增评论基线来自首次任务结果', '通知邮箱必须由调用方配置，离线才可使用 example.invalid 占位'],
    noPrep: false,
    defaultAssets: [{ repo: 'wanxiang-qa-assets', path: 'shipinhao/targets.adoc', tag: 'works', usage: 'targets' }],
    materialNeeds: [{ kind: 'task-result', usage: '首轮评论基线', required: false }, { kind: 'filters', usage: '过滤词', tags: ['intent-price', 'content', 'name'], required: false }],
    social: { mode: 'targets+email', targetKind: 'work', needsEmail: true },
    legacyAssets: ['shipinhao/targets.adoc#social-rounds'],
  },
  {
    slug: 'sph-post', skillId: 'com.wanfan.sph-post', qaSkillName: 'sph-post-qa', name: '视频号行业词作者集', platform: 'sph', driver: 'video',
    acquisition: ['无需文件或真实目标；共享行业检索词与目标作者数量', '离线作者/作品去重对照见 shipinhao/targets.adoc#social-search'],
    noPrep: false, defaultAssets: [...SOCIAL_KEYWORD_ASSETS, { repo: 'wanxiang-qa-assets', path: 'shipinhao/targets.adoc', tag: 'authors', usage: 'targets' }], materialNeeds: SOCIAL_KEYWORD_NEEDS,
    social: { mode: 'keywords', targetKind: 'none', boundaryValues: { keywords: [0, 1, 2, 299, 300, 301], end_num: [1, 2, 5000] } },
    legacyAssets: ['shipinhao/targets.adoc#social-search'],
  },
  {
    slug: 'sph-user', skillId: 'com.wanfan.sph-user', qaSkillName: 'sph-user-qa', name: '视频号行业词用户集', platform: 'sph', driver: 'video',
    acquisition: ['无需文件或真实目标；共享行业检索词与用户数量', '同名不同身份/用户与作品区分对照见 shipinhao/targets.adoc#social-search'],
    noPrep: false, defaultAssets: [...SOCIAL_KEYWORD_ASSETS, { repo: 'wanxiang-qa-assets', path: 'shipinhao/targets.adoc', tag: 'authors', usage: 'targets' }], materialNeeds: SOCIAL_KEYWORD_NEEDS,
    social: { mode: 'keywords', targetKind: 'none', boundaryValues: { keywords: [0, 1, 2, 299, 300, 301], end_num: [1, 2, 5000] } },
    legacyAssets: ['shipinhao/targets.adoc#social-search'],
  },
  {
    slug: 'sph-video', skillId: 'com.wanfan.sph-video', qaSkillName: 'sph-video-qa', name: '视频号精准作品意向匹配', platform: 'sph', driver: 'video',
    acquisition: ['视频号作品链接列表（video_url）', '共享触发词/屏蔽词；真实作品来自真实目标池或已有任务结果，离线对照 social-search/social-comments'],
    noPrep: false,
    defaultAssets: [KW('outdoor'), FILTER('intent-price'), FILTER('content'), FILTER('name'), { repo: 'wanxiang-qa-assets', path: 'shipinhao/targets.adoc', tag: 'works', usage: 'targets' }],
    materialNeeds: [...SOCIAL_KEYWORD_NEEDS],
    social: { mode: 'targets', targetKind: 'work' },
    legacyAssets: ['shipinhao/targets.adoc#social-comments'],
  },
];

const bySlug = new Map(RECIPES.map((r) => [r.slug, r]));

export function getRecipe(slug: string): SkillRecipe | undefined {
  return bySlug.get(slug);
}

export function requireRecipe(slug: string): SkillRecipe {
  const r = bySlug.get(slug);
  if (!r) throw new Error('未登记备数能力的技能: ' + slug);
  return r;
}

export function listRecipes(): SkillRecipe[] {
  return RECIPES;
}

export function validateCatalog(): { ok: boolean; errors: string[]; counts: Record<Platform, number> } {
  const errors: string[] = [];
  const counts: Record<Platform, number> = { wechat: 0, dy: 0, xhs: 0, sph: 0 };
  const seen = new Set<string>();
  for (const r of RECIPES) {
    if (seen.has(r.slug)) errors.push('重复技能: ' + r.slug);
    seen.add(r.slug);
    counts[r.platform] += 1;
    if (!r.acquisition?.length && !r.noPrepReason) errors.push('缺少数据获取说明: ' + r.slug);
    if (r.noPrep && !r.noPrepReason) errors.push('声明无需备数但缺少原因: ' + r.slug);
    if (r.platform === 'wechat' && !r.wechat) errors.push('微信技能缺少备数配方: ' + r.slug);
    if (r.platform !== 'wechat' && !r.social) errors.push('非微信技能缺少备数配方: ' + r.slug);
    if (r.wechat?.workbook && !WORKBOOK_TEMPLATES[r.wechat.workbook]) errors.push('未知工作簿模板: ' + r.slug + ' -> ' + r.wechat.workbook);
  }
  for (const [p, n] of Object.entries(EXPECTED_PLATFORM_COUNTS)) {
    if (counts[p as Platform] !== n) errors.push('平台技能数量不符 ' + p + ': ' + counts[p as Platform] + ' != ' + n);
  }
  if (RECIPES.length !== EXPECTED_TOTAL_SKILLS) errors.push('技能总数不符: ' + RECIPES.length);
  return { ok: errors.length === 0, errors, counts };
}