const fs = require('node:fs');
const path = require('node:path');
const loadKernel = require('./kernel.cjs');
const {simulateCnc,simulateSheet,verdict}=require('./feasibility.cjs');
const {reviewDirections}=require('./accessibility.cjs');
const {analyzePrismaticPockets}=require('./prismatic-pockets.cjs');
const {manufacturingReview,REVIEW_SOURCES}=require('./review-guide.cjs');
const {analyzeCurvedSurfaces}=require('./curved-surface-review.cjs');
const {analyzeSheetMetal}=require('./sheet-metal-review.cjs');
const {groupCylindricalWalls}=require('./cylindrical-hole-groups.cjs');

const DEFAULTS = Object.freeze({process:'cnc',reviewMode:'general',material:'6061',minToolDiameter:3,minWall:1,maxHoleRatio:5,maxToolLength:40,direction:'+Z',bodyIndex:null});
const DESIGN_REFERENCE = {title:'Protolabs Network：降低 CNC 加工成本的设计建议',url:'https://www.hubs.com/knowledge-base/reducing-cnc-machining-costs-design-tips/'};
const DIRECTION = {'+X':[1,0,0],'-X':[-1,0,0],'+Y':[0,1,0],'-Y':[0,-1,0],'+Z':[0,0,1],'-Z':[0,0,-1]};
const dot = (a,b) => a.reduce((s,v,i)=>s+v*b[i],0);
const sub = (a,b) => a.map((v,i)=>v-b[i]);
const add = (a,b) => a.map((v,i)=>v+b[i]);
const mul = (a,n) => a.map(v=>v*n);
const len = a=>Math.hypot(...a);
const unit = a=>mul(a,1/len(a));
const xyz = p=>[p.X(),p.Y(),p.Z()];
const round = n=>Number(n.toFixed(6));
function dispose(...items){for(const item of items)try{item?.delete?.();}catch{}}
function analysisError(code,message,details={}) {return Object.assign(new Error(message),{code,...details});}

function normalSettings(input={}) {
  const s={...DEFAULTS,...input};
  if(!['cnc','sheet_metal'].includes(s.process))throw analysisError('INVALID_PROCESS','加工方式必须为 cnc 或 sheet_metal。');
  if(!['general','supplier'].includes(s.reviewMode))throw analysisError('INVALID_REVIEW_MODE','预检模式必须为 general 或 supplier。');
  s.material=String(s.material).slice(0,80);
  if(s.bodyIndex!==null&&!Number.isInteger(s.bodyIndex))throw analysisError('INVALID_BODY_INDEX','实体编号 bodyIndex 必须为整数或 null。');
  for(const [key,lo,hi] of [['kFactor',0,1],['dieOpening',1,500],['shankDiameter',.1,100],['holderDiameter',1,300],['fluteLength',.1,500]]){
    if(s[key]!=null&&(!Number.isFinite(s[key])||s[key]<lo||s[key]>hi))throw new Error('仿真参数超出范围 '+key);
  }
  if(s.reviewMode==='general')for(const key of ['shankDiameter','holderDiameter','fluteLength'])delete s[key];
  if(s.process==='sheet_metal') {
    if(!['6061','5052','304','SPCC'].includes(s.material))throw analysisError('UNSUPPORTED_SHEET_MATERIAL','钣金预检请选择 5052、6061、304 或 SPCC 金属。');
    return {...s,reviewMode:'general',minToolDiameter:null,minWall:null,maxHoleRatio:null,maxToolLength:null,direction:null};
  }
  if(s.reviewMode==='general') {
    if(!['6061','304','POM'].includes(s.material))throw analysisError('UNSUPPORTED_MATERIAL_REFERENCE','通用预检目前仅设有 6061、304 和 POM 的材料参考值。');
    // Unknown supplier capabilities stay unknown. Never turn hidden UI defaults
    // or arbitrary input values into a claim about the manufacturer's tooling.
    return {...s,minToolDiameter:null,maxToolLength:null,direction:null,minWall:s.material==='POM'?1.5:1,maxHoleRatio:4};
  }
  for(const name of ['minToolDiameter','minWall','maxHoleRatio','maxToolLength']) {
    if(typeof s[name]!=='number'||!Number.isFinite(s[name])||s[name]<=0||s[name]>1000)throw new Error(`参数 ${name} 必须为 0 到 1000 之间的正数。`);
  }
  if(s.fluteLength>s.maxToolLength)throw new Error('刀具刃长不能超过伸出长度。');
  if(!DIRECTION[s.direction])throw new Error('加工方向必须为 +X、-X、+Y、-Y、+Z 或 -Z。');
  return s;
}

