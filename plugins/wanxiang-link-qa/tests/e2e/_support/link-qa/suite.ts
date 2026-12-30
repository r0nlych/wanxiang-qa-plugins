// 复用统一入口的表单、受控提交与批次回读，不保存请求正文。
import {
  existsSync, mkdirSync,
  writeFileSync,
  copyFileSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadScenarioRegistry } from '../../scenarios/loader.ts';
import { loadSkillSchemaCatalog } from '../../scenarios/schema-catalog.ts';
import { prepareData } from '../../data-prep/prepare.ts';
import { createMcpWechatSource } from '../../data-prep/wechat.ts';
import type { DataPrepTarget, ProvidedInput } from '../../data-prep/types.ts';
import { route } from './route.ts';
import { forms, inspectWechat, dispatch } from './dispatch.ts';
import { resolveBackend } from './controlled.ts';
import { checkReadTarget, openConnection } from './mcp.ts';
import { profiles } from './profiles.ts';
import type { Plan } from './route.ts';
import { generateParameters } from './parameters.ts';
import { observeTask } from './scheduler.ts';
import { assess, type Evidence } from './acceptance.ts';
import { createHash } from 'node:crypto';
import { parseContactsReply } from '../../data-prep/wechat.ts';
import { readWorkbook, resolvePython } from '../../data-prep/workbooks.ts';
import { pickWechatTargets, writeTempTargetsWorkbook } from './pool.ts';
import type { DataPrepResult, WechatDataSource } from '../../data-prep/types.ts';
import type { ResultAcceptanceContract } from '../../scenarios/types.ts';

// 只关联本次任务的同一执行代次。明细仅在内存中使用。
export function resultTables(report: any, task: any, skillId: string, host: string) {
  if (!task || !report?.evidence?.generationKnown || report.host !== host ||
      report.skillId !== skillId || report.taskUid !== task.taskUid ||
      !Number.isSafeInteger(task.generation) || report.generation !== task.generation) return;
  const tables = report.evidence.rows;
  if (!tables || !Object.entries(tables).every(([k, rows]) =>
    Array.isArray(rows) && rows.length === task.counts?.['tableCounts.' + k] &&
    rows.every(x => x && typeof x === 'object'))) return;
  return tables as Evidence['tables'];
}

// 仅比较同一账号的完整通讯录。缓存、跨设备或过期快照都不作为本轮证据。
export async function contactProof(prep: DataPrepResult, source: WechatDataSource,
  host: string, env: string, started: number, params: Record<string, unknown>) {
  const refs = prep.snapshots.filter(x => x.kind === 'wechat-contacts');
  const ref = refs[0], account = ref?.owner?.accountId;
  if (refs.length !== 1 || !account) return;
  const raw = readFileSync(ref.path);
  if (createHash('sha256').update(raw).digest('hex') !== ref.sha256) return;
  const before = parseContactsReply(JSON.parse(raw.toString()), account);
  if (!before.ok || before.snapshot.owner.host !== host || before.snapshot.owner.environment !== env) return;
  const after = parseContactsReply(await source.contacts(account, {refresh:true}), account);
  if (!after.ok || after.snapshot.cached || after.snapshot.owner.host !== host ||
      after.snapshot.owner.environment !== env || before.snapshot.owner.wxid !== after.snapshot.owner.wxid ||
      !(Date.parse(after.snapshot.owner.observedAt) >= started &&
        Date.parse(after.snapshot.owner.observedAt) > Date.parse(before.snapshot.owner.observedAt))) return;
  const select = ({wechatId, remark, labels}: {wechatId?:string; remark?:string; labels?:string[]}) =>
    ({wechatId, remark, labels: [...(labels ?? [])].sort()});
  const proof: Partial<Evidence> = { key:'wechatId', before: before.snapshot.contacts.map(select),
    after: after.snapshot.contacts.map(select) };
  if (params.action === 'export') proof.expected = proof.before;
  const plan = prep.data.remark as {mode:string;newRemark:string;workbook:string;restorePlan:{wechatId:string;originalRemark:string}[]} | undefined;
  if (prep.slug === 'wx-batch-remark-edit' && plan?.restorePlan && plan.workbook === params.xlsx &&
      plan.mode === params.remark_mode && ['prepend','append','overwrite','clear'].includes(plan.mode)) {
    proof.expected = plan.restorePlan.map(({wechatId, originalRemark}) => ({wechatId,
      remark: plan.mode === 'clear' ? '' : plan.mode === 'prepend' ? plan.newRemark + originalRemark :
        plan.mode === 'append' ? originalRemark + plan.newRemark : plan.newRemark}));
  }
  return proof;
}

