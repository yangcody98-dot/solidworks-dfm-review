import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {analyze}=require('../backend/geometry.cjs');
const {analyzeCurvedSurfaces}=require('../backend/curved-surface-review.cjs');
const {fixtures,writeStep}=require('./model-fixtures.cjs');
const f=await fixtures(),oc=f.oc;
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'cnc-curves-'));
const point=(...p)=>new oc.gp_Pnt_3(...p);
const box=()=>new oc.BRepPrimAPI_MakeBox_1(30,30,20).Shape();
const sphere=(z)=>new oc.BRepPrimAPI_MakeSphere_5(point(15,15,z),8).Shape();
const cut=(a,b)=>new oc.BRepAlgoAPI_Cut_3(a,b).Shape();
const neck=new oc.BRepPrimAPI_MakeCylinder_3(new oc.gp_Ax2_3(point(15,15,10),new oc.gp_Dir_4(0,0,1)),3,12).Shape();
function save(name,shape){const file=path.join(temporary,name+'.step');writeStep(oc,shape,file);return file;}
const openBowl=save('open-bowl',cut(box(),sphere(20)));
const neckedCavity=save('necked-cavity',cut(cut(box(),sphere(10)),neck));
const external=save('external-sphere',f.curved);

test('an open hemispherical bowl is locally concave without a sampled-entry warning',async()=>{
  const report=await analyze(openBowl);
  assert.equal(report.curvedSurfaceReview.status,'partial');
  assert.ok(report.curvedSurfaceReview.faces.some(face=>face.classification==='concave'));
  assert.ok(report.features.some(feature=>feature.type==='sampled-curved-surface'));
  assert.equal(report.issues.filter(issue=>issue.rule==='curved-surface-entry-review').length,0);
  assert.ok(report.issues.some(issue=>issue.rule==='curved-surface-tool-review'&&issue.severity==='info'));
});

test('a narrow-neck spherical cavity retains local unseen samples and asks for entry review',async()=>{
  const report=await analyze(neckedCavity);
  const concave=report.curvedSurfaceReview.faces.find(face=>face.classification==='concave');
  assert.ok(concave);
  const observation=report.directionReview.faceObservations.find(item=>item.faceId===concave.faceId);
  assert.ok(observation.unseenPoints>0);
  const entry=report.issues.find(issue=>issue.rule==='curved-surface-entry-review');
  assert.equal(entry.severity,'warning');
  assert.ok(entry.faceIds.includes(concave.faceId));
  assert.equal(entry.threshold,null);
  assert.match(entry.detail,/采样/);
  assert.match(entry.suggestion,/CAM/);
});

test('a convex outer sphere is not reported as an inaccessible inner cavity',async()=>{
  const report=await analyze(external);
  assert.ok(report.curvedSurfaceReview.faces.some(face=>face.classification==='convex'));
  assert.equal(report.issues.filter(issue=>issue.rule==='curved-surface-entry-review').length,0);
});

test('supplier settings cannot turn a partial curved review into a cutter clearance certification',async()=>{
  const report=await analyze(neckedCavity,{reviewMode:'supplier',direction:'+Z',minToolDiameter:2,maxToolLength:80});
  assert.equal(report.curvedSurfaceReview.status,'partial');
  assert.ok(report.curvedSurfaceReview.limitations.some(item=>/刀具|刀柄/.test(item)));
  const finding=report.issues.find(issue=>issue.rule==='curved-surface-entry-review');
  assert.ok(finding);
  assert.equal(finding.threshold,null);
});

test('curvature budget failures discard all partial geometry findings',()=>{
  const explorer=new oc.TopExp_Explorer_2(f.curved,oc.TopAbs_ShapeEnum.TopAbs_FACE,oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const face=oc.TopoDS.Face_1(explorer.Current());
  const classifier={state:()=>oc.TopAbs_State.TopAbs_OUT.value};
  for(const options of [{maxSamples:0},{maxMilliseconds:0},{maxFaces:0},{maxSamplesPerFace:0}]){
    const review=analyzeCurvedSurfaces({oc,faces:[{id:1,type:oc.GeomAbs_SurfaceType.GeomAbs_Sphere.value,face}],classifier,scale:20,options});
    assert.equal(review.status,'not_checked');
    assert.deepEqual(review.faces,[]);assert.deepEqual(review.features,[]);assert.deepEqual(review.issues,[]);
  }
  face.delete();explorer.delete();
});

test('missing or invalid local material evidence remains unknown and cannot generate entry warnings',()=>{
  const explorer=new oc.TopExp_Explorer_2(f.curved,oc.TopAbs_ShapeEnum.TopAbs_FACE,oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const face=oc.TopoDS.Face_1(explorer.Current());
  const review=analyzeCurvedSurfaces({oc,faces:[{id:1,type:oc.GeomAbs_SurfaceType.GeomAbs_Sphere.value,face}],classifier:{state:()=>oc.TopAbs_State.TopAbs_OUT.value},scale:20,directionReview:{status:'not_checked'}});
  assert.equal(review.faces[0].classification,'unknown');
  assert.equal(review.faces[0].visibility.status,'unknown');
  assert.ok(review.issues.every(issue=>issue.severity==='info'));
  assert.ok(review.issues.some(issue=>/待确认/.test(issue.title)));
  face.delete();explorer.delete();
});
