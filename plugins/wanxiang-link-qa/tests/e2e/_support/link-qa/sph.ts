// 视频号串行测试。只复用同设备、环境和账号下有出处的链接。
import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {loadTaskResultsFromFiles} from '../../data-prep/task-results.ts';
import {route} from './route.ts';
import {loadScenarioRegistry} from '../../scenarios/loader.ts';
import type {ProvidedInput} from '../../data-prep/types.ts';

export const order=['keyword','post','user','author','video','monitor','action'];
export type SphOptions={keyword?:string;postWords?:string[];dedup?:boolean;limit?:number;author?:string;work?:string;email?:string;task?:string;key?:string};
type Item={kind:'author'|'work';url:string;taskUid:string;at:number;keyword?:string;origin?:string};
const link=(x:unknown):x is string=>typeof x==='string' && /^https?:\/\/[^\s<>]+$/i.test(x) && !x.includes('.invalid');
// 只有视频号个人主页可作为作者输入，按解码后的账号标识比较。
function profileId(value:unknown) {
  if(typeof value!=='string') return '';
  try {
    const url=new URL(value);
    const keys=url.searchParams.getAll('username');
    if(url.origin!=='https://channels.weixin.qq.com'||url.username||url.password||
       url.pathname!=='/web/pages/profile'||keys.length!==1||!keys[0].trim())return '';
    return keys[0];
  }catch{return '';}
}

export function checkAuthors(params:Record<string,any>,rows:Record<string,any>[]) {
  const words:string[]=params.kw;
  const counts=words.map(keyword=>({keyword,authors:0}));
  const seen=new Set<string>();
  const failures=new Set<string>();
  let missingIdentity=0;
  for(const r of rows){
    const kw=counts.find(x=>x.keyword===r.kw_text);
    if(!kw)failures.add('结果关键词超出输入范围');
    const id=profileId(r.author_url);
    if(!id){failures.add('缺少有效视频号作者主页');continue;}
    if(r.comment||r.video_url||r.trigger_text){failures.add('混入非作者记录');continue;}
    const key=r.user_key||r.user_id||r.unique_id;
    if(!key)missingIdentity++;
    else if(key!==id && key!==r.author_url){failures.add('作者标识与主页不一致');continue;}
    if(seen.has(id)){failures.add('同一批次作者重复');continue;}
    seen.add(id);
    if(kw)kw.authors++;
  }
  const target=Number(params.end_num);
  if(rows.length>target)failures.add('超过目标作者数');
  const dataStatus=failures.size?'FAIL':!rows.length?'EMPTY':missingIdentity?'UNVERIFIED':
    seen.size<target?'PARTIAL':'PASS';
  return {dataStatus,records:rows.length,works:0,authors:seen.size,counts,missingIdentity,
    target,shortfall:Math.max(0,target-seen.size),failures:[...failures]};
}

// MCP 的账号提示仅含末两位，不能作为跨账号持久化依据。
export function localSphIdentity(device:string,env:string) {
  if(device!=='local'||!process.env.APPDATA)return;
  const candidates=[
    `com.aicodespark.worker3-app.${env}`,
    'com.aicodespark.worker3-app.dev',
    'com.aicodespark.worker3-app',
  ];
  const file=candidates.map(id=>resolve(process.env.APPDATA!,id,'last-account.txt')).find(existsSync);
  if(!file)return;
  const account=readFileSync(file,'utf8').trim();
  if(account)return createHash('sha256').update(account).digest('hex');
}

