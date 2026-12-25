// 仅作者集使用专项入口。
const args=process.argv.slice(2);
if(args[0]==='--sph' && args[3]==='post') await import('../../wanxiang-link-qa/scripts/run.mjs');
else {
  const {start}=await import('../../../tests/e2e/_support/link-qa/run.ts');
  await start('sph-post-qa',args);
}