function reviewContext(settings) {
  const general=settings.reviewMode==='general';
  return {
    mode:settings.reviewMode,
    label:general?'通用预检 · 厂家能力未知':'厂家参数预检 · 按输入能力',
    thresholdBasis:general?
      `孔深径比 4 为公开设计降本建议；金属壁厚 1.0 mm 是本工具便于前期设计的保守内部参考值，POM 壁厚参考值为 1.5 mm。公开指南建议金属壁厚大于 0.8 mm、塑料壁厚大于 1.5 mm。当前采用 ${settings.material} 的壁厚 ${settings.minWall} mm、孔深径比 4，以及已识别矩形盲腔的深宽比 4 作参考预警；矩形腔以底部短边计算，其 4 是本工具参考，不是统一标准。上述参考值均不是厂家加工极限。刀具仿真独立使用示例尺寸与姿态，厂家条件未知。`:
      '刀径、有效刀长、壁厚、孔深径比阈值与加工方向来自本次用户输入的厂家参数；本工具未独立验证其是否对应供应商实际能力。已识别矩形盲腔的深宽比 4 另采用本工具参考，不是统一标准，也不是用户输入的厂家极限。',
    references:[...(general?[{...DESIGN_REFERENCE}]:[]),...REVIEW_SOURCES.map(source=>({...source}))],
    pendingConfirmations:general?[
      '请供应商确认实际可用的钻头/铣刀直径及有效切削长度。',
      '请供应商确认孔和凹圆柱面的刀具轮廓、刀尖圆角、加工方向与装夹方案。',
      '请供应商结合材料、壁高、支撑和工序确认薄壁、深孔及已识别深窄矩形型腔是否需要调整。',
      '工程图公差、粗糙度、螺纹、后处理和检验要求仍需逐项确认。',
    ]:[
      '确认所输入参数与供应商实际刀具库、有效切削长度及装夹方向一致。',
      '在 CAM 中验证刀具/刀柄/夹具碰撞、工序及特殊刀具轮廓。',
      '工程图公差、粗糙度、螺纹、后处理和检验要求仍需逐项确认。',
    ],
  };
}

