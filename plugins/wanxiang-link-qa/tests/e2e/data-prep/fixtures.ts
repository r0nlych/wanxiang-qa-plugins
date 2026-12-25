// 离线验证夹具：全部为人工合成的账号、好友、群聊、目标链接与任务结果，不包含真实数据。
import { getRecipe, requireRecipe, WORKBOOK_TEMPLATES } from './catalog.ts';
import type {
  AssetRef,
  DataPrepContract,
  DataPrepRequest,
  DynamicBindingSlot,
  Platform,
  ProvidedInput,
  ScenarioKind,
  SocialEntity,
  WechatAccount,
  WechatChatroom,
  WechatContact,
} from './types.ts';

export const SYNTHETIC_NOW = '2026-12-20T12:00:00.000Z';
export const SYNTHETIC_RUN_ID = 'offline-run-001';

export const SYNTHETIC_ACCOUNTS: Record<string, WechatAccount> = {
  QA_OFFLINE_A: { accountId: 'QA_OFFLINE_A', wechatId: 'QA_OFFLINE_A', wxid: 'qa_offline_wx_a', nickname: '离线账号甲', loggedIn: true, desktop: 'host', sessionId: 1 },
  QA_OFFLINE_B: { accountId: 'QA_OFFLINE_B', wechatId: 'QA_OFFLINE_B', wxid: 'qa_offline_wx_b', nickname: '离线账号乙', loggedIn: true, desktop: 'host', sessionId: 2 },
  QA_OFFLINE_C: { accountId: 'QA_OFFLINE_C', wechatId: 'QA_OFFLINE_C', wxid: 'qa_offline_wx_c', nickname: '离线账号丙', loggedIn: true, desktop: 'host', sessionId: 3 },
};

function contact(ref: string, id: string, nickname: string, remark: string, labels: string[], extra: Partial<WechatContact> = {}): WechatContact {
  return {
    inventoryRef: ref,
    wechatId: 'QA_OFFLINE_' + id,
    wxid: 'qa_offline_wx_' + id.toLowerCase(),
    nickname,
    remark,
    labels,
    type: '好友',
    ...extra,
  };
}

export const SYNTHETIC_CONTACTS_A: WechatContact[] = [
  contact('QA_REF_F01', 'F01', '离线甲', '蓝组一', ['叶', '芽']),
  contact('QA_REF_F02', 'F02', '离线乙', '', ['露']),
  contact('QA_REF_F03', 'F03', '离线丙', '灰组三', []),
  contact('QA_REF_F04', 'F04', '离线丁', '', []),
  contact('QA_REF_F05', 'F05', '同名好友', '蓝组同', ['叶']),
  contact('QA_REF_F06', 'F06', '同名好友', '', ['露']),
  contact('QA_REF_G01', 'GROUP01', '离线测试群对象', '', [], { type: '群聊', wechatId: '' }),
  contact('QA_REF_E01', 'WORK01', '离线企微对象', '', [], { type: '企业微信', wechatId: '' }),
];

export const SYNTHETIC_CONTACTS_B: WechatContact[] = [
  contact('QA_REF_F01', 'B_F01', '离线甲在乙', '蓝组乙一', ['叶']),
  contact('QA_REF_F07', 'F07', '仅乙好友', '乙独有', ['石']),
];

export const SYNTHETIC_CONTACTS_C: WechatContact[] = [
  contact('QA_REF_F01', 'C_F01', '离线甲在丙', '蓝组丙一', ['叶']),
  contact('QA_REF_F03', 'C_F03', '离线丙在丙', '丙组三', []),
  contact('QA_REF_F08', 'F08', '仅丙好友', '', ['芽']),
];

export const SYNTHETIC_CHATROOMS_A: WechatChatroom[] = [
  { inventoryRef: 'QA_REF_ROOM_TEST', chatroomId: 'QA_OFFLINE_ROOM_TEST', name: '离线测试群', remark: '', memberCount: 5 },
  { inventoryRef: 'QA_REF_ROOM_DUP1', chatroomId: 'QA_OFFLINE_ROOM_DUP1', name: '离线同名群', remark: '', memberCount: 3 },
  { inventoryRef: 'QA_REF_ROOM_DUP2', chatroomId: 'QA_OFFLINE_ROOM_DUP2', name: '离线同名群', remark: '', memberCount: 4 },
];

