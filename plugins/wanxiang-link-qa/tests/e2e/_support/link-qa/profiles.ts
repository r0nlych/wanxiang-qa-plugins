// 业务判据通过此表注册，统一入口不读取客户信息或生产配置。
import * as local from '../../wechat-auto-add/local.ts';
import { prepare, sample } from '../../xhs-keyword/samples.ts';
import { offline } from '../../xhs-keyword/qa.ts';
import * as wx from '../../wechat-auto-add/contract.ts';
import * as xhs from '../../xhs-keyword/contract.ts';

import type { Profile } from './report.ts';
import { market } from '../../market-v2/registry.ts';
export const profiles: Record<string, Profile> = {
  ...market,
  'wechat-auto-add-qa': {
    name: '精准客资自动添加',
    platform: '微信',
    category: '添加',
    aliases: ['微信加好友', '微信自动加好友'],
    negative: {
      sample: () => ({
        hello: [],
        wakeupHotkey: [{ wechat: 'QA-EMPTY', shortcut: 'ctrl+alt+w' }],
        mode: 'friend',
      }),
      expected: '请至少填写一条「验证消息」',
    },
    slug: 'wechat-auto-add',
    skillId: wx.skillId,
    versions: wx.versions,
    resource: 'wechat',
    tables: ['application', 'summary'],
    expectations: ['空名单不产生好友申请', '核对已有好友跳过、申请记录和汇总数量'],
    tests: ['contract'],
    workspaceData: true,
    prepare: local.prepare,
    offline: local.offline,
  },
  'xhs-keyword-qa': {
    name: '小红书行业作品意向匹配',
    platform: '小红书',
    category: '采集',
    aliases: ['小红书行业词作品意向匹配'],
    negative: {
      sample: () => ({ ...sample(), targetCount: 0 }),
      expected: '参数「目标数量」不能小于 1',
    },
    quick: sample(),
    slug: 'xhs-keyword',
    skillId: xhs.skillId,
    versions: xhs.versions,
    resource: 'browser',
    tables: [...xhs.kinds],
    expectations: ['按意向客户数核对进度', '核对作品、意向客户关联、屏蔽词和汇总数量'],
    tests: ['contract'],
    revision: true,
    offline,
    prepare: () => ({
      data: prepare(),
      check: { status: 'PASS', reason: '生成两组互斥参数和合成评论，未提交' },
    }),
  },
};
