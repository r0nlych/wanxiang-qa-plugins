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
    selfCheck(this: Profile) {
      // 只检查内置的空验证语反例，不创建名单或读取现场绑定。
      const bad = this.negative?.sample();
      const keys = bad?.wakeupHotkey;
      return bad?.mode === 'friend' && Array.isArray(bad.hello) && bad.hello.length === 0 &&
        Array.isArray(keys) && keys.length === 1 && keys[0]?.wechat === 'QA-EMPTY' &&
        keys[0]?.shortcut === 'ctrl+alt+w' && !('sourceFile' in bad)
        ? { status: 'PASS', reason: '仅核对空验证语和合成账号占位，未检查真实名单' }
        : { status: 'BLOCKED', reason: '需复核自动添加的离线反例' };
    },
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
    tables: xhs.resultKinds(xhs.version),
    expectations: ['按意向客户数核对进度', '核对作品、意向客户关联与屏蔽词，仅三表版检查汇总数量'],
    selfCheck(this: Profile) {
      const normal = this.quick;
      const split = sample(true);
      return normal?.targetCount === 1 && this.negative?.sample().targetCount === 0 &&
        normal.kws_no_type === '1' && Array.isArray(normal.kws_no) && normal.kws_no.length > 0 &&
        !('kws_no_name' in normal) && !('kws_no_comment' in normal) &&
        split.kws_no_type === '2' && 'kws_no_name' in split && 'kws_no_comment' in split &&
        split.kws_no_name?.length && split.kws_no_comment?.length &&
        !('kws_no' in split)
        ? { status: 'PASS', reason: '仅核对目标数边界和两组屏蔽字段互斥' }
        : { status: 'BLOCKED', reason: '需复核关键词样本和屏蔽分组' };
    },
    tests: ['contract'],
    revision: true,
    offline,
    prepare: () => ({
      data: prepare(),
      check: { status: 'PASS', reason: '生成两组互斥参数和合成评论，未提交' },
    }),
  },
};
