// 只用于 skill_validate。和 quick、真实请求、外发授权隔离；绝不从个人数据填充模板。
import type { Profile } from '../_support/link-qa/report.ts';

type Values = Record<string, unknown>;
type Case = { sampleCase: string; offlineOnly: true; params: Values };
type Data = { offlineOnly: boolean; params: Values; variants?: Record<string, { params: Values }> };

export function wechatPreflightCases(p: Profile, allFields = true): Case[] {
  if (p.platform !== '微信') throw Error('仅支持微信内置样本预检');
  const sample: Data | undefined = p.slug === 'wechat-auto-add'
    ? { offlineOnly: true, params: {
        wakeupHotkey: [{wechat:'QA_OFFLINE_A'}], targets: [{wechat:'QA_OFFLINE_CONTACT'}],
        hello:['表单校验，请勿发送'], intervalSec:[180,300], mode:'friend',
      } }
    : p.prepare().data as Data | undefined;
  if (!sample?.offlineOnly || !sample.params) throw Error('未找到测试用的微信内置样本');
  const base = sample.params;
  const result: Case[] = [];
  function add(sampleCase: string, patch: Values = {}, omit: string[] = []) {
    const params = { ...base, ...patch };
    for (const key of omit) delete params[key];
    result.push({ sampleCase, offlineOnly: true, params });
  }
  const dir = 'QA_OFFLINE_DIRECTORY', file = 'QA_OFFLINE.xlsx', text = '表单结构样本，请勿发送';
  const a = 'QA_OFFLINE_A', b = 'QA_OFFLINE_B', person = 'QA_OFFLINE_CONTACT';
  if (!allFields) {
    add('基本表单');
    return result;
  }
  if (p.slug === 'wx-reply-status') {
    add('仅待回复、时间口径及两个目录字段', {data_dir:dir,output_dir:dir});
    return result;
  }
  add('基本表单');
  switch (p.slug) {
    case 'wechat-multi-launch':
      add('指定安装目录', {wechatPath:dir});
      add('超过单批上限', {count:8});
      break;
    case 'wx-batch-contact-tags':
      add('统一值与旧标签相同', {replace_from:'样本',tags:['样本']});
      add('标签为空，核对表内值及两个目录', {tags:[],data_dir:dir,output_dir:dir});
      add('同一标签重复输入', {tags:['甲','甲']});
      break;
    case 'wx-batch-remark-edit':
      add('转为仅导出后旧备注字段应隐藏', {action:'export',friend_types:['deleted']});
      add('清空时不采用旧文本', {remark_mode:'clear'});
      add('同一表格传两个操作账号', {accounts:[{wechat:a},{wechat:b}]});
      break;
    case 'wx-batch-timeline':
      add('发布者重复', {follows:[{wechat:a},{wechat:a}]});
      add('仅有空白内容', {moments:[{text:' '}]});
      break;
    case 'wx-customer-intent':
      add('自定义等级和两个目录', {custom_defs:[{name:'询价',standard:'询问报价'}],data_dir:dir,output_dir:dir});
      add('回看天数越界，移除自然月', {days:0}, ['calendar_month']);
      add('模型处理数量不在枚举', {llm_max_customers:'10'});
      break;
    case 'wx-delete-moments':
      add('同日清理的双日期结构', {accounts:[{wechat:a,date_range:['2026-11-10','2026-11-10']}]});
      add('日期数组被错误拼接成字符串', {accounts:[{wechat:a,date_range:'2026-11-10,2026-11-11'}]});
      break;
    case 'wx-follow-timeline':
      add('截止比开始早，保留原值检查', {until:'2026-10-01 15:00:00'});
      add('去掉截止作为对照', {}, ['until']);
      add('关闭单条跟发，核对等待上限', {follow_one:false,refresh_wait:20});
      break;
    case 'wx-friend-check':
      add('仅拉黑状态', {friend_types:['blocked']});
      add('修改分支的文件派生统一备注', {action:'remark',remark_mode:'prepend',text:'样本'});
      add('缺快捷键', {accounts:[{wechat:a}]});
      break;
    case 'wx-invite-to-group': {
      const chunk = {account:a,group:'QA_OFFLINE_GROUP',friends:[{wxid:person}]};
      add('同时缺少名单和计划', {}, ['rosterFile']);
      add('同群跨片重复邀请', {plan:{chunks:[chunk,chunk]}}, ['rosterFile']);
      add('计划与名单冲突', {plan:{chunks:[chunk]}});
      add('分片人数越界', {batchSize:41});
      break;
    }
    case 'wx-kefu': {
      const manual = {enable_auto_reply:true,enable_knowledge_base:'false',system_persona:text,
        custom_rules:[{field1:'询价',field2:'样本答复'}],fallback_reply:'样本兜底'};
      add('规则回复和两个筛选条件', {...manual,enable_remark_filter:true,remark_filter:['蓝'],
        enable_label_filter:true,label_filter:['叶'],include_chatrooms:false});
      add('切换知识库后旧规则应隐藏', {...manual,enable_knowledge_base:'true',knowledge_base_name:['QA_OFFLINE_KB']});
      add('知识库单值字符串错误对照', {...manual,enable_knowledge_base:'true',knowledge_base_name:'QA_OFFLINE_KB'});
      add('问候和自动回复分别控制', {enable_greeting:true,greeting_messages:[{text}]});
      add('观察起点和数据目录', {since:1,data_dir:dir});
      add('单条回复缺少会话引用', {reply:{}});
      break;
    }
    case 'wx-moments-activate-new':
    case 'wx-moments-activate':
      add('切换手工来源后旧目标应隐藏', {sourceMode:'manual',target_labels:['样本标签'],
        target_nicknames:['同名'],target_remarks:['样本备注']});
      add('改为文件导入', {sourceMode:'import',excel_file:file}, ['target_wechats']);
      add('仅评论分支', {enable_like:false,enable_comment:true,system_persona:text});
      add('仅私信分支', {enable_like:false,enable_dm:true,dm_persona:text});
      add('所有互动都关闭', {enable_like:false,enable_dm:false,enable_comment:false});
      break;
    case 'wx-overlap-detect':
      add('重复账号不能替代两人', {accounts:[a,a]});
      add('单项长度超过限制', {accounts:[a,'甲'.repeat(65)]});
      add('账号总数超过限制', {accounts:Array.from({length:21},(_,i)=>'QA_OFFLINE_'+i)});
      break;
    case 'wxcontacts-db-msg':
      add('批量模式的行兜底和追加顺序', {single_mode:false,xlsx:file,custom_messages:[{text}],
        append_messages:[{text:'追加样本'}],output_dir:dir}, ['single_wechat_id','single_messages']);
      add('单发账号、昵称、备注并存', {single_nickname:'同名',single_remark:'样本备注'});
      add('单发缺少目标', {}, ['single_wechat_id']);
      add('新旧消息字段冲突', {single_message:text});
      break;
    case 'wxcontacts-db':
      add('备注和标签并集，指定输出名', {label_filters:['叶'],file_name:'QA_OFFLINE.xlsx',output_dir:dir});
      add('切换排除后检查旧包含词', {filter_mode:'exclude',exclude_label_filters:['样本'],exclude_remark_filters:['蓝']});
      add('时间边界包含空会话', {chat_time_direction:'before',chat_time:'2026-11-10 00:00:00',include_empty_chat:true});
      add('兼容旧筛选词', {label_filter:'叶',remark_filter:'蓝'});
      break;
    case 'wxsubmit': {
      // 只构造选择器的结构，不提供真实附件、有效单号、客户资料或付款凭据。
      const selection = {mode:'file',sourcePath:'QA_OFFLINE_MISSING.png',selectedFiles:['QA_OFFLINE_MISSING.png']};
      const submit = sample.variants?.['mode=submit']?.params;
      if (!submit) throw Error('未找到测试用的工单分支样本');
      add('提取输出目录', {output_dir:dir});
      add('切换提交页并检查发票与附件结构', {...submit,draft_dir:dir,need_invoice:'是',
        invoice_info:'样本占位',invoice_email:'qa@example.invalid',skill_duration:selection,
        payment_screenshot:selection,chat_screenshot:selection,confirm_screenshot:selection,
        customer_qualification:selection,sales_contract:'QA_OFFLINE_MISSING.pdf'});
      add('未提供提交附件的对照', submit);
      break;
    }
    case 'wechat-auto-add':
      add('单个目标及备注', {wechat:person,remark:'样本备注'}, ['targets']);
      add('名单和手填目标同时存在', {sourceFile:file,wechat:person}, ['targets']);
      add('间隔首尾倒置', {intervalSec:[300,180],idleGate:60});
      break;
  }
  return result;
}