export const SYNTHETIC_CHATROOMS_B: WechatChatroom[] = [
  { inventoryRef: 'QA_REF_ROOM_B', chatroomId: 'QA_OFFLINE_ROOM_B', name: '离线乙群', remark: '', memberCount: 2 },
];

export function syntheticTaskResults(): Array<Record<string, unknown>> {
  return [
    {
      taskUid: 'QA-FIXTURE-DY-KEYWORD-TASK',
      skillSlug: 'dy-keyword',
      skillId: 'com.wanfan.dy-keyword',
      platform: 'dy',
      status: 'completed',
      completed: true,
      observedAt: '2026-12-18T08:00:00Z',
      tables: {
        comments: [
          { video_url: 'https://www.douyin.com/video/7717492588751686921', author_url: 'https://www.douyin.com/user/MS4wLjABAAAA8U_l6rBzmy7bcy6xOJel4v0RzoR_wfAubGPeJimN__4', user_id: 'QA_USER_1', nickname: '测试用户甲', content: '多少钱，求链接', ip: '广东' },
          { video_url: 'https://www.douyin.com/video/7719511012533559155', author_url: 'https://www.douyin.com/user/MS4wLjABAAAAqToDPmMuXPVGt7jNJTgewNGXmImMr0EgMwiN0VygLOQ', user_id: 'QA_USER_2', nickname: '测试用户乙', content: '推荐一下', ip: '浙江' },
        ],
      },
    },
    {
      taskUid: 'QA-FIXTURE-DY-AUTHOR-TASK',
      skillSlug: 'dy-author',
      skillId: 'com.wanfan.dy-author',
      platform: 'dy',
      status: 'completed',
      completed: true,
      observedAt: '2026-12-18T09:00:00Z',
      tables: {
        authors: [
          { author_url: 'https://www.douyin.com/user/MS4wLjABAAAA8U_l6rBzmy7bcy6xOJel4v0RzoR_wfAubGPeJimN__4', sec_uid: 'MS4wLjABAAAA8U_l6rBzmy7bcy6xOJel4v0RzoR_wfAubGPeJimN__4', nickname: '人民日报' },
          { author_url: 'https://www.douyin.com/user/MS4wLjABAAAAqToDPmMuXPVGt7jNJTgewNGXmImMr0EgMwiN0VygLOQ', sec_uid: 'MS4wLjABAAAAqToDPmMuXPVGt7jNJTgewNGXmImMr0EgMwiN0VygLOQ', nickname: '瑞幸咖啡' },
        ],
        videos: [
          { video_url: 'https://www.douyin.com/video/7717492588751686921', author_url: 'https://www.douyin.com/user/MS4wLjABAAAA8U_l6rBzmy7bcy6xOJel4v0RzoR_wfAubGPeJimN__4', title: '测试视频1', comment_count: 2, has_comments: true },
          { video_url: 'https://www.douyin.com/video/7719511012533559155', author_url: 'https://www.douyin.com/user/MS4wLjABAAAAqToDPmMuXPVGt7jNJTgewNGXmImMr0EgMwiN0VygLOQ', title: '测试视频2', comment_count: 0, has_comments: false },
        ],
      },
    },
    {
      taskUid: 'QA-FIXTURE-XHS-KEYWORD-TASK',
      skillSlug: 'xhs-keyword',
      skillId: 'com.worker3.xhs-keyword',
      platform: 'xhs',
      status: 'completed',
      completed: true,
      observedAt: '2026-12-18T10:00:00Z',
      tables: {
        video: [
          { note_url: 'https://www.xiaohongshu.com/explore/68565749000000002201fb30', author_url: 'https://www.xiaohongshu.com/user/profile/5cec92ec00000000180077eb', nickname: '爱喝手冲的阿七', comment: '求链接' },
          { note_url: 'https://www.xiaohongshu.com/explore/6b24ca3f000000000b039e24', author_url: 'https://www.xiaohongshu.com/user/profile/5bd68fc1bf1d4800016ec0c5', nickname: '木薯不清楚', comment: '怎么买' },
        ],
      },
    },
    {
      taskUid: 'QA-FIXTURE-SPH-POST-TASK',
      skillSlug: 'sph-post',
      skillId: 'com.wanfan.sph-post',
      platform: 'sph',
      status: 'completed',
      completed: true,
      observedAt: '2026-12-18T11:00:00Z',
      tables: {
        authors: [
          { author_url: 'https://channels.weixin.qq.com/web/pages/profile?username=v2_060000231003b20faec8c4e48a1fc7d6cf06ec37b077ae7ddcfac8c16ac5648d013ae5c9caf0%40finder', nickname: '视频号作者1', item_key: 'QA-SPH-ITEM-1' },
          { author_url: 'https://channels.weixin.qq.com/web/pages/profile?username=v2_060000231003b20faec8c6e7891bc5d7c903eb32b07738d1b845c9b2f6e02b158858af52c094%40finder', nickname: '视频号作者2', item_key: 'QA-SPH-ITEM-2' },
        ],
      },
    },
    {
      taskUid: 'QA-FIXTURE-RUNNING-TASK',
      skillSlug: 'dy-keyword',
      skillId: 'com.wanfan.dy-keyword',
      platform: 'dy',
      status: 'running',
      completed: false,
      observedAt: '2026-12-18T12:00:00Z',
      tables: { comments: [] },
    },
  ];
}

