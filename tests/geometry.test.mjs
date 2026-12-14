import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {analyze:rawAnalyze}=require('../backend/geometry.cjs');
// Historical geometric-rule expectations explicitly use supplied capabilities.
const analyze=(file,settings={})=>rawAnalyze(file,{reviewMode:'supplier',...settings});
const {fixtures,writeStep}=require('./model-fixtures.cjs');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cnc-geometry-'));
const f=await fixtures();
function save(name) {const file=path.join(temp,name+'.step');writeStep(f.oc,f[name],file);return file;}
const approximate=(actual,expected,tol=1e-4)=>assert.ok(Math.abs(actual-expected)<tol,`${actual} differs from ${expected}`);
function meshContract(r) {
  const ids=new Set(r.mesh.faces.map(f=>f.id));
  assert.equal(ids.size,r.stats.faceCount);
  for(const m of r.mesh.faces) {
    assert.ok(m.positions.length>0);assert.equal(m.positions.length%3,0);
    assert.ok(m.positions.every(Number.isFinite));assert.equal(m.indices.length%3,0);
    assert.ok(m.indices.every(i=>Number.isInteger(i)&&i>=0&&i<m.positions.length/3));
  }
  for(const i of r.issues){assert.ok(i.faceIds.length>0);assert.ok(i.faceIds.every(id=>ids.has(id)));}
  assert.equal(r.stats.valid,true);assert.equal(r.stats.solidCount,1);assert.ok(r.stats.volume>0);
  assert.ok(r.coverage.some(c=>c.status==='not_checked'));
}

