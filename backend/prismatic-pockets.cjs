// Independently implemented, deliberately narrow B-rep feature recognizer.
// Inspired by Palmetto's feature->measurement->rule separation and CNC review
// practice. No Palmetto source is copied; no global AABB is called pocket width.
const AXES=['X','Y','Z'];
const DEPTH_WIDTH_REFERENCE=4;
const round=n=>Number(n.toFixed(6));
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const dispose=(...items)=>items.forEach(item=>{try{item?.delete?.();}catch{}});
const LIMITATIONS=[
  '仅识别轴对齐、四条直边平面底和四张矩形平面侧壁构成的等截面开口盲腔；圆角、斜壁、台阶、通槽、拆分面和任意复杂型腔不在此识别范围。',
  '深度为腔底至四壁共同上缘的距离，短边宽度来自该腔底的局部几何，不代表刀具有效长度或已验证的进刀包络。',
  '空腔取样只用于排除明显实料和封闭腔，不等同刀具、刀柄或夹具的扫掠碰撞验证。',
];
function planarAxis(face) {
  if(!Array.isArray(face.normal))return -1;
  return face.normal.findIndex(value=>Math.abs(value)>1-1e-7);
}
function meshBounds(mesh) {
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<mesh.positions.length;i++) {const a=i%3;min[a]=Math.min(min[a],mesh.positions[i]);max[a]=Math.max(max[a],mesh.positions[i]);}
  return {min,max};
}
function getEdges(oc,face) {
  const explorer=new oc.TopExp_Explorer_2(face,oc.TopAbs_ShapeEnum.TopAbs_EDGE,oc.TopAbs_ShapeEnum.TopAbs_SHAPE),edges=[];
  try {
    while(explorer.More()) {
      const raw=explorer.Current(),edge=oc.TopoDS.Edge_1(raw);dispose(raw);
      if(edges.some(previous=>previous.IsSame(edge)))dispose(edge);else edges.push(edge);
      explorer.Next();
    }
  } finally {dispose(explorer);}
  return edges;
}
function lineAxis(oc,edge) {
  const curve=new oc.BRepAdaptor_Curve_2(edge);
  let line,direction;
  try {
    if(curve.GetType().value!==oc.GeomAbs_CurveType.GeomAbs_Line.value)return -1;
    line=curve.Line();direction=line.Direction();
    return [direction.X(),direction.Y(),direction.Z()].findIndex(value=>Math.abs(value)>1-1e-7);
  } finally {dispose(direction,line,curve);}
}

