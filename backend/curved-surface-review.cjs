/**
 * Local B-rep differential geometry review, independently implemented.
 * A curvature sign is accepted only after a trimmed-interior point and the
 * actual solid's material/void sides have both been checked. These finite
 * samples do not establish global concavity, tool clearance, or an undercut.
 */
const {performance}=require('node:perf_hooks');
const METHOD='修剪面内 UV 采样 + D1/D2 主曲率 + 实体材料内外验证 + 六向逐点遮挡观察';
const SCOPE='所选独立实体的非平面、非圆柱曲面；仅有限局部采样，不是完整曲面特征识别。';
const DEFAULT_BUDGET=Object.freeze({maxFaces:1200,maxSamples:12000,maxSamplesPerFace:9,maxMilliseconds:2500});
const TYPES=['Plane','Cylinder','Cone','Sphere','Torus','BezierSurface','BSplineSurface','SurfaceOfRevolution','SurfaceOfExtrusion','OffsetSurface','OtherSurface'];
const LABELS=['平面','圆柱面','锥面','球面','环面','贝塞尔曲面','B样条曲面','旋转曲面','拉伸曲面','偏置曲面','其它曲面'];
const LIMITATIONS=Object.freeze([
  '凹凸分类仅来自修剪面内有限局部微分采样；可能漏掉小区域、曲率变化、奇异点和未采样部分，不证明整张面的全局凹凸或倒扣。',
  '六向结果仅为坐标轴正面零半径射线观察；受遮挡采样点仍可能采用斜向、多轴或切向侧刃工艺，不能据此判定不能加工。',
  '没有验证真实刀具轮廓、刀尖圆角、刀柄、夹具、毛坯、切削路径或机床运动学；须结合工程图及 CAM 复核。',
  '材料侧验证失败、退化或不光滑位置保留未知；缺少完整六向逐点记录时进刀状态未知，不能从无预警推断可加工。',
]);
const xyz=p=>[p.X(),p.Y(),p.Z()];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const offset=(p,n,d)=>p.map((x,i)=>x+n[i]*d);
const dispose=(...items)=>items.forEach(item=>{try{item?.delete?.();}catch{}});
const rounded=value=>Number(value.toPrecision(10));
class Stopped extends Error{}
function boundsOf(mesh) {
  if(!mesh?.positions?.length)return null;
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<mesh.positions.length;i++){const axis=i%3;min[axis]=Math.min(min[axis],mesh.positions[i]);max[axis]=Math.max(max[axis],mesh.positions[i]);}
  return {min:min.map(rounded),max:max.map(rounded)};
}
function visibilityFor(review,id) {
  const axes=new Set(review?.directions?.map(item=>item.direction));
  const complete=review?.status==='partial'&&review.sampling?.completed===true&&['+X','-X','+Y','-Y','+Z','-Z'].every(axis=>axes?.has(axis));
  const record=complete&&review.faceObservations?.find(item=>item.faceId===id);
  const keys=['sampledPoints','visiblePoints','unseenPoints','eligiblePoints','noCandidatePoints'];
  if(!record||!keys.every(key=>Number.isInteger(record[key])&&record[key]>=0)||record.eligiblePoints!==record.visiblePoints+record.unseenPoints||record.sampledPoints!==record.eligiblePoints+record.noCandidatePoints)
    return {status:'unknown',sampledPoints:null,visiblePoints:null,unseenPoints:null,eligiblePoints:null,noCandidatePoints:null};
  return {status:'observed',...Object.fromEntries(keys.map(key=>[key,record[key]]))};
}
function analyzeCurvedSurfaces({oc,faces,classifier,directionReview,settings,scale,options={}}) {
  const out={status:'partial',method:METHOD,scope:SCOPE,faces:[],features:[],issues:[],limitations:[...LIMITATIONS]};
  const limits={...DEFAULT_BUDGET,...options},start=performance.now();let attempts=0;
  const stop=message=>{throw new Stopped(message);};
  const check=()=>{if(performance.now()-start>=limits.maxMilliseconds)stop('曲面采样超出耗时预算，本项未完成。');};
  try {
    if(Object.keys(DEFAULT_BUDGET).some(key=>!Number.isFinite(limits[key])||limits[key]<0))stop('曲面采样预算无效。');
    if(!Array.isArray(faces)||faces.length>limits.maxFaces)stop('曲面采样超过面数预算，本项未完成。');
    if(!oc||typeof classifier?.state!=='function')stop('曲面采样缺少几何内核或实体材料分类器。');
    check();
    const size=Number.isFinite(scale)&&scale>0?scale:1;
    const tol=Math.max(1e-8,Math.min(1e-6,size*1e-8));
    const delta=Math.max(tol*20,Math.min(.002,size*1e-5));
    const curvatureZero=1e-7/Math.max(1,size);
    const inside=oc.TopAbs_State.TopAbs_IN.value,outside=oc.TopAbs_State.TopAbs_OUT.value;
    for(const face of faces) {
      check();
      if(face.type===0||face.type===1)continue;
      if(limits.maxSamplesPerFace===0)stop('曲面每面采样预算为零，本项未完成。');
      let adaptor;
      const record={faceId:face.id,surfaceType:TYPES[face.type]||'OtherSurface',classification:'unknown',validSamples:0,concaveSamples:0,convexSamples:0,mixedSamples:0,unknownSamples:0,bounds:boundsOf(face.mesh),confidence:'unknown',sampling:{attempted:0,trimmedInterior:0,materialValidated:0,failed:0},curvature:null,visibility:visibilityFor(directionReview,face.id),samples:[],reason:''};
      try {
        adaptor=new oc.BRepAdaptor_Surface_2(face.face,true);
        const uv=[adaptor.FirstUParameter(),adaptor.LastUParameter(),adaptor.FirstVParameter(),adaptor.LastVParameter()];
        if(!uv.every(Number.isFinite)||uv[1]<=uv[0]||uv[3]<=uv[2])throw new Error('曲面参数域无效或无界。');
        // Dispersed interior locations; a second grid handles heavily trimmed
        // patches. A failed pole/continuity sample never invalidates its peers.
        const fractions=[[.5,.5],[.2,.2],[.8,.8],[.2,.8],[.8,.2],[.5,.2],[.2,.5],[.5,.8],[.8,.5]];
        for(const u of [.1,.3,.7,.9])for(const v of [.1,.3,.7,.9])fractions.push([u,v]);
        for(const [fu,fv] of fractions) {
          check();
          if(record.validSamples>=limits.maxSamplesPerFace)break;
          if(attempts>=limits.maxSamples)stop('曲面采样超过总采样预算，本项未完成。');
          attempts++;record.sampling.attempted++;
          let p,du,dv,duu,dvv,duv,trim;
          try {
            p=new oc.gp_Pnt_1();du=new oc.gp_Vec_1();dv=new oc.gp_Vec_1();duu=new oc.gp_Vec_1();dvv=new oc.gp_Vec_1();duv=new oc.gp_Vec_1();
            const u=uv[0]+(uv[1]-uv[0])*fu,v=uv[2]+(uv[3]-uv[2])*fv;
            adaptor.D2(u,v,p,du,dv,duu,dvv,duv);
            trim=new oc.BRepClass_FaceClassifier_4(face.face,p,tol);
            if(trim.State().value!==inside)continue;
            record.sampling.trimmedInterior++;
            const point=xyz(p),a=xyz(du),b=xyz(dv),normal=cross(a,b),length=Math.hypot(...normal);
            const E=dot(a,a),F=dot(a,b),G=dot(b,b),det=E*G-F*F;
            if(!Number.isFinite(length)||length<1e-15||det<=E*G*1e-12)throw new Error('退化曲面参数位置。');
            let n=normal.map(value=>value/length);
            let material=false,materialOffset=null;
            for(const distance of [delta,delta*.25]) {
              const positive=classifier.state(offset(point,n,distance),tol),negative=classifier.state(offset(point,n,-distance),tol);
              if(positive===outside&&negative===inside){material=true;materialOffset=distance;break;}
              if(positive===inside&&negative===outside){n=n.map(value=>-value);material=true;materialOffset=distance;break;}
            }
            if(!material)throw new Error('无法可靠验证法向两侧的材料与空域。');
            record.sampling.materialValidated++;
            const e=dot(n,xyz(duu)),f=dot(n,xyz(duv)),g=dot(n,xyz(dvv));
            const H=(e*G-2*f*F+g*E)/(2*det),K=(e*g-f*f)/det;
            const root=Math.sqrt(Math.max(0,H*H-K)),principal=[H-root,H+root];
            if(!principal.every(Number.isFinite))throw new Error('主曲率无效。');
            const positive=principal.some(k=>k>curvatureZero),negative=principal.some(k=>k< -curvatureZero);
            const classification=positive&&negative?'mixed':positive?'concave':negative?'convex':'unknown';
            record.validSamples++;
            if(classification==='concave')record.concaveSamples++;
            else if(classification==='convex')record.convexSamples++;
            else if(classification==='mixed')record.mixedSamples++;
            else record.unknownSamples++;
            record.samples.push({point:point.map(rounded),normal:n.map(rounded),principalCurvatures:principal.map(rounded),classification,material:{normalSide:'OUT',oppositeSide:'IN'},offset:materialOffset});
          } catch(error) {
            if(error instanceof Stopped)throw error;
            record.sampling.failed++;record.unknownSamples++;
          } finally {dispose(trim,p,du,dv,duu,dvv,duv);}
        }
        const {concaveSamples:c,convexSamples:v,mixedSamples:m}=record;
        if(m>0||(c>0&&v>0))record.classification='mixed';
        else if(c>=2)record.classification='concave';
        else if(v>=2)record.classification='convex';
        if(record.classification!=='unknown')record.confidence='local-samples';
        const curvatures=record.samples.flatMap(sample=>sample.principalCurvatures);
        if(curvatures.length)record.curvature={min:Math.min(...curvatures),max:Math.max(...curvatures)};
      } catch(error) {
        if(error instanceof Stopped)throw error;
        record.reason=`局部采样未完成：${String(error.message||error).slice(0,180)}`;
      } finally {dispose(adaptor);}
      check();
      if(!record.reason)record.reason=record.classification==='unknown'?'有效曲率或材料侧证据不足，需人工确认。':`仅 ${record.validSamples} 个有效局部采样的分类，不代表全曲面或刀具可达性。`;
      out.faces.push(record);
      const feature={type:'sampled-curved-surface',faceIds:[face.id],surfaceType:record.surfaceType,classification:record.classification,validSamples:record.validSamples,concaveSamples:record.concaveSamples,convexSamples:record.convexSamples,mixedSamples:record.mixedSamples,unknownSamples:record.unknownSamples,visibility:{...record.visibility}};
      out.features.push(feature);
      const label=LABELS[face.type]||'曲面',visibility=record.visibility;
      const issue=(rule,severity,title,detail,measured,suggestion)=>out.issues.push({rule,severity,title,detail,measured,threshold:null,suggestion,faceIds:[face.id]});
      if(record.classification==='concave'&&visibility.status==='observed'&&visibility.unseenPoints>0) {
        issue('curved-surface-entry-review','warning','内凹曲面进刀需工艺复核',`面 ${face.id}（${label}）检测到局部内凹；${visibility.unseenPoints} 个采样点在六个坐标轴的正面射线中均未见。可能涉及受遮挡区域、侧刃或斜向工艺；未验证真实刀具轮廓、刀柄及夹具，不是不能加工或倒扣的判定。`,visibility.unseenPoints,'定位内凹区域，与供应商确认实际进刀姿态、侧刃或特殊刀具方案，并在 CAM 中验证刀具、刀柄和夹具碰撞。');
      } else {
        const kind=record.classification==='concave'?'内凹':record.classification==='convex'?'外凸':record.classification==='mixed'?'凹凸混合':'凹凸未知';
        issue('curved-surface-tool-review','info',record.classification==='unknown'?'曲面凹凸及刀具轮廓待确认':'曲面刀具轮廓需确认',`面 ${face.id}（${label}）局部采样为${kind}，有效采样 ${record.validSamples} 个。${visibility.status==='unknown'?'缺少完整六向逐点记录，进刀状态未知。':'六向记录仅作几何观察，未进行刀具扫掠。'}请结合功能面要求确认刀尖圆角、刀具轮廓与加工工艺。`,null,'结合工程图、表面质量和供应商工艺确认球刀、圆鼻刀或成形刀等合适轮廓，使用 CAM 验证实际路径；不要仅凭局部曲率推断主刀径。');
      }
    }
    return out;
  } catch(error) {
    return {...out,status:'not_checked',faces:[],features:[],issues:[],limitations:[String(error.message||error).slice(0,220),...LIMITATIONS]};
  }
}
module.exports={analyzeCurvedSurfaces,DEFAULT_BUDGET,LIMITATIONS,METHOD};
