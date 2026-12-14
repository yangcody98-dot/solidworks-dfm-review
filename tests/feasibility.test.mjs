import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {buildIndex,sweep,firstInterference}=require('../backend/tool-sweep.cjs');
const {simulateCnc,verdict}=require('../backend/feasibility.cjs');
const {analyze,normalSettings}=require('../backend/geometry.cjs');
const example=name=>fileURLToPath(new URL('../examples/'+name+'.step',import.meta.url));
const profile={kind:'flat',diameter:2,flute:3,shank:4,stickout:10,holder:12,holderLength:30};
const wall=(x,z,id=2)=>({id,positions:[x,-1,z,x,1,z,x,0,z+.25],indices:[0,1,2]});
const run=(mesh,tool=profile,axis=[0,0,1])=>sweep(buildIndex([mesh]),{point:[0,0,0],normal:[0,0,1],axis,tool});
test('zero-width line clears wall but tip, shank and holder have distinct sweeps',()=>{
  assert.equal(run(wall(.5,.1)).hit.part,'刃部');
  assert.equal(run(wall(1.6,5)).hit.part,'刀杆');
  assert.equal(run(wall(4,9)).status,'clear');
  assert.equal(run(wall(4,11)).hit.part,'刀柄');
  assert.equal(run(wall(4,11),{...profile,stickout:14}).status,'clear');
  assert.equal(run(wall(1.6,5),{...profile,shank:2}).status,'clear');
  assert.equal(run(wall(4,11),profile,[0,0,-1]).status,'clear');
  assert.equal(run(wall(1,.5)).status,'clear');
  assert.equal(run(wall(.99,.5)).status,'marginal');
});
test('interior triangle crossing, near-plane clipping and finite collision pose',()=>{
  const plane=z=>({id:9,positions:[-20,-10,z,20,-10,z,0,20,z],indices:[0,1,2]});
  assert.equal(run(plane(0)).status,'clear');
  assert.equal(run(plane(-1)).status,'clear');
  const p=run(plane(85));
  assert.ok(p.hit.lift>0);
  assert.equal(p.hit.faceId,9);assert.equal(p.hit.overlap,6);
  assert.ok(Math.abs(p.hit.witness[0])<1e-8);
  assert.ok(p.hit.station-p.hit.lift>=10&&p.hit.station-p.hit.lift<=40);
  assert.equal(run({id:9,positions:[.1,-1,-10,.1,1,-10,3,0,1],indices:[0,1,2]}).status,'clear');
});
test('spherical tip touches at target without gouge, detects material above it',()=>{
  const tool={...profile,kind:'ball'};
  const plane=z=>({id:9,positions:[-20,-10,z,20,-10,z,0,20,z],indices:[0,1,2]});
  assert.equal(run(plane(0),tool).status,'clear');
  const p=run(plane(.4),tool);
  assert.equal(p.hit.part,'球头');assert.equal(p.status,'blocked');
  assert.ok(Math.abs(p.hit.overlap-.4)<1e-7);
});
test('budget exhaustion and missing mesh cannot imply feasibility',()=>{
  const settings=normalSettings();
  for(const faces of [[],[{id:2,mesh:wall(4,11),normal:[0,0,1],samples:[[0,0,0]]}]]){
    const sim=simulateCnc({settings,faces,options:{maxChecks:0}});
    assert.equal(sim.status,'incomplete');
    assert.equal(verdict(sim,[]).status,'unknown');
  }
  assert.throws(()=>normalSettings({reviewMode:'supplier',fluteLength:600}));
  assert.throws(()=>normalSettings({kFactor:2}));
});
test('real STEP cavity: longer reach clears axial sweep, wider shank reintroduces collision',async()=>{
  const s={reviewMode:'supplier',direction:'+Z',minToolDiameter:3,maxToolLength:10,fluteLength:8,shankDiameter:3,holderDiameter:20};
  const file=example('rectangular-pocket');
  const short=await analyze(file,s),long=await analyze(file,{...s,maxToolLength:40});
  const thick=await analyze(file,{...s,maxToolLength:40,shankDiameter:8});
  const floor=r=>r.simulation.checks.find(c=>c.label==='腔底').poses[0];
  assert.equal(floor(short).hit.part,'刀柄');
  assert.equal(floor(long).status,'clear');
  assert.equal(floor(thick).hit.part,'刀杆');
  assert.ok(Math.abs(floor(short).firstHit.distanceToTarget-16)<.005);
  assert.ok(Math.abs(floor(thick).firstHit.distanceToTarget-18)<.005);
  assert.equal(short.simulation.checks.filter(c=>c.label==='腔底').length,5);
  const proposal=r=>r.simulation.checks.find(c=>c.label==='腔底').poses.find(p=>p.trial);
  assert.equal(proposal(short).tool.stickout,27);
  assert.equal(proposal(thick).tool.shank,3);
  assert.equal(proposal(thick).status,'clear');
  assert.equal(thick.settings.shankDiameter,8);
  assert.equal(thick.feasibility.status,'blocked');
  assert.equal(short.issues[0].measurement,'distanceToTargetMm');
  assert.equal(short.feasibility.status,'blocked');
  assert.equal(long.feasibility.status,'review');
  assert.ok(short.issues.find(i=>i.rule==='sim-collision').faceIds.includes(floor(short).hit.faceId));
  assert.equal(long.feasibility.manufacturingApproved,false);
});
test('single bend with hole, adjustable K and loss of support during forming',async()=>{
  const file=example('sheet-bend'),s={process:'sheet_metal'};
  const r=await analyze(file,s),c=r.simulation.checks[0];
  assert.equal(c.flatLength,65.969);assert.equal(c.frames.length,46);
  assert.equal(c.firstLossAngle,null);assert.ok(c.supportMargin>0);
  const large=await analyze(file,{...s,dieOpening:56,kFactor:.5});
  const v=large.simulation.checks[0];
  assert.equal(v.flatLength,66.283);
  assert.ok(v.frames[0].margin>0&&v.supportMargin<0);
  assert.ok(v.firstLossAngle>0&&v.firstLossAngle<=90);
  assert.ok(v.openingRange.below<56&&v.openingRange.above>0);
  assert.ok(c.openingRange.above<16&&c.openingRange.below>16);
  assert.ok(large.issues.some(i=>i.rule==='sim-support'));
  assert.equal(large.feasibility.status,'review');
});
test('first threshold crossing precedes the largest overlap even with separated walls',()=>{
  const index=buildIndex([wall(.65,47,9),wall(3,15,2)]);
  const p=sweep(index,{axis:[0,0,1],point:[0,0,0],tool:profile});
  assert.equal(p.hit.part,'刀柄');
  const contact=firstInterference(index,p,.02);
  assert.equal(contact.part,'刃部');assert.equal(contact.faceId,9);
  assert.ok(contact.lift>47&&contact.lift<=47.25);
  assert.ok(contact.resolution<=.005);
  assert.equal(firstInterference(index,{status:'clear'},.02),null);
});
test('ball tip first interference is located at its spherical cap',()=>{
  const plane={id:8,positions:[-8,-8,4,8,-8,4,0,8,4],indices:[0,1,2]};
  const index=buildIndex([plane]);
  const p=sweep(index,{point:[0,0,0],normal:[0,0,1],axis:[0,0,1],tool:{...profile,kind:'ball'}});
  const contact=firstInterference(index,p,.02);
  assert.equal(contact.part,'球头');assert.ok(Math.abs(contact.lift-3.98)<.005);
});
test('external cylinder checks never certify production',async()=>{
  const r=await analyze(example('external-cylinder'));
  assert.equal(r.feasibility.status,'preliminary');
  assert.equal(r.feasibility.manufacturingApproved,false);
  assert.ok(r.simulation.checks.some(c=>c.label==='外圆柱'));
  assert.ok(r.simulation.checks.every(c=>c.poses[0].status==='clear'));
});
