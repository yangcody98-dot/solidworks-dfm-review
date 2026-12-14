import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const loadKernel=require('../backend/kernel.cjs');
const {analyze}=require('../backend/geometry.cjs');
const {groupCylindricalWalls}=require('../backend/cylindrical-hole-groups.cjs');
const {writeStep}=require('./model-fixtures.cjs');
const oc=await loadKernel(),temp=fs.mkdtempSync(path.join(os.tmpdir(),'cnc-split-bore-'));
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const point=(...a)=>new oc.gp_Pnt_3(...a);
const box=()=>new oc.BRepPrimAPI_MakeBox_1(60,40,24).Shape();
function halfCylinder({x=30,y=20,z=-1,radius=.5,height=26,second=false,axis=[0,0,1]}={}) {
  const frame=new oc.gp_Ax2_3(point(x,y,z),new oc.gp_Dir_4(...axis));
  frame.SetXDirection(new oc.gp_Dir_4(second?-1:1,0,0));
  return new oc.BRepPrimAPI_MakeCylinder_4(frame,radius,height,Math.PI).Shape();
}
function cut(a,b) {const op=new oc.BRepAlgoAPI_Cut_3(a,b);assert.equal(op.IsDone(),true);return op.Shape();}
function splitHole(options={}) {return cut(cut(box(),halfCylinder(options)),halfCylinder({...options,second:true}));}
function save(name,shape) {const file=path.join(temp,name+'.step');writeStep(oc,shape,file);return file;}
function cylinderFaces(shape) {
  const out=[],explorer=new oc.TopExp_Explorer_2(shape,oc.TopAbs_ShapeEnum.TopAbs_FACE,oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  try {while(explorer.More()) {
    const raw=explorer.Current(),face=oc.TopoDS.Face_1(raw);raw.delete();
    const ad=new oc.BRepAdaptor_Surface_2(face,true);
    if(ad.GetType().value===oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) {
      const props=new oc.GProp_GProps_1();oc.BRepGProp.SurfaceProperties_1(face,props,false,false);
      out.push({id:out.length+1,face,internal:true,area:props.Mass(),span:Math.abs(ad.LastUParameter()-ad.FirstUParameter())});props.delete();
    } else face.delete();
    ad.delete();explorer.Next();
  }} finally {explorer.delete();}
  return out;
}
function noBore(result) {
  assert.equal(result.stats.holeCount,0);
  assert.equal(result.features.filter(f=>f.type==='cylindrical-hole').length,0);
  assert.equal(result.issues.filter(i=>i.rule.startsWith('hole-')).length,0);
}

test('two exported half-cylinder faces form one D1/L24 hole and both faces carry its warning',async()=>{
  const shape=splitHole(),faces=cylinderFaces(shape);
  assert.equal(faces.length,2);assert.ok(faces.every(f=>Math.abs(f.span-Math.PI)<1e-8));
  const result=await analyze(save('split-through-hole',shape));
  const holes=result.features.filter(f=>f.type==='cylindrical-hole');
  assert.equal(holes.length,1);assert.equal(result.stats.holeCount,1);
  assert.equal(holes[0].diameter,1);assert.equal(holes[0].axialDepth,24);assert.equal(holes[0].depthDiameterRatio,24);
  assert.equal(holes[0].faceIds.length,2);
  const warning=result.issues.find(i=>i.rule==='hole-depth-ratio');
  assert.equal(warning.severity,'warning');assert.equal(warning.measured,24);
  assert.deepEqual(warning.faceIds,holes[0].faceIds);
  assert.ok(warning.faceIds.every(id=>result.mesh.faces.some(f=>f.id===id)));
  assert.equal(result.features.filter(f=>f.type==='concave-cylindrical-surface').length,0);
  assert.equal(result.issues.filter(i=>i.rule==='internal-radius-tool-profile').length,0);
});

test('supplier tool diameter, reach and direction apply once to the complete split hole',async()=>{
  const result=await analyze(save('supplier-split-hole',splitHole()),{reviewMode:'supplier',minToolDiameter:2,maxToolLength:20,direction:'+X'});
  for(const rule of ['hole-tool-diameter','hole-depth-ratio','hole-tool-reach','hole-direction']) {
    const findings=result.issues.filter(i=>i.rule===rule);
    assert.equal(findings.length,1,rule);assert.equal(findings[0].faceIds.length,2,rule);
  }
  assert.equal(result.issues.filter(i=>i.rule==='small-internal-radius').length,0);
});

test('opposite cylinder parameter axes still use the same world axial and angular interval',async()=>{
  const shape=cut(cut(box(),halfCylinder()),halfCylinder({z:25,axis:[0,0,-1]}));
  const faces=cylinderFaces(shape);assert.equal(faces.length,2);
  const axes=faces.map(f=>{const ad=new oc.BRepAdaptor_Surface_2(f.face,true),c=ad.Cylinder(),a=c.Axis(),d=a.Direction();const z=d.Z();d.delete();a.delete();c.delete();ad.delete();return z;});
  assert.ok(axes[0]*axes[1]<0,'fixture retains opposing cylinder parameter axes');
  const result=await analyze(save('opposed-axis-halves',shape)),hole=result.features.find(f=>f.type==='cylindrical-hole');
  assert.ok(hole);assert.equal(result.stats.holeCount,1);assert.equal(hole.faceIds.length,2);
  assert.equal(hole.diameter,1);assert.equal(hole.axialDepth,24);assert.equal(hole.depthDiameterRatio,24);
});

test('an open half-round slot and two coaxial partial walls at different depths are not holes',async()=>{
  const slot=cut(box(),halfCylinder({y:0}));
  const open=await analyze(save('open-half-slot',slot));noBore(open);
  assert.ok(open.features.some(f=>f.type==='concave-cylindrical-surface'));
  // Two blind half-bores share an axis/radius, but a solid axial gap separates
  // them; adding their angular spans would invent a nonexistent through hole.
  const separated=cut(cut(box(),halfCylinder({height:11})),halfCylinder({z:14,height:11,second:true}));
  noBore(await analyze(save('axially-separated-half-bores',separated)));
});

test('different radii and an external split shaft cannot become a cylindrical hole',async()=>{
  const stepped=cut(cut(box(),halfCylinder()),halfCylinder({radius:.75,second:true}));
  noBore(await analyze(save('mismatched-radius-walls',stepped)));
  const a=halfCylinder({radius:5,z:0,height:24}),b=halfCylinder({radius:5,z:0,height:24,second:true});
  const fuse=new oc.BRepAlgoAPI_Fuse_3(a,b);assert.equal(fuse.IsDone(),true);
  noBore(await analyze(save('split-external-shaft',fuse.Shape())));
});

test('geometrically matching but unsewn half walls and overlapping angular walls are not joined',()=>{
  // These are intentionally independent topology objects. Material-side
  // classification is a caller prerequisite; geometry coincidence is not
  // sufficient evidence that two wall faces form one connected bore.
  for(const second of [true,false]) {
    const a=cylinderFaces(halfCylinder()),b=cylinderFaces(halfCylinder({second}));
    assert.equal(a.length,1);assert.equal(b.length,1);b[0].id=2;
    assert.equal(groupCylindricalWalls(oc,[...a,...b]).length,0);
    [...a,...b].forEach(f=>f.face.delete());
  }
});

test('grouping honours the caller budget without publishing a partial result',()=>{
  const faces=cylinderFaces(splitHole());let checks=0;
  assert.throws(()=>groupCylindricalWalls(oc,faces,{check(){if(++checks===4)throw new Error('test-budget');}}),/test-budget/);
  faces.forEach(f=>f.face.delete());
});

const native=path.join(root,'tests','fixtures','sw-native-cnc.step');
test('locally generated native SW STEP preserves the D1/L24 split-bore regression',async()=>{
  const result=await analyze(native),hole=result.features.find(f=>f.type==='cylindrical-hole');
  assert.ok(hole);assert.equal(result.stats.holeCount,1);assert.equal(hole.faceIds.length,2);
  assert.equal(hole.diameter,1);assert.equal(hole.axialDepth,24);assert.equal(hole.depthDiameterRatio,24);
  assert.ok(result.issues.some(i=>i.rule==='hole-depth-ratio'&&i.measured===24&&i.faceIds.length===2));
  const scope=result.coverage.find(item=>item.name==='圆柱孔与深径比');
  assert.equal(scope.status,'partial');assert.match(scope.detail,/闭合圆柱孔（含已验证拼接面）/);
  assert.ok(result.warnings.every(text=>!text.includes('凹圆柱面')),'merged bore faces are no longer unclassified local arcs');
});
