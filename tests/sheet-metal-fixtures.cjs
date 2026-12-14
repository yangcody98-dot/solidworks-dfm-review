// CAD brief: synthetic millimetre-scale sheet-metal regression parts, not user
// geometry. XY is the flat flange; Z is up. The 90-degree bend axis runs +X.
// Default bend: width 40, tangent flanges 30 each, thickness 2, inner R3/outer R5.
// Its centre line is (x, 0, 5); the annular quadrant has Y<=0 and Z<=5.
// Bottom-flange bend tangent is Y=0; upright-flange tangent is Z=5.
// Near/far through holes have diameter 2, centres (20,1.5)/(20,12) on XY:
// their hole-edge distances to the bottom bend tangent are 0.5 and 11 mm.
// Target STEP examples/sheet-bend.step is the near-hole risk demonstration.
// Validate one positive closed solid, constant t2, paired coaxial bend surfaces
// R3/R5 and pi/2 sweep. No bend is approximated by a faceted mesh or sharp L.
const loadKernel=require('../backend/kernel.cjs');

const SHEET_METAL_BRIEF=Object.freeze({
  units:'mm',width:40,flangeLength:30,thickness:2,innerRadius:3,outerRadius:5,
  bendAngleDegrees:90,bendAxis:[1,0,0],bendAxisOrigin:[0,0,5],
  bottomTangent:{axis:'y',coordinate:0},uprightTangent:{axis:'z',coordinate:5},
  nearHole:{diameter:2,center:[20,1.5],edgeToBendTangent:0.5},
  farHole:{diameter:2,center:[20,12],edgeToBendTangent:11},
  demo:'bentSheetHoleNearBend',expectedDimensions:[40,35,35],
  expectedDemoVolume:4800+158*Math.PI,
});

async function sheetMetalFixtures(){
  const oc=await loadKernel();
  const point=(x,y,z)=>new oc.gp_Pnt_3(x,y,z);
  const box=(x,y,z,dx,dy,dz)=>new oc.BRepPrimAPI_MakeBox_2(point(x,y,z),dx,dy,dz).Shape();
  const cylinder=(x,y,z,r,height,axis=[0,0,1])=>{
    const frame=new oc.gp_Ax2_3(point(x,y,z),new oc.gp_Dir_4(...axis));
    return new oc.BRepPrimAPI_MakeCylinder_3(frame,r,height).Shape();
  };
  // Two sequential half-cylinder cuts deliberately retain the seam used by
  // native CAD STEP exporters. Do not unify after these cuts: the regression
  // must contain two real pi-span faces, rather than one full cylindrical face.
  const splitHole=(shape,x,y,r=.5)=>{
    for(const sign of [1,-1]) {
      const frame=new oc.gp_Ax2_3(point(x,y,-1),new oc.gp_Dir_4(0,0,1));
      frame.SetXDirection(new oc.gp_Dir_4(sign,0,0));
      shape=cut(shape,new oc.BRepPrimAPI_MakeCylinder_4(frame,r,4,Math.PI).Shape());
    }
    return shape;
  };
  const operation=(Constructor,a,b)=>{
    const result=new Constructor(a,b);
    if(!result.IsDone())throw new Error('Sheet-metal fixture boolean failed');
    return result.Shape();
  };
  const cut=(a,b)=>operation(oc.BRepAlgoAPI_Cut_3,a,b);
  const fuse=(a,b)=>operation(oc.BRepAlgoAPI_Fuse_3,a,b);
  const common=(a,b)=>operation(oc.BRepAlgoAPI_Common_3,a,b);
  const unify=shape=>{
    const unifier=new oc.ShapeUpgrade_UnifySameDomain_2(shape,true,true,false);
    unifier.Build();return unifier.Shape();
  };
  const bent=(innerRadius=3,holeY=null,split=false)=>{
    const t=2,outerRadius=innerRadius+t,width=40,flangeLength=30;
    const ring=cut(cylinder(0,0,outerRadius,outerRadius,width,[1,0,0]),cylinder(-1,0,outerRadius,innerRadius,width+2,[1,0,0]));
    const quadrant=common(ring,box(0,-outerRadius,0,width,outerRadius,outerRadius));
    let shape=fuse(fuse(quadrant,box(0,0,0,width,flangeLength,t)),box(0,-outerRadius,outerRadius,width,t,flangeLength));
    if(split)return splitHole(unify(shape),width/2,holeY,1);
    if(holeY!==null)shape=cut(shape,cylinder(width/2,holeY,-1,1,t+2));
    return unify(shape);
  };
  return {
    oc,
    flatPlateWithHole:unify(cut(box(0,0,0,60,40,2),cylinder(30,20,-1,.75,4))),
    flatPlateSplitHole:splitHole(box(0,0,0,60,40,2),30,20),
    // Open half-round notches are not closed holes, even when the two angular
    // spans add to one full turn. Their axes and topology are independent.
    flatPlateOpenSlot:cut(box(0,0,0,60,40,2),cylinder(30,0,-1,1,4)),
    flatPlateTwoOpenNotches:cut(cut(box(0,0,0,60,40,2),cylinder(30,0,-1,1,4)),cylinder(30,40,-1,1,4)),
    bentSheet90:bent(),
    bentSheetHoleNearBend:bent(3,1.5),
    bentSheetHoleFarFromBend:bent(3,12),
    bentSheetSplitHoleNearBend:bent(3,1.5,true),
    tightRadiusBend:bent(.5),
    steppedThickness:unify(fuse(box(0,0,0,60,40,2),box(30,0,2,30,40,3))),
    solidBlock:box(0,0,0,40,35,20),
    // Full 2*pi cylindrical shell is a tube, not a 90-degree sheet bend.
    cylindricalTube:unify(cut(cylinder(0,0,0,10,40),cylinder(0,0,-1,8,42))),
  };
}

module.exports={sheetMetalFixtures,SHEET_METAL_BRIEF};
