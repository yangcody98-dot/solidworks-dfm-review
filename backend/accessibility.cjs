/**
 * Independent six-axis surface-sample visibility implementation.
 * Algorithmic inspiration (not copied code): Palmetto's normal-facing + ray
 * approach, https://github.com/connorkapoor/Palmetto/blob/main/core/apps/palmetto_engine/accessibility_analyzer.cpp
 * Also inspected the requested fork: https://github.com/jaideepsingh08/DFM/blob/main/core/apps/palmetto_engine/accessibility_analyzer.cpp
 * Unlike its unimplemented non-Embree fallback, every reported visible sample
 * here has actually traversed a triangle AABB BVH with double-sided intersections.
 * These zero-radius rays are observations, never a tool/holder/fixture simulation.
 */
const {performance}=require('node:perf_hooks');

const AXES=Object.freeze([
  {direction:'+X',vector:[1,0,0]}, {direction:'-X',vector:[-1,0,0]},
  {direction:'+Y',vector:[0,1,0]}, {direction:'-Y',vector:[0,-1,0]},
  {direction:'+Z',vector:[0,0,1]}, {direction:'-Z',vector:[0,0,-1]},
]);
const DEFAULT_BUDGET=Object.freeze({maxTriangles:150000,maxSamplesPerFace:12,maxRays:120000,maxTriangleTests:2000000,maxMilliseconds:2500,leafSize:8});
const METHOD='六坐标轴表面采样 + 三角形 AABB BVH + 双面 Möller–Trumbore 射线相交';
const SCOPE='仅观察所选独立实体三角网格；方向表示从表面沿模型坐标轴向外观察，不代表已选定进刀方向。';
const LIMITATIONS=Object.freeze([
  '有限表面采样和三角网格近似可能漏掉小区域、细缝、局部遮挡；coverageRatio 是候选采样点可见比例，不是表面积比例或可加工概率。',
  '只测试六个坐标轴和正面候选，不覆盖斜向观察、切向侧刃加工或所有多轴姿态。采样未见的面不等于绝对不能加工。',
  '零半径射线不是刀具、刀柄或夹具扫掠；没有验证刀具轮廓、碰撞、毛坯、装夹、机床运动学或实际切削路径。',
  '只检查所选实体的自遮挡；其它实体、毛坯与夹具均未参与。结果依赖有效实体网格的外向三角形绕序。',
  '可见与被遮挡面列表允许重叠，表示同一面不同采样点的结果；未见面仅指本次六向采样没有可见点。',
]);

class ReviewStopped extends Error {
  constructor(reason,message){super(message);this.reason=reason;}
}
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const subtract=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];

function makeBudget(options) {
  const limits={...DEFAULT_BUDGET,...options};
  for(const name of Object.keys(DEFAULT_BUDGET)) {
    if(!Number.isFinite(limits[name])||limits[name]<0)throw new ReviewStopped('invalid_budget',`方向观察预算 ${name} 无效。`);
  }
  if(limits.maxSamplesPerFace<1||limits.leafSize<1)throw new ReviewStopped('invalid_budget','采样数量和 BVH 叶大小必须为正数。');
  const start=performance.now();
  return {
    limits,triangleTests:0,rays:0,nodes:0,
    check(){if(performance.now()-start>=limits.maxMilliseconds)throw new ReviewStopped('time_budget','方向观察超出耗时预算，未发布未完成的可见性结论。');},
    ray(){this.check();if(this.rays>=limits.maxRays)throw new ReviewStopped('ray_budget','方向观察超出射线数量预算，未完成全部六向检查。');this.rays++;},
    triangle(){if(this.triangleTests>=limits.maxTriangleTests)throw new ReviewStopped('intersection_budget','方向观察超出三角形相交测试预算。');this.triangleTests++;if((this.triangleTests&255)===0)this.check();},
  };
}

