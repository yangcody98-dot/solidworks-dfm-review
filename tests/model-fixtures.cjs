// Parametric fixture source. All dimensions are millimetres; no stored mesh or
// manually authored STEP is used. These fixtures exercise the same OCCT kernel.
const loadKernel = require('../backend/kernel.cjs');

async function fixtures() {
  const oc = await loadKernel();
  const p = (x,y,z) => new oc.gp_Pnt_3(x,y,z);
  const box = (x,y,z,dx,dy,dz) => new oc.BRepPrimAPI_MakeBox_2(p(x,y,z),dx,dy,dz).Shape();
  const cylinder = (x,y,z,r,h,axis=[0,0,1]) => {
    const ax = new oc.gp_Ax2_3(p(x,y,z),new oc.gp_Dir_4(...axis));
    return new oc.BRepPrimAPI_MakeCylinder_3(ax,r,h).Shape();
  };
  const cut = (a,b) => {const op=new oc.BRepAlgoAPI_Cut_3(a,b);if(!op.IsDone())throw new Error('Fixture boolean failed');return op.Shape();};
  const fuse = (a,b) => {const op=new oc.BRepAlgoAPI_Fuse_3(a,b);if(!op.IsDone())throw new Error('Fixture union failed');return op.Shape();};
  const compound = (...shapes) => {const result=new oc.TopoDS_Compound();const builder=new oc.TopoDS_Builder();builder.MakeCompound(result);for(const shape of shapes)builder.Add(result,shape);return result;};
  const roundedPocket = (x,y,z,w,h,depth,r) => {
    let s=fuse(box(x+r,y,z,w-2*r,h,depth),box(x,y+r,z,w,h-2*r,depth));
    for(const cx of [x+r,x+w-r])for(const cy of [y+r,y+h-r])s=fuse(s,cylinder(cx,cy,z,r,depth));
    // Co-planar and co-cylindrical unification creates normal CAD-style faces.
    const unifier=new oc.ShapeUpgrade_UnifySameDomain_2(s,true,true,false);unifier.Build();return unifier.Shape();
  };
  const roundedPocketX = (x,y,z,w,h,depth,r) => {
    let s=fuse(box(x,y+r,z,depth,w-2*r,h),box(x,y,z+r,depth,w,h-2*r));
    for(const cy of [y+r,y+w-r])for(const cz of [z+r,z+h-r])s=fuse(s,cylinder(x,cy,cz,r,depth,[1,0,0]));
    const unifier=new oc.ShapeUpgrade_UnifySameDomain_2(s,true,true,false);unifier.Build();return unifier.Shape();
  };
  return {
    oc,
    reference: cut(box(0,0,0,60,40,12),cylinder(30,20,-1,4,14)),
    warnings: cut(cut(box(0,0,0,60,40,24),roundedPocket(0.7,5,4,20,28,22,0.6)),cylinder(45,20,-1,1,26)),
    externalCylinder: cylinder(0,0,0,10,30),
    thinPlate: box(0,0,0,20,30,0.6),
    mediumPlate: box(0,0,0,20,30,1.2),
    sideHole: cut(box(0,0,0,30,30,30),cylinder(-1,15,15,2,32,[1,0,0])),
    horizontalInnerR1: cut(box(0,0,0,30,24,24),roundedPocketX(5,5,5,12,12,27,1)),
    curved: new oc.BRepPrimAPI_MakeSphere_1(10).Shape(),
    narrowVoid: cut(box(0,0,0,20,20,20),box(8,2,2,0.6,16,20)),
    multipleSolids: fuse(box(0,0,0,10,10,10),box(20,0,0,6,8,12)),
    solidAndLooseFace: compound(box(0,0,0,10,10,10),new oc.BRepPrimAPI_MakeBox_2(p(30,0,0),8,8,8).BottomFace()),
    block: box(0,0,0,20,30,40),
    openFace: new oc.BRepPrimAPI_MakeBox_1(10,10,10).BottomFace(),
    accessOpenPocket: cut(box(0,0,0,30,30,20),box(5,5,5,20,20,16)),
    accessOverhang: cut(cut(box(0,0,0,30,30,20),box(5,5,5,20,20,10)),box(12,5,15,6,20,6)),
  };
}

function writeStep(oc,shape,target) {
  const fs=require('node:fs');const path=require('node:path');
  const virtual='/s.step';const writer=new oc.STEPControl_Writer_1();
  if(writer.Transfer(shape,oc.STEPControl_StepModelType.STEPControl_AsIs,true).value!==1)throw new Error('STEP transfer failed');
  if(writer.Write(virtual).value!==1)throw new Error('STEP write failed');
  fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,oc.FS.readFile(virtual));oc.FS.unlink(virtual);
}
module.exports={fixtures,writeStep};