export function sphPool(root:string,host:string,env:string,account?:string) {
  const scope=createHash('sha256').update(JSON.stringify([host,env,account])).digest('hex');
  const file=resolve(root,'data/private/link-qa/sph',scope+'.json');
  let items:Item[]=[];
  if (account && existsSync(file)) {
    const saved=JSON.parse(readFileSync(file,'utf8'));
    items=saved.filter((x:Item)=>link(x.url)&&x.taskUid&&
      (x.kind==='author'?x.origin==='sph-post'&&profileId(x.url):Date.now()-x.at<86400000));
  }
  return {
    collect(slug:string, taskUid:string, rows:Record<string,unknown[]>) {
      const fresh:Item[]=[];
      for(const [table,data] of Object.entries(rows)) for(const raw of data){
        const row=raw as Record<string,unknown>;
        const add=(kind:Item['kind'],url:unknown)=>{
          if(link(url) && (kind!=='author'||profileId(url))) fresh.push({
            kind,url,taskUid,at:Date.now(),origin:slug,
            ...(kind==='author'?{keyword:String(row.kw_text||'')}:{})
          });
        };
        if(slug==='sph-post' && table==='custom') add('author',row.author_url);
        if(slug==='sph-keyword' && table==='video') {
          add('work',row.video_url);
          // 作品搜索只补充作品，不覆盖专项作者库。
        }
        if(slug==='sph-author' && table==='custom') add('work',row.video_url);
      }
      if(fresh.length){
        const seen=new Set<string>();
        items=[...fresh,...items].filter(x=>{
          const key=x.kind==='author'?'author:'+profileId(x.url):x.url;
          if(seen.has(key))return false;
          seen.add(key);return true;
        });
        if(account){
          mkdirSync(dirname(file),{recursive:true});
          writeFileSync(file,JSON.stringify(items),{mode:0o600});
        }
      }
      return fresh.length;
    },
    authorCount:()=>items.filter(x=>x.kind==='author').length,
    prepare(slug:string,o:SphOptions,provided:ProvidedInput) {
      const fields=provided.fields??={};
      if(o.keyword) fields.keywords=[o.keyword];
      if(slug==='sph-action'){
        if(!o.task||!o.key)return {reason:'互动需指定已完成任务文件和单条获准目标键'};
        const records=loadTaskResultsFromFiles([o.task]).records.filter(r=>r.platform==='sph' &&
          r.host===host && r.environment===env && r.status==='completed' && r.completed!==false &&
          ['sph-keyword','sph-author','sph-video','sph-user','sph-post'].includes(r.skillSlug??''));
        const matches=records.flatMap(r=>r.entities.filter(e=>e.id===o.key && !e.raw?.offlineOnly).map(e=>({r,e})));
        if(matches.length!==1)return {reason:'来源任务中找不到唯一获准目标'};
        const {r,e}=matches[0];
        fields.taskUid=r.taskUid;
        provided.taskResults=[{taskUid:r.taskUid,skillSlug:r.skillSlug,platform:r.platform,status:r.status,entities:[e]}];
      }
      if(['sph-author','sph-video','sph-monitor'].includes(slug)){
        const kind=slug==='sph-author'?'author':'work';
        const explicit=kind==='author'?o.author:o.work;
        const prior=items.find(x=>x.kind===kind && (kind!=='author'||!o.keyword||o.keyword===x.keyword));
        const url=explicit??prior?.url;
        if(!link(url))return {reason:kind==='author'?'缺少作者链接，请先采集作者':'缺少作品链接，请先采集作品'};
        provided.targets={sph:[{platform:'sph',kind,id:url,url}]};
        if(slug==='sph-monitor')provided.email=o.email;
        return {source:explicit?'指定链接':prior?.taskUid};
      }
      return {};
    }
  };
}

// 用本轮明细计算计数，只将结论写入汇总。
export function checkSph(slug:string,p:Record<string,any>,tables:Record<string,unknown[]>) {
  const rows=(tables.custom??[]) as Record<string,any>[];
  const works=new Set((tables.video??[]).map(x=>(x as any).video_url).filter(Boolean));
  const failures:string[]=[];
  if (Number(p.end_num)>0 && rows.length>Number(p.end_num)) failures.push('本轮入库数超过目标');
  // 评论者主页不能用作作品发布者证明。
  if (slug==='sph-author' && tables.video) {
    const authors = new Set([p.author_url].flat().map(profileId).filter(Boolean));
    const videos = tables.video as Record<string,any>[];
    if (videos.some(v=>v.author_url && !authors.has(profileId(v.author_url)))) failures.push('作品来源超出指定作者');
    if (rows.some(r=>!works.has(r.video_url))) failures.push('评论未关联本轮作者作品');
  }
  if(slug==='sph-keyword' && tables.video && rows.some(r=>!works.has(r.video_url)))
    failures.push('评论未关联本轮作品');
  if(slug==='sph-video' && rows.some(r=>!p.video_url?.includes(r.video_url)))
    failures.push('评论来源超出输入作品');
  if(slug==='sph-post')return checkAuthors(p,rows);
  if(slug==='sph-user'){
    if(rows.some(r=>!p.kw?.includes(r.kw_text))) failures.push('结果关键词超出输入范围');
    const links=rows.map(r=>r.user_id || r.unique_id || r.user_key || r.author_url).filter(Boolean);
    if(p.is_repeat===true && new Set(links).size!==links.length) failures.push('同一用户重复入库');
  }
  const missingReceipts:string[]=[];
  if(slug==='sph-action'){
    if(rows.length>1) failures.push('超出单个互动目标范围');
    const enabled=(v:unknown)=>v===true || v===1 || ['1','是','成功'].includes(String(v).trim());
    // 视频号的 is_msg 表示执行评论，旧版表单也可能使用 is_comment。
    const actions = [
      {label:'点赞',keys:['is_digg']},
      {label:'关注',keys:['is_follow']},
      {label:'评论',keys:Object.hasOwn(p,'is_comment') ? ['is_comment','is_msg'] : ['is_msg','is_comment']},
    ];
    for(const {label,keys} of actions){
      const requested=keys.some(k=>enabled(p[k]));
      const receipts=rows.map(r=>keys.map(k=>r[k]).find(v=>v!=null && v!=='')).filter(v=>v!=null);
      if (!requested && receipts.some(enabled)) failures.push('未开启的'+label+'被执行');
      if (requested && !receipts.some(enabled)) {
        if (receipts.length) failures.push(label+'未成功');
        else missingReceipts.push('缺少'+label+'成功回执');
      }
    }
  }
  return {records:rows.length,works:works.size,failures,missingReceipts};
}