export function syntheticSocialTargets(platform: Platform): SocialEntity[] {
  if (platform === 'dy') {
    return [
      { kind: 'author', platform: 'dy', id: 'https://example.invalid/user/alpha', url: 'https://example.invalid/user/alpha', nickname: '离线作者甲', raw: { top: true } },
      { kind: 'author', platform: 'dy', id: 'https://example.invalid/user/bravo', url: 'https://example.invalid/user/bravo', nickname: '离线作者乙', raw: { top: false } },
      { kind: 'work', platform: 'dy', id: 'https://example.invalid/video/1001', url: 'https://example.invalid/video/1001', authorUrl: 'https://example.invalid/user/alpha', title: '离线图文一', commentCount: 2, hasComments: true, raw: { top: true, mediaType: 'note' } },
      { kind: 'work', platform: 'dy', id: 'https://example.invalid/video/1002', url: 'https://example.invalid/video/1002', authorUrl: 'https://example.invalid/user/alpha', title: '离线视频一', commentCount: 0, hasComments: false, raw: { top: false, mediaType: 'video' } },
      { kind: 'work', platform: 'dy', id: 'https://example.invalid/note/1003', url: 'https://example.invalid/note/1003', authorUrl: 'https://example.invalid/user/bravo', title: '离线图文二', commentCount: 0, hasComments: false, raw: { top: false, mediaType: 'note' } },
    ];
  }
  if (platform === 'xhs') {
    return [
      { kind: 'author', platform: 'xhs', id: 'https://example.invalid/xhs/author-1', url: 'https://example.invalid/xhs/author-1', nickname: '离线小红书作者甲', raw: { top: false } },
      { kind: 'author', platform: 'xhs', id: 'https://example.invalid/xhs/author-2', url: 'https://example.invalid/xhs/author-2', nickname: '离线小红书作者乙', raw: { top: false } },
      { kind: 'work', platform: 'xhs', id: 'https://example.invalid/xhs/note-1', url: 'https://example.invalid/xhs/note-1', authorUrl: 'https://example.invalid/xhs/author-1', title: '离线笔记一', commentCount: 3, hasComments: true, raw: { mediaType: 'note' } },
      { kind: 'work', platform: 'xhs', id: 'https://example.invalid/xhs/note-2', url: 'https://example.invalid/xhs/note-2', authorUrl: 'https://example.invalid/xhs/author-2', title: '离线笔记二', commentCount: 0, hasComments: false, raw: { mediaType: 'note' } },
    ];
  }
  if (platform === 'sph') {
    return [
      { kind: 'author', platform: 'sph', id: 'https://example.invalid/sph/author-1', url: 'https://example.invalid/sph/author-1', nickname: '离线视频号作者甲', raw: { top: false } },
      { kind: 'author', platform: 'sph', id: 'https://example.invalid/sph/author-2', url: 'https://example.invalid/sph/author-2', nickname: '离线视频号作者乙', raw: { top: false } },
      { kind: 'work', platform: 'sph', id: 'https://example.invalid/sph/work-1', url: 'https://example.invalid/sph/work-1', authorUrl: 'https://example.invalid/sph/author-1', title: '离线视频号作品一', commentCount: 1, hasComments: true, raw: { mediaType: 'video' } },
      { kind: 'work', platform: 'sph', id: 'https://example.invalid/sph/work-2', url: 'https://example.invalid/sph/work-2', authorUrl: 'https://example.invalid/sph/author-2', title: '离线视频号作品二', commentCount: 0, hasComments: false, raw: { mediaType: 'video' } },
    ];
  }
  return [];
}

