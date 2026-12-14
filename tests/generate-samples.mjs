import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const require=createRequire(import.meta.url);
const {fixtures,writeStep}=require('./model-fixtures.cjs');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const f=await fixtures();
const entries=[
  {id:'reference',name:'参考安装板',description:'60 × 40 × 12 mm，Φ8 贯通孔。用于观察已覆盖规则下的检查结果。'},
  {id:'warnings',name:'深孔与薄壁风险件',description:'60 × 40 × 24 mm，Φ2 深孔、0.7 mm 平面壁、R0.6 内圆角。用于验证风险定位。'},
  {id:'external-cylinder',name:'外圆柱对照件',description:'Φ20 × 30 mm 实心圆柱。用于验证外圆柱不会被识别成孔。'},
];
for(const item of entries)writeStep(f.oc,f[item.id==='external-cylinder'?'externalCylinder':item.id],path.join(root,'examples',item.id+'.step'));
fs.writeFileSync(path.join(root,'examples','manifest.json'),JSON.stringify(entries,null,2)+'\n');
console.error(`Generated ${entries.length} STEP fixtures in examples/`);
await require('./generate-review-samples.cjs').generateReviewSamples();
await require('./generate-sheet-metal-samples.cjs').generateSheetMetalSamples();
const manifest=path.join(root,'examples','manifest.json');
const generated=JSON.parse(fs.readFileSync(manifest,'utf8'));
generated.push({id:'sheet-bend',name:'钣金折弯与近孔风险件',description:'恒厚 2 mm，90° 折弯，内 R3，圆孔靠近折弯区。请切换钣金模式检查。'});
fs.writeFileSync(manifest,JSON.stringify(generated,null,2)+'\n');
writeStep(f.oc,f.multipleSolids,path.join(root,'tests','artifacts','two-bodies.step'));
