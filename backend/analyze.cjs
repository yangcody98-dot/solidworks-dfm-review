#!/usr/bin/env node
// One process per model keeps native kernel memory isolated between requests.
const {analyze}=require('./geometry.cjs');
(async()=>{
  if(!process.argv[2])throw new Error('Usage: node backend/analyze.cjs <path.step> <settingsJson>');
  const settings=process.argv[3]?JSON.parse(process.argv[3]):{};
  const result=await analyze(process.argv[2],settings);
  process.stdout.write(JSON.stringify(result)+'\n');
})().catch(error=>{
  // Do not dump the minified vendor source for WASM/Embind exceptions.
  process.stderr.write(`分析失败：${error?.message||String(error)}\n`);
  const structured={code:error?.code||'ANALYSIS_FAILED',message:error?.message||String(error)};
  for(const field of ['bodyCount','bodies'])if(error?.[field]!==undefined)structured[field]=error[field];
  process.stderr.write('ANALYSIS_ERROR_JSON:'+JSON.stringify(structured)+'\n');
  process.exitCode=1;
});
