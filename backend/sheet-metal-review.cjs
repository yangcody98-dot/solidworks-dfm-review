/** Narrow, sampled B-rep sheet-metal review. No unfolding or process approval. */
const {performance}=require('node:perf_hooks');
const {groupCylindricalWalls}=require('./cylindrical-hole-groups.cjs');
const METHOD='相对修剪平面材料区间测厚 + 支配厚度覆盖 + 同轴内外圆柱材料验证 + 共享切线边';
const GUIDE='https://cdn2.hubspot.net/hubfs/340051/Design_Guides/Xometry_DesignGuide_SheetMetal.pdf';
const REFERENCES=Object.freeze([{title:'Xometry Sheet Metal Design Guide v2.2：p5 内折弯半径、p8 圆孔与折弯间距',url:GUIDE}]);
const DEFAULTS=Object.freeze({maxFaces:600,maxPairs:20000,maxPointTests:60000,maxSamplesPerFace:12,maxMilliseconds:4000,minInnerRadiusRatio:1,minHoleDiameterRatio:1,minHoleTangentDistanceRatio:2.5});
const LIMITATIONS=Object.freeze([
  '仅识别有材料区间证据的近似恒厚平面板及其相连、同轴且非整周的圆柱折弯；识别结果不是钣金可投产或工艺认证。',
  '厚度与面积覆盖来自有限修剪面采样，可能漏掉局部变厚、压筋、冲压减薄和小区域；不是全局最薄厚度或全曲面恒厚证明。',
  '未展开、未选 K 因子、未算折弯展开长度、回弹、轧向、材料状态、折弯顺序、模具吨位或折弯机/夹具碰撞。',
  '贯穿圆孔须有完整圆柱带及两张已配对板面的邻接证据；支持同轴、同半径、同轴向范围且共享完整轴向边的闭合分面，槽、沉孔、螺纹和异形孔未完整覆盖。',
  '圆孔边距仅对已证实 90° 圆柱折弯的共享直线切线边，且圆孔中心垂足落在有效边段内部时测量；其它情况未检查。',
  '指南比例是前期设计建议，非厂家加工极限；6061 尤其需确认具体状态及最小可弯半径，激光/冲孔能力也须厂家确认。',
]);
const xyz=p=>[p.X(),p.Y(),p.Z()];
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const add=(a,b)=>a.map((v,i)=>v+b[i]);
const mul=(a,s)=>a.map(v=>v*s);
const norm=a=>Math.hypot(...a);
const unit=a=>mul(a,1/norm(a));
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const round=n=>Number(n.toFixed(6));
const dispose=(...items)=>items.forEach(item=>{try{item?.delete?.();}catch{}});
class Stopped extends Error{}
function sampleMesh(mesh,maximum,check) {
  const triangles=[];
  for(let i=0;i<mesh.indices.length;i+=3) {
    if((i&1023)===0)check();
    const p=mesh.indices.slice(i,i+3).map(index=>mesh.positions.slice(index*3,index*3+3));
    const area=norm(cross(sub(p[1],p[0]),sub(p[2],p[0])))/2;
    if(area>1e-14)triangles.push({point:[0,1,2].map(k=>(p[0][k]+p[1][k]+p[2][k])/3),area});
  }
  if(triangles.length<=maximum)return triangles.map(t=>t.point);
  // Deterministic area strata; duplicates are removed, not counted as evidence.
  const total=triangles.reduce((s,t)=>s+t.area,0),indices=new Set();let index=0,sum=triangles[0].area;
  for(let i=0;i<maximum;i++) {const target=(i+.5)*total/maximum;while(sum<target&&index<triangles.length-1)sum+=triangles[++index].area;indices.add(index);}
  return [...indices].map(i=>triangles[i].point);
}
function planarSpans(face,check) {
  const n=face.normal,seed=[0,0,0];seed[n.map(Math.abs).indexOf(Math.min(...n.map(Math.abs)))]=1;
  const u=unit(cross(n,seed)),v=cross(n,u),low=[Infinity,Infinity],high=[-Infinity,-Infinity];
  for(let i=0;i<face.mesh.positions.length;i+=3) {if((i&1023)===0)check();const p=face.mesh.positions.slice(i,i+3);for(const [k,basis] of [u,v].entries()){const d=dot(p,basis);low[k]=Math.min(low[k],d);high[k]=Math.max(high[k],d);}}
  return high.map((x,i)=>x-low[i]);
}
function analyzeSheetMetal({oc,shape,faces,classifier,settings={},scale,options={}}) {
  const out={status:'unrecognized',method:METHOD,thickness:null,thicknessTolerance:null,thicknessCandidates:[],thicknessCoverage:null,panels:[],bends:[],holes:[],features:[],issues:[],coverage:[],boundaries:[
    {name:'展开与 K 因子',status:'not_checked',detail:'未计算中性层、展开、回弹与材料状态。'},
    {name:'折弯模具与顺序',status:'not_checked',detail:'未验证模具、吨位、开口、翻边干涉、折弯顺序或机床碰撞。'},
    {name:'异形孔与其它成形',status:'not_checked',detail:'槽、沉孔、翻边、拉伸、压筋和非圆柱折弯不在完整识别范围。'},
  ],references:REFERENCES.map(r=>({...r})),limitations:[...LIMITATIONS]};
  const limits={...DEFAULTS,...options},start=performance.now();let pairTests=0,pointTests=0,ownClassifier=null;
  const edgeRecords=[],edgeBuckets=new Map();
  const check=()=>{if(performance.now()-start>=limits.maxMilliseconds)throw new Stopped('钣金识别超出耗时预算。');};
  const point=()=>{check();if(++pointTests>limits.maxPointTests)throw new Stopped('钣金识别超出材料/端点采样预算。');};
  const pair=()=>{check();if(++pairTests>limits.maxPairs)throw new Stopped('钣金识别超出面配对预算。');};
  let inside,outside,tol;
  const material=p=>{point();return classifier.state(p,tol);};
  const onFace=(f,p)=>{point();const q=new oc.gp_Pnt_3(...p),c=new oc.BRepClass_FaceClassifier_4(f.face,q,tol);try{return [inside,oc.TopAbs_State.TopAbs_ON.value].includes(c.State().value);}finally{dispose(c,q);}};
  const issue=(rule,severity,title,detail,measured,threshold,suggestion,faceIds)=>out.issues.push({rule,severity,title,detail,measured,threshold,suggestion,faceIds:[...new Set(faceIds)]});
  try {
    for(const key of Object.keys(DEFAULTS))if(!Number.isFinite(limits[key])||limits[key]<0)throw new Stopped('钣金识别预算或参考比例无效。');
    if(limits.maxSamplesPerFace<1)throw new Stopped('钣金识别采样数量不足。');
    if(!oc||!shape||!Array.isArray(faces)||faces.length>limits.maxFaces)throw new Stopped('缺少实体或面数超出钣金识别预算。');
    if(!['6061','304','SPCC','5052'].includes(settings.material))throw new Stopped('当前钣金参考仅支持 6061、304、SPCC、5052，材料需明确确认。');
    check();inside=oc.TopAbs_State.TopAbs_IN.value;outside=oc.TopAbs_State.TopAbs_OUT.value;
    tol=Math.max(1e-7,Math.min(1e-5,(scale||100)*1e-8));
    if(!classifier) {ownClassifier=new oc.BRepClass3d_SolidClassifier_2(shape);classifier={state(p,t){const q=new oc.gp_Pnt_3(...p);try{ownClassifier.Perform(q,t);return ownClassifier.State().value;}finally{dispose(q);}}};}
    const planes=faces.filter(f=>f.type===0&&f.normal&&f.origin),cylinders=faces.filter(f=>f.type===1&&f.axis&&f.origin&&f.radius>0);
    const samples=new Map(planes.map(f=>[f.id,sampleMesh(f.mesh,limits.maxSamplesPerFace,check)]));
    const spans=new Map(planes.map(f=>[f.id,planarSpans(f,check)]));
    const candidates=[];
    const validate=(a,b,t)=>{
      const source=samples.get(a.id),evidence=[];let hits=0;
      for(const p of source) {
        if(!onFace(a,p))continue;
        const q=add(p,mul(b.normal,dot(sub(b.origin,p),b.normal)));
        if(!onFace(b,q))continue;
        if([.15,.35,.5,.65,.85].every(f=>material(add(p,mul(sub(q,p),f)))===inside)) {hits++;if(evidence.length<2)evidence.push({from:p.map(round),to:q.map(round),thickness:round(t)});}
      }
      return {hits,total:source.length,evidence};
    };
    for(let i=0;i<planes.length;i++)for(let j=i+1;j<planes.length;j++) {
      pair();const a=planes[i],b=planes[j];
      if(dot(a.normal,b.normal)>-.999999)continue;
      const t=-dot(sub(b.origin,a.origin),a.normal);
      const source=a.area<=b.area?a:b,minSpan=Math.min(...spans.get(source.id));
      if(t<=tol*10||!Number.isFinite(minSpan)||minSpan<=tol||t/minSpan>.2)continue;
      const va=validate(a,b,t),vb=validate(b,a,t);
      if(va.hits+vb.hits<2||!va.hits||!vb.hits)continue;
      const supportArea=Math.min(a.area*va.hits/va.total,b.area*vb.hits/vb.total);
      candidates.push({id:`panel-${candidates.length+1}`,faceIds:[a.id,b.id],thickness:round(t),area:round(supportArea),normal:a.normal.map(round),inPlaneSpans:spans.get(source.id).map(round),validatedSamples:va.hits+vb.hits,testedSamples:va.total+vb.total,evidence:[...va.evidence,...vb.evidence].slice(0,3)});
    }
    const areaById=new Map(faces.map(f=>[f.id,f.area]));
    const supportedArea=panels=>{const sum=new Map();for(const p of panels)for(const id of p.faceIds)sum.set(id,(sum.get(id)||0)+p.area);return [...sum].reduce((s,[id,a])=>s+Math.min(a,areaById.get(id)),0);};
    const groups=[];
    for(const p of candidates) {let g=groups.find(g=>Math.abs(g.thickness-p.thickness)<=Math.max(1e-4,g.thickness*.01));if(!g)groups.push(g={thickness:p.thickness,panels:[]});g.panels.push(p);}
    groups.sort((a,b)=>supportedArea(b.panels)-supportedArea(a.panels)||a.thickness-b.thickness);
    const planarArea=planes.reduce((s,f)=>s+f.area,0),pairedArea=supportedArea(candidates),dominant=groups[0],dominantArea=dominant?supportedArea(dominant.panels):0;
    const dominance=pairedArea?dominantArea/pairedArea:0,pairedFraction=planarArea?pairedArea/planarArea:0;
    out.thicknessCandidates=groups.map(g=>({thickness:g.thickness,supportedPlanarArea:round(supportedArea(g.panels)),panelCount:g.panels.length}));
    out.thicknessCoverage={totalPlanarArea:round(planarArea),pairedPlanarArea:round(pairedArea),dominantPlanarArea:round(dominantArea),pairedFraction:round(pairedFraction),dominantFraction:round(dominance),pointTests,pairTests,estimatedVolume:null,actualVolume:null,volumeAgreement:null};
    check();
    if(!dominant) {
      out.coverage=[{name:'恒厚板识别',status:'partial',detail:'未找到满足修剪端点、材料区间及板面细长性条件的相对平面，未识别为恒厚板；不能用包围盒最短边充当板厚。'},
        {name:'折弯与孔比例',status:'not_checked',detail:'缺少可靠板厚，未套用钣金比例规则。'}];
      return out;
    }
    out.status='candidate';out.panels=dominant.panels;
    if(dominance>=.8) {out.thickness=dominant.thickness;out.thicknessTolerance=round(Math.max(1e-4,out.thickness*.01));}
    if(groups.length>1&&dominance<.98)issue('sheet-thickness-inconsistent','warning','存在不同材料厚度的板面区间',`采样得到 ${groups.map(g=>g.thickness+' mm').join('、')} 的材料厚度；支配厚度支持比例 ${round(dominance*100)}%。尚不能按整件恒厚钣金确认。`,round(dominance),.98,'核对是否有台阶、局部加厚、叠层或误导出，并由厂家确认是否适合折弯/切割工艺。',candidates.flatMap(p=>p.faceIds));
    if(!out.thickness) {
      out.panels=candidates;
      out.coverage=[{name:'恒厚板识别',status:'partial',detail:'材料厚度不一致，仅保留候选测厚证据。'},
        {name:'折弯与孔比例',status:'not_checked',detail:'无可靠单一板厚，未执行比例判断。'}];
      return out;
    }
    const t=out.thickness,thicknessTol=out.thicknessTolerance;
    const panelFaces=new Set(out.panels.flatMap(p=>p.faceIds));
    // Actual shared topology, never a bounding-box neighbourhood heuristic.
    for(const f of faces) {
      check();const e=new oc.TopExp_Explorer_2(f.face,oc.TopAbs_ShapeEnum.TopAbs_EDGE,oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      try {while(e.More()) {
        const raw=e.Current(),edge=oc.TopoDS.Edge_1(raw);dispose(raw);
        const hash=edge.HashCode(2147483647),bucket=edgeBuckets.get(hash)||[];
        let record=bucket.find(r=>r.edge.IsSame(edge));
        if(!record) {record={edge,faceIds:[],line:null};bucket.push(record);edgeBuckets.set(hash,bucket);edgeRecords.push(record);}else dispose(edge);
        if(!record.faceIds.includes(f.id))record.faceIds.push(f.id);
        e.Next();
      }} finally {dispose(e);}
    }
    for(const e of edgeRecords) {
      const a=new oc.BRepAdaptor_Curve_2(e.edge);let p,q;
      try {if(a.GetType().value===0){p=a.Value(a.FirstParameter());q=a.Value(a.LastParameter());e.line={start:xyz(p),end:xyz(q)};}}
      finally {dispose(a,p,q);}
    }
    const byId=new Map(faces.map(f=>[f.id,f]));
    const adjacent=f=>new Set(edgeRecords.filter(e=>e.faceIds.includes(f.id)).flatMap(e=>e.faceIds.filter(id=>id!==f.id)));
    const tangentEdges=cyl=>edgeRecords.filter(e=>e.line&&e.faceIds.includes(cyl.id)).flatMap(e=>{
      const d=sub(e.line.end,e.line.start);if(norm(d)<tol||Math.abs(dot(unit(d),cyl.axis))<.999999)return [];
      return e.faceIds.filter(id=>id!==cyl.id&&panelFaces.has(id)).flatMap(id=>{
        const plane=byId.get(id),middle=mul(add(e.line.start,e.line.end),.5),relative=sub(middle,cyl.origin),radial=unit(sub(relative,mul(cyl.axis,dot(relative,cyl.axis))));
        return Math.abs(dot(plane.normal,radial))>.99999?[{panelFaceId:id,start:e.line.start.map(round),end:e.line.end.map(round)}]:[];
      });
    });
    const interval=(f,axis)=>{const values=[];for(let i=0;i<f.mesh.positions.length;i+=3)values.push(dot(f.mesh.positions.slice(i,i+3),axis));return {low:Math.min(...values),high:Math.max(...values)};};
    const bendFaceIds=new Set();
    for(let i=0;i<cylinders.length;i++)for(let j=i+1;j<cylinders.length;j++) {
      pair();let a=cylinders[i],b=cylinders[j];if(a.radius>b.radius)[a,b]=[b,a];
      if(a.uSpan<=.02||b.uSpan<=.02||a.uSpan>=2*Math.PI-1e-4||b.uSpan>=2*Math.PI-1e-4||Math.abs(a.uSpan-b.uSpan)>1e-4)continue;
      if(Math.abs(b.radius-a.radius-t)>thicknessTol||Math.abs(dot(a.axis,b.axis))<.999999)continue;
      const delta=sub(b.origin,a.origin),axisGap=norm(sub(delta,mul(a.axis,dot(delta,a.axis))));if(axisGap>Math.max(tol*10,t*1e-4))continue;
      const ai=interval(a,a.axis),bi=interval(b,a.axis);if(Math.abs(ai.low-bi.low)>thicknessTol||Math.abs(ai.high-bi.high)>thicknessTol)continue;
      const innerEdges=tangentEdges(a),outerEdges=tangentEdges(b),nonparallel=edges=>edges.some((e,k)=>edges.slice(k+1).some(v=>Math.abs(dot(byId.get(e.panelFaceId).normal,byId.get(v.panelFaceId).normal))<.999));
      if(!nonparallel(innerEdges)||!nonparallel(outerEdges))continue;
      const ad=new oc.BRepAdaptor_Surface_2(a.face,true);let hits=0;
      try {for(const u of [.2,.5,.8]) {
        const p=ad.Value(ad.FirstUParameter()+(ad.LastUParameter()-ad.FirstUParameter())*u,(ad.FirstVParameter()+ad.LastVParameter())/2),p0=xyz(p);dispose(p);
        const rel=sub(p0,a.origin),radial=unit(sub(rel,mul(a.axis,dot(rel,a.axis)))),p1=add(p0,mul(radial,t)),eps=Math.max(tol*20,Math.min(t*.01,.01));
        if(onFace(a,p0)&&onFace(b,p1)&&material(add(p0,mul(radial,-eps)))===outside&&material(add(p1,mul(radial,eps)))===outside&&[.15,.5,.85].every(f=>material(add(p0,mul(radial,t*f)))===inside))hits++;
      }} finally {dispose(ad);}
      if(hits!==3)continue;
      const angle=(a.uSpan+b.uSpan)/2,angleDegrees=angle*180/Math.PI,length=Math.min(ai.high,bi.high)-Math.max(ai.low,bi.low);
      const bend={id:`bend-${out.bends.length+1}`,faceIds:[a.id,b.id],innerFaceId:a.id,outerFaceId:b.id,innerRadius:round(a.radius),outerRadius:round(b.radius),thickness:round(b.radius-a.radius),radiusThicknessRatio:round(a.radius/t),angleDegrees:round(angleDegrees),axialLength:round(length),axis:a.axis.map(round),axisPoint:a.origin.map(round),tangentEdges:innerEdges,evidence:{radialMaterialSamples:hits,pairedCylinderFaces:true,adjacentNonparallelPanels:true,matchingAxialRange:true}};
      out.bends.push(bend);bendFaceIds.add(a.id);bendFaceIds.add(b.id);
      if(a.radius/t<limits.minInnerRadiusRatio-1e-6)issue('sheet-bend-radius','warning','内折弯半径小于板厚参考',`实测内半径 ${round(a.radius)} mm、板厚 ${t} mm，R/t=${round(a.radius/t)}，低于参考 ${limits.minInnerRadiusRatio}。指南为设计建议，材料状态、轧向和厂家模具仍需确认。`,round(a.radius/t),limits.minInnerRadiusRatio,'与厂家确认材料状态及折弯模具；功能允许时讨论增大内半径，不直接据此判定不能折弯。',bend.faceIds);
    }
    const holeFaceIds=new Set();let distanceChecks=0;
    // A STEP exporter may represent one closed circular wall as two half
    // cylinders. Merge only geometrically complete, topologically connected
    // wall groups; summing unrelated partial-cylinder angular spans is unsafe.
    const holeWalls=groupCylindricalWalls(oc,cylinders.filter(f=>!bendFaceIds.has(f.id)&&f.classification==='internal'),{tolerance:tol,check});
    for(const f of holeWalls) {
      check();if(Math.abs(f.depth-t)>thicknessTol)continue;
      const neighbours=new Set(f.faces.flatMap(face=>[...adjacent(face)])),panel=out.panels.find(p=>p.faceIds.every(id=>neighbours.has(id))&&Math.abs(dot(p.normal,f.axis))>.999999);
      if(!panel)continue;
      const hole={id:`hole-${out.holes.length+1}`,faceIds:[...f.faceIds],panelId:panel.id,diameter:round(2*f.radius),thickness:t,diameterThicknessRatio:round(2*f.radius/t),axis:f.axis.map(round),axisPoint:f.origin.map(round),bendDistances:[]};
      f.faceIds.forEach(id=>holeFaceIds.add(id));out.holes.push(hole);
      if(2*f.radius/t<limits.minHoleDiameterRatio-1e-6)issue('sheet-hole-diameter','warning','圆孔孔径小于板厚参考',`已识别贯穿圆孔直径 ${round(2*f.radius)} mm、板厚 ${t} mm，D/t=${round(2*f.radius/t)}。参考最小比值 ${limits.minHoleDiameterRatio}，并非激光或冲孔的厂家极限。`,round(2*f.radius/t),limits.minHoleDiameterRatio,'请厂家确认切割/冲孔方式与孔质量；功能允许时讨论增大孔径或采用后续钻孔。',f.faceIds);
      for(const bend of out.bends) {
        if(Math.abs(bend.angleDegrees-90)>.01)continue;
        const edges=bend.tangentEdges.filter(e=>panel.faceIds.includes(e.panelFaceId));
        for(const edge of edges) {
          const n=byId.get(edge.panelFaceId).normal,d=sub(edge.end,edge.start),L=norm(d),u=unit(d);
          const center=add(f.origin,mul(f.axis,dot(sub(edge.start,f.origin),n)/dot(f.axis,n)));
          const projected=dot(sub(center,edge.start),u);
          if(projected<=f.radius+tol||projected>=L-f.radius-tol)continue;
          const centerDistance=norm(sub(sub(center,edge.start),mul(u,projected))),clearance=centerDistance-f.radius;
          if(clearance< -tol)continue;
          const distance={bendId:bend.id,tangentPanelFaceId:edge.panelFaceId,edgeDistance:round(clearance),distanceThicknessRatio:round(clearance/t),thresholdRatio:limits.minHoleTangentDistanceRatio,tangentEdge:{start:edge.start,end:edge.end},evidence:'90°圆孔：指南孔缘到内侧相邻平面 2.5t+Ri；沿已验证切线几何扣除 Ri，换算孔缘到切线 2.5t。仅此工况的几何推论，不适用于槽或其它角度。'};
          if(hole.bendDistances.some(x=>x.bendId===bend.id))continue;
          hole.bendDistances.push(distance);distanceChecks++;
          if(clearance/t<limits.minHoleTangentDistanceRatio-1e-6)issue('sheet-hole-near-bend','warning','圆孔靠近折弯切线边',`孔缘到已确认 90° 折弯切线边净距 ${round(clearance)} mm，板厚 ${t} mm，比值 ${round(clearance/t)}，低于换算参考 ${limits.minHoleTangentDistanceRatio}。该值来自相邻内侧平面距离规则的限定几何换算，不是模具或冲压仿真。`,round(clearance),round(limits.minHoleTangentDistanceRatio*t),'向厂家确认孔的变形风险及先切孔/后钻孔顺序；功能允许时讨论移动孔位，不擅自更改配合位置。',[...f.faceIds,...bend.faceIds,edge.panelFaceId]);
        }
      }
    }
    const unsupported=faces.filter(f=>(f.type!==0&&f.type!==1)||(f.type===1&&!bendFaceIds.has(f.id)&&!holeFaceIds.has(f.id))).map(f=>f.id);
    const props=new oc.GProp_GProps_1();let actualVolume;
    try {oc.BRepGProp.VolumeProperties_1(shape,props,true,false,false);actualVolume=props.Mass();}finally{dispose(props);}
    const estimatedVolume=t*(dominantArea/2+out.bends.reduce((s,b)=>s+(b.innerRadius+b.outerRadius)/2*b.angleDegrees*Math.PI/180*b.axialLength,0));
    const agreement=Number.isFinite(actualVolume)&&actualVolume>0?estimatedVolume/actualVolume:null;
    Object.assign(out.thicknessCoverage,{estimatedVolume:round(estimatedVolume),actualVolume:Number.isFinite(actualVolume)?round(actualVolume):null,volumeAgreement:agreement===null?null:round(agreement),unsupportedFaceIds:unsupported,pointTests,pairTests});
    if(dominance>=.98&&pairedFraction>=.65&&agreement!==null&&agreement>=.95&&agreement<=1.05&&!unsupported.length)out.status='identified';
    out.features.push(...out.panels.map(p=>({type:'sheet-metal-panel',...p})),...out.bends.map(b=>({type:'sheet-metal-bend',...b})),...out.holes.map(h=>({type:'sheet-metal-hole',...h})));
    out.coverage=[
      {name:'板厚及一致性',status:'partial',detail:`材料区间实测支配厚度 ${t} mm，配对平面支持面积约占平面面积 ${round(pairedFraction*100)}%，支配厚度占已配对面积 ${round(dominance*100)}%；有限采样不证明全件恒厚。`},
      {name:'圆柱折弯',status:'partial',detail:`识别 ${out.bends.length} 处有共轴内外圆柱、径向材料及相邻非平行板面证据的折弯；整周管壁与孔不作为折弯。`},
      {name:'贯穿圆孔 D/t',status:'partial',detail:`识别 ${out.holes.length} 个完整圆柱带贯穿圆孔（含有共享轴向边的闭合分面）；开口槽、沉孔及其它未满足闭孔证据的曲面未作为圆孔。`},
      {name:'圆孔到折弯切线净距',status:distanceChecks?'partial':'not_checked',detail:distanceChecks?`测量 ${distanceChecks} 组圆孔与已确认 90° 折弯切线边的净距；未测关系不能视为通过。`:'缺少满足已配对板面、90° 折弯和有效切线边段条件的圆孔关系，未给出边距通过结论。'},
    ];
    if(out.status==='candidate')issue('sheet-metal-candidate','info','仅识别到局部钣金候选结构',`已测得板厚候选 ${t} mm，但面积覆盖、体积核对或未覆盖曲面不足以确认整件属于本模块的恒厚板/圆柱折弯范围。` ,t,null,'核对原始钣金设计、材料厚度和成形方式；交厂家复核，不能把局部识别当作已展开或可投产。',out.panels.flatMap(p=>p.faceIds));
    check();return out;
  } catch(error) {
    return {...out,status:'not_checked',thickness:null,thicknessTolerance:null,thicknessCandidates:[],thicknessCoverage:null,panels:[],bends:[],holes:[],features:[],issues:[],coverage:[{name:'钣金几何识别',status:'not_checked',detail:`未完成识别：${String(error.message||error).slice(0,220)}。未发布部分识别或通过结论。`}],limitations:[String(error.message||error).slice(0,220),...LIMITATIONS]};
  } finally {edgeRecords.forEach(e=>dispose(e.edge));dispose(ownClassifier);}
}
module.exports={analyzeSheetMetal,DEFAULTS,REFERENCES,LIMITATIONS};
