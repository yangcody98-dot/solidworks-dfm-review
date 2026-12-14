import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {prismaticFixtures}=require('./prismatic-fixtures.cjs');
const {writeStep}=require('./model-fixtures.cjs');
const {analyze}=require('../backend/geometry.cjs');
const f=await prismaticFixtures(),temporary=fs.mkdtempSync(path.join(os.tmpdir(),'cnc-pockets-'));
function save(name){const file=path.join(temporary,name+'.step');writeStep(f.oc,f[name],file);return file;}

test('four shared-edge walls define exact local pocket width and depth',async()=>{
  const r=await analyze(save('deepRectangularPocket'));
  assert.equal(r.pocketReview.status,'partial',JSON.stringify(r.pocketReview));
  const pockets=r.features.filter(x=>x.type==='rectangular-blind-pocket');
  assert.equal(pockets.length,1);
  const p=pockets[0];assert.deepEqual(p.floorDimensions,[4,16]);assert.equal(p.depth,26);assert.equal(p.width,4);assert.equal(p.depthWidthRatio,6.5);assert.equal(p.openingDirection,'+Z');
  assert.equal(p.faceIds.length,5);assert.equal(p.sharpInternalCorners,4);
  assert.equal(r.stats.volume,30*24*30-4*16*26);
  assert.equal(r.stats.rectangularPocketCount,1);
  const warning=r.issues.find(x=>x.rule==='pocket-depth-width');assert.equal(warning.measured,6.5);assert.equal(warning.threshold,4);assert.match(warning.detail,/非厂家极限/);
  assert.ok(r.issues.some(x=>x.rule==='pocket-sharp-internal-corners'&&x.severity==='info'));
  const ids=new Set(r.mesh.faces.map(x=>x.id));assert.ok(p.faceIds.every(id=>ids.has(id)));
});
test('shallow pocket does not trigger deep-pocket ratio and supplier values are not invented',async()=>{
  const r=await analyze(save('shallowRectangularPocket'));
  const p=r.features.find(x=>x.type==='rectangular-blind-pocket');assert.ok(p);assert.equal(p.depth,6);assert.equal(p.width,16);
  assert.equal(r.issues.filter(x=>['pocket-depth-width','pocket-tool-width','pocket-tool-reach'].includes(x.rule)).length,0);
  assert.equal(r.settings.minToolDiameter,null);assert.equal(r.settings.maxToolLength,null);
});
test('explicit supplier tooling applies to the measured cavity only',async()=>{
  const file=save('deepRectangularPocket');
  const s={reviewMode:'supplier',minToolDiameter:6,minWall:1,maxHoleRatio:5,maxToolLength:20,direction:'+Z'};
  const r=await analyze(file,s);
  assert.equal(r.issues.find(x=>x.rule==='pocket-tool-width').measured,4);
  assert.equal(r.issues.find(x=>x.rule==='pocket-tool-reach').measured,26);
  const relaxed=await analyze(file,{...s,minToolDiameter:3,maxToolLength:30});
  assert.equal(relaxed.issues.filter(x=>['pocket-tool-width','pocket-tool-reach'].includes(x.rule)).length,0);
});
test('external blocks, open steps, through slots, sealed voids and round floors are not rectangular blind pockets',async()=>{
  for(const name of ['plainBlock','openStep','throughSlot','closedInternalCavity','roundPocket']) {
    const r=await analyze(save(name));
    assert.equal(r.pocketReview.status,'partial',`${name}: ${JSON.stringify(r.pocketReview)}`);
    assert.equal(r.features.filter(x=>x.type==='rectangular-blind-pocket').length,0,name);
  }
});
test('a side-opening cavity uses its own axis rather than world XY or +Z',async()=>{
  const r=await analyze(save('sideRectangularPocket'));
  const p=r.features.find(x=>x.type==='rectangular-blind-pocket');assert.ok(p);assert.equal(p.openingDirection,'+X');assert.equal(p.depth,25);assert.equal(p.width,10);assert.deepEqual(p.floorDimensions,[10,12]);
});
test('manufacturing review leaves all drawing and supplier requirements pending',async()=>{
  const r=await analyze(save('plainBlock'));
  assert.equal(r.manufacturingReview.status,'supplier_review_required');
  assert.equal(r.manufacturingReview.checklist.length,7);
  assert.ok(r.manufacturingReview.checklist.every(x=>x.status==='needs_confirmation'));
  assert.ok(r.manufacturingReview.references.some(x=>x.title.includes('FreeCAD')));
  assert.ok(r.manufacturingReview.references.some(x=>x.title.includes('Palmetto')));
});
