import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {analyze}=require('../backend/geometry.cjs');
const {analyzeSheetMetal}=require('../backend/sheet-metal-review.cjs');
const {sheetMetalFixtures}=require('./sheet-metal-fixtures.cjs');
const {writeStep}=require('./model-fixtures.cjs');
const fixtures=await sheetMetalFixtures(),oc=fixtures.oc;
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cnc-sheet-metal-'));
const paths=new Map();
for(const name of ['flatPlateWithHole','flatPlateSplitHole','flatPlateOpenSlot','flatPlateTwoOpenNotches','bentSheet90','bentSheetHoleNearBend','bentSheetHoleFarFromBend','bentSheetSplitHoleNearBend','tightRadiusBend','steppedThickness','solidBlock','cylindricalTube']) {
  const file=path.join(folder,name+'.step');writeStep(oc,fixtures[name],file);paths.set(name,file);
}
const cache=new Map();
async function review(name,material='5052') {
  const key=name+material;if(!cache.has(key))cache.set(key,await analyze(paths.get(name),{process:'sheet_metal',material}));
  return cache.get(key);
}
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
function cylinderSpans(shape) {
  const spans=[],explorer=new oc.TopExp_Explorer_2(shape,oc.TopAbs_ShapeEnum.TopAbs_FACE,oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  try {while(explorer.More()) {
    const raw=explorer.Current(),face=oc.TopoDS.Face_1(raw),surface=new oc.BRepAdaptor_Surface_2(face,true);
    try {if(surface.GetType().value===1)spans.push(surface.LastUParameter()-surface.FirstUParameter());}
    finally {surface.delete();face.delete();raw.delete();}
    explorer.Next();
  }} finally {explorer.delete();}
  return spans;
}

test('flat plate thickness is measured across material and its small through-hole uses D/t',async()=>{
  const report=await review('flatPlateWithHole'),r=report.sheetMetalReview;
  assert.equal(r.status,'identified');near(r.thickness,2);
  assert.equal(r.bends.length,0);assert.equal(r.holes.length,1);near(r.holes[0].diameter,1.5);
  near(r.holes[0].diameterThicknessRatio,.75);
  near(r.thicknessCoverage.volumeAgreement,1);
  assert.ok(r.panels[0].validatedSamples>=2);
  assert.ok(r.panels[0].evidence.every(sample=>Math.abs(Math.hypot(...sample.from.map((x,i)=>x-sample.to[i]))-2)<1e-5));
  const issue=report.issues.find(i=>i.rule==='sheet-hole-diameter');
  assert.equal(issue.severity,'warning');assert.equal(issue.threshold,1);
  assert.equal(r.coverage.find(c=>c.name==='圆孔到折弯切线净距').status,'not_checked');
});

test('paired non-full cylinders and adjacent panels identify a real 90-degree bend',async()=>{
  const report=await review('bentSheet90'),r=report.sheetMetalReview;
  assert.equal(r.status,'identified');assert.equal(r.panels.length,2);assert.equal(r.bends.length,1);
  const b=r.bends[0];near(b.innerRadius,3);near(b.outerRadius,5);near(b.thickness,2);near(b.angleDegrees,90);near(b.axialLength,40);
  assert.equal(b.evidence.radialMaterialSamples,3);
  assert.equal(b.evidence.adjacentNonparallelPanels,true);assert.equal(b.tangentEdges.length,2);
  near(r.thicknessCoverage.volumeAgreement,1);
  assert.ok(!report.issues.some(i=>i.rule==='sheet-bend-radius'));
});

test('two true half-cylinder faces are one through-hole with both risk locations retained',async()=>{
  const spans=cylinderSpans(fixtures.flatPlateSplitHole);
  assert.equal(spans.length,2);spans.forEach(span=>near(span,Math.PI));
  const report=await review('flatPlateSplitHole'),r=report.sheetMetalReview;
  assert.equal(r.status,'identified');near(r.thickness,2);
  assert.equal(r.holes.length,1);assert.equal(r.holes[0].faceIds.length,2);
  near(r.holes[0].diameter,1);near(r.holes[0].diameterThicknessRatio,.5);
  near(r.thicknessCoverage.volumeAgreement,1);
  const issue=report.issues.find(i=>i.rule==='sheet-hole-diameter');
  assert.equal(issue.severity,'warning');near(issue.measured,.5);
  assert.deepEqual([...issue.faceIds].sort((a,b)=>a-b),[...r.holes[0].faceIds].sort((a,b)=>a-b));
  assert.equal(report.stats.holeCount,1);
});

test('the native SolidWorks STEP split D1 hole is detected in its 2 mm plate',async()=>{
  const report=await analyze(path.join(import.meta.dirname,'fixtures','sw-native-sheet.step'),{process:'sheet_metal',material:'5052'}),r=report.sheetMetalReview;
  assert.equal(report.stats.valid,true);assert.equal(r.status,'identified');near(r.thickness,2);
  assert.equal(r.holes.length,1);assert.equal(report.stats.holeCount,1);
  const hole=r.holes[0];assert.equal(hole.faceIds.length,2);
  near(hole.diameter,1);near(hole.diameterThicknessRatio,.5);near(r.thicknessCoverage.volumeAgreement,1);
  const issue=report.issues.find(i=>i.rule==='sheet-hole-diameter');
  assert.equal(issue.severity,'warning');near(issue.measured,.5);
  assert.deepEqual([...issue.faceIds].sort((a,b)=>a-b),[...hole.faceIds].sort((a,b)=>a-b));
  const ids=new Set(report.mesh.faces.map(face=>face.id));assert.ok(hole.faceIds.every(id=>ids.has(id)));
  assert.deepEqual(r.bends,[]);
});

test('a split cylindrical through-hole still measures clearance to the real bend tangent',async()=>{
  const report=await review('bentSheetSplitHoleNearBend'),r=report.sheetMetalReview;
  assert.equal(r.status,'identified');assert.equal(r.bends.length,1);assert.equal(r.holes.length,1);
  const hole=r.holes[0];assert.equal(hole.faceIds.length,2);
  near(hole.diameter,2);near(hole.bendDistances[0].edgeDistance,.5);
  const issue=report.issues.find(i=>i.rule==='sheet-hole-near-bend');
  near(issue.measured,.5);assert.ok(hole.faceIds.every(id=>issue.faceIds.includes(id)));
});

test('an open half-round notch and two disconnected half-round notches never become closed holes',async()=>{
  assert.equal(cylinderSpans(fixtures.flatPlateOpenSlot).length,1);
  const spans=cylinderSpans(fixtures.flatPlateTwoOpenNotches);
  assert.equal(spans.length,2);near(spans.reduce((a,b)=>a+b,0),2*Math.PI);
  for(const name of ['flatPlateOpenSlot','flatPlateTwoOpenNotches']) {
    const report=await review(name),r=report.sheetMetalReview;
    assert.equal(r.holes.length,0);assert.equal(report.stats.holeCount,0);
    assert.ok(!report.features.some(feature=>feature.type==='sheet-metal-hole'));
    assert.ok(!report.issues.some(issue=>['sheet-hole-diameter','sheet-hole-near-bend'].includes(issue.rule)));
    assert.notEqual(r.status,'identified');
  }
});

test('circle edge to verified tangent distance separates a near hole from a far hole',async()=>{
  const nearReport=await review('bentSheetHoleNearBend'),farReport=await review('bentSheetHoleFarFromBend');
  const n=nearReport.sheetMetalReview.holes[0].bendDistances[0],f=farReport.sheetMetalReview.holes[0].bendDistances[0];
  near(n.edgeDistance,.5);near(f.edgeDistance,11);
  assert.match(n.evidence,/90°圆孔/);assert.match(n.evidence,/几何推论/);
  const issue=nearReport.issues.find(i=>i.rule==='sheet-hole-near-bend');
  assert.equal(issue.measured,.5);assert.equal(issue.threshold,5);
  assert.ok(!farReport.issues.some(i=>i.rule==='sheet-hole-near-bend'));
  assert.equal(nearReport.sheetMetalReview.coverage.find(c=>c.name==='圆孔到折弯切线净距').status,'partial');
});

test('an inner bend radius below thickness is a referenced design warning',async()=>{
  const report=await review('tightRadiusBend');
  assert.equal(report.sheetMetalReview.status,'identified');
  const issue=report.issues.find(i=>i.rule==='sheet-bend-radius');
  assert.ok(issue);near(issue.measured,.25);assert.equal(issue.threshold,1);
  assert.match(issue.detail,/设计建议/);assert.match(issue.suggestion,/厂家/);
});

test('two real planar thickness intervals remain a candidate and do not share one invented thickness',async()=>{
  const report=await review('steppedThickness'),r=report.sheetMetalReview;
  assert.equal(r.status,'candidate');assert.equal(r.thickness,null);
  assert.deepEqual(r.thicknessCandidates.map(g=>g.thickness).sort((a,b)=>a-b),[2,5]);
  assert.ok(report.issues.some(i=>i.rule==='sheet-thickness-inconsistent'));
  assert.equal(r.bends.length,0);
});

test('a thick block is not identified using the shortest bounding-box dimension',async()=>{
  const r=(await review('solidBlock')).sheetMetalReview;
  assert.equal(r.status,'unrecognized');assert.equal(r.thickness,null);assert.deepEqual(r.panels,[]);
});

test('full-circle coaxial tube walls are never called a sheet bend',async()=>{
  const report=await review('cylindricalTube'),r=report.sheetMetalReview;
  assert.equal(r.status,'unrecognized');assert.equal(r.thickness,null);assert.deepEqual(r.bends,[]);
  assert.ok(!report.features.some(feature=>feature.type==='sheet-metal-bend'));
});

test('material mapping and every finding preserve the real model face IDs',async()=>{
  for(const material of ['SPCC','304','5052','6061']) {
    const report=await review('bentSheetHoleNearBend',material),r=report.sheetMetalReview;
    assert.equal(r.status,'identified');const ids=new Set(report.mesh.faces.map(f=>f.id));
    for(const issue of report.issues) {
      assert.ok(issue.faceIds.length);assert.ok(issue.faceIds.every(id=>ids.has(id)));
      for(const key of ['measured','threshold','suggestion'])assert.ok(key in issue);
      assert.ok(!['thin-planar-wall','hole-depth-ratio','small-internal-radius'].includes(issue.rule));
    }
    for(const record of [...r.panels,...r.bends,...r.holes])assert.ok(record.faceIds.every(id=>ids.has(id)));
    assert.ok(r.references.some(ref=>ref.url.includes('Xometry_DesignGuide_SheetMetal.pdf')));
  }
});

test('face and time budgets discard incomplete results instead of declaring a sheet',()=>{
  for(const options of [{maxFaces:0},{maxMilliseconds:0}]) {
    const r=analyzeSheetMetal({oc,shape:fixtures.bentSheet90,faces:[{}],settings:{material:'5052'},options});
    assert.equal(r.status,'not_checked');assert.equal(r.thickness,null);
    assert.equal(r.thicknessCoverage,null);assert.deepEqual(r.thicknessCandidates,[]);
    for(const key of ['panels','bends','holes','issues','features'])assert.deepEqual(r[key],[]);
    assert.ok(r.coverage.every(c=>c.status==='not_checked'));
  }
});

test('unsupported plastic has no implied metal sheet process approval',()=>{
  const r=analyzeSheetMetal({oc,shape:fixtures.bentSheet90,faces:[],settings:{material:'POM'}});
  assert.equal(r.status,'not_checked');assert.equal(r.thickness,null);assert.match(r.limitations[0],/材料/);
});



test.after(()=>{
  const resolved=path.resolve(folder),temporaryRoot=path.resolve(os.tmpdir());
  if(path.dirname(resolved)!==temporaryRoot||!path.basename(resolved).startsWith('cnc-sheet-metal-'))throw new Error('Refusing cleanup outside this test temporary directory');
  fs.rmSync(resolved,{recursive:true,force:true});
});