function contactsReply(accountId: string, items: WechatContact[]): Record<string, unknown> {
  return {
    ok: true,
    tool: 'wechat_contacts',
    host: 'fixture-host',
    environment: 'test',
    data: {
      complete: true,
      filtered: false,
      account: { accountId, wxid: SYNTHETIC_ACCOUNTS[accountId]?.wxid || '', wechatId: accountId, desktop: 'host', sessionId: SYNTHETIC_ACCOUNTS[accountId]?.sessionId ?? null },
      observedAt: SYNTHETIC_NOW,
      inventoryScope: 'fixture-full',
      taskUid: 'fixture-inventory-' + accountId,
      cached: false,
      total: items.length,
      items,
      next: null,
    },
  };
}

function chatroomsReply(accountId: string, items: WechatChatroom[]): Record<string, unknown> {
  return {
    ok: true,
    tool: 'wechat_chatrooms',
    host: 'fixture-host',
    environment: 'test',
    data: {
      complete: true,
      filtered: false,
      account: { accountId, wxid: SYNTHETIC_ACCOUNTS[accountId]?.wxid || '', wechatId: accountId, desktop: 'host', sessionId: SYNTHETIC_ACCOUNTS[accountId]?.sessionId ?? null },
      observedAt: SYNTHETIC_NOW,
      inventoryScope: 'fixture-full',
      taskUid: 'fixture-rooms-' + accountId,
      cached: false,
      total: items.length,
      items,
      next: null,
    },
  };
}

export function syntheticWechatProvided(accountIds: string[] = ['QA_OFFLINE_A']): ProvidedInput['wechat'] {
  const contactsMap: Record<string, import('./types.ts').WechatReplyBase> = { QA_OFFLINE_A: contactsReply('QA_OFFLINE_A', SYNTHETIC_CONTACTS_A), QA_OFFLINE_B: contactsReply('QA_OFFLINE_B', SYNTHETIC_CONTACTS_B), QA_OFFLINE_C: contactsReply('QA_OFFLINE_C', SYNTHETIC_CONTACTS_C) };
  const chatroomsMap: Record<string, import('./types.ts').WechatReplyBase> = { QA_OFFLINE_A: chatroomsReply('QA_OFFLINE_A', SYNTHETIC_CHATROOMS_A), QA_OFFLINE_B: chatroomsReply('QA_OFFLINE_B', SYNTHETIC_CHATROOMS_B), QA_OFFLINE_C: chatroomsReply('QA_OFFLINE_C', []) };
  return {
    accounts: accountIds.map((id) => SYNTHETIC_ACCOUNTS[id]).filter(Boolean),
    contacts: contactsMap,
    chatrooms: chatroomsMap,
    meta: { host: 'fixture-host', environment: 'test', observedAt: SYNTHETIC_NOW, taskUid: 'fixture-inventory', inventoryScope: 'fixture-full' },
  };
}