function prepareTriangles(meshes,budget) {
  if(!Array.isArray(meshes)||!meshes.length)throw new ReviewStopped('invalid_mesh','没有可供方向观察的逐面网格。');
  const ids=new Set(),groups=[],triangles=[];
  let rawCount=0,degenerate=0;
  for(const mesh of meshes) {
    budget.check();
    if(!mesh||mesh.id===undefined||mesh.id===null||ids.has(mesh.id)||!Array.isArray(mesh.positions)||!Array.isArray(mesh.indices)||!mesh.positions.length||mesh.positions.length%3||!mesh.indices.length||mesh.indices.length%3)throw new ReviewStopped('invalid_mesh','逐面网格为空、面编号重复或坐标/索引结构无效。');
    ids.add(mesh.id);rawCount+=mesh.indices.length/3;
    if(rawCount>budget.limits.maxTriangles)throw new ReviewStopped('triangle_budget','网格三角形数量超过方向观察预算。');
    const group={id:mesh.id,triangles:[],area:0};
    for(let i=0;i<mesh.indices.length;i+=3) {
      if((i&1023)===0)budget.check();
      const vertices=[];
      for(let j=0;j<3;j++) {
        const index=mesh.indices[i+j];
        if(!Number.isInteger(index)||index<0||index>=mesh.positions.length/3)throw new ReviewStopped('invalid_mesh','逐面网格含越界或非整数三角形索引。');
        const point=mesh.positions.slice(index*3,index*3+3);
        if(!point.every(Number.isFinite))throw new ReviewStopped('invalid_mesh','网格包含非有限坐标。');
        vertices.push(point);
      }
      const [a,b,c]=vertices,e1=subtract(b,a),e2=subtract(c,a),normal=cross(e1,e2),area2=Math.hypot(...normal);
      if(area2<=Math.max(1e-30,Math.hypot(...e1)*Math.hypot(...e2)*1e-14)){degenerate++;continue;}
      const min=[0,1,2].map(k=>Math.min(a[k],b[k],c[k]));
      const max=[0,1,2].map(k=>Math.max(a[k],b[k],c[k]));
      const triangle={id:triangles.length,faceId:mesh.id,a,e1,e2,normal:normal.map(v=>v/area2),area2,min,max,center:[0,1,2].map(k=>(min[k]+max[k])/2)};
      triangles.push(triangle);group.triangles.push(triangle);group.area+=area2/2;
    }
    if(!group.triangles.length)throw new ReviewStopped('degenerate_face',`面 ${mesh.id} 没有有效非退化三角形，不能给出方向观察结论。`);
    groups.push(group);
  }
  return {triangles,groups,rawCount,degenerate};
}

function buildBVH(items,budget) {
  budget.check();budget.nodes++;
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity],centerMin=[...min],centerMax=[...max];
  for(let i=0;i<items.length;i++) {
    if((i&2047)===0)budget.check();
    const item=items[i];
    for(let k=0;k<3;k++){min[k]=Math.min(min[k],item.min[k]);max[k]=Math.max(max[k],item.max[k]);centerMin[k]=Math.min(centerMin[k],item.center[k]);centerMax[k]=Math.max(centerMax[k],item.center[k]);}
  }
  if(items.length<=budget.limits.leafSize)return {min,max,triangles:items};
  const extents=max.map((_,k)=>centerMax[k]-centerMin[k]);
  const axis=extents.indexOf(Math.max(...extents));
  items.sort((a,b)=>a.center[axis]-b.center[axis]||a.id-b.id);
  budget.check();
  const middle=Math.floor(items.length/2);
  return {min,max,left:buildBVH(items.slice(0,middle),budget),right:buildBVH(items.slice(middle),budget)};
}

function intersectsBox(origin,direction,node,epsilon) {
  let near=0,far=Infinity;
  for(let k=0;k<3;k++) {
    if(Math.abs(direction[k])<1e-15) {
      if(origin[k]<node.min[k]-epsilon||origin[k]>node.max[k]+epsilon)return false;
      continue;
    }
    let a=(node.min[k]-origin[k])/direction[k],b=(node.max[k]-origin[k])/direction[k];
    if(a>b)[a,b]=[b,a];
    near=Math.max(near,a);far=Math.min(far,b);
    if(far<near)return false;
  }
  return far>0;
}

// Determinant sign is deliberately not culled: a roof's underside must block
// an upward ray even when it is back-facing to that ray.
function intersectsTriangle(origin,direction,triangle,minDistance) {
  const p=cross(direction,triangle.e2),det=dot(triangle.e1,p);
  if(Math.abs(det)<=triangle.area2*1e-12)return false;
  const tvec=subtract(origin,triangle.a),u=dot(tvec,p)/det;
  if(u<-1e-9||u>1+1e-9)return false;
  const q=cross(tvec,triangle.e1),v=dot(direction,q)/det;
  if(v<-1e-9||u+v>1+1e-9)return false;
  return dot(triangle.e2,q)/det>minDistance;
}

function blockedRay(origin,direction,sourceTriangle,root,epsilon,budget) {
  const stack=[root];let visited=0;
  while(stack.length) {
    if((visited++&255)===0)budget.check();
    const node=stack.pop();
    if(!intersectsBox(origin,direction,node,epsilon/10))continue;
    if(node.triangles) {
      for(const triangle of node.triangles) {
        if(triangle.id===sourceTriangle)continue;
        budget.triangle();
        if(intersectsTriangle(origin,direction,triangle,epsilon/100))return true;
      }
    } else {stack.push(node.left,node.right);}
  }
  return false;
}

function radicalInverse(index,base) {
  let value=0,scale=1/base;
  while(index>0){value+=(index%base)*scale;index=Math.floor(index/base);scale/=base;}
  return value;
}