function explore(oc,shape,kind) {
  const e=new oc.TopExp_Explorer_2(shape,kind,oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const out=[];
  while(e.More()) {
    const item=e.Current();
    if(!out.some(x=>x.IsSame(item)))out.push(item);else dispose(item);
    e.Next();
  }
  dispose(e);return out;
}

function properties(oc,shape,surface=false) {
  const props=new oc.GProp_GProps_1();
  if(surface)oc.BRepGProp.SurfaceProperties_1(shape,props,false,false);
  else oc.BRepGProp.VolumeProperties_1(shape,props,true,false,false);
  const value=props.Mass();dispose(props);return value;
}

function getBounds(oc,shape) {
  const b=new oc.Bnd_Box_1();oc.BRepBndLib.AddOptimal(shape,b,false,false);
  const a=b.CornerMin(),z=b.CornerMax();const min=xyz(a),max=xyz(z);dispose(a,z,b);
  return {min:min.map(round),max:max.map(round),dimensions:sub(max,min).map(round)};
}

function bodySummary(oc,solid,index) {
  const name=`实体 ${index+1}`;
  try {
    const bounds=getBounds(oc,solid),volume=properties(oc,solid);
    const check=new oc.BRepCheck_Analyzer(solid,true),valid=check.IsValid_2();dispose(check);
    return {index,name,dimensions:bounds.dimensions,bounds:{min:bounds.min,max:bounds.max},volume:Number.isFinite(volume)?round(volume):null,valid:valid&&Number.isFinite(volume)&&volume>1e-9};
  } catch {
    return {index,name,dimensions:null,volume:null,valid:false,detail:'此实体无法完成基础几何测量，选择后仍须通过有效性检查。'};
  }
}

function faceMesh(oc,face,id) {
  const loc=new oc.TopLoc_Location_1();const handle=oc.BRep_Tool.Triangulation(face,loc);
  if(handle.IsNull()){dispose(loc,handle);throw new Error(`面 ${id} 无法生成三角网格。`);}
  const tr=handle.get(),transform=loc.Transformation();
  const positions=[],indices=[];
  for(let i=1;i<=tr.NbNodes();i++) {
    const node=tr.Node(i),p=node.Transformed(transform);positions.push(...xyz(p));dispose(node,p);
  }
  const reversed=face.Orientation_1().value===oc.TopAbs_Orientation.TopAbs_REVERSED.value;
  for(let i=1;i<=tr.NbTriangles();i++) {
    const t=tr.Triangle(i);const a=t.Value(1)-1,b=t.Value(2)-1,c=t.Value(3)-1;
    indices.push(...(reversed?[a,c,b]:[a,b,c]));dispose(t);
  }
  dispose(transform,handle,loc);
  return {id,positions,indices};
}

function sampleTriangles(mesh,count=16) {
  const p=mesh.positions,t=mesh.indices,points=[];
  const total=t.length/3;
  for(let n=0;n<Math.min(count,total);n++) {
    const i=Math.floor(n*total/Math.min(count,total))*3;
    const ids=t.slice(i,i+3);points.push([0,1,2].map(k=>ids.reduce((s,id)=>s+p[id*3+k],0)/3));
  }
  return points;
}

function classifyFace(oc,face,point,tol) {
  const p=new oc.gp_Pnt_3(...point),c=new oc.BRepClass_FaceClassifier_4(face,p,tol);
  const state=c.State().value;dispose(c,p);return state;
}

function makeSolidClassifier(oc,solid) {
  const c=new oc.BRepClass3d_SolidClassifier_2(solid);
  return {state(point,tol=1e-6){const p=new oc.gp_Pnt_3(...point);c.Perform(p,tol);const r=c.State().value;dispose(p);return r;},delete(){dispose(c);}};
}

function describeFace(oc,face,mesh,classifier,scale) {
  const adaptor=new oc.BRepAdaptor_Surface_2(face,true);
  const type=adaptor.GetType().value;
  const data={id:mesh.id,face,mesh,type,area:properties(oc,face,true),samples:sampleTriangles(mesh)};
  const reversed=face.Orientation_1().value===oc.TopAbs_Orientation.TopAbs_REVERSED.value;
  if(type===oc.GeomAbs_SurfaceType.GeomAbs_Plane.value) {
    const plane=adaptor.Plane(),axis=plane.Axis(),direction=axis.Direction(),location=plane.Location();
    data.normal=mul(xyz(direction),reversed?-1:1);data.origin=xyz(location);
    dispose(direction,axis,location,plane);
  } else if(type===oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) {
    const cylinder=adaptor.Cylinder(),axis=cylinder.Axis(),direction=axis.Direction(),location=axis.Location();
    data.radius=cylinder.Radius();data.axis=xyz(direction);data.origin=xyz(location);
    data.uSpan=Math.abs(adaptor.LastUParameter()-adaptor.FirstUParameter());
    data.depth=Math.abs(adaptor.LastVParameter()-adaptor.FirstVParameter());
    data.internal=false;data.classification='unknown';
    const epsilon=Math.max(1e-5,Math.min(data.radius*0.01,scale*1e-4));
    // A hole has material OUTSIDE its cylindrical wall and void INSIDE it.
    // Confirm this against the actual solid rather than treating every cylinder
    // (including bosses and shafts) as a hole based on its surface type.
    let insideVotes=0,outsideVotes=0;
    for(const fraction of [0.27,0.51,0.73]) {
      const u=adaptor.FirstUParameter()+data.uSpan*fraction,v=(adaptor.FirstVParameter()+adaptor.LastVParameter())/2;
      const point=adaptor.Value(u,v),pointArray=xyz(point);dispose(point);
      if(classifyFace(oc,face,pointArray,1e-5)!==oc.TopAbs_State.TopAbs_IN.value)continue;
      const relative=sub(pointArray,data.origin),radial=unit(sub(relative,mul(data.axis,dot(relative,data.axis))));
      const outer=classifier.state(add(pointArray,mul(radial,epsilon)));
      const inner=classifier.state(add(pointArray,mul(radial,-epsilon)));
      if(outer===oc.TopAbs_State.TopAbs_IN.value&&inner===oc.TopAbs_State.TopAbs_OUT.value)insideVotes++;
      if(inner===oc.TopAbs_State.TopAbs_IN.value&&outer===oc.TopAbs_State.TopAbs_OUT.value)outsideVotes++;
    }
    if(insideVotes>=2&&outsideVotes===0){data.internal=true;data.classification='internal';}
    else if(outsideVotes>=2&&insideVotes===0)data.classification='external';
    dispose(direction,axis,location,cylinder);
  }
  dispose(adaptor);return data;
}

async function analyze(filePath,inputSettings={}) {
  const settings=normalSettings(inputSettings),data=fs.readFileSync(filePath);
  const general=settings.reviewMode==='general';
  if(!/\.(step|stp)$/i.test(filePath))throw new Error('首版只支持 STEP/STP 实体模型。');
  if(data.length>30*1024*1024)throw new Error('模型超过 30 MB，暂不分析。');
  const oc=await loadKernel(),virtual='/p.stp';
  let reader,importedShape,shape,classifier,solids=[],faces=[];
  try {
    oc.FS.writeFile(virtual,new Uint8Array(data));
    reader=new oc.STEPControl_Reader_1();
    if(reader.ReadFile(virtual).value!==oc.IFSelect_ReturnStatus.IFSelect_RetDone.value)throw new Error('STEP 读取失败：文件损坏、格式不符或内核不支持。');
    if(!reader.TransferRoots())throw new Error('STEP 中未发现可转换的几何实体。');
    importedShape=reader.OneShape();
    if(importedShape.IsNull())throw new Error('STEP 为空，未取得几何形体。');
    solids=explore(oc,importedShape,oc.TopAbs_ShapeEnum.TopAbs_SOLID);
    if(solids.length===0)throw analysisError('NO_SOLIDS','文件含 0 个实体；本版需要封闭实体，不能按曲面或线框分析。',{bodyCount:0,bodies:[]});
    for(const kind of [oc.TopAbs_ShapeEnum.TopAbs_FACE,oc.TopAbs_ShapeEnum.TopAbs_EDGE,oc.TopAbs_ShapeEnum.TopAbs_VERTEX]) {
      const all=explore(oc,importedShape,kind),inside=solids.flatMap(solid=>explore(oc,solid,kind));
      const hasLoose=all.some(item=>!inside.some(other=>item.IsSame(other)));
      all.forEach(item=>dispose(item));inside.forEach(item=>dispose(item));
      if(hasLoose)throw analysisError('LOOSE_GEOMETRY','STEP 包含实体之外的游离曲面、曲线或点，请仅导出待分析的实体。');
    }
    const bodies=solids.length>1||settings.bodyIndex!==null?solids.map((solid,index)=>bodySummary(oc,solid,index)):null;
    if(solids.length>1&&settings.bodyIndex===null)throw analysisError('MULTIPLE_SOLIDS',`文件含 ${solids.length} 个实体。请明确检测范围；可在页面勾选实体后逐个分别检测，各实体不会自动合并。`,{bodyCount:solids.length,bodies});
    const selectedIndex=settings.bodyIndex===null?0:settings.bodyIndex;
    if(selectedIndex<0||selectedIndex>=solids.length)throw analysisError('BODY_INDEX_OUT_OF_RANGE',`实体编号 ${selectedIndex} 超出范围；文件含 ${solids.length} 个实体，可选编号为 0 到 ${solids.length-1}。`,{bodyCount:solids.length,bodies});
    const selectedBody={index:selectedIndex,count:solids.length,name:`实体 ${selectedIndex+1}`};
    // Analyze a separate wrapper of the explicitly selected solid. Keep the
    // original import only for enumeration and loose-geometry validation.
    shape=oc.TopoDS.Solid_1(solids[selectedIndex]);
    const check=new oc.BRepCheck_Analyzer(shape,true),valid=check.IsValid_2();dispose(check);
    if(!valid)throw new Error('几何有效性检查失败，无法对破面、自交或无效拓扑作可靠判断。请先修复 STEP。');
    const volume=properties(oc,shape);
    if(!Number.isFinite(volume)||volume<=1e-9)throw new Error('模型无有效正体积，不能按封闭实体分析。');
    const bounds=getBounds(oc,shape),area=properties(oc,shape,true),scale=Math.max(...bounds.dimensions);
    const rawFaces=explore(oc,shape,oc.TopAbs_ShapeEnum.TopAbs_FACE);
    if(rawFaces.length>5000){rawFaces.forEach(f=>dispose(f));throw new Error('模型超过 5000 个面，当前预检范围不足，请简化模型。');}
    const mesher=new oc.BRepMesh_IncrementalMesh_2(shape,Math.max(0.02,Math.min(0.3,scale/400)),false,0.25,false);dispose(mesher);
    classifier=makeSolidClassifier(oc,shape);
    let triangleCount=0;
    for(let i=0;i<rawFaces.length;i++) {
      const face=oc.TopoDS.Face_1(rawFaces[i]);dispose(rawFaces[i]);
      const mesh=faceMesh(oc,face,i+1);
      triangleCount+=mesh.indices.length/3;
      if(triangleCount>500000){dispose(face);rawFaces.slice(i+1).forEach(f=>dispose(f));throw new Error('网格超过 50 万个三角形，请简化模型后分析。');}
      faces.push(describeFace(oc,face,mesh,classifier,scale));
    }
    if(settings.process==='sheet_metal') {
      const sheetMetalReview=analyzeSheetMetal({oc,shape,faces,classifier,settings,scale});
      const issues=sheetMetalReview.issues.map((finding,index)=>({...finding,id:`${finding.rule}-${index+1}`}));
      const simulation=simulateSheet(sheetMetalReview,faces,settings);
      issues.unshift(...simulation.issues);
      const feasibility=verdict(simulation,issues);
      issues.sort((a,b)=>({critical:0,warning:1,info:2}[a.severity]-{critical:0,warning:1,info:2}[b.severity]));
      const limitations=sheetMetalReview.limitations||sheetMetalReview.boundaries||[];
      const pending=['请厂家确认牌号、材料状态、轧制方向、折弯模具与最小折弯半径。','单折弯展开仅供试算，生产补偿、折弯顺序与设备碰撞尚未验证。','公差、表面要求、焊接/压铆、后处理与报价需由厂家确认。'];
      return {
        fileName:path.basename(filePath),units:'mm',engine:'OpenCascade 7.4 / opencascade.js 1.1.1 (WASM)',selectedBody,
        stats:{dimensions:bounds.dimensions,bounds:{min:bounds.min,max:bounds.max},volume:round(volume),area:round(area),faceCount:faces.length,triangleCount,solidCount:1,valid:true,holeCount:sheetMetalReview.holes?.length||0,planarWallFindings:0,rectangularPocketCount:0},
        mesh:{faces:faces.map(f=>f.mesh)},issues,simulation,feasibility,features:sheetMetalReview.features||[],sheetMetalReview,
        directionReview:{status:'not_checked',directions:[],scope:'钣金模式未运行 CNC 六向观察；没有执行折弯机、模具或折弯顺序碰撞验证。'},
        manufacturingReview:{items:pending.map((detail,index)=>({id:`sheet-confirm-${index+1}`,title:detail,detail,status:'not_checked'})),scope:'钣金交外协确认；不是厂家已确认的工艺。',limitations:[]},
        reviewContext:{mode:'general',process:'sheet_metal',label:'钣金几何预检 · 厂家工艺待确认',thresholdBasis:'参考规则只适用于已可靠识别的恒厚平板和圆柱折弯；不代表任何厂家的模具极限。未识别区域不作通过结论。',pendingConfirmations:pending,references:sheetMetalReview.references||[]},
        coverage:[{name:'STEP 与实体有效性',status:'checked',detail:'真实 STEP 实体有效、正体积；逐个实体检查，未合并或审查装配关系。'},...(sheetMetalReview.coverage||[]),{name:'单折弯展开与支撑',status:simulation.status==='complete'?'partial':'not_checked',detail:simulation.reason||simulation.scope},{name:'排样与折弯顺序',status:'not_checked',detail:pending[1]},{name:'模具碰撞、回弹与工艺',status:'not_checked',detail:'未模拟折弯机、上下模、回弹、开裂、成形、焊接或装配；无报警不代表可生产。'}],
        assumptions:['本次采用钣金预检，没有运行 CNC 刀具、深孔或铣削薄壁规则。','厚度来自实际修剪面与实体材料验证；不是模型包围盒最短边。',...pending,...limitations],settings,warnings:[...limitations],
      };
    }
    const issues=[],features=[];
    const issue=(rule,severity,title,detail,measured,threshold,suggestion,faceIds)=>issues.push({id:`${rule}-${issues.length+1}`,rule,severity,title,detail,measured,threshold,suggestion,faceIds});
    const pockets=analyzePrismaticPockets({oc,faces,classifier,settings});
    features.push(...pockets.features);
    for(const finding of pockets.issues)issue(finding.rule,finding.severity,finding.title,finding.detail,finding.measured,finding.threshold,finding.suggestion,finding.faceIds);
    const cylinders=faces.filter(f=>f.type===oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value);
    const holes=groupCylindricalWalls(oc,cylinders,{tolerance:Math.max(1e-6,scale*1e-8)});
    for(const f of holes) {
      const diameter=2*f.radius,ratio=f.depth/diameter;
      features.push({type:'cylindrical-hole',faceIds:f.faceIds,diameter:round(diameter),axialDepth:round(f.depth),depthDiameterRatio:round(ratio),axis:f.axis.map(round),classification:'material-outside-confirmed'});
      if(general)issue('hole-tool-confirmation','info','孔的刀具与加工方案待确认',`实测孔径 ${round(diameter)} mm，圆柱内壁轴向长度 ${round(f.depth)} mm，深径比 ${round(ratio)}。厂家能力未知，未判断最小刀径、有效刀长或方向适配。`,round(diameter),null,'将实测孔径和深度交给供应商，确认钻削/铣削刀具与加工方案。',f.faceIds);
      if(!general&&diameter<settings.minToolDiameter-1e-6)issue('hole-tool-diameter','warning','孔径小于当前最小刀具直径',`识别到闭合圆柱内壁（含已验证拼接面），实测孔径 ${round(diameter)} mm。刀具是否可用需结合钻头/铣刀库确认。`,round(diameter),settings.minToolDiameter,'配置合适的小直径钻头或调整孔径；与供应商确认可用工艺。',f.faceIds);
      if(ratio>settings.maxHoleRatio+1e-6)issue('hole-depth-ratio','warning',general?'孔深径比超过通用参考建议':'孔的深径比偏大',`圆柱内壁轴向长度 ${round(f.depth)} mm，孔径 ${round(diameter)} mm，深径比 ${round(ratio)}。${general?'孔深径比 4 是参考建议，非厂家极限；本项提示可能增加加工难度或成本。':'不含钻尖和分段钻削工艺。'}`,round(ratio),settings.maxHoleRatio,general?'请供应商结合现有刀具和工艺确认；必要时讨论减少深度、双面加工或深孔工艺。':'考虑加大孔径、减少深度、双面加工或使用经验证的深孔工艺。',f.faceIds);
      if(!general&&f.depth>settings.maxToolLength+1e-6)issue('hole-tool-reach','warning','孔深超过配置的有效刀长',`圆柱内壁轴向长度 ${round(f.depth)} mm；另见简化刀柄试算，钻尖和实际入刀余量待确认。`,round(f.depth),settings.maxToolLength,'配置足够有效长度的刀具，并在 CAM 中验证刀柄和夹具碰撞。',f.faceIds);
      if(!general) {
        const alignment=Math.abs(dot(f.axis,DIRECTION[settings.direction]));
        if(alignment<Math.cos(Math.PI/180))issue('hole-direction','warning','此孔轴线与所选加工方向不平行',`孔轴线与 ${settings.direction} 不平行；固定该方向的三轴钻削无法直接沿孔轴线加工。此项不代表换装夹或多轴加工不可行。`,round(Math.acos(Math.min(1,alignment))*180/Math.PI),1,'安排其它装夹方向或评估多轴/角向加工方案。',f.faceIds);
      }
    }
    const holeFaceIds=new Set(holes.flatMap(f=>f.faceIds));
    const innerArcs=cylinders.filter(f=>f.internal&&!holeFaceIds.has(f.id)&&f.uSpan<Math.PI*1.999&&f.uSpan>0.01);
    for(const f of innerArcs) {
      const alignment=general?null:Math.abs(dot(f.axis,DIRECTION[settings.direction]));
      const axisAngle=general?null:Math.acos(Math.min(1,alignment))*180/Math.PI;
      const parallel=!general&&alignment>=Math.cos(Math.PI/180);
      features.push({type:'concave-cylindrical-surface',faceIds:[f.id],radius:round(f.radius),angularSpan:round(f.uSpan),axis:f.axis.map(round),angleToMachiningAxis:general?null:round(axisAngle),toolRadiusRuleApplicable:parallel});
      if(parallel&&f.radius<settings.minToolDiameter/2-1e-6)issue('small-internal-radius','warning','刀轴平行内转角小于配置刀具半径',`凹圆柱面半径 ${round(f.radius)} mm，圆柱轴线与 ${settings.direction} 平行（1° 容差）。按该方向用主圆柱刃加工竖壁内转角时，配置的最小刀具半径 ${settings.minToolDiameter/2} mm 大于转角半径。`,round(f.radius),settings.minToolDiameter/2,'增大此方向的竖壁内转角，或配置直径不大于该半径两倍的刀具；另行验证进刀和碰撞。',[f.id]);
      if(general)issue('internal-radius-tool-profile','info','内圆柱面的刀具轮廓待确认',`实测凹圆柱面半径 ${round(f.radius)} mm，圆弧张角 ${round(f.uSpan*180/Math.PI)}°。厂家刀具轮廓和加工方向尚未确认，未作主刀径或刀尖圆角适配判断。`,round(f.radius),null,'请供应商结合加工方向确认主刃、刀尖圆角或成形刀轮廓，并验证进刀和碰撞。',[f.id]);
      else if(!parallel)issue('internal-radius-tool-profile','info','需确认刀尖圆角或成形刀',`凹圆柱面半径 ${round(f.radius)} mm，其轴线与所选刀轴 ${settings.direction} 夹角 ${round(axisAngle)}°。此处不能直接用主刀具直径与两倍圆角半径比较；底部圆角可能由圆鼻刀的刀尖圆角或成形刀生成。`,round(f.radius),null,'向供应商确认刀尖圆角、刃形和加工方向；球刀试算不涵盖其它刃形及夹具碰撞。',[f.id]);
    }
    const planes=faces.filter(f=>f.normal);
    const tol=Math.max(1e-6,scale*1e-8);
    let thinPairs=0;
    // Sample facing planar surfaces only. Require both endpoints to lie on the
    // trimmed faces AND three segment points inside material, excluding slots
    // and empty pockets. This intentionally does not claim global min wall.
    for(let i=0;i<planes.length;i++)for(let j=i+1;j<planes.length;j++) {
      const a=planes[i],b=planes[j];
      if(dot(a.normal,b.normal)>-0.999999)continue;
      const signed=dot(sub(b.origin,a.origin),a.normal),thickness=-signed;
      if(thickness<=tol||thickness>=settings.minWall-1e-6)continue;
      const source=a.area<=b.area?a:b,target=source===a?b:a;
      let found=null;
      for(const start of source.samples) {
        const gap=dot(sub(target.origin,start),target.normal),end=add(start,mul(target.normal,gap));
        const faceState=classifyFace(oc,target.face,end,tol*10);
        if(faceState!==oc.TopAbs_State.TopAbs_IN.value&&faceState!==oc.TopAbs_State.TopAbs_ON.value)continue;
        if([0.2,0.5,0.8].every(t=>classifier.state(add(start,mul(sub(end,start),t)),tol)===oc.TopAbs_State.TopAbs_IN.value)){found={start,end};break;}
      }
      if(found) {
        thinPairs++;
        features.push({type:'sampled-planar-wall',faceIds:[a.id,b.id],thickness:round(thickness),sample:found});
        issue('thin-planar-wall','warning',general?'平面壁厚低于通用参考建议':'检测到低于阈值的平面薄壁',`两张相对平面之间的材料厚度 ${round(thickness)} mm，投影端点及材料内部采样已校验。${general?`${settings.material} 的 ${settings.minWall} mm 壁厚阈值为参考建议，非厂家极限。`:''}未计算切削力、材料变形或全局最薄处。`,round(thickness),settings.minWall,general?'请供应商结合壁高和支撑确认是否需增厚，以及加工余量与工序。':'增厚局部壁，或与供应商确认加工余量、支撑与加工顺序。',[a.id,b.id]);
      }
    }
    const backFaces=general?[]:planes.filter(f=>dot(f.normal,DIRECTION[settings.direction])<-.05);
    if(backFaces.length)issue('direction-back-faces','info','部分平面背向所选加工方向',`${backFaces.length} 张平面背向 ${settings.direction}。它们通常需要翻面或其它装夹；此项只比较外法向，不是刀具可达性或碰撞仿真。`,backFaces.length,0,'把这些面列入装夹方案审查；在 CAM 中确认工序和刀具可达性。',backFaces.map(f=>f.id));
    const directionReview=reviewDirections(faces.map(f=>f.mesh));
    const curvedSurfaceReview=analyzeCurvedSurfaces({oc,faces,classifier,directionReview,settings,scale});
    features.push(...curvedSurfaceReview.features);
    for(const finding of curvedSurfaceReview.issues)issue(finding.rule,finding.severity,finding.title,finding.detail,finding.measured,finding.threshold,finding.suggestion,finding.faceIds);
    if(directionReview.status==='partial'&&directionReview.unseenFaceIds.length)issue('six-axis-sample-review','info','六向采样未见区域需补充工艺复核',`${directionReview.unseenFaceIds.length} 张面在本次六个坐标轴的正面采样中没有可见点。可能涉及自遮挡，也可能属于切向侧刃、钻孔或斜向加工等本方法的盲区；这不是不能加工的判定。`,directionReview.unseenFaceIds.length,null,'定位相关面，结合孔、型腔与实际工艺检查；确认刀具姿态、翻面、特殊刀具及夹具，并使用 CAM 验证。',directionReview.unseenFaceIds);
    if(!general&&directionReview.status==='partial') {
      const selected=directionReview.directions.find(d=>d.direction===settings.direction);
      if(selected?.blockedSamples)issue('direction-sampled-occlusion','info','所选方向存在采样几何遮挡',`沿 ${settings.direction} 向外观察，${selected.candidateSamples} 个正面候选采样点中 ${selected.blockedSamples} 个被所选实体的其它三角形遮挡。这只是采样几何观察，不是刀具、刀柄或夹具扫掠，也不等同该面不能加工。`,selected.blockedSamples,null,'结合局部结构核对装夹、侧刃加工或其它方向，并在 CAM 中验证刀具轮廓与碰撞。',selected.blockedFaceIds);
    }
    const unknown=cylinders.filter(f=>f.classification==='unknown');
    const other=faces.filter(f=>!f.normal&&f.type!==oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value);
    const splitCylinders=cylinders.filter(f=>f.internal&&!holeFaceIds.has(f.id)&&f.uSpan<Math.PI*1.999);
    const warnings=[];
    if(other.length)warnings.push(`${other.length} 张锥面/球面/环面/自由曲面不在本版完整特征识别范围内，需人工审图。`);
    if(unknown.length)warnings.push(`${unknown.length} 张圆柱面未能可靠区分内外，未作孔结论。`);
    if(splitCylinders.length)warnings.push(general?'未组成已验证闭合圆柱的凹圆柱面仅给出实测半径，刀具适配待供应商确认；不满足严格拼接条件的拆分面、交叉孔、非整周孔和复杂槽未作完整深度/连通性识别。':'未组成已验证闭合圆柱的凹圆柱面按局部半径检查；不满足严格拼接条件的拆分面、交叉孔、非整周孔和复杂槽未作完整深度/连通性识别。');
    const simulation=simulateCnc({faces,holes,pockets:pockets.features,curved:curvedSurfaceReview,settings,tolerance:Math.max(.02,Math.min(.3,scale/400))});
    issues.unshift(...simulation.issues);
    const gaps=[];
    if(unknown.length||other.length||splitCylinders.length)gaps.push('存在未完整验证的曲面或圆柱特征。');
    if(directionReview.status!=='partial'||directionReview.unseenFaceIds.some(id=>!holeFaceIds.has(id)))gaps.push('部分面未完成可见性或切向加工复核。');
    if(pockets.features.length)gaps.push('型腔内锐角的清根方案待确认。');
    if(holes.length)gaps.push('孔轴向包络已试算，钻尖与排屑仍需核对。');
    const feasibility=verdict(simulation,issues,gaps);
    issues.sort((a,b)=>({critical:0,warning:1,info:2}[a.severity]-{critical:0,warning:1,info:2}[b.severity]));
    return {
      fileName:path.basename(filePath),units:'mm',engine:'OpenCascade 7.4 / opencascade.js 1.1.1 (WASM)',selectedBody,
      stats:{dimensions:bounds.dimensions,bounds:{min:bounds.min,max:bounds.max},volume:round(volume),area:round(area),faceCount:faces.length,triangleCount,solidCount:1,valid:true,holeCount:holes.length,planarWallFindings:thinPairs,rectangularPocketCount:pockets.features.length},
      mesh:{faces:faces.map(f=>f.mesh)},issues,simulation,feasibility,features,directionReview,curvedSurfaceReview,pocketReview:{status:pockets.status,method:pockets.method,referenceDepthWidthRatio:pockets.referenceDepthWidthRatio,recognizedCount:pockets.features.length,limitations:pockets.limitations},manufacturingReview:manufacturingReview(),reviewContext:reviewContext(settings),
      coverage:[
        {name:'STEP 与实体有效性',status:'checked',detail:`真实 B-rep 读取；检查所选${selectedBody.name}（文件共 ${selectedBody.count} 个实体）；拓扑有效；正体积；尺寸与面积体积测量。其余实体与实体间装配关系未检查。STEP 导入可能执行内核默认修复，未做源文件公差认证。`},
        {name:'刀头、刀杆与刀柄直线扫掠',status:simulation.checks.length?'partial':'not_checked',detail:simulation.basis+simulation.scope+(simulation.reason||'')},
        {name:'圆柱孔与深径比',status:'partial',detail:`识别内外材料验证通过的闭合圆柱孔（含已验证拼接面），识别 ${holes.length} 个。分割面须共轴、同半径、同轴向区间、无重叠覆盖整周，并以真实共享轴向边连通；未涵盖不满足这些条件的拆分面、交叉孔、沉孔分组、螺纹和钻尖。`},
        {name:'平面薄壁',status:'partial',detail:'仅对反向平行平面的重叠区域进行材料内部采样；不覆盖曲面壁、斜壁和全局最小壁厚。'},
        {name:'小内圆角',status:general?'not_checked':'partial',detail:general?'仅测量已识别凹圆柱面的半径与轴线，提示供应商确认刀具轮廓；厂家刀具和加工方向未知，不作主刀径阈值判断。':'仅对圆柱轴线与所选刀轴平行（1° 容差）的局部凹圆柱面，按主刀具半径检查竖壁内转角。非平行圆柱面仅提示确认刀尖圆角/成形刀，不作主刀径阈值判断；未验证刀具轮廓包络，也不覆盖所有锐角、环面和自由曲面圆角。'},
        {name:'加工方向',status:general?'not_checked':'partial',detail:general?'厂家加工方向与装夹方案未知，未采用默认坐标轴作可加工判断；需供应商确认。':'检查所选方向的孔轴线、平面法向与六向射线采样遮挡；另见刀具扫掠试算，未验证夹具和机床运动学。'},
        {name:'六向采样遮挡观察',status:directionReview.status,detail:directionReview.status==='not_checked'?'六向采样几何遮挡观察未完成，不能从缺少结果推断无遮挡或可加工。':'对六个坐标轴执行正面候选与真实射线遮挡采样，仅作所选实体的几何观察；比例为采样比例。不是刀具/刀柄/夹具扫掠，不把采样未见解释为不能加工。'},
        {name:'开口矩形盲腔',status:pockets.status,detail:'仅识别轴对齐、四条直边平面底及四张矩形平面侧壁的开口盲腔；深宽比 4 仅作参考建议，非厂家极限。不覆盖任意袋腔、圆角腔和复杂连通结构。'},
        {name:'曲面凹凸与进刀复核',status:curvedSurfaceReview.status,detail:curvedSurfaceReview.status==='not_checked'?'曲面局部凹凸采样未完成，不能据此判断进刀是否可行。':'对非平面、非圆柱曲面进行局部凹凸与材料内外采样，并结合逐点六向可见性提示需复核的内凹区域；覆盖范围为局部采样，不含真实刀具、刀柄或夹具扫掠。'},
        {name:'复杂曲面与未识别特征',status:other.length||unknown.length?'not_checked':'partial',detail:other.length||unknown.length?`${other.length} 张其它曲面与 ${unknown.length} 张未分类圆柱面需要人工复核。`:'未执行自由曲面、复杂型腔与特征连通性分析；没有报警不表示这些项目通过。'},
        {name:'公差、粗糙度、螺纹与工艺',status:'not_checked',detail:'没有工程图/PMI、刀具库、夹具和加工工艺验证，不能确认公差、粗糙度、螺纹、变形或真实工时成本。'},
      ],
      assumptions:[
        ...(solids.length>1?[`本次仅检查“${selectedBody.name}”（文件共 ${solids.length} 个实体）；其余实体未检查，未自动合并。这不是全部实体或装配的联合审查。`]:[]),
        '本结果是设计交外协前的规则风险预检，不是可加工认证。无报警仅表示当前已覆盖规则未发现风险。',
        'STEP 长度由内核按文件单位转换为毫米；尺寸为模型坐标系包围盒，孔深为圆柱内壁轴向范围。',
        `材料 ${settings.material} 用于记录${general?'与选择通用壁厚参考值':''}；未进行切削力、热、振动或变形仿真。`,
        general?`厂家能力未知：壁厚 ${settings.minWall} mm、孔深径比 4，以及已识别矩形盲腔深宽比 4 均为参考建议，非厂家极限；矩形腔的 4 是本工具参考，不是统一标准。最小刀径、有效刀长和加工方向未确认，未用于能力判断。`:`刀具直径、有效刀长和壁厚阈值由用户输入；加工方向 ${settings.direction} 表示从该坐标轴正/负方向接近零件。输入能力未由本工具独立验证；已识别矩形盲腔深宽比 4 另为本工具参考，非厂家极限。`,
        '未取得工程图公差、粗糙度、螺纹定义及后处理要求；这些项目必须由设计与供应商另行确认。',
      ],settings,warnings,
    };
  } finally {
    classifier?.delete();faces.forEach(f=>dispose(f.face));solids.forEach(s=>dispose(s));dispose(shape,importedShape,reader);
    try{oc.FS.unlink(virtual);}catch{}
  }
}

module.exports={analyze,DEFAULTS,normalSettings};