export function makeOfflineContract(slug: string, opts: { kind?: ScenarioKind; assetRefs?: AssetRef[] } = {}): DataPrepContract {
  const recipe = requireRecipe(slug);
  const kind = opts.kind || 'normal';
  const assetRefs: AssetRef[] = opts.assetRefs || [...(recipe.defaultAssets || [])];
  const dynamicBindings: DynamicBindingSlot[] = [];
  const wr = recipe.wechat;
  if (wr) {
    if (wr.accountMode === 'multi') {
      dynamicBindings.push({ slot: '{$wechat.accounts}', kind: 'wechat-account', required: true, selectionRule: '已登录微信账号，去重' });
    } else if (wr.accountMode === 'single') {
      dynamicBindings.push({ slot: '{$wechat.account}', kind: 'wechat-account', required: true, selectionRule: '当前登录微信账号' });
    }
    const needContactSlot = Boolean(wr.needsContacts) && !['wxauto-add', 'wx-customer-intent', 'wx-reply-status', 'wxcontacts-db', 'wx-overlap-detect', 'wxsubmit'].includes(slug);
    if (needContactSlot) {
      let rule = wr.defaultSelector || 'type=好友;allowAny';
      if (slug === 'wx-batch-remark-edit' && !rule.includes('hasRemark') && !rule.includes('emptyRemark')) rule = 'type=好友;hasRemark=true;requiresApproval';
      if (slug === 'wx-batch-contact-tags' && !rule.includes('hasLabels')) rule = 'type=好友;hasLabels=true;requiresApproval';
      if (slug === 'wx-moments-activate' || slug === 'wx-moments-activate-new') rule = 'type=好友;allowAny;requiresApproval';
      if (slug === 'wx-follow-timeline') rule = 'type=好友;hasRemark=true;requiresApproval';
      if (slug === 'wx-kefu') rule = 'type=好友;hasRemark=true;requiresApproval';
      dynamicBindings.push({ slot: '{$wechat.contact}', kind: 'wechat-contact', required: true, selectionRule: rule });
    }
    if (wr.needsChatrooms && (wr.kind === 'workbook' || slug === 'wx-invite-to-group')) {
      dynamicBindings.push({ slot: '{$wechat.group}', kind: 'wechat-group', required: true, selectionRule: '群名=离线测试群' });
    }
    if (slug === 'wechat-multi-launch') {
      dynamicBindings.push({ slot: '{$device.wechatInstallDir}', kind: 'wechat-install-dir', required: true, selectionRule: '目标设备微信安装目录' });
    }
  }
  const sr = recipe.social;
  if (sr) {
    const targetSlotKind = sr.targetKind === 'author' ? 'social-author-url' : sr.targetKind === 'work' ? 'social-work-url' : undefined;
    if (sr.targetKind === 'author' || sr.targetKind === 'work') {
      const single = ['dy-monitor', 'dy-monitor-user', 'xhs-monitor-user', 'xhs-monitor-video', 'sph-monitor'].includes(slug);
      dynamicBindings.push({
        slot: sr.targetKind === 'author' ? '{$social.authorUrl}' : '{$social.videoUrl}',
        kind: targetSlotKind!,
        required: true,
        selectionRule: single ? 'count=1;授权目标' : '至少 1 个目标;授权目标',
      });
    }
    if (sr.mode === 'task' || sr.mode === 'task+copy' || sr.targetKind === 'task') {
      dynamicBindings.push({ slot: '{$source.task}', kind: 'source-task', required: true, selectionRule: '已完成业务任务结果，选择明确目标条目' });
    }
    if (sr.needsEmail) {
      dynamicBindings.push({ slot: '{$email.recipient}', kind: 'email-address', required: true, selectionRule: '测试收件邮箱' });
    }
  }
  return {
    contractType: 'data-prep',
    schemaVersion: '1.0',
    scenarioId: 'offline-' + slug + '-' + kind,
    skillId: recipe.skillId,
    slug,
    skillName: recipe.name,
    platform: recipe.platform,
    driver: recipe.wechat ? recipe.driver : recipe.driver,
    kind,
    offlineOnly: true,
    authScopes: [],
    dataPrerequisites: [...recipe.acquisition],
    baselineRequired: recipe.wechat?.needsContacts && recipe.wechat?.contactsRequired ? ['wechat-contacts-snapshot'] : [],
    blockingConditions: [],
    assetRefs,
    dynamicBindings,
  };
}

