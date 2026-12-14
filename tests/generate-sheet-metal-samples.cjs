// Reproducible synthetic CAD source; never reads user models or edits manifest.
// Run: node tests/generate-sheet-metal-samples.cjs
const assert=require('node:assert/strict');
const path=require('node:path');
const {sheetMetalFixtures,SHEET_METAL_BRIEF}=require('./sheet-metal-fixtures.cjs');
const {writeStep}=require('./model-fixtures.cjs');

function shapeFacts(oc,shape){
  const analyzer=new oc.BRepCheck_Analyzer(shape,true);
  const volume=new oc.GProp_GProps_1();oc.BRepGProp.VolumeProperties_1(shape,volume,false,false,false);
  const bounds=new oc.Bnd_Box_1();oc.BRepBndLib.AddOptimal(shape,bounds,false,false);
  const pmin=bounds.CornerMin(),pmax=bounds.CornerMax();
  const dimensions=[pmax.X()-pmin.X(),pmax.Y()-pmin.Y(),pmax.Z()-pmin.Z()];
  const exp=new oc.TopExp_Explorer_2(shape,oc.TopAbs_ShapeEnum.TopAbs_SOLID,oc.TopAbs_ShapeEnum.TopAbs_SHAPE);let solids=0;
  while(exp.More()){solids++;exp.Next();}
  return {valid:analyzer.IsValid_2(),solidCount:solids,volume:volume.Mass(),dimensions};
}

async function generateSheetMetalSamples(){
  const fixtures=await sheetMetalFixtures(),oc=fixtures.oc;
  const expected={
    flatPlateWithHole:4800-1.125*Math.PI,
    bentSheet90:4800+160*Math.PI,
    bentSheetHoleNearBend:SHEET_METAL_BRIEF.expectedDemoVolume,
    bentSheetHoleFarFromBend:SHEET_METAL_BRIEF.expectedDemoVolume,
    tightRadiusBend:4800+60*Math.PI,
    steppedThickness:8400,solidBlock:28000,cylindricalTube:1440*Math.PI,
  };
  const checks={};
  for(const [name,expectedVolume] of Object.entries(expected)){
    const facts=shapeFacts(oc,fixtures[name]);
    assert.equal(facts.valid,true,`${name} valid`);assert.equal(facts.solidCount,1,`${name} one solid`);
    assert.ok(Math.abs(facts.volume-expectedVolume)<1e-4,`${name} analytical volume`);
    checks[name]=facts;
  }
  assert.ok(checks.bentSheetHoleNearBend.dimensions.every((x,i)=>Math.abs(x-SHEET_METAL_BRIEF.expectedDimensions[i])<1e-6));
  const target=path.resolve(__dirname,'../examples/sheet-bend.step');
  writeStep(oc,fixtures.bentSheetHoleNearBend,target);
  console.log(JSON.stringify({target,brief:SHEET_METAL_BRIEF,checks},null,2));
  return {target,checks};
}

if(require.main===module)generateSheetMetalSamples().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
module.exports={generateSheetMetalSamples,shapeFacts};