import {localSphIdentity,sphPool,checkSph,type SphOptions} from './sph.ts';
type Options = {
  sph?:SphOptions;
  environment?: 'dev' | 'test';
  scenarios?: string[];
  allow?: string[];
  provided?: Record<string, ProvidedInput>;
  target?: Partial<DataPrepTarget>;
  assetsRoot?: string;
  timeoutMs?: number;
  // 业务侧独立核验函数，不接受 JSON 中预填的通过标志。
  verify?: (spec: ResultAcceptanceContract, evidence: Readonly<Evidence>, prep: DataPrepResult) =>
    Promise<Pick<Evidence, 'assertions' | 'layers' | 'counts' | 'expected' | 'key'>>;
};
export async function runSuite(
  root: string,
  plan: Plan,
  options: Options = {},
) {
  if (
    !plan.explicitTarget ||
    plan.latest ||
    !['wait', 'preflight'].includes(plan.action) ||
    plan.samplePreflight ||
    plan.scenario !== 'normal'
  )
    throw Error('场景入口仅支持指定机器的完整回归或预检');
  const registry = loadScenarioRegistry();
  const catalog = loadSkillSchemaCatalog();
  const env = options.environment ?? 'dev';
  const timeout = options.timeoutMs ?? 120000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 600000)
    throw Error('超时范围 1–600 秒');
  const chosen =
    options.scenarios?.map((id) => registry.requireScenarioById(id)) ??
    plan.skills.map((key) =>
      registry.getDefaultScenario(profiles[key].skillId),
    );
  if (
    !chosen.length ||
    new Set(chosen.map((x) => x.id)).size !== chosen.length ||
    chosen.some(
      (x) => !plan.skills.some((k) => profiles[k].skillId === x.skillId),
    )
  )
    throw Error('场景越界或重复');
  const { targetHost } = await import('./mcp.ts');
  const host = targetHost(root, plan.target);
  if (!host) throw Error('目标机器未绑定');
  const input = { host, environment: env, requests: {} };
  const current = await forms(root, plan, input);
  const scope=options.sph ? localSphIdentity(plan.target,env):undefined;
  const pool = options.sph ? sphPool(root,host,env,scope) : undefined;
  const id = randomUUID(),
    dir = resolve(root, 'reports/e2e/scenario-runs', id);
  mkdirSync(dir, { recursive: true });
  const report = resolve(dir, 'report.json');
  const rows: Record<string, any>[] = [];
  const result = {
    id,
    host,
    environment: env,
    action: plan.action,
    report,
    rows,
  };
  const save = () => writeFileSync(report, JSON.stringify(result, null, 2));
  const privateRoot = resolve(root, 'data/private/link-qa');
  for (const s of chosen) {
    const out: Record<string, any> = {
      scenario: s.id,
      skillId: s.skillId,
      status: 'BLOCKED',
    };
    rows.push(out);
    let stage = '准备';
    try {
      const live = current.items.find((x) => x.skillId === s.skillId);
      if (!live || !('form' in live)) {
        out.reason = live?.code ?? '缺少现场表单';
        continue;
      }
      const schedule = registry.getExecutionSpec(s.id);
      const validateOnly =
        plan.action === 'preflight' ||
        s.kind === 'negative' ||
        s.testData.offlineOnly ||
        s.execution.mode === 'preflight-only' ||
        s.params.intent === 'preflight';
      if (
        !validateOnly &&
        (s.execution.entryMode !== 'market' ||
          s.execution.mode === 'scheduled-trigger')
      ) {
        out.reason = '当前市场入口不支持该角色或定时触发';
        continue;
      }
      const target = {
        ...options.target,
        host,
        device: plan.target,
        environment: env,
      };
      const provided = structuredClone(options.provided?.[s.id] ?? {});
      if (pool && options.sph) {
        const input = pool.prepare(s.skillSlug,options.sph,provided);
        if(input.reason){out.reason=input.reason; continue;}
        if(input.source)out.source=input.source;
      }
      if (s.execution.mode === 'continuous-watch') {
        provided.fields ??= {};
        provided.fields.timeWindow ??= Math.floor(Date.now() / 1000);
      }
      const contract = registry.getDataPrepSpec(s.id);
      const exporting =
        s.params.assignments.action === 'export' &&
        ['wx-friend-check', 'wx-batch-remark-edit'].includes(s.skillSlug);
      if (exporting) {
        provided.fields ??= {};
        provided.fields.action = 'export';
        provided.fields.caseKey ??= 'first-hit';
      }
      const wechat = createMcpWechatSource({ root, target, environment: env });
      const prep = await prepareData({
        contract,
        target,
        provided,
        runtime: {
          workspaceRoot: root,
          privateRoot,
          assetsRoot: options.assetsRoot,
        },
        providers: {
          ...(s.testData.offlineOnly ? {} : { wechat }),
        },
        options: {
          mode: s.testData.offlineOnly ? 'offline' : 'live',
          runId: randomUUID(),
          allowWrite: true,
        },
      });
      if (prep.status !== 'READY' && !exporting) {
        out.preparation = prep.missing.map(({ code, slot }) => ({ code, slot }));
        if (s.skillSlug === 'wxauto-add') out.selection = prep.data.addSelection;
        out.reason = prep.missing.find(x=>x.blocking)?.message ?? '备数不完整';
        continue;
      }
      let exportProof:
        { stem: string; caseKey: string; manifest: string } | undefined;
      const fixture = prep.data.export as
        | { inputFile: string; caseKey: string; friendTypes: string[] }
        | undefined;
      if (
        exporting &&
        fixture?.inputFile &&
        plan.target === 'local' &&
        JSON.stringify(fixture.friendTypes) ===
          JSON.stringify(s.params.assignments.friend_types)
      ) {
        const slot = String(s.params.assignments.xlsx);
        const stem = 'export-' + randomUUID();
        const folder = resolve(privateRoot, 'runs', id);
        mkdirSync(folder, { recursive: true });
        const file = resolve(folder, stem + '.xlsx');
        const manifest = resolve(fixture.inputFile, '../cases.json');
        const meta = JSON.parse(
          readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''),
        );
        const { createHash } = await import('node:crypto');
        const name = meta.cases[fixture.caseKey].input;
        if (
          createHash('sha256')
            .update(readFileSync(fixture.inputFile))
            .digest('hex') !== meta.sha256[name]
        ) {
          out.reason = '导出素材校验失败';
          continue;
        }
        copyFileSync(fixture.inputFile, file);
        prep.bindings[slot] = {
          slot,
          kind: 'workbook-file',
          required: true,
          status: 'resolved',
          value: file,
          source: { type: 'shared-asset', detail: '仅用于导出对照' },
        };
        const n = prep.missing.length;
        prep.missing = prep.missing.filter(
          (x) => x.slot !== slot || x.code !== 'BINDING_UNRESOLVED',
        );
        if (n > prep.missing.length && !prep.missing.length)
          prep.status = 'READY';
        exportProof = { stem, caseKey: fixture.caseKey, manifest };
      }
      out.preparation = prep.missing.map((x) => ({
        code: x.code,
        slot: x.slot,
      }));
      const spec=registry.getParamGenSpec(s.id);
      if(options.sph){
        if ('kw' in spec.assignments) {
          const words=(prep.data.keywords as {values:string[]})?.values;
          if (!options.sph.keyword && !words?.length){out.reason='共享行业词为空';continue;}
          spec.assignments.kw=options.sph.keyword?[options.sph.keyword]:words.slice(0,2);
        }
        if(s.skillSlug==='sph-post'){
          if(options.sph.postWords) spec.assignments.kw=options.sph.postWords;
          spec.assignments.is_repeat=options.sph.dedup??true;
          out.input={keywords:spec.assignments.kw,target:options.sph.limit,dedup:spec.assignments.is_repeat};
        }
        if ('end_num' in spec.assignments) spec.assignments.end_num=options.sph.limit;
      }
      const built = generateParameters(
        spec,
        live,
        prep,
        catalog.get(s.skillSlug)?.inputs ?? [],
      );
      if (s.skillSlug === 'wxauto-add') out.selection = prep.data.addSelection;
      out.version = live.version;
      out.sources = built.sources;
      out.changes = live.changedFields ?? built.changes;
      if (!built.ok) {
        out.reason = built.errors;
        continue;
      }
      const req = { ...built.request, timeoutMs: timeout };
      if(options.sph && s.skillSlug==='sph-action'){
        const v=req.params, keys=v.task_source?.selection?.keys;
        if (v.is_digg!==true || v.is_msg!==false || v.is_follow!==false ||
            v.task_source?.selection?.mode!=='include'||keys?.length!==1||keys[0]!==options.sph.key){
          out.reason='互动目标或动作不符';continue;
        }
      }
      const p = { ...plan, skills: [live.key], scenario: s.kind };
      const args = { input: { ...input, requests: { [s.skillId]: req } } };
      stage = '参数预检';
      const pre = await dispatch(root, { ...p, action: 'preflight' }, args);
      if (Array.isArray(pre)) throw Error();
      out.preflight = pre.batch;
      const check = pre.rows[0];
      out.valid = check.validation?.valid;
      if (!check.validation || check.status === 'BLOCKED') {
        out.reason = check.reason;
        continue;
      }
      if (validateOnly) {
        out.status = 'RECORDED';
        out.reason = '仅预检';
        if(s.skillSlug==='sph-post' && (out.valid===false||check.validation.ignoredKeys?.length)){
          out.status='FAIL';out.reason='参数无效或字段被忽略';
        }
        const expected = s.params.expectedValidation;
        if (expected?.rejectStage === 'form_preflight' && out.valid === true)
          out.status = 'FAIL';
        continue;
      }
      if (
        out.valid === false ||
        check.validation.ignoredKeys?.length
      ) {
        out.reason = '参数无效或存在未生效字段';
        continue;
      }
      const controlled = s.skillSlug==='sph-monitor' || [
        'continuous-watch',
        'continuous-monitor',
        'pause-resume',
      ].includes(s.execution.mode);
      const conn = controlled
        ? openConnection(root, plan.target, host, resolveBackend(env))
        : undefined;
      try {
        if (conn) {
          await checkReadTarget(conn, AbortSignal.timeout(15000));
          if (!conn.client.has('task_control')) {
            out.reason = '无停止任务能力';
            continue;
          }
          if (s.execution.mode === 'pause-resume' &&
              !['pause','resume','stop'].every(cmd => conn.client.supportsControl(cmd))) {
            out.reason = '当前接口未声明兼容的暂停、恢复和停止命令';
            continue;
          }
        }
        if (s.skillSlug === 'wxauto-add') {
          stage = '核对申请参数';
          const targets = prep.data.targets as {id:string}[];
          const file = (prep.data.workbook as {file:string})?.file;
          if (!((targets?.length && req.params.wechat === targets[0].id) || (file && req.params.sourceFile === file))) {
            out.reason = '提交名单与备数不一致';
            continue;
          }
        }
        stage = '下发';
        out.status = 'UNVERIFIED';
        save();
        const started = Date.now();
        let collected: unknown;
        const details=new Map<string,Record<string,unknown[]>>();
        const duplicateWorks=new Map<string,unknown[]>();
        const batch = await dispatch(
          root,
          { ...p, action: controlled ? 'submit' : 'wait' },
          { ...args, onEvidence: report => { collected = report; } },
          pool ? {hooks:{
            accountContext:current.accountContext,
            onSphRows:(uid,rows)=>{details.set(uid,rows);},
            onSphDuplicateWorks:(uid,rows)=>{duplicateWorks.set(uid,rows);},
          }} : {},
        );
        if (Array.isArray(batch)) throw Error();
        const row = batch.rows[0];
        out.batch = batch.batch;
        out.tasks = row.knownIds ?? (row.taskUid ? [row.taskUid] : []);
        save();
        if (row.submission !== 'accepted' || out.tasks.length !== 1) {
          out.status = row.status === 'BLOCKED' ? 'BLOCKED' : 'UNVERIFIED';
          out.reason = row.reason;
          continue;
        }
        stage = '验收';
        const uid = out.tasks[0];
        let terminal = row.rawStatus ?? row.state,
          history: string[] = [];
        if (conn) {
          const obs = await observeTask(
            schedule,
            uid,
            {
              async read(taskUid, signal) {
                const reply = await conn.client.call(
                  'task_get',
                  { taskUid, expectedSkillId: s.skillId },
                  signal,
                );
                if (!reply.ok) throw Error();
                return reply.data;
              },
              async control(taskUid, command, signal) {
                return (
                  (
                    await conn.client.call(
                      'task_control',
                      { taskUid, command },
                      signal,
                    )
                  ).ok === true
                );
              },
            },
            timeout,
          );
          out.observation = obs;
          if(s.skillSlug==='sph-monitor' && obs.completedRounds < (s.execution.trigger.maxRounds??2))
            out.reason=obs.reason || '监控轮次未核齐';
          history = obs.history;
          terminal = obs.terminal;
        }
        out.terminal = terminal;
        out.counts = row.counts;
        if (row.queryCode) out.queryCode = row.queryCode;
        if (exportProof && terminal === 'completed') {
          const downloads = resolve(homedir(), 'Downloads');
          const matches = readdirSync(downloads).filter(
            (n) =>
              n.startsWith(exportProof!.stem + '_') &&
              n.endsWith('.xlsx') &&
              statSync(resolve(downloads, n)).mtimeMs >= started - 1000,
          );
          if (matches.length === 1) {
            const proof = spawnSync(
              'python',
              [
                '-B',
                resolve(import.meta.dirname, 'wechat_data.py'),
                'check-export',
                exportProof.manifest,
                exportProof.caseKey,
                resolve(downloads, matches[0]),
              ],
              { encoding: 'utf8', timeout: 15000, windowsHide: true },
            );
            if (proof.stdout) out.document = JSON.parse(proof.stdout);
          }
        }
        const contract = registry.getAcceptanceSpec(s.id);
        const tables = resultTables(collected, row.tasks?.find(t => t.taskUid === uid), s.skillId, host);
        const raw=details.get(uid);
        const sources=raw && duplicateWorks.has(uid)
          ? {...raw,video:[...(raw.video??[]),...duplicateWorks.get(uid)!]} : raw;
        const checks=pool && sources && tables ? checkSph(s.skillSlug,req.params,sources):undefined;
        if(pool && raw && checks && terminal==='completed' && !checks.failures.length &&
           !('missingIdentity' in checks && checks.missingIdentity) && scope===localSphIdentity(plan.target,env)){
          const before=pool.authorCount();
          out.reusable=pool.collect(s.skillSlug,uid,raw);
          if(s.skillSlug==='sph-post')out.authorPool={added:pool.authorCount()-before,total:pool.authorCount(),persistent:!!scope};
        }
        const evidence: Evidence = {skillId:s.skillId, scenarioId:s.id, taskUid:uid, terminal:terminal ?? '',
          history, tables, counts:row.counts, document:out.document, layers:{'submission-receipt':true}};
        if (terminal === 'completed' && ['wx-batch-remark-edit','wx-batch-contact-tags','wx-friend-check'].includes(s.skillSlug)
            && contract.acceptance.evidenceLayers.some(l => l.layer === 'before-after-snapshot')) {
          try {
            Object.assign(evidence, await contactProof(prep, wechat, host, env, started, req.params));
          } catch { out.snapshotError = '无法核实通讯录快照'; }
        }
        if (typeof options.verify === 'function') {
          const proof = await options.verify(contract, structuredClone(evidence), prep);
          evidence.assertions = proof.assertions;
          evidence.layers = {...evidence.layers, ...proof.layers};
          evidence.counts = {...proof.counts, ...evidence.counts};
          if (proof.expected && proof.key) Object.assign(evidence, {expected:proof.expected, key:proof.key});
        }
        out.evidence = {tables:Object.keys(tables ?? {}), snapshots:!!evidence.after,
          baselineRequired:contract.baselineRequired};
        Object.assign(out, assess(contract, uid, evidence));
        if(checks){
          out.checks=checks;
          out.dataStatus=checks.failures.length?'FAIL':(checks.records||checks.works)?'RECORDED':'EMPTY';
          if('dataStatus' in checks)out.dataStatus=checks.dataStatus;
          if(checks.failures.length){
            out.status='FAIL';
            out.failures.push(...checks.failures);
          } else if('missingReceipts' in checks && checks.missingReceipts.length && out.status !== 'FAIL'){
            out.status='UNVERIFIED';
            out.reason=checks.missingReceipts.join('、');
          }
        }
      } finally {
        await conn?.close();
      }
    } catch {
      out.reason = stage + '异常，未重发';
    } finally {
      save();
    }
  }
  return result;
}