export function makeOfflineRequest(
  slug: string,
  opts: {
    privateRoot: string;
    now?: string;
    runId?: string;
    kind?: ScenarioKind;
    target?: Partial<DataPrepRequest['target']>;
    provided?: Partial<ProvidedInput>;
    contract?: Partial<DataPrepContract>;
    options?: DataPrepRequest['options'];
  },
): DataPrepRequest {
  const recipe = requireRecipe(slug);
  const baseContract = makeOfflineContract(slug, { kind: opts.kind });
  const wr = recipe.wechat;
  const accountIds = wr?.accountMode === 'multi' ? (wr.maxAccounts && wr.maxAccounts <= 2 ? ['QA_OFFLINE_A', 'QA_OFFLINE_B'] : ['QA_OFFLINE_A', 'QA_OFFLINE_B', 'QA_OFFLINE_C']) : ['QA_OFFLINE_A'];
  const fields: Record<string, unknown> = {
    wechatAccountId: 'QA_OFFLINE_A',
    wechatAccountIds: accountIds,
    groupName: '离线测试群',
    dateRange: ['2026-11-10', '2026-11-11'],
    calendarMonth: '2026-11',
    timeValue: 24,
    timeUnit: 'hour',
    since: '2026-11-01 00:00:00',
    until: '2026-11-02 00:00:00',
    action: slug === 'wx-friend-check' ? 'export' : undefined,
    caseKey: 'both',
    sourceMode: recipe.social ? (recipe.social.mode.includes('task') ? 'task' : recipe.social.acceptsImportFile ? 'import' : 'manual') : undefined,
    addTargets: [{ id: 'QA_OFFLINE_ADD_01', remark: '离线目标一', prefix: 'QA-' }, { id: 'QA_OFFLINE_ADD_02', remark: '', prefix: '' }],
    customerRef: 'QA_REF_F01',
    mode: 'info',
  };
  const provided: ProvidedInput = {
    wechat: syntheticWechatProvided(accountIds),
    approvedRefs: ['QA_REF_F01', 'QA_REF_F02', 'QA_REF_F03', 'QA_REF_F04', 'QA_REF_F05', 'QA_REF_F06'],
    targets: {
      dy: syntheticSocialTargets('dy'),
      xhs: syntheticSocialTargets('xhs'),
      sph: syntheticSocialTargets('sph'),
    },
    fields,
    ...(recipe.social && ['dy-action', 'xhs-action', 'sph-action'].includes(slug) ? { taskResults: syntheticTaskResults() } : {}),
    ...(opts.provided || {}),
  };
  if (provided.wechat && opts.provided?.wechat) provided.wechat = opts.provided.wechat;
  if (opts.provided?.fields) provided.fields = { ...fields, ...(opts.provided.fields as Record<string, unknown>) };
  return {
    contract: { ...baseContract, ...(opts.contract || {}) },
    target: {
      device: 'local',
      environment: 'test',
      wechatInstallDir: 'C:/QAOffline/WeChat',
      browserProfiles: { browser: 'qa-offline-profile' },
      wechatHotkeys: { QA_OFFLINE_A: 'ctrl+alt+w', QA_OFFLINE_B: 'ctrl+alt+e' },
      ...(opts.target || {}),
    },
    runtime: {
      privateRoot: opts.privateRoot,
      now: opts.now || SYNTHETIC_NOW,
    },
    provided,
    options: {
      mode: 'offline',
      runId: opts.runId || SYNTHETIC_RUN_ID,
      ...(opts.options || {}),
    },
  };
}

export function templateHeaders(templateId: string): string[] | undefined {
  return WORKBOOK_TEMPLATES[templateId]?.headers;
}

export function recipeOrThrow(slug: string) {
  const r = getRecipe(slug);
  if (!r) throw new Error('未登记技能: ' + slug);
  return r;
}
