'use strict';
// A tool moving along its own axis from outside the workpiece sweeps a union
// of half-cylinders, plus the terminal sphere of a ball end mill. In the
// tool frame clip each triangle by the start plane BEFORE radial projection.
// This tests the continuum along the approach, including triangle interiors.
const {makeBudget,prepareTriangles,buildBVH}=require('./accessibility.cjs');
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const add=(a,b)=>a.map((x,i)=>x+b[i]),sub=(a,b)=>a.map((x,i)=>x-b[i]),mul=(a,t)=>a.map(x=>x*t);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=a=>{const l=Math.hypot(...a);if(!(l>1e-10))throw Error('无效刀轴');return mul(a,1/l)};
function clip(v,h){
  const out=[];
  for(let i=0;i<v.length;i++){
    const a=v[i],b=v[(i+1)%v.length];
    if(a[2]>=h)out.push(a);
    if((a[2]>=h)!==(b[2]>=h))out.push(add(a,mul(sub(b,a),(h-a[2])/(b[2]-a[2]))));
  }
  return out;
}
// Closest point on a convex polygon to the axis (or origin for the ball).
function closest(v,ball){
  const prod=ball?dot:(a,b)=>a[0]*b[0]+a[1]*b[1];
  let best=Infinity,q;
  function consider(p){const d=prod(p,p);if(d<best){q=p;best=d}}
  for(let i=0;i<v.length;i++){
    const a=v[i],e=sub(v[(i+1)%v.length],a);
    consider(add(a,mul(e,Math.min(1,Math.max(0,-prod(a,e)/(prod(e,e)||1))))));
    if(i>0&&i+1<v.length){
      const u=sub(a,v[0]),w=sub(v[i+1],v[0]);
      const A=prod(u,u),B=prod(u,w),C=prod(w,w),D=-prod(v[0],u),E=-prod(v[0],w),det=A*C-B*B;
      if(det<=1e-15*A*C)continue;
      const x=(C*D-B*E)/det,y=(A*E-B*D)/det;
      if(x>=0&&y>=0&&x+y<=1)consider(add(v[0],add(mul(u,x),mul(w,y))));
    }
  }
  return {q,d:Math.sqrt(best)};
}
function buildIndex(meshes,opts={}){
  const budget=makeBudget({maxMilliseconds:3100,maxTriangleTests:1200000,...opts});
  const {triangles,groups}=prepareTriangles(meshes,budget);
  return {root:buildBVH(triangles,budget),budget,groups:new Map(groups.map(g=>[g.id,g.triangles]))};
}
function sweep(index,{point,normal,axis,tool,boreIds=[],tolerance=.02}){
  const {diameter,stickout,flute,shank,holder,kind}=tool;
  const r=diameter/2,ball=kind==='ball',offset=ball?r:0;
  const center=ball?add(point,mul(unit(normal),r)):point;
  const z=unit(axis),x=unit(cross(z,Math.abs(z[2])<.9?[0,0,1]:[0,1,0])),y=cross(z,x);
  const local=p=>{const v=sub(p,center);return [dot(v,x),dot(v,y),dot(v,z)]};
  const world=p=>add(center,add(mul(x,p[0]),add(mul(y,p[1]),mul(z,p[2]))));
  const layers=[{start:ball?0:1e-6,r,part:'刃部'}];
  if(stickout>flute)layers.push({start:flute-offset,r:shank/2,part:'刀杆'});
  layers.push({start:stickout-offset,r:holder/2,part:'刀柄'});
  let worst=null,travel=0;
  const hits={};
  function record(t,dist,radius,part,start){
    if(!dist.q||dist.d>=radius-1e-6)return;
    const depth=radius-dist.d,station=dist.q[2]+offset;
    // The witness may lie further out than the finite tool. Show a pose
    // with that component over the witness, not an imaginary infinite tool.
    const length=part==='刀柄'?(tool.holderLength??30):part==='刀杆'?stickout-flute:flute-offset;
    const lift=part==='球头'?0:Math.max(0,dist.q[2]-start-length/2);
    const hit={part,faceId:t.faceId,witness:world(dist.q),overlap:depth,station,lift};
    if(!hits[part]||depth>hits[part].overlap)hits[part]=hit;
    if(!worst||depth>worst.overlap+1e-7||Math.abs(depth-worst.overlap)<1e-7&&lift<worst.lift)worst=hit;
  }
  function visit(node){
    const mid=local(mul(add(node.min,node.max),.5)),half=mul(sub(node.max,node.min),.5);
    const extent=u=>half[0]*Math.abs(u[0])+half[1]*Math.abs(u[1])+half[2]*Math.abs(u[2]);
    const top=mid[2]+extent(z);
    if(node===index.root)travel=Math.max(1,top+offset+2);
    if(top< -offset)return;
    const radius=Math.max(r,top>=flute-offset?shank/2:0,top>=stickout-offset?holder/2:0);
    if(Math.abs(mid[0])-extent(x)>radius||Math.abs(mid[1])-extent(y)>radius)return;
    if(!node.triangles){visit(node.left);visit(node.right);return}
    for(const t of node.triangles){
      index.budget.triangle();
      const v=[local(t.a),local(add(t.a,t.e1)),local(add(t.a,t.e2))];
      const bore=boreIds.includes(t.faceId);
      if(ball&&v.some(p=>p[2]<0)){
        const near=closest(v,true);
        if(near.q[2]<=0)record(t,near,r,'球头',-r);
      }
      for(const layer of layers){
        // Chords of the meshed matching bore intrude on its actual radius.
        // Only matching or smaller diameters get this exemption.
        if(bore&&layer.r<=r+1e-7)continue;
        if(v.every(p=>p[2]<layer.start))continue;
        const polygon=clip(v,layer.start);
        record(t,closest(polygon,false),layer.r,layer.part,layer.start);
      }
    }
  }
  index.budget.check();
  visit(index.root);
  return {status:!worst?'clear':worst.overlap>tolerance?'blocked':'marginal',center,point,axis:z,tool,travel,hit:worst,hits:Object.values(hits)};
}
// At a retracted pose the approach is a prefix of the original sweep.
// Each prefix includes the entire travel from outside, even if the tool
// passes through a thin obstruction and clears it again at the target.
function firstInterference(index,pose,tolerance,boreIds=[]){
  if(pose.status!=='blocked')return null;
  const {axis,center,point,tool,travel}=pose;
  const normal=tool.kind==='ball'?unit(sub(center,point)):axis;
  let low=0,high=travel,hit=pose.hit;
  for(let i=0;i<28&&high-low>.005;i++){
    const lift=(low+high)/2;
    const probe=sweep(index,{axis,tool,normal,point:add(point,mul(axis,lift)),tolerance,boreIds});
    if(probe.status==='blocked'){low=lift;hit=probe.hit}
    else high=lift;
  }
  return {...hit,lift:low+hit.lift,distanceToTarget:low+hit.lift,
    approachTravel:travel-low-hit.lift,bracket:[low,high],resolution:high-low};
}
module.exports={sweep,firstInterference,buildIndex,dot,add,sub,mul,unit,cross};
