import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {reviewDirections}=require('../backend/accessibility.cjs');
const {analyze}=require('../backend/geometry.cjs');
const {fixtures,writeStep}=require('./model-fixtures.cjs');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const artifact=path.join(root,'tests','artifacts');
const f=await fixtures();
const targets={block:path.join(artifact,'access-block.step'),open:path.join(artifact,'access-open-pocket.step'),overhang:path.join(artifact,'access-overhang.step'),convexSphere:path.join(artifact,'access-convex-sphere.step')};
writeStep(f.oc,f.block,targets.block);
writeStep(f.oc,f.accessOpenPocket,targets.open);
writeStep(f.oc,f.accessOverhang,targets.overhang);
writeStep(f.oc,f.curved,targets.convexSphere);

function quad(id,z,{minX=0,maxX=10,minY=0,maxY=10,reverse=false}={}) {
  return {id,positions:[minX,minY,z,maxX,minY,z,maxX,maxY,z,minX,maxY,z],indices:reverse?[0,2,1,0,3,2]:[0,1,2,0,2,3]};
}
const direction=(review,axis)=>review.directions.find(x=>x.direction===axis);
function checkContract(report) {
  const review=report.directionReview,ids=new Set(report.mesh.faces.map(f=>f.id));
  assert.equal(review.status,'partial');assert.equal(review.directions.length,6);assert.equal(review.sampling.completed,true);
  assert.ok(review.method.includes('BVH'));assert.ok(review.limitations.some(text=>text.includes('不是刀具')));
  for(const item of review.directions) {
    assert.equal(item.visibleSamples+item.blockedSamples,item.candidateSamples);
    assert.equal(item.coverageRatio,item.candidateSamples?item.visibleSamples/item.candidateSamples:null);
    assert.ok([...item.visibleFaceIds,...item.blockedFaceIds].every(id=>ids.has(id)));
  }
  assert.ok(review.unseenFaceIds.every(id=>ids.has(id)));
  assert.equal(review.faceObservations.length,ids.size);
  assert.equal(review.faceObservations.reduce((sum,item)=>sum+item.sampledPoints,0),review.sampling.surfaceSamples);
  for(const item of review.faceObservations) {
    assert.ok(ids.has(item.faceId));
    assert.equal(item.visiblePoints+item.unseenPoints,item.eligiblePoints);
    assert.equal(item.eligiblePoints+item.noCandidatePoints,item.sampledPoints);
    assert.ok(item.sampledPoints>0);
    assert.ok([item.visiblePoints,item.unseenPoints,item.eligiblePoints,item.noCandidatePoints].every(value=>Number.isInteger(value)&&value>=0));
  }
}
function planarFaceAt(report,axis,value) {
  return report.mesh.faces.find(f=>f.positions.length&&f.positions.filter((_,index)=>index%3===axis).every(x=>Math.abs(x-value)<1e-6));
}

test('solid block has no self occlusion from front-facing axis samples',async()=>{
  const report=await analyze(targets.block);checkContract(report);
  assert.deepEqual(report.stats.dimensions,[20,30,40]);assert.equal(report.stats.volume,24000);
  assert.equal(report.settings.direction,null);assert.equal(report.coverage.find(x=>x.name==='加工方向').status,'not_checked');
  for(const item of report.directionReview.directions) {
    assert.ok(item.candidateSamples>0);assert.equal(item.blockedSamples,0);assert.equal(item.coverageRatio,1);
  }
  assert.deepEqual(report.directionReview.unseenFaceIds,[]);
  assert.equal(report.issues.filter(x=>x.rule==='direction-sampled-occlusion').length,0);
});
test('open top chamber floor is actually visible along +Z',async()=>{
  const report=await analyze(targets.open);checkContract(report);
  const floor=planarFaceAt(report,2,5);assert.ok(floor);
  const top=direction(report.directionReview,'+Z');
  assert.ok(top.visibleFaceIds.includes(floor.id));assert.ok(!top.blockedFaceIds.includes(floor.id));
  assert.equal(top.blockedSamples,0);
});
test('narrow top opening and real overhanging roof block some floor samples',async()=>{
  const report=await analyze(targets.overhang);checkContract(report);
  const floor=planarFaceAt(report,2,5);assert.ok(floor);
  const top=direction(report.directionReview,'+Z');
  assert.ok(top.blockedSamples>0);assert.ok(top.visibleSamples>0);
  assert.ok(top.blockedFaceIds.includes(floor.id));assert.ok(top.visibleFaceIds.includes(floor.id));
  assert.equal(report.settings.direction,null);
  assert.equal(report.issues.filter(x=>x.rule==='direction-sampled-occlusion').length,0);
  const supplier=await analyze(targets.overhang,{reviewMode:'supplier',direction:'+Z'});
  const note=supplier.issues.find(x=>x.rule==='direction-sampled-occlusion');
  assert.ok(note);assert.equal(note.severity,'info');assert.ok(note.faceIds.includes(floor.id));
  assert.match(note.detail,/不是刀具/);assert.match(note.detail,/不等同/);
});
test('roof intersections are double-sided, not a normal-only or default-visible fallback',()=>{
  const floor=quad('floor',0);
  for(const reverse of [false,true]) {
    const result=reviewDirections([floor,quad('roof',5,{reverse})]);
    assert.equal(result.status,'partial');
    const up=direction(result,'+Z');assert.ok(up.blockedFaceIds.includes('floor'));
    assert.ok(!up.visibleFaceIds.includes('floor'));
  }
  const noRoof=reviewDirections([floor]);
  assert.deepEqual(direction(noRoof,'+Z').visibleFaceIds,['floor']);
  assert.equal(direction(noRoof,'-Z').coverageRatio,null);
});
test('distant projected geometry does not cast a fake centroid-based shadow',()=>{
  const result=reviewDirections([quad(1,0),quad(2,5,{minX:100,maxX:110,reverse:true})]);
  const up=direction(result,'+Z');assert.equal(up.blockedSamples,0);assert.deepEqual(up.visibleFaceIds,[1]);
});
test('partial roof yields both visible and blocked flags for the same face',()=>{
  const result=reviewDirections([quad(1,0),quad(2,5,{maxX:5,reverse:true})]);
  const up=direction(result,'+Z');assert.ok(up.visibleSamples>0);assert.ok(up.blockedSamples>0);
  assert.ok(up.visibleFaceIds.includes(1));assert.ok(up.blockedFaceIds.includes(1));
});

