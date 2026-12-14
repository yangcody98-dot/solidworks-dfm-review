// A CAD exporter may split a circular bore into several cylindrical faces.
// Join only a complete, non-overlapping cylindrical band whose partial faces
// share actual full-length generatrix edges. No spatial-neighbourhood sewing.
const TAU=2*Math.PI;
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const mul=(a,n)=>a.map(v=>v*n);
const norm=a=>Math.hypot(...a);
const unit=a=>mul(a,1/norm(a));
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const xyz=p=>[p.X(),p.Y(),p.Z()];
const wrap=a=>((a%TAU)+TAU)%TAU;
function dispose(...items){for(const item of items)try{item?.delete?.();}catch{}}

function measure(oc,f) {
  let ad,cylinder,axis,direction,origin,p0,p1;
  try {
    ad=new oc.BRepAdaptor_Surface_2(f.face,true);
    if(ad.GetType().value!==oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value)return null;
    const u0=ad.FirstUParameter(),u1=ad.LastUParameter(),v0=ad.FirstVParameter(),v1=ad.LastVParameter();
    cylinder=ad.Cylinder();axis=cylinder.Axis();direction=axis.Direction();origin=axis.Location();
    p0=ad.Value(u0,v0);p1=ad.Value(u0,v1);
    const result={face:f,axis:xyz(direction),origin:xyz(origin),radius:cylinder.Radius(),span:Math.abs(u1-u0),start:xyz(p0),end:xyz(p1),depth:Math.abs(v1-v0)};
    if(![...result.axis,...result.origin,result.radius,result.span,result.depth].every(Number.isFinite)||result.radius<=0||result.depth<=1e-6)return null;
    return result;
  } finally {dispose(p0,p1,origin,direction,axis,cylinder,ad);}
}

function angularIntervals(record,axis,x,y) {
  const relative=sub(record.start,record.origin),radial=unit(sub(relative,mul(axis,dot(relative,axis))));
  const start=Math.atan2(dot(radial,y),dot(radial,x));
  // Parameter U follows the cylinder's own axis; opposing exported axes must
  // be mapped into the same angular frame before computing the union.
  const lower=wrap(start+(dot(record.axis,axis)<0?-record.span:0));
  const upper=lower+record.span;
  return upper<=TAU?[[lower,upper]]:[[lower,TAU],[0,upper-TAU]];
}

function fullAngularCoverage(records,axis,angleTol) {
  if(Math.abs(records.reduce((s,r)=>s+r.span,0)-TAU)>angleTol)return false;
  const helper=Math.abs(axis[0])<.8?[1,0,0]:[0,1,0],x=unit(cross(axis,helper)),y=cross(axis,x);
  const intervals=records.flatMap(r=>angularIntervals(r,axis,x,y)).sort((a,b)=>a[0]-b[0]);
  let end=0;
  for(const [low,high] of intervals) {
    if(low>end+angleTol||low<end-angleTol)return false;
    end=Math.max(end,high);
  }
  return end>=TAU-angleTol;
}

function sharedAxialEdges(oc,records,axis,range,tol,check) {
  const edges=[],buckets=new Map(),links=new Map(records.map(r=>[r.face.id,new Set()]));
  try {
    for(const record of records) {
      check();const explorer=new oc.TopExp_Explorer_2(record.face.face,oc.TopAbs_ShapeEnum.TopAbs_EDGE,oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      try {while(explorer.More()) {
        check();const raw=explorer.Current(),edge=oc.TopoDS.Edge_1(raw);dispose(raw);
        const hash=edge.HashCode(2147483647),bucket=buckets.get(hash)||[];
        let found=bucket.find(item=>item.edge.IsSame(edge));
        if(found)dispose(edge);else{found={edge,ids:new Set()};bucket.push(found);buckets.set(hash,bucket);edges.push(found);}
        found.ids.add(record.face.id);explorer.Next();
      }} finally {dispose(explorer);}
    }
    for(const item of edges) {
      check();if(item.ids.size!==2)continue;
      let ad,p,q;
      try {
        ad=new oc.BRepAdaptor_Curve_2(item.edge);
        if(ad.GetType().value!==oc.GeomAbs_CurveType.GeomAbs_Line.value)continue;
        p=ad.Value(ad.FirstParameter());q=ad.Value(ad.LastParameter());
        const a=xyz(p),b=xyz(q),delta=sub(b,a),length=norm(delta);
        if(length<=tol||Math.abs(dot(unit(delta),axis))<1-1e-8)continue;
        const projected=[dot(a,axis),dot(b,axis)].sort((a,b)=>a-b);
        if(Math.abs(projected[0]-range[0])>tol||Math.abs(projected[1]-range[1])>tol)continue;
        const [i,j]=[...item.ids];links.get(i).add(j);links.get(j).add(i);
      } finally {dispose(ad,p,q);}
    }
    const reached=new Set(),queue=[records[0].face.id];
    while(queue.length) {const id=queue.pop();if(reached.has(id))continue;reached.add(id);queue.push(...links.get(id));}
    return reached.size===records.length;
  } finally {for(const item of edges)dispose(item.edge);}
}

function groupCylindricalWalls(oc,faces,{tolerance=1e-6,check=()=>{}}={}) {
  const tol=Math.max(1e-7,tolerance),angleTol=1e-5,records=[];
  for(const face of faces) {
    check();if(!face.internal)continue;
    let record;
    try{record=measure(oc,face);}catch{continue;}
    if(record)records.push(record);
  }
  const groups=[],partial=[];
  const output=records=>({faceIds:records.map(r=>r.face.id),faces:records.map(r=>r.face),radius:records[0].radius,depth:records[0].depth,axis:records[0].axis,origin:records[0].origin,classification:'material-outside-confirmed'});
  for(const record of records) {
    if(Math.abs(record.span-TAU)<1e-4)groups.push(output([record]));
    else if(record.span>.01&&record.span<TAU-angleTol)partial.push(record);
  }
  const used=new Set();
  for(let i=0;i<partial.length;i++) {
    check();if(used.has(i))continue;
    const a=partial[i],axis=a.axis,range=[dot(a.start,axis),dot(a.end,axis)].sort((a,b)=>a-b),same=[];
    for(let j=i;j<partial.length;j++) {
      check();if(used.has(j))continue;
      const b=partial[j],delta=sub(b.origin,a.origin),interval=[dot(b.start,axis),dot(b.end,axis)].sort((a,b)=>a-b);
      if(Math.abs(dot(axis,b.axis))<1-1e-8||Math.abs(a.radius-b.radius)>tol
        ||norm(sub(delta,mul(axis,dot(delta,axis))))>tol
        ||Math.abs(range[0]-interval[0])>tol||Math.abs(range[1]-interval[1])>tol)continue;
      const expected=b.radius*b.span*b.depth;
      // The UV bounds of a trimmed/notched face alone do not prove a band.
      if(!Number.isFinite(b.face.area)||Math.abs(b.face.area-expected)>Math.max(tol*tol*10,expected*1e-6))continue;
      same.push({index:j,record:b});
    }
    const candidates=same.map(x=>x.record);
    if(candidates.length<2||!fullAngularCoverage(candidates,axis,angleTol))continue;
    if(!sharedAxialEdges(oc,candidates,axis,range,tol,check))continue;
    same.forEach(x=>used.add(x.index));groups.push(output(candidates));
  }
  return groups;
}

module.exports={groupCylindricalWalls};