test('known block measurements and real per-face triangulation',async()=>{
  const r=await analyze(save('block'));meshContract(r);
  assert.deepEqual(r.stats.dimensions,[20,30,40]);approximate(r.stats.volume,24000);approximate(r.stats.area,5200);
  assert.equal(r.stats.faceCount,6);assert.equal(r.stats.holeCount,0);
});
test('reference through hole measurements match analytical volume and no warning',async()=>{
  const r=await analyze(path.join(root,'examples','reference.step'));meshContract(r);
  assert.deepEqual(r.stats.dimensions,[60,40,12]);approximate(r.stats.volume,60*40*12-Math.PI*4**2*12);
  assert.equal(r.stats.holeCount,1);assert.equal(r.features.find(x=>x.type==='cylindrical-hole').diameter,8);
  assert.equal(r.issues.filter(x=>x.severity==='warning').length,0);
});
test('risk fixture measures actual depth ratio, 0.7 mm wall and R0.6 inner arcs',async()=>{
  const r=await analyze(path.join(root,'examples','warnings.step'));meshContract(r);
  approximate(r.stats.volume,60*40*24-(20*28-(4-Math.PI)*0.6**2)*20-Math.PI*24);
  assert.deepEqual(r.stats.dimensions,[60,40,24]);assert.equal(r.stats.faceCount,16);
  const hole=r.features.find(x=>x.type==='cylindrical-hole');assert.equal(hole.diameter,2);assert.equal(hole.axialDepth,24);assert.equal(hole.depthDiameterRatio,12);
  assert.equal(r.issues.find(x=>x.rule==='thin-planar-wall').measured,0.7);
  assert.equal(r.issues.filter(x=>x.rule==='small-internal-radius').length,4);
  const adjusted=await analyze(path.join(root,'examples','warnings.step'),{minToolDiameter:1,minWall:0.5,maxHoleRatio:15});
  assert.equal(adjusted.issues.filter(x=>x.severity==='warning').length,0);
});
test('external cylinder must never be reported as a hole',async()=>{
  const r=await analyze(path.join(root,'examples','external-cylinder.step'));meshContract(r);
  approximate(r.stats.volume,Math.PI*10**2*30);
  assert.equal(r.stats.holeCount,0);assert.equal(r.features.filter(x=>x.type==='cylindrical-hole').length,0);
  assert.equal(r.issues.filter(x=>x.rule.startsWith('hole-')).length,0);
});
test('thin material is detected while a narrow empty slot is not called thin wall',async()=>{
  const plate=await analyze(save('thinPlate'));meshContract(plate);
  assert.equal(plate.issues.find(x=>x.rule==='thin-planar-wall').measured,0.6);
  const slot=await analyze(save('narrowVoid'));meshContract(slot);
  assert.equal(slot.issues.filter(x=>x.rule==='thin-planar-wall').length,0);
});
test('selected direction and effective tool length change matching hole findings',async()=>{
  const file=save('sideHole');
  const z=await analyze(file,{direction:'+Z',maxToolLength:20});meshContract(z);
  assert.ok(z.issues.some(x=>x.rule==='hole-direction'));assert.ok(z.issues.some(x=>x.rule==='hole-tool-reach'));
  const x=await analyze(file,{direction:'+X',maxToolLength:40});
  assert.equal(x.issues.filter(x=>x.rule==='hole-direction'||x.rule==='hole-tool-reach').length,0);
});
test('horizontal R1 inner cylinders with D6 request tool profile review instead of a false D<=2R warning',async()=>{
  const file=save('horizontalInnerR1');
  const z=await analyze(file,{direction:'+Z',minToolDiameter:6});meshContract(z);
  const arcs=z.features.filter(f=>f.type==='concave-cylindrical-surface');
  assert.equal(arcs.length,4);assert.ok(arcs.every(f=>f.radius===1&&f.angleToMachiningAxis===90&&!f.toolRadiusRuleApplicable));
  assert.equal(z.issues.filter(i=>i.rule==='small-internal-radius').length,0);
  const profileNotes=z.issues.filter(i=>i.rule==='internal-radius-tool-profile');
  assert.equal(profileNotes.length,4);assert.ok(profileNotes.every(i=>i.severity==='info'&&i.threshold===null));
  const x=await analyze(file,{direction:'+X',minToolDiameter:6});meshContract(x);
  assert.equal(x.issues.filter(i=>i.rule==='internal-radius-tool-profile').length,0);
  const vertical=x.issues.filter(i=>i.rule==='small-internal-radius');
  assert.equal(vertical.length,4);assert.ok(vertical.every(i=>i.severity==='warning'&&i.measured===1&&i.threshold===3));
  const negativeX=await analyze(file,{direction:'-X',minToolDiameter:6});
  assert.equal(negativeX.issues.filter(i=>i.rule==='small-internal-radius').length,4);
});
test('curved features are explicitly uncovered rather than passed',async()=>{
  const r=await analyze(save('curved'));meshContract(r);
  assert.ok(r.warnings.some(x=>x.includes('曲面')));
  assert.equal(r.coverage.find(x=>x.name==='复杂曲面与未识别特征').status,'not_checked');
});
test('STEP file units are normalized to millimetres',async()=>{
  const file=save('block');const cm=path.join(temp,'centimetres.step');
  const text=fs.readFileSync(file,'utf8');assert.ok(text.includes('.MILLI.'));
  fs.writeFileSync(cm,text.replaceAll('.MILLI.','.CENTI.'));
  const r=await analyze(cm);assert.deepEqual(r.stats.dimensions,[200,300,400]);approximate(r.stats.volume,24000000,0.01);
});
test('open surface, multiple solids, corrupt and empty STEP reject analysis',async()=>{
  await assert.rejects(analyze(save('openFace')),/0 个实体/);
  await assert.rejects(analyze(save('multipleSolids')),/2 个实体/);
  const corrupt=path.join(temp,'corrupt.step');fs.writeFileSync(corrupt,'NOT A STEP FILE');await assert.rejects(analyze(corrupt),/STEP 读取失败/);
  const empty=path.join(temp,'empty.step');fs.writeFileSync(empty,'');await assert.rejects(analyze(empty));
  await assert.rejects(analyze(path.join(root,'examples','reference.step'),{minWall:-1}),/参数/);
});
test('multiple solids require explicit selection and analyze only the selected body',async()=>{
  const file=save('multipleSolids');
  await assert.rejects(analyze(file),error=>{
    assert.equal(error.code,'MULTIPLE_SOLIDS');assert.equal(error.bodyCount,2);
    assert.deepEqual(error.bodies.map(b=>({index:b.index,name:b.name,dimensions:b.dimensions,volume:b.volume,valid:b.valid})),[
      {index:0,name:'实体 1',dimensions:[10,10,10],volume:1000,valid:true},
      {index:1,name:'实体 2',dimensions:[6,8,12],volume:576,valid:true},
    ]);return true;
  });
  for(const index of [0,1]) {
    const r=await analyze(file,{bodyIndex:index});meshContract(r);
    assert.deepEqual(r.selectedBody,{index,count:2,name:`实体 ${index+1}`});
    assert.deepEqual(r.stats.dimensions,index===0?[10,10,10]:[6,8,12]);
    assert.equal(r.stats.volume,index===0?1000:576);assert.equal(r.stats.faceCount,6);
    assert.match(r.assumptions[0],/仅检查/);assert.match(r.assumptions[0],/其余实体未检查/);
  }
  for(const bodyIndex of [-1,2,99])await assert.rejects(analyze(file,{bodyIndex}),error=>error.code==='BODY_INDEX_OUT_OF_RANGE'&&error.bodyCount===2&&error.bodies.length===2);
  await assert.rejects(analyze(file,{bodyIndex:0.5}),error=>error.code==='INVALID_BODY_INDEX');
  await assert.rejects(analyze(file,{bodyIndex:'0'}),error=>error.code==='INVALID_BODY_INDEX');
  await assert.rejects(analyze(path.join(root,'examples','reference.step'),{bodyIndex:1}),error=>error.code==='BODY_INDEX_OUT_OF_RANGE'&&error.bodyCount===1);
});
test('selecting an entity does not silently discard loose surfaces',async()=>{
  const file=save('solidAndLooseFace');
  await assert.rejects(analyze(file),error=>error.code==='LOOSE_GEOMETRY');
  await assert.rejects(analyze(file,{bodyIndex:0}),error=>error.code==='LOOSE_GEOMETRY');
});
test('default general review does not invent tooling or machining direction from hidden defaults',async()=>{
  const file=path.join(root,'examples','warnings.step');
  const r=await rawAnalyze(file);meshContract(r);
  assert.equal(r.settings.reviewMode,'general');
  assert.equal(r.settings.minToolDiameter,null);assert.equal(r.settings.maxToolLength,null);assert.equal(r.settings.direction,null);
  assert.equal(r.settings.minWall,1);assert.equal(r.settings.maxHoleRatio,4);
  assert.equal(r.reviewContext.mode,'general');assert.equal(r.reviewContext.label,'通用预检 · 厂家能力未知');
  assert.ok(r.reviewContext.references.some(x=>x.url==='https://www.hubs.com/knowledge-base/reducing-cnc-machining-costs-design-tips/'));
  assert.match(r.reviewContext.thresholdBasis,/保守内部参考/);assert.ok(r.reviewContext.pendingConfirmations.length>=3);
  const excluded=['hole-tool-diameter','hole-tool-reach','small-internal-radius','hole-direction','direction-back-faces'];
  assert.equal(r.issues.filter(x=>excluded.includes(x.rule)).length,0);
  assert.equal(r.issues.filter(x=>x.rule==='hole-tool-confirmation'&&x.severity==='info').length,1);
  assert.equal(r.issues.filter(x=>x.rule==='internal-radius-tool-profile'&&x.severity==='info').length,4);
  assert.ok(r.features.filter(x=>x.type==='concave-cylindrical-surface').every(x=>x.angleToMachiningAxis===null&&!x.toolRadiusRuleApplicable));
  for(const issue of r.issues.filter(x=>x.severity==='warning'))assert.match(issue.detail,/参考建议，非厂家极限/);
  const arbitrary=await rawAnalyze(file,{reviewMode:'general',minToolDiameter:999,maxToolLength:0.01,direction:'-X',minWall:0.01,maxHoleRatio:999});
  assert.deepEqual(arbitrary.settings,r.settings);assert.deepEqual(arbitrary.issues,r.issues);
  assert.equal(r.coverage.find(x=>x.name==='加工方向').status,'not_checked');
});
test('general wall reference changes with material without claiming a supplier limit',async()=>{
  const file=save('mediumPlate');
  for(const material of ['6061','304']) {
    const metal=await rawAnalyze(file,{material,minWall:100});meshContract(metal);
    assert.equal(metal.settings.minWall,1);assert.equal(metal.issues.filter(x=>x.rule==='thin-planar-wall').length,0);
  }
  const plastic=await rawAnalyze(file,{material:'POM',minWall:0.1});meshContract(plastic);
  assert.equal(plastic.settings.minWall,1.5);
  const thin=plastic.issues.find(x=>x.rule==='thin-planar-wall');assert.equal(thin.measured,1.2);assert.equal(thin.threshold,1.5);assert.match(thin.detail,/非厂家极限/);
});
test('supplier mode retains custom capabilities and identifies their input source',async()=>{
  const r=await rawAnalyze(path.join(root,'examples','warnings.step'),{reviewMode:'supplier',minToolDiameter:6,maxToolLength:10,maxHoleRatio:15,minWall:0.5,direction:'-X'});
  assert.equal(r.settings.minToolDiameter,6);assert.equal(r.settings.maxToolLength,10);assert.equal(r.settings.direction,'-X');
  assert.equal(r.settings.minWall,0.5);assert.equal(r.settings.maxHoleRatio,15);
  assert.equal(r.reviewContext.mode,'supplier');assert.match(r.reviewContext.thresholdBasis,/用户输入/);
  assert.ok(r.issues.some(x=>x.rule==='hole-tool-diameter'));assert.ok(r.issues.some(x=>x.rule==='hole-tool-reach'));assert.ok(r.issues.some(x=>x.rule==='hole-direction'));
  assert.equal(r.issues.filter(x=>x.rule==='hole-depth-ratio'||x.rule==='thin-planar-wall').length,0);
  await assert.rejects(rawAnalyze(path.join(root,'examples','reference.step'),{reviewMode:'automatic'}),error=>error.code==='INVALID_REVIEW_MODE');
});
test('CLI stdout is exactly one JSON, failures exit nonzero with clear stderr',()=>{
  const run=spawnSync(process.execPath,[path.join(root,'backend','analyze.cjs'),path.join(root,'examples','warnings.step'),JSON.stringify({reviewMode:'supplier'})],{encoding:'utf8',timeout:30000});
  assert.equal(run.status,0,run.stderr);const r=JSON.parse(run.stdout);meshContract(r);
  const failure=spawnSync(process.execPath,[path.join(root,'backend','analyze.cjs'),path.join(temp,'empty.step'),'{}'],{encoding:'utf8',timeout:30000});
  assert.notEqual(failure.status,0);assert.equal(failure.stdout,'');assert.match(failure.stderr,/分析失败/);
  const multi=spawnSync(process.execPath,[path.join(root,'backend','analyze.cjs'),path.join(temp,'multipleSolids.step'),'{}'],{encoding:'utf8',timeout:30000});
  assert.notEqual(multi.status,0);assert.equal(multi.stdout,'');
  const lastLine=multi.stderr.trim().split(/\r?\n/).at(-1);
  assert.ok(lastLine.startsWith('ANALYSIS_ERROR_JSON:'));
  const structured=JSON.parse(lastLine.slice('ANALYSIS_ERROR_JSON:'.length));
  assert.equal(structured.code,'MULTIPLE_SOLIDS');assert.equal(structured.bodyCount,2);assert.equal(structured.bodies[1].volume,576);
  const selected=spawnSync(process.execPath,[path.join(root,'backend','analyze.cjs'),path.join(temp,'multipleSolids.step'),JSON.stringify({reviewMode:'supplier',bodyIndex:1})],{encoding:'utf8',timeout:30000});
  assert.equal(selected.status,0,selected.stderr);assert.equal(JSON.parse(selected.stdout).stats.volume,576);
});