export async function runSph(root:string,args:string[]){
  const [device,env,skill,mode,...rest]=args;
  const block=(reason:string)=>({rows:[{status:'BLOCKED',reason}]});
  if(!['local','test-pc'].includes(device)|| !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(env ?? '')||
    !['all',...order].includes(skill)||!['--check','--run'].includes(mode)||rest.length%2)
    return block('用法 --sph local|test-pc auto|dev|test|prod all|keyword|post|user|author|video|monitor|action --check|--run');
  const values:Record<string,string>={};
  for(let i=0;i<rest.length;i+=2){
    const k=rest[i];
    if(skill==='post'&&!['--keyword','--dedup','--limit'].includes(k))return block('作者集仅支持关键词、数量和去重开关');
    if(![...(skill==='post'?['--dedup']:[]),'--keyword','--limit','--author','--work','--notify','--like-file','--key'].includes(k)||values[k]||!rest[i+1].trim()||rest[i+1].startsWith('--'))return block('参数无效或重复');
    values[k]=rest[i+1].trim();
  }
  const o:SphOptions={keyword:values['--keyword'],limit:Number(values['--limit']??10),author:values['--author'],work:values['--work'],email:values['--notify'],task:values['--like-file'],key:values['--key']};
  if(skill==='post'){
    if(values['--dedup']&&!['on','off'].includes(values['--dedup']))return block('去重仅接受 on 或 off');
    o.limit=Number(values['--limit']??20);
    o.dedup=values['--dedup']!=='off';
    if(o.keyword){
      o.postWords=[...new Set(o.keyword.split('|').map(w=>w.trim()))];
      if(o.postWords.some(x=>!x)||o.postWords.join('').length>250)return block('关键词不能为空且总长不超过250');
    }
  }
  if(!Number.isSafeInteger(o.limit)||Number(o.limit)<1||Number(o.limit)>5000)return block('数量必须是 1 到 5000 的整数');
  if(!['action'].includes(skill) && (o.task||o.key))return block('请单独选择 action 进行点赞');
  if(skill!=='monitor' && o.email)return block('请单独选择 monitor 进行邮件监控');
  if(!!o.task!==!!o.key)return block('需同时指定 --like-file 和 --key');
  if(o.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.email))return block('通知邮箱无效');
  const selected=skill==='all'?order:[skill];
  const plan=route((device==='local'?'主力机':'测试机')+'完整回归视频号所有技能');
  plan.skills=selected.map(k=>'sph-'+k+'-qa');
  if(mode==='--check')plan.action='preflight';
  if(mode==='--run' && !o.email && skill==='monitor')return block('需明确授权通知邮箱和两轮后停止');
  if(mode==='--run' && !o.task && skill==='action')return block('需指定获准点赞的来源文件和单条目标键');
  const r=loadScenarioRegistry();
  const scenarios=selected.map(k=>k==='video'?'sph-video.normal.collected-work':r.getDefaultScenario('sph-'+k).id);
  const {runSuite}=await import('./suite.ts');
  return runSuite(root,plan,{scenarios,environment:env,timeoutMs:600000,sph:o,allow:[...(o.email?['email-notify']:[]),...(o.task?['like']:[])]});
}
