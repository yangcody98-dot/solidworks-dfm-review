'use strict';
const {sweep,firstInterference,buildIndex,dot,add,sub,mul,unit,cross}=require('./tool-sweep.cjs');
const axes={'+Z':[0,0,1],'-Z':[0,0,-1],'+X':[1,0,0],'-X':[-1,0,0],'+Y':[0,1,0],'-Y':[0,-1,0]};
const primary=Object.values(axes);
const tilted=[];
for(const i of [-1,0,1])for(const j of [-1,0,1])for(const k of [-1,0,1]){
  if(i*i+j*j+k*k>1)tilted.push(unit([i,j,k]));
}
const fmt=x=>Number(x.toFixed(3));
const axisName=v=>Object.keys(axes).find(k=>dot(v,axes[k])>.99999999)||'斜向';
function points(mesh){
  const p=[];
  for(let i=0;i<mesh.positions.length;i+=3)p.push(mesh.positions.slice(i,i+3));
  return p;
}
function envelope(d,kind,s){
  const stickout=s.maxToolLength??(kind==='bore'?Math.max(12,d*8):Math.max(8,Math.min(48,d*6)));
  const flute=s.fluteLength??Math.min(stickout,d*3);
  return {kind,diameter:d,stickout,flute,shank:s.shankDiameter??d,holder:s.holderDiameter??Math.max(20,d+4),holderLength:30};
}
function* targets(faces,holes,pockets,curved){
  const byId=new Map(faces.map(f=>[f.id,f])),skip=new Set();
  for(const f of curved?.faces||[]){
    if(!['concave','mixed'].includes(f.classification))continue;
    for(const s of f.samples){
      if(!s.normal||!s.point||!['concave','mixed'].includes(s.classification))continue;
      yield {label:'内凹曲面',faceId:f.faceId,point:s.point,normal:unit(s.normal),kind:'ball'};
    }
  }
  for(const hole of holes){
    const {axis,origin,faceIds}=hole;
    const ends=[Infinity,-Infinity];
    for(const id of faceIds){
      skip.add(id);
      for(const p of points(byId.get(id).mesh)){
        const h=dot(sub(p,origin),axis);
        ends[0]=Math.min(ends[0],h);ends[1]=Math.max(ends[1],h);
      }
    }
    yield {label:'圆孔',faceId:faceIds[0],kind:'bore',boreIds:faceIds,axis,diameter:hole.radius*2,
      point:add(origin,mul(axis,ends[0])),reverse:add(origin,mul(axis,ends[1]))};
  }
  for(const p of pockets){
    const verts=points(byId.get(p.floorFaceId).mesh);
    const center=[0,1,2].map(i=>(Math.max(...verts.map(v=>v[i]))+Math.min(...verts.map(v=>v[i])))/2);
    p.faceIds.forEach(id=>skip.add(id));
    const normal=axes[p.openingDirection];
    const sideAxes=[0,1,2].filter(k=>normal[k]===0);
    const half=sideAxes.map(k=>verts.reduce((d,v)=>Math.max(d,Math.abs(v[k]-center[k])),0));
    // Probe the centre and the four limits of cutter-centre travel. The
    // contact points depend on cutter radius. Sharp corners remain a gap.
    for(const corner of [null,[-1,-1],[-1,1],[1,-1],[1,1]]){
      const locate=d=>{
        const q=center.slice();
        if(corner)sideAxes.forEach((k,i)=>q[k]+=corner[i]*Math.max(0,half[i]-d/2));
        return q;
      };
      yield {label:'腔底',faceId:p.floorFaceId,point:center,kind:'flat',normal,locate};
    }
  }
  for(const f of faces){
    if(skip.has(f.id)||!f.axis||f.classification==='unknown')continue;
    for(const sample of (f.samples||[]).slice(0,3)){
      const radial=sub(sample,add(f.origin,mul(f.axis,dot(sub(sample,f.origin),f.axis))));
      const outward=unit(radial),normal=f.internal?mul(outward,-1):outward;
      yield {label:f.internal?'内圆弧':'外圆柱',faceId:f.id,point:add(sample,mul(outward,f.radius-Math.hypot(...radial))),normal,kind:'ball'};
    }
  }
  for(const f of faces){
    if(!f.normal||skip.has(f.id)||!f.samples?.length)continue;
    // A single point on a plane is a local probe, not a facing toolpath.
    let point=f.samples[0],area=0;
    const {indices,positions}=f.mesh;
    for(let i=0;i<indices.length;i+=3){
      const [a,b,c]=indices.slice(i,i+3).map(j=>positions.slice(j*3,j*3+3));
      const value=Math.hypot(...cross(sub(b,a),sub(c,a)));
      if(value>area){area=value;point=mul(add(a,add(b,c)),1/3)}
    }
    yield {label:'平面',faceId:f.id,point,normal:f.normal,kind:'flat',allowSide:true};
  }
}
function probe(target,settings,index,tolerance){
  const supplier=settings.reviewMode==='supplier',selected=axes[settings.direction];
  const {kind,normal,axis,diameter,faceId,label}=target;
  const directions=kind==='bore'?[axis,mul(axis,-1)]:target.allowSide?[normal,...primary.filter(d=>Math.abs(dot(d,normal))<1e-8)]:kind==='flat'?[normal]:
    [...primary,...tilted,normal].filter(d=>dot(d,normal)>=-1e-8);
  const choices=directions.filter((d,i)=>!directions.slice(0,i).some(v=>dot(d,v)>.99999999));
  const tools=kind==='bore'?[diameter]:supplier?[settings.minToolDiameter]:[6,3,2,.8];
  const result={faceId,label,attempts:0,blocked:0,marginal:0,poses:[],status:'unknown'};
  let failure=null,uncertain=null,success=null,alternative=null;
  const preferred=d=>!supplier||dot(d,selected)>.99999999;
  const applicable=choices.filter(preferred);
  const compare=(a,b)=>a.hit.overlap-b.hit.overlap;
  for(const group of [applicable,choices.filter(d=>!preferred(d))]){
    if(success)break;
    const fallback=group!==applicable;
    // Outside the chosen setup we search for one alternative only.
    search:for(const d of tools)for(const extended of supplier?[false]:[false,true])for(const dir of group){
      const side=target.allowSide&&Math.abs(dot(dir,normal))<1e-8;
      const tool=envelope(d,side?'ball':kind,settings);
      if(extended)tool.stickout*=1.6;
      tool.extended=extended;
      if(tool.stickout<=0||tool.flute>tool.stickout||tool.kind==='ball'&&tool.flute<d/2)continue;
      const point=target.locate?target.locate(d):kind==='bore'&&dot(dir,axis)<0?target.reverse:target.point;
      const p=sweep(index,{...target,axis:dir,point,tool,tolerance});
      p.direction=axisName(dir);p.alternative=fallback;
      result.attempts++;
      if(p.status==='blocked')result.blocked++;
      if(p.status==='marginal')result.marginal++;
      if(fallback){
        if(p.status==='clear'){alternative=p;break search}
        if(!applicable.length&&!failure&&p.status==='blocked')failure=p;
        continue;
      }
      if(p.status==='clear'){success=p;break search}
      if(p.status==='marginal')uncertain=p;
      else if(!failure||compare(p,failure)<0||d<failure.tool.diameter)failure=p;
    }
  }
  const limited=kind==='bore'&&supplier&&settings.minToolDiameter>diameter+1e-6;
  result.status=limited?'undersize':success?success.direction==='斜向'?'tilted':success.tool.extended?'extended':'clear':
    !applicable.length?'other_setup':uncertain?'marginal':failure?'blocked':'unknown';
  const chosen=success||uncertain||(!applicable.length&&alternative)||failure||alternative;
  if(target.boreIds)result.boreIds=target.boreIds;
  result.poses=[...new Set([chosen,alternative,failure].filter(Boolean))];
  return result;
}
// Test a concrete proposal against the SAME point, axis and mesh. Do not
// treat the counterfactual tool as part of the user's available tool set.
function alternativeTool(index,c,tolerance){
  const p=c.poses[0],{tool,axis,point}=p;
  const normal=tool.kind==='ball'?unit(sub(p.center,point)):axis;
  const retry=changes=>sweep(index,{point,axis,normal,boreIds:c.boreIds,tool:{...tool,...changes},tolerance});
  const conflicts=p.hits.filter(h=>h.overlap>tolerance);
  if(conflicts.some(h=>h.part==='球头'||h.part==='刃部'))return;
  const changes={},notes=[];
  if(conflicts.some(h=>h.part==='刀杆')){
    if(tool.shank<=tool.diameter)return;
    changes.shank=tool.diameter;
    notes.push('杆径 Ø'+fmt(tool.diameter)+' mm');
  }
  let candidate=retry(changes);
  if(candidate.status!=='clear'){
    if(candidate.hits.some(h=>h.part!=='刀柄'))return;
    const start=tool.stickout;
    // Only suggest a longer stickout if the shaft also clears. A second
    // obstruction behind the holder can invalidate a length-only change.
    const end=Math.min(500,Math.ceil(Math.max(start*1.75,start+20)));
    if(end<=start)return;
    candidate=retry({...changes,stickout:end});
    if(candidate.status!=='clear')return;
    let lo=Math.floor(start),hi=end;
    while(hi-lo>1){
      const mid=Math.floor((lo+hi)/2),test=retry({...changes,stickout:mid});
      if(test.status==='clear'){hi=mid;candidate=test}else lo=mid;
    }
    notes.push('伸出 '+hi+' mm');
  }
  candidate.direction=p.direction;
  candidate.trial=notes.join('、');
  return candidate;
}
const CNC_SCOPE='按成品网格做定轴直线扫掠。只检查选中实体的局部采样，未仿真连续切削刀路、毛坯、夹具、机床行程或变形。';
function simulateCnc({faces,holes=[],pockets=[],curved,settings,tolerance=.02,options={}}){
  const supplier=settings.reviewMode==='supplier';
  const sim={type:'cnc',status:'complete',reference:!supplier,tolerance,scope:CNC_SCOPE,checks:[],attempts:0,issues:[],
    basis:supplier?'采用所选方向和输入刀径试算。圆孔按等径平端包络检查，未建模钻尖。':'示例刀径 Ø6 / 3 / 2 / 0.8 mm，圆孔用等径平端包络。六个主方向、20 个斜向与局部法向按需试算，含延长 60% 的备选伸出。各点单独试算，找到畅通姿态即停止。'};
  try{
    const index=buildIndex(faces.map(f=>f.mesh),options);
    for(const t of targets(faces,holes,pockets,curved)){
      if(sim.checks.length>=(options.maxChecks??180)){sim.status='incomplete';sim.reason='采样上限';break}
      const record=probe(t,settings,index,tolerance);
      sim.checks.push(record);sim.attempts+=record.attempts;
    }
    if(!sim.checks.length){sim.status='incomplete';sim.reason='没有适用的采样目标'}
  }catch(e){
    sim.status='incomplete';sim.reason=e.reason||'无法完成网格与刀具校验';
  }
  const order=['blocked','undersize','marginal','unknown','tilted','extended','other_setup','clear'];
  sim.checks.sort((a,b)=>order.indexOf(a.status)-order.indexOf(b.status));
  // Refinement has a separate time budget. A large model must retain the
  // primary findings even when detailed playback cannot be computed.
  const candidates=sim.checks.filter(c=>c.status==='blocked');
  if(candidates.length){
    const priority=new Map();
    for(const c of candidates)if(!priority.has(c.faceId))priority.set(c.faceId,c);
    try{
      const index=buildIndex(faces.map(f=>f.mesh),{maxMilliseconds:1700,maxTriangleTests:500000,...options});
      for(const c of [...new Set([...priority.values(),...candidates])].slice(0,36)){
        const p=c.poses[0];
        p.firstHit=firstInterference(index,p,tolerance,c.boreIds);
        if(priority.get(c.faceId)===c&&!c.poses.some(p=>p.status==='clear')){
          const proposal=alternativeTool(index,c,tolerance);
          if(proposal)c.poses.push(proposal);
        }
      }
    }catch(e){sim.refinementLimit=e.reason||'局部复核中止'}
    sim.refinedPoints=candidates.filter(c=>c.poses[0].firstHit).length;
  }
  const seen=new Set();
  for(const [index,c] of sim.checks.entries()){
    if(seen.has(c.faceId)||!['blocked','tilted','marginal','extended'].includes(c.status))continue;
    seen.add(c.faceId);
    const pose=c.poses[0],hit=pose.firstHit||pose.hit,alt=c.poses.find(p=>p.alternative&&p.status==='clear');
    const trial=c.poses.find(p=>p.trial);
    const blocked=c.status==='blocked',slant=c.status==='tilted';
    const extended=c.status==='extended';
    const name=blocked?hit.part+'进刀干涉':slant?'需斜向进刀复核':extended?'加长刀具后可达':'刀具间隙待复核';
    const advice=trial?'试算'+trial.trial+' 可避开此处，请厂家核对刚性与夹持。':extended?'确认伸出 '+fmt(pose.tool.stickout)+' mm 时的刚性及排屑。':alt?'换到 '+alt.direction+' 方向可避开此处，需复核装夹。':slant?'请核对斜向装夹、机床摆角和夹具。':
      !blocked?'间隙接近网格精度，请用精确模型和实际刀具复核。':hit.part==='刀柄'?'复核伸出量和刚性，尝试细刀柄或换装夹面。':
      hit.part==='刀杆'?'尝试避空刀杆或改进刀方向，核实夹持刚性。':'尝试更小的刀头，或在功能允许时放宽入口。';
    sim.issues.push({id:'sim-'+index,simulationIndex:index,rule:blocked?'sim-collision':slant?'sim-tilt':extended?'sim-extended':'sim-margin',
      severity:blocked&&supplier?'critical':blocked||slant||extended?'warning':'info',title:c.label+' · '+name,
      faceIds:[...new Set([c.faceId,hit?.faceId].filter(Boolean))],
      detail:(supplier?'试算':'示例')+' Ø'+fmt(pose.tool.diameter)+' mm · '+pose.direction+' · 伸出 '+fmt(pose.tool.stickout)+' mm'+
        (pose.firstHit?'，距目标约 '+fmt(hit.distanceToTarget)+' mm 时首次检出干涉。':hit?'，'+hit.part+'与面 '+hit.faceId+' 的包络重叠约 '+fmt(hit.overlap)+' mm。':extended?'，加长方案局部畅通。':'，找到斜向候选。')+(supplier?'':'参考建议，非厂家极限。'),
      measured:pose.firstHit?fmt(hit.distanceToTarget):hit?fmt(hit.overlap):null,measurement:pose.firstHit?'distanceToTargetMm':hit?'radialOverlapMm':null,threshold:null,suggestion:advice});
  }
  sim.summary={samples:sim.checks.length,blocked:candidates.length,affectedFaces:new Set(candidates.map(c=>c.faceId)).size,
    alternatives:sim.checks.filter(c=>c.status==='blocked'&&c.poses.some(p=>p.status==='clear')).length,
    unresolved:sim.checks.filter(c=>['other_setup','marginal','unknown'].includes(c.status)).length};
  return sim;
}
function simulateSheet(sheet,faces,settings){
  const k=settings.kFactor??.4,v=settings.dieOpening??8*sheet.thickness;
  const sim={type:'sheet',status:'incomplete',issues:[],checks:[],scope:'单折弯中性层等长、对称弯曲，按外轮廓估算下模支撑。未验证孔口局部接触、真实模具碰撞、回弹、折弯顺序或吨位。'};
  if(sheet.status!=='identified'||!sheet.thickness){sim.reason='未可靠识别恒厚钣金';return sim}
  if(!sheet.bends.length){
    sim.reason=sheet.panels.length===1?'平板无需折弯':'未确认折弯连接';
    if(sheet.panels.length===1)sim.status='flat';
    return sim;
  }
  if(sheet.bends.length!==1||sheet.panels.length!==2){sim.reason='多折弯件需确认展开与折弯次序';return sim}
  const b=sheet.bends[0],lengths=[];
  sim.reason='直边或折弯范围未确认';
  for(const e of b.tangentEdges||[]){
    const panel=sheet.panels.find(p=>p.faceIds.includes(e.panelFaceId));
    const f=faces.find(f=>f.id===e.panelFaceId);
    if(!panel||!f)return sim;
    const x=unit(cross(b.axis,panel.normal));
    const pts=points(f.mesh).map(p=>sub(p,e.start));
    const L=pts.reduce((l,p)=>Math.max(l,Math.abs(dot(x,p))),0);
    // Require a rectangular bounding profile with both distal corners.
    if(![e.start,e.end].every(q=>pts.some(p=>Math.abs(dot(b.axis,sub(p,sub(q,e.start))))<.001&&Math.abs(Math.abs(dot(x,p))-L)<.001)))return sim;
    const holesArea=(sheet.holes||[]).filter(h=>h.panelId===panel.id).reduce((a,h)=>a+Math.PI*h.diameter*h.diameter/4,0);
    if(!(L>0)||Math.abs(panel.area+holesArea-L*b.axialLength)>.001*L*b.axialLength)return sim;
    lengths.push(L);
  }
  if(lengths.length!==2)return sim;
  const allowance=b.angleDegrees*Math.PI/180*(b.innerRadius+k*sheet.thickness);
  if(!(b.angleDegrees>0&&b.angleDegrees<180))return sim;
  // Symmetric ideal bending. Hold the neutral arc length constant, and
  // project the outer skin plus the straight flange onto the die plane.
  const frames=[],steps=Math.ceil(b.angleDegrees/2);
  for(let i=0;i<=steps;i++){
    const angle=i*b.angleDegrees/steps,theta=angle*Math.PI/180;
    const radius=i?allowance/theta+(1-k)*sheet.thickness:0;
    const x=i?radius*Math.sin(theta/2):allowance/2;
    const y=i?radius*(1-Math.cos(theta/2)):0;
    const reach=Math.min(...lengths)*Math.cos(theta/2)+x;
    frames.push({angle:fmt(angle),radius:fmt(radius),x:fmt(x),y:fmt(y),margin:fmt(reach-v/2)});
  }
  const margin=Math.min(...frames.map(f=>f.margin));
  const firstLoss=frames.find(f=>f.margin<0);
  const curvedContact=frames.some(f=>f.x>=v/2);
  const minOpening=2*Math.max(...frames.map(f=>f.x));
  const maxOpening=2*Math.min(...frames.map(f=>f.margin+v/2));
  const check={faceId:b.innerFaceId,label:'单折弯',status:firstLoss?'support':curvedContact?'unknown':'clear',flanges:lengths.map(fmt),angle:b.angleDegrees,
    frames,firstLossAngle:firstLoss?.angle??null,openingRange:{above:fmt(minOpening),below:fmt(maxOpening)},
    kFactor:k,dieOpening:fmt(v),bendAllowance:fmt(allowance),flatLength:fmt(lengths[0]+lengths[1]+allowance),supportMargin:fmt(margin)};
  sim.checks.push(check);sim.status='complete';delete sim.reason;
  sim.basis='K '+k+(settings.kFactor==null?'（示例）':'（输入）')+' · V '+fmt(v)+' mm'+(settings.dieOpening==null?'（示例 8 倍板厚）':'（输入）');
  if(curvedContact){sim.status='incomplete';sim.reason='下模支点进入弯曲段，需核对模具。'}
  if(firstLoss)sim.issues.push({id:'sim-support',simulationIndex:0,rule:'sim-support',severity:'warning',title:'短边可能搭不到下模',
    detail:'在 '+firstLoss.angle+'° 首次采到支撑不足，最小余量 '+margin+' mm。',measured:fmt(margin+v/2),threshold:fmt(v/2),
    suggestion:minOpening<maxOpening?'按支撑几何复核 V 槽宽，需大于 '+fmt(minOpening)+' 且小于 '+fmt(maxOpening)+' mm，另核实成形半径。':'请厂家复核折弯半径或加长短边。',faceIds:[...b.faceIds,b.tangentEdges[lengths[0]<lengths[1]?0:1].panelFaceId]});
  return sim;
}
function verdict(sim,issues,gaps=[]){
  const sheet=sim.type==='sheet',c=sim.checks;
  const blocked=c.filter(x=>['blocked','undersize'].includes(x.status));
  const obstacles=issues.filter(i=>i.severity==='critical');
  const warning=issues.find(i=>i.severity==='warning');
  const uncertain=c.some(x=>['unknown','marginal','other_setup'].includes(x.status));
  const limit=issues.find(i=>['pocket-tool-width','small-internal-radius','hole-tool-diameter'].includes(i.rule));
  let status,title,reason;
  if(obstacles.length||blocked.length&&!sim.reference){
    status='blocked';title='当前方案有干涉';
    reason=obstacles[0]?.title||'当前最小刀径大于孔径';
    if(!obstacles.length)title='当前刀径不适用';
  }else if(!sim.reference&&!sheet&&limit){
    status='blocked';title='当前刀径不适用';reason=limit.title;
  }else if(blocked.length){
    status='review';title='示例刀具受阻';
    reason=blocked.length+' 个采样点未找到畅通进刀姿态，需改刀或换工艺。';
  }else if(warning){
    status='review';title=sheet?'折弯或下料需复核':'加工有风险';reason=warning.title;
  }else if(sim.status==='incomplete'||uncertain||gaps.length){
    status='unknown';title='可加工性待确认';reason=sim.reason||gaps[0]||'部分采样点需换装夹或精确复核。';
  }else{
    status='preliminary';title=sheet?'钣金初判可行':'加工初判可行';
    reason=sheet?(sim.reason||'单折弯展开与支撑采样未发现异常。'):c.length+' 个局部采样点找到进刀姿态，仍需核对整条刀路。';
  }
  if(sim.status==='incomplete'&&status!=='unknown')reason+=' 本次仿真覆盖不完整。';
  return {status,title,reason,manufacturingApproved:false,scope:sim.scope};
}
module.exports={simulateCnc,simulateSheet,verdict};
