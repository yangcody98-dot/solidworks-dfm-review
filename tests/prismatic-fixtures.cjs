// Parametric regression fixtures, units mm. These are synthetic test parts,
// never user geometry. The deep-pocket brief is a 30 x 24 x 30 block with a
// top-open, sharp rectangular 4 x 16 cavity, floor at Z=4 (depth 26).
const loadKernel=require('../backend/kernel.cjs');
async function prismaticFixtures() {
  const oc=await loadKernel();
  const box=(x,y,z,dx,dy,dz)=>new oc.BRepPrimAPI_MakeBox_2(new oc.gp_Pnt_3(x,y,z),dx,dy,dz).Shape();
  const cut=(a,b)=>{const op=new oc.BRepAlgoAPI_Cut_3(a,b);if(!op.IsDone())throw new Error('Prismatic fixture boolean failed');return op.Shape();};
  const outer=()=>box(0,0,0,30,24,30);
  return {oc,
    plainBlock:outer(),
    deepRectangularPocket:cut(outer(),box(8,4,4,4,16,28)),
    shallowRectangularPocket:cut(outer(),box(5,4,24,20,16,8)),
    openStep:cut(outer(),box(-1,4,4,13,16,28)),
    throughSlot:cut(outer(),box(8,4,-1,4,16,32)),
    closedInternalCavity:cut(outer(),box(8,4,4,4,16,20)),
    sideRectangularPocket:cut(outer(),box(5,5,6,27,10,12)),
    roundPocket:cut(outer(),new oc.BRepPrimAPI_MakeCylinder_3(new oc.gp_Ax2_3(new oc.gp_Pnt_3(15,12,4),new oc.gp_Dir_4(0,0,1)),5,28).Shape()),
  };
}
module.exports={prismaticFixtures};