function sampleFace(group,maxSamples) {
  const count=Math.min(Math.floor(maxSamples),Math.max(4,group.triangles.length*4));
  const samples=[];let index=0,cumulative=group.triangles[0].area2/2;
  for(let i=0;i<count;i++) {
    const area=(i+0.5)*group.area/count;
    while(index<group.triangles.length-1&&cumulative<area){index++;cumulative+=group.triangles[index].area2/2;}
    const triangle=group.triangles[index],u=Math.sqrt(radicalInverse(i+1,2)),v=radicalInverse(i+1,3);
    // Area-stratified triangles plus deterministic interior Halton barycentrics.
    const point=[0,1,2].map(k=>triangle.a[k]+triangle.e1[k]*u*(1-v)+triangle.e2[k]*u*v);
    samples.push({point,normal:triangle.normal,source:triangle.id});
  }
  return samples;
}

function reviewDirections(meshes,options={}) {
  let budget,prepared;
  const sampling={completed:false,strategy:'逐面面积分层选择三角形 + Halton 内点采样；正面候选后执行真实射线遮挡',normalCosineMin:1e-5,triangleCount:0,degenerateTriangles:0,sampledFaceCount:0,surfaceSamples:0,raysTested:0,triangleTests:0,epsilonMm:null};
  const base={method:METHOD,scope:SCOPE,directions:[],unseenFaceIds:[],faceObservations:[],sampling,limitations:[...LIMITATIONS]};
  try {
    budget=makeBudget(options);
    sampling.budget={...budget.limits};budget.check();
    prepared=prepareTriangles(meshes,budget);
    sampling.triangleCount=prepared.rawCount;sampling.degenerateTriangles=prepared.degenerate;
    const bvh=buildBVH([...prepared.triangles],budget);
    const diagonal=Math.hypot(...bvh.max.map((v,k)=>v-bvh.min[k]));
    const coordinateScale=Math.max(...bvh.max.map(Math.abs),...bvh.min.map(Math.abs));
    const epsilon=Math.max(1e-7,diagonal*1e-7,coordinateScale*1e-12);
    sampling.epsilonMm=epsilon;
    const groups=prepared.groups.map(group=>{budget.check();return {id:group.id,samples:sampleFace(group,budget.limits.maxSamplesPerFace).map(sample=>({...sample,eligible:false,visible:false}))};});
    sampling.sampledFaceCount=groups.length;sampling.surfaceSamples=groups.reduce((sum,group)=>sum+group.samples.length,0);
    const allVisible=new Set(),directions=[];
    for(const axis of AXES) {
      const visible=new Set(),blocked=new Set();let candidateSamples=0,visibleSamples=0,blockedSamples=0;
      for(const group of groups)for(const sample of group.samples) {
        if(dot(sample.normal,axis.vector)<=sampling.normalCosineMin)continue;
        sample.eligible=true;
        budget.ray();candidateSamples++;
        const origin=sample.point.map((v,k)=>v+sample.normal[k]*epsilon);
        if(blockedRay(origin,axis.vector,sample.source,bvh,epsilon,budget)) {blockedSamples++;blocked.add(group.id);}
        else {sample.visible=true;visibleSamples++;visible.add(group.id);allVisible.add(group.id);}
      }
      directions.push({direction:axis.direction,candidateSamples,visibleSamples,blockedSamples,visibleFaceIds:groups.filter(g=>visible.has(g.id)).map(g=>g.id),blockedFaceIds:groups.filter(g=>blocked.has(g.id)).map(g=>g.id),coverageRatio:candidateSamples?visibleSamples/candidateSamples:null});
    }
    // Count each surface point once across all directions. One visible point
    // keeps the legacy face-level union visible, without hiding other points
    // on that same face whose eligible directions were all obstructed.
    const faceObservations=groups.map(group=>{
      budget.check();
      const sampledPoints=group.samples.length;
      const eligiblePoints=group.samples.filter(sample=>sample.eligible).length;
      const visiblePoints=group.samples.filter(sample=>sample.visible).length;
      return {faceId:group.id,sampledPoints,visiblePoints,unseenPoints:eligiblePoints-visiblePoints,eligiblePoints,noCandidatePoints:sampledPoints-eligiblePoints};
    });
    budget.check();sampling.completed=true;sampling.raysTested=budget.rays;sampling.triangleTests=budget.triangleTests;sampling.bvhNodes=budget.nodes;
    return {...base,status:'partial',directions,unseenFaceIds:groups.filter(g=>!allVisible.has(g.id)).map(g=>g.id),faceObservations};
  } catch(error) {
    sampling.raysTested=budget?.rays||0;sampling.triangleTests=budget?.triangleTests||0;
    sampling.reason=error instanceof ReviewStopped?error.reason:'unexpected_error';
    // Discard all unfinished direction findings, never publish them as clear.
    return {...base,status:'not_checked',limitations:[...base.limitations,error instanceof ReviewStopped?error.message:'方向采样计算失败，未产生可见性判断。']};
  }
}

module.exports={reviewDirections,DEFAULT_BUDGET,makeBudget,prepareTriangles,buildBVH};
