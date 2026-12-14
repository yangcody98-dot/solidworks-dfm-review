// Only synthetic review demonstrations are exported here. No user file is read.
const fs=require('node:fs');
const path=require('node:path');
const {prismaticFixtures}=require('./prismatic-fixtures.cjs');
const {fixtures,writeStep}=require('./model-fixtures.cjs');
async function generateReviewSamples() {
  const root=path.resolve(__dirname,'..'),p=await prismaticFixtures(),f=await fixtures();
  const entries=[
    {id:'rectangular-pocket',name:'矩形深腔与内锐角',description:'30 × 24 × 30 mm，4 × 16 mm 开口矩形腔，深 26 mm，深宽比 6.5。用于验证局部型腔测量与参考提醒。',shape:p.deepRectangularPocket},
    {id:'overhang-observation',name:'悬壁遮挡观察件',description:'30 × 30 × 20 mm，宽腔上方保留悬壁及 6 mm 窄开口。用于比较 +Z 的部分可见与部分遮挡采样，不代表实际刀具可达性。',shape:f.accessOverhang},
  ];
  for(const entry of entries)writeStep(p.oc,entry.shape,path.join(root,'examples',entry.id+'.step'));
  const manifest=path.join(root,'examples','manifest.json');
  const original=fs.existsSync(manifest)?JSON.parse(fs.readFileSync(manifest,'utf8')):[];
  const ids=new Set(entries.map(entry=>entry.id));
  fs.writeFileSync(manifest,JSON.stringify([...original.filter(entry=>!ids.has(entry.id)),...entries.map(({shape,...entry})=>entry)],null,2)+'\n');
  console.error('Generated 2 geometry-review demonstrations.');
}
if(require.main===module)generateReviewSamples().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={generateReviewSamples};