function analyzePrismaticPockets({oc,faces,classifier,settings}) {
  const records=[],buckets=new Map(),features=[],issues=[];
  const out={status:'partial',method:'B-rep shared-edge adjacency + planar rectangular wall bounds + void samples',referenceDepthWidthRatio:DEPTH_WIDTH_REFERENCE,features,issues,limitations:[...LIMITATIONS]};
  // Bounded, honest degradation for large models. This does not affect their
  // other checks or silently label the unvisited faces as pocket-free.
  if(faces.length>1200)return {...out,status:'not_checked',limitations:['面数超过矩形型腔识别预算（1200 面），本项未执行。',...LIMITATIONS]};
  try {
    for(const face of faces) {
      const edges=getEdges(oc,face.face),record={...face,edges,axis:planarAxis(face),bounds:meshBounds(face.mesh)};
      records.push(record);
      const edgeAxes=record.axis>=0&&edges.length===4?edges.map(edge=>lineAxis(oc,edge)):[];
      record.rectangle=record.axis>=0&&edgeAxes.length===4&&[0,1,2].filter(axis=>axis!==record.axis).every(axis=>edgeAxes.filter(value=>value===axis).length===2);
      for(const edge of edges) {
        const hash=edge.HashCode(2147483647),list=buckets.get(hash)||[];
        list.push({edge,record});buckets.set(hash,list);
      }
    }
    for(const floor of records) {
      if(!floor.rectangle)continue;
      const axis=floor.axis,normal=floor.normal,sign=Math.sign(normal[axis]);
      const planarAxes=[0,1,2].filter(value=>value!==axis),level=dot(floor.origin,normal);
      const widths=planarAxes.map(a=>floor.bounds.max[a]-floor.bounds.min[a]);
      const scale=Math.max(...widths,1),tol=Math.max(1e-5,scale*1e-7),epsilon=Math.max(1e-4,scale*1e-6);
      if(widths.some(value=>!Number.isFinite(value)||value<tol))continue;
      const walls=[];
      for(const edge of floor.edges) {
        const candidates=(buckets.get(edge.HashCode(2147483647))||[]).filter(candidate=>candidate.record.id!==floor.id&&candidate.edge.IsSame(edge));
        const unique=[...new Map(candidates.map(candidate=>[candidate.record.id,candidate.record])).values()];
        if(unique.length!==1){walls.length=0;break;}
        walls.push(unique[0]);
      }
      if(walls.length!==4||new Set(walls.map(wall=>wall.id)).size!==4)continue;
      if(walls.some(wall=>!wall.rectangle||wall.axis===axis||Math.abs(dot(wall.normal,normal))>1e-7))continue;
      // Exactly one pair of opposing, orthogonal side walls per in-plane axis.
      if(!planarAxes.every(a=>walls.filter(wall=>wall.axis===a&&wall.normal[a]>0).length===1&&walls.filter(wall=>wall.axis===a&&wall.normal[a]<0).length===1))continue;
      const extents=walls.map(wall=>{
        const values=[sign*wall.bounds.min[axis]-level,sign*wall.bounds.max[axis]-level];
        return {min:Math.min(...values),max:Math.max(...values)};
      });
      if(extents.some(value=>Math.abs(value.min)>tol||value.max<=tol))continue;
      const depth=extents[0].max;
      if(extents.some(value=>Math.abs(value.max-depth)>tol)||depth<=epsilon*4)continue;
      // Verify the volume above the floor is void, including just above the
      // opening. An outside face, material boss or sealed cavity is rejected.
      let voidConfirmed=true;
      for(const u of [.15,.5,.85])for(const v of [.15,.5,.85])for(const height of [epsilon,depth*.5,depth+epsilon]) {
        const point=[0,0,0]; point[axis]=sign*(level+height);
        point[planarAxes[0]]=floor.bounds.min[planarAxes[0]]+widths[0]*u;
        point[planarAxes[1]]=floor.bounds.min[planarAxes[1]]+widths[1]*v;
        if(classifier.state(point,tol*.1)!==oc.TopAbs_State.TopAbs_OUT.value)voidConfirmed=false;
      }
      if(!voidConfirmed)continue;
      const width=Math.min(...widths),ratio=depth/width,faceIds=[floor.id,...walls.map(wall=>wall.id)];
      const openingDirection=`${sign>0?'+':'-'}${AXES[axis]}`;
      const feature={type:'rectangular-blind-pocket',faceIds,floorFaceId:floor.id,wallFaceIds:walls.map(wall=>wall.id),openingDirection,width:round(width),floorDimensions:widths.map(round),depth:round(depth),depthWidthRatio:round(ratio),sharpInternalCorners:4,evidence:'shared-edges-and-four-rectangular-walls',scope:LIMITATIONS[0]};
      features.push(feature);
      const push=(rule,severity,title,detail,measured,threshold,suggestion)=>issues.push({rule,severity,title,detail,measured,threshold,suggestion,faceIds});
      // A nominal square pocket cannot be finished solely by the side of a
      // rotating cylindrical cutter, but other processes or accepted reliefs
      // may be appropriate. Do not call the part universally unmachinable.
      push('pocket-sharp-internal-corners','info','矩形型腔内锐角需要圆角或清根方案',`识别到四边封闭的矩形盲腔，${openingDirection} 开口，底部短边 ${round(width)} mm，深度 ${round(depth)} mm；四个竖壁内转角为名义锐角。普通立铣刀侧刃会留下内圆角，功能是否允许需确认。`,4,null,'保留功能配合要求，与厂家确认允许的内圆角、设计认可的避空，或线切割/电火花等清根方案；不要擅自改变功能转角。');
      if(ratio>DEPTH_WIDTH_REFERENCE+1e-6)push('pocket-depth-width','warning','矩形型腔深宽比偏大',`实测轴向深度 ${round(depth)} mm、底部短边 ${round(width)} mm，深宽比 ${round(ratio)}。${DEPTH_WIDTH_REFERENCE} 为前期设计参考建议，非厂家极限；深窄腔可能增加伸出长度、振动和排屑风险。`,round(ratio),DEPTH_WIDTH_REFERENCE,'确认实际刀具的刃长、颈部、刀柄和排屑空间；在功能允许时讨论加宽或减浅，保留供应商的专用工艺选择。');
      if(settings.reviewMode==='supplier') {
        if(width<settings.minToolDiameter-1e-6)push('pocket-tool-width','warning','矩形型腔短边小于配置的最小刀径',`型腔短边 ${round(width)} mm，小于输入的最小刀径 ${settings.minToolDiameter} mm。此为已识别矩形型腔的尺寸对比，没有验证刀具包络或替代工艺。`,round(width),settings.minToolDiameter,'确认可用小直径刀具或其它加工路线；若功能允许，再调整型腔宽度。');
        if(depth>settings.maxToolLength+1e-6)push('pocket-tool-reach','warning','矩形型腔深度超过配置的有效刀长',`腔底至四壁共同上缘深度 ${round(depth)} mm，大于输入有效刀长 ${settings.maxToolLength} mm；实际入口、刀柄和夹具仍需另验。`,round(depth),settings.maxToolLength,'请供应商确认有效刃长、颈部和实际装夹，使用 CAM 验证刀具及刀柄间隙。');
      }
    }
    return out;
  } catch(error) {
    return {...out,status:'not_checked',features:[],issues:[],limitations:[`矩形型腔识别未完成：${String(error.message||error).slice(0,220)}`, ...LIMITATIONS]};
  } finally {records.forEach(record=>record.edges.forEach(edge=>dispose(edge)));}
}
module.exports={analyzePrismaticPockets,LIMITATIONS};