test('one visible point does not hide fully obstructed points on the same face',()=>{
  const result=reviewDirections([quad('floor',0),quad('partial-roof',5,{maxX:5,reverse:true})]);
  assert.equal(result.status,'partial');
  const floor=result.faceObservations.find(item=>item.faceId==='floor');
  assert.ok(floor.visiblePoints>0);assert.ok(floor.unseenPoints>0);
  assert.equal(floor.eligiblePoints,floor.sampledPoints);assert.equal(floor.noCandidatePoints,0);
  assert.equal(floor.visiblePoints+floor.unseenPoints,floor.sampledPoints);
  // Preserve the old face-level union for existing callers: this face has at
  // least one visible point, while the new per-point record retains the rest.
  assert.ok(!result.unseenFaceIds.includes('floor'));
  const withoutRoof=reviewDirections([quad('floor',0)]).faceObservations[0];
  assert.equal(withoutRoof.sampledPoints,floor.sampledPoints);
  assert.equal(withoutRoof.visiblePoints,withoutRoof.sampledPoints);
  assert.equal(withoutRoof.unseenPoints,0);
});

test('a convex spherical surface has no points obstructed in every eligible axis',async()=>{
  const report=await analyze(targets.convexSphere);checkContract(report);
  assert.ok(report.directionReview.faceObservations.length>0);
  for(const face of report.directionReview.faceObservations) {
    assert.equal(face.unseenPoints,0);
    assert.equal(face.visiblePoints,face.sampledPoints);
    assert.equal(face.noCandidatePoints,0);
  }
  assert.deepEqual(report.directionReview.unseenFaceIds,[]);
});
test('other triangles of the same face can occlude a sample',()=>{
  const a=quad(1,0),b=quad(2,5,{reverse:true});
  const combined={id:1,positions:[...a.positions,...b.positions],indices:[...a.indices,...b.indices.map(i=>i+4)]};
  const result=reviewDirections([combined]);assert.ok(direction(result,'+Z').blockedSamples>0);
  assert.ok(result.unseenFaceIds.includes(1));
});
test('visibility counts are stable under millimetre scaling and world translation',()=>{
  const meshes=[quad(1,0),quad(2,5,{maxX:5,reverse:true})];
  const baseline=reviewDirections(meshes).directions;
  for(const scale of [0.01,100]) {
    const transformed=meshes.map(m=>({...m,positions:m.positions.map((v,k)=>v*scale+[1000000,-1000000,2000000][k%3])}));
    assert.deepEqual(reviewDirections(transformed).directions,baseline);
  }
});
test('BVH rejects distant triangles instead of testing every ray against the whole mesh',()=>{
  const meshes=[quad(1,0)];
  for(let i=0;i<120;i++)meshes.push(quad(i+2,5,{minX:20+i*15,maxX:30+i*15,reverse:true}));
  const result=reviewDirections(meshes);
  assert.equal(result.status,'partial');
  assert.ok(result.sampling.triangleTests<result.sampling.raysTested*result.sampling.triangleCount/8);
});
test('exhausted budgets publish not_checked and no unfinished clear directions',()=>{
  const meshes=[quad(1,0),quad(2,5,{reverse:true})];
  for(const budget of [{maxRays:0},{maxRays:2},{maxTriangles:1},{maxTriangleTests:0},{maxMilliseconds:0}]) {
    const result=reviewDirections(meshes,budget);
    assert.equal(result.status,'not_checked');assert.equal(result.sampling.completed,false);
    assert.deepEqual(result.directions,[]);assert.deepEqual(result.unseenFaceIds,[]);
    assert.deepEqual(result.faceObservations,[]);
    assert.ok(result.sampling.reason.includes('budget'));assert.ok(result.limitations.length>5);
  }
});
test('invalid or entirely degenerate mesh is never returned as reachable',()=>{
  for(const meshes of [[],[{}],[{id:1,positions:[0,0,0,0,0,0,0,0,0],indices:[0,1,2]}],[{id:1,positions:[0,0,0],indices:[0,1,2]}]]) {
    const result=reviewDirections(meshes);assert.equal(result.status,'not_checked');assert.deepEqual(result.directions,[]);assert.deepEqual(result.faceObservations,[]);
  }
});
test('selected body keeps its own mesh namespace and geometric units unchanged',async()=>{
  const file=path.join(artifact,'two-bodies.step');assert.ok(fs.existsSync(file));
  for(const bodyIndex of [0,1]) {
    const report=await analyze(file,{bodyIndex});checkContract(report);
    assert.equal(report.selectedBody.index,bodyIndex);assert.equal(report.units,'mm');
    assert.equal(report.stats.volume,[1000,576][bodyIndex]);
    assert.deepEqual(report.stats.dimensions,[[10,10,10],[6,8,12]][bodyIndex]);
    for(const item of report.directionReview.directions)assert.equal(item.blockedSamples,0);
  }
});