// 专项和统一入口共用。先检查库存，不够时不启动客户端、盘点或遍历仓库。
export async function runWechatAdd(root:string, args:string[]) {
  const [device, environment, name, quantity, action, source] = args;
  const count = Number(quantity);
  const blocked = (reason:string) => ({status:'BLOCKED', reason});
  if (![5,6].includes(args.length) || !['local','test-pc'].includes(device) ||
      (environment !== 'dev' && environment !== 'test') || !name?.trim() ||
      !/^[1-9]\d*$/.test(quantity) || !Number.isSafeInteger(count) || !['--send','--check'].includes(action))
    return blocked('参数格式不对，请提供设备、环境、微信账号（可填 auto）、数量、操作（--check 或 --send）以及可选名单');
  // 文件与手填目标任选其一，未指定且默认名单为空或不存在时自动从测试池补足。
  const file = source && /\.xlsx$/i.test(source) ? resolve(source) : undefined;
  const ids = source && !file ? source.split(/[,，;；\s]+/).filter(Boolean).map(id=>({id})) : undefined;
  if (source !== undefined && !file && !ids?.length) return blocked('名单为空');
  const target = device==='local'?'local':'test-pc';
  const login = await inspectWechat(root,target,environment);
  if (!login.ok) return blocked('无法读取微信账号列表');
  const items = Array.isArray(login.data?.items) ? login.data.items : [];
  const wantedName = name.trim();
  const matches = wantedName.toLowerCase() === 'auto'
    ? items.filter((a:any)=>a.loggedIn && Boolean(a.wechatId)).slice(0, 1)
    : items.filter((a:any)=>a.loggedIn &&
        [a.accountId,a.wechatId,a.wxid,a.nickname].includes(wantedName));
  if (matches.length!==1 || !matches[0].wechatId)
    return blocked(wantedName.toLowerCase() === 'auto'
      ? '没有找到已登录且带微信号的账号'
      : '指定微信账号未登录、有重名或缺少微信号');
  let addListFile = file;
  if (!source) {
    const defaultPool = resolve(root, 'data/private/link-qa/wxauto-add/targets.xlsx');
    let hasDefaultRows = false;
    if (existsSync(defaultPool)) {
      try {
        const info = statSync(defaultPool);
        if (info.isFile() && info.size > 0) {
          const py = await resolvePython();
          if (py.ok) {
            const book = await readWorkbook(py.python, defaultPool);
            const rows = book.ok ? (book.sheets[0]?.rows ?? []) : [];
            hasDefaultRows = rows.slice(1).some((r) => String(r?.[0] ?? '').trim() !== '');
          }
        }
      } catch {
        hasDefaultRows = false;
      }
    }
    if (!hasDefaultRows) {
      const picked = pickWechatTargets(root, { count, includeFake: true });
      if (!picked.length) return blocked('没有可用的测试目标');
      addListFile = writeTempTargetsWorkbook(root, randomUUID(), picked);
    }
  }
  const id='wxauto-add.normal.batch';
  const plan=route((target==='local'?'主力机':'测试机')+'精准客资自动添加完整回归');
  if (plan.target!==target || plan.skills.length!==1) return blocked('执行目标不匹配');
  const send = action==='--send';
  const run=await runSuite(root,{...plan,action:send?'wait':'preflight'},{
    environment,scenarios:[id],timeoutMs:Math.min(600000,90000+count*60000),
    provided:{[id]:{...(addListFile ? {files:{addList:addListFile}} : {}),fields:{
      wechatAccountId:matches[0].wechatId,contactCount:count,randomAdd:!source && !addListFile,...(ids ? {addTargets:ids} : {})
    }}},
  });
  const row=run.rows[0];
  return {status:row.status,reason:row.reason,requested:count,selection:row.selection,preparation:row.preparation,
    batch:row.batch,tasks:row.tasks,terminal:row.terminal,counts:row.counts,missing:row.missing,failures:row.failures,report:run.report};
}
