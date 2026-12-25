// 所有名字、链接、会话、消息均为离线合成值。档案、登录与真实账号必须在执行机重新核实。
import type { Entry, Field, Scenario } from './registry.ts';
type Values = Record<string, any>;
const account = 'QA_OFFLINE_A',
  friend = 'QA_OFFLINE_CONTACT';
const owner = { wechat: account, shortcut: 'ctrl+alt+w' };
const kw = ['手冲咖啡', '露营装备'],
  triggers = ['多少钱', '求链接'];
const note = 'https://fixture.invalid/note/1',
  author = 'https://fixture.invalid/author/1';
const message = '离线样本，请勿发送';
const named: Record<string, Values> = {
  'dy-action': {
    sourceMode: 'manual',
    targetUrls: [author],
    isFollow: false,
    isDigg: true,
    isComment: false,
    isMsg: false,
  },
  'dy-keyword-user': { followerRange: '1', userType: '0' },
  'dy-video-comment': { sourceMode: 'search', content: message },
  'xhs-action': {
    sourceMode: 'manual',
    targetUrls: [author],
    enableLike: true,
    enableComment: false,
    enableFollow: false,
    enableMsg: false,
  },
  'sph-action': {
    task_source: {
      taskUid: 'QA_OFFLINE_TASK',
      selection: { mode: 'include', keys: ['QA_OFFLINE_ITEM'] },
    },
    is_digg: true,
    is_msg: false,
    is_follow: false,
  },
  'sph-monitor': { url_origin: [note], email: 'qa@example.invalid', request_duration: 3 },
  'wechat-multi-launch': { count: 2 },
  'wx-batch-contact-tags': { xlsx: 'QA_OFFLINE.xlsx', tags: ['离线新标签'], account },
  'wx-batch-remark-edit': {
    action: 'contacts',
    xlsx: 'QA_OFFLINE.xlsx',
    remark_mode: 'prepend',
    text: 'QA-',
  },
  'wx-batch-timeline': {
    follows: [
      { wechat: account, 'input-tag': '', 'remind-tag': [] },
      {
        wechat: 'QA_OFFLINE_B',
        'input-tag': '',
        'remind-tag': [],
      },
    ],
    moments: [{ text: message }, { text: '第二条离线素材' }],
  },
  'wx-customer-intent': {
    account,
    calendar_month: '2026-11',
    kw_a: '明确询价并提出购买需求',
    kw_b: '持续沟通但未确认购买',
    kw_c: '仅简单咨询',
  },
  'wx-delete-moments': { accounts: [{ wechat: account, date_range: ['2026-11-10', '2026-11-11'] }] },
  'wx-follow-timeline': {
    follows: [
      {
        field1: account,
        field3: friend,
        'input-tag': [],
        'remind-tag': [],
      },
    ],
    since: '2026-11-01 00:00:00',
    until: '2026-11-02 00:00:00',
    follow_one: true,
  },
  'wx-friend-check': {
    action: 'export',
    xlsx: 'QA_OFFLINE.xlsx',
    friend_types: ['deleted', 'blocked'],
  },
  'wx-invite-to-group': { rosterFile: 'QA_OFFLINE.xlsx', batchSize: 2, intervalSec: 10 },
  'wx-kefu': {
    checks: 1,
    enable_auto_reply: false,
    enable_greeting: false,
    enable_knowledge_base: 'false',
    custom_rules: [{ field1: '发货', field2: '这是离线测试回复' }],
  },
  'wx-moments-activate-new': {
    sourceMode: 'wechat',
    target_wechats: [friend],
    enable_like: true,
    enable_dm: false,
    enable_comment: false,
  },
  'wx-moments-activate': {
    sourceMode: 'wechat',
    target_wechats: [friend],
    enable_like: true,
    enable_dm: false,
    enable_comment: false,
  },
  'wx-overlap-detect': { accounts: [account, 'QA_OFFLINE_B'] },
  'wx-reply-status': { accounts: [account], time_unit: 'hour', time_value: 24, pending_only: true },
  'wxcontacts-db-msg': {
    single_mode: true,
    single_wechat_id: friend,
    single_messages: [{ text: message }, { text: '第二条离线消息' }],
    retries: 0,
  },
  'wxcontacts-db': {
    account,
    filter_mode: 'include',
    remark_filters: ['离线'],
    include_chatrooms: false,
  },
  wxsubmit: { mode: 'info', salesName: '离线销售', wechatName: account, contactName: friend },
};
const books: Record<string, string[][]> = {
  'wx-batch-contact-tags': [
    ['微信号', '标签'],
    [friend, '原标签,离线新标签'],
  ],
  'wx-batch-remark-edit': [
    ['好友微信号/备注/昵称', '备注'],
    [friend, '离线备注'],
  ],
  'wx-friend-check': [
    ['微信号', '备注名', '好友状态'],
    [friend, '离线甲', '已被删除'],
    [friend + 'B', '离线乙', '已被拉黑'],
    [friend + 'C', '离线丙', '正常'],
  ],
  'wx-invite-to-group': [
    ['操作账号', '群名', '好友微信号'],
    [account, 'QA_OFFLINE_GROUP', friend + 'A'],
    ...['B', 'C'].map((c) => ['', '', friend + c]),
  ],
  'wxcontacts-db-msg': [
    ['昵称', '微信号', '备注', '消息一', '消息二'],
    ['', friend, '', message, '第二条离线消息'],
  ],
};
const datasets: Record<string, unknown> = {
  'wx-customer-intent': [
    { month: '2026-11', examples: ['确认购买，多少钱', '先了解报价，再考虑', '简单问一下'] },
    { month: '2026-10', excluded: true },
  ],
  'wx-overlap-detect': { A: ['shared', 'onlyA'], B: ['shared', 'onlyB'], expected: ['shared'] },
  'wx-delete-moments': {
    inside: ['2026-11-10', '2026-11-11'],
    outside: ['2026-11-09', '2026-11-12'],
  },
  'wx-kefu': { incoming: ['发货', '未知问题'], expectedSent: 0 },
  'wx-reply-status': [
    { last: 'customer', ageHours: 2, pending: true },
    { last: 'self', ageHours: 2, pending: false },
    { last: 'customer', ageHours: 25, pending: false },
  ],
  'wxcontacts-db': [
    { remark: '离线客户', include: true },
    { remark: '其他', include: false },
  ],
  wxsubmit: { draftOnly: true, expectedRemoteInstances: 0 },
  'wechat-multi-launch': { initial: [100], after: [100, 200, 300], expectedNew: 2 },
};
export function active(f: Field, v: Values) {
  return (f.when ?? []).every(({ key, value }) =>
    [value].flat().map(String).includes(String(v[key])),
  );
}
export function samples(slug: string, m: Entry, scenario: Scenario) {
  const isAuthor = slug.endsWith('-author');
  const defaults: Values = {};
  for (const f of m.inputs)
    if (f.defaultValue !== undefined && f.type !== 'hidden') defaults[f.key] = f.defaultValue;
  const patch: Values = {
    kw,
    keywords: kw,
    kws_filter: triggers,
    triggerKeywords: triggers,
    triggerWords: triggers,
    kwsNo: ['广告'],
    kws_no: ['广告'],
    authorUrls: [author],
    videoUrls: [note],
    video_urls: [note],
    targetUrls: [isAuthor ? author : note],
    authorUrl: author,
    videoUrl: note,
    video_url: slug.startsWith('sph-') ? [note] : note,
    author_url: slug.startsWith('sph-') ? [author] : author,
    sourceMode: 'manual',
    content: message,
    accounts: m.inputs.some((f) => f.key === 'accounts' && f.type === 'wechat-name-shortcut')
      ? [owner] : [{ wechat: account }],
    maxRounds: 2,
    targetCount: 1,
    end_num: 1,
    ...named[slug],
  };
  const initial: Values = { ...defaults };
  for (const field of m.inputs)
    if (Object.hasOwn(patch, field.key)) initial[field.key] = patch[field.key];
  function build(selected: Values) {
    const params: Values = {};
    for (const f of m.inputs) {
      if (f.type === 'browser-picker' || f.type === 'hidden' || !active(f, selected)) continue;
      const val = selected[f.key];
      if (val !== undefined) params[f.key] = val;
    }
    return params;
  }
  const params = build(initial);
  const variants: Values = {};
  for (const f of m.inputs.filter((f) => f.type === 'tabs' || f.key === 'kws_no_type')) {
    for (const choice of f.options ?? []) {
      if (String(initial[f.key]) === String(choice)) continue;
      const fields: Values = {
        ...initial,
        [f.key]: choice,
        sourceFile: 'QA_OFFLINE.xlsx',
        excel_file: 'QA_OFFLINE.xlsx',
        sourceTask: {
          taskUid: 'QA_OFFLINE_TASK',
          selection: { mode: 'include', keys: ['QA_OFFLINE_ITEM'] },
        },
        kws_no_comment: ['广告'],
        kws_no_name: ['旗舰店'],
        kwsNoComment: ['广告'],
        kwsNoName: ['旗舰店'],
        blockCommentKeywords: ['广告'],
        blockNameKeywords: ['旗舰店'],
        exclude_remark_filters: ['离线'],
        target_nicknames: ['QA_OFFLINE_甲'],
      };
      // 工单只提供完全合成的信息，截图保留为明确的缺项，不伪造付款凭证。
      if (slug === 'wxsubmit')
        Object.assign(fields, {
          contract_no: 'QA_OFFLINE_001',
          sales_name: '离线销售',
          biz_wxid: account,
          biz_category: ['定制类技术产品'],
          biz_detail: message,
          wanxiang_type: ['技能定制'],
          customer_name: '合成客户',
          add_date: '2026-11-01',
          customer_phone: '00000000000',
          customer_wxid: friend,
          customer_wxnick: '离线客户',
          customer_industry: '咖啡',
          customer_source: '新客户',
          sign_subject: '其它',
          pay_method: '其他',
          actual_amount: 1,
          actual_time: '2026-11-01 12:00:00',
          custom_cost: 0,
          payer_info: 'QA_OFFLINE',
          need_invoice: '否',
        });
      const variant = build(fields);
      const required = m.inputs
        .filter(
          (x) =>
            active(x, fields) &&
            x.required &&
            x.type !== 'browser-picker' &&
            (variant[x.key] == null || variant[x.key] === ''),
        )
        .map((x) => x.key);
      variants[f.key + '=' + choice] = { params: variant, needs: required };
    }
  }
  const boundaries: Values = {};
  for (const f of m.inputs) {
    if (f.type === 'hidden') continue;
    if (
      f.min !== undefined ||
      f.max !== undefined ||
      f.minItems !== undefined ||
      f.maxLength !== undefined ||
      f.maxItems !== undefined
    ) {
      // 微信名单条数与每项字符数是两个边界。例如去重检测是 2–20 个账号、每个至多 64 字符。
      const listLimit = m.manifest.includes('/wechat/') && f.maxItems !== undefined;
      const lo = f.min ?? f.minItems ?? 0,
        hi = f.max ?? (listLimit ? f.maxItems : (f.maxLength ?? f.maxItems));
      boundaries[f.key] = [lo - 1, lo, ...(hi === undefined ? [] : [hi, hi + 1])];
      if (listLimit && f.maxLength !== undefined)
        boundaries[f.key + '[].length'] = [f.maxLength - 1, f.maxLength, f.maxLength + 1];
    } else if (f.options) boundaries[f.key] = [...f.options, 'QA_INVALID'];
  }
  const required = m.inputs
    .filter((f) => f.required && active(f, initial) && f.type !== 'browser-picker')
    .map((f) => f.key);
  const omit = required[0] ?? Object.keys(params)[0];
  const negative = { ...params };
  delete negative[omit];
  if (!required.length) negative[omit] = null;
  const book =
    books[slug] ??
    (slug.startsWith('wx-moments-activate')
      ? [
          ['好友微信号（选填）', '微信昵称 / 备注名（选填）', '微信标签（选填）'],
          [friend, '', ''],
        ]
      : m.driver === 'browser' && m.inputs.some((f) => f.key === 'sourceFile')
        ? [['链接'], [isAuthor || slug.endsWith('-action') ? author : note]]
        : undefined);
  return structuredClone({
    offlineOnly: true,
    submitted: false,
    params,
    variants,
    required,
    negative: { field: omit, params: negative },
    boundaries,
    external: scenario.input,
    resource: m.driver,
    book,
    examples:
      datasets[slug] ??
      (scenario.risk === '监控'
        ? { round1: ['old'], round2: ['old', 'new'], newOnly: ['new'] }
        : scenario.risk === '采集'
          ? [
              { text: '多少钱，求链接', hit: true },
              { text: '广告，多少钱', hit: false },
              { text: '好看', hit: false },
            ]
          : { selected: ['A'], excluded: ['B'], unexpectedActions: 0 }),
    expected: scenario.goal,
    violationCounters: scenario.checks,
  });
}
