// English presentation built from structured geometry. Never modify an
// analysis, material, selected face, user note or file name to change language.
const fmt=n=>typeof n==='number'&&Number.isFinite(n)?Number(n.toFixed(3)):'—';
const mm=n=>typeof n==='number'&&Number.isFinite(n)?fmt(n)+' mm':'—';
const featureNames={'内凹曲面':'Concave surface','圆孔':'Bore','内圆弧':'Inside arc','外圆柱':'Cylinder','腔底':'Pocket floor','平面':'Plane','单折弯':'Single bend'};
const parts={'球头':'Ball tip','刃部':'Cutter','刀杆':'Shank','刀柄':'Holder'};
export const featureName=x=>featureNames[x]||x;
export const toolPart=x=>parts[x]||x;
export const approach=p=>p.direction==='斜向'?'Tilt ['+p.axis.map(fmt).join(', ')+']':p.direction;
export function trialText(p,original){
  if(!p.trial)return 'Approach from '+approach(p);
  const changes=[];
  if(p.tool.shank!==original.tool.shank)changes.push('Ø'+fmt(p.tool.shank)+' mm shank');
  if(p.tool.stickout!==original.tool.stickout)changes.push(mm(p.tool.stickout)+' stickout');
  return changes.join(', ');
}
export const basis=sim=>!sim?'':sim.type==='sheet'?
  (sim.checks[0]?'K = '+sim.checks[0].kFactor+' · V = '+mm(sim.checks[0].dieOpening):'Single-bend model'):
  sim.reference?'Sample cutters Ø6, 3, 2 and 0.8 mm. Bores use a matching flat-ended envelope. Each point can use a different approach.':
  'Uses the entered setup. Bores use a matching flat-ended envelope without the drill point.';
export const scope=sim=>sim?.type==='sheet'?
  'Symmetric bending at constant neutral length. Verify springback, tooling, press capacity and bend order.':
  'Straight approaches against the finished body mesh. Check complete toolpaths, stock, fixtures, rigidity and machine travel separately.';
const verdicts={
 '当前方案有干涉':'Tool interference','当前刀径不适用':'Tool diameter conflict','示例刀具受阻':'Sample tools blocked',
 '折弯或下料需复核':'Check forming or cutting','加工有风险':'Machining risks','可加工性待确认':'Needs review',
 '钣金初判可行':'Sheet metal looks feasible','加工初判可行':'Looks feasible'
};
export const verdictTitle=v=>verdicts[v?.title]||'Needs review';
const reasons={
 '直边或折弯范围未确认':'Could not verify both straight flanges and the bend extent.',
 '未可靠识别恒厚钣金':'Constant sheet thickness could not be verified.',
 '多折弯件需确认展开与折弯次序':'Verify the flat pattern and sequence for multiple bends.',
 '平板无需折弯':'Flat sheet. No bend is required.',
 '下模支点进入弯曲段，需核对模具。':'Die support reaches into the bend. Check the tooling.',
 '未确认折弯连接':'Bend connectivity is uncertain.',
 '未完成识别':'Feature detection incomplete.',
 '采样上限':'Sample limit reached.',
 '存在未完整验证的曲面或圆柱特征。':'Some curved or cylindrical features still need review.',
 '部分面未完成可见性或切向加工复核。':'Check visibility and side cutting on the remaining faces.',
 '型腔内锐角的清根方案待确认。':'Confirm how to finish the sharp pocket corners.',
 '孔轴向包络已试算，钻尖与排屑仍需核对。':'Check drill point clearance and chip removal.',
 '没有适用的采样目标':'No eligible sample points.',
 '无法完成网格与刀具校验':'Tool or mesh check incomplete.',
 time_budget:'Time limit reached.',triangle_budget:'Mesh limit reached.',intersection_budget:'Intersection limit reached.'
};
export const reasonText=x=>x?(reasons[x]||'Some checks are incomplete. Review the setup and coverage.'):'';
export function verdictReason(r){
  const v=r.feasibility,s=r.simulation;
  if(!v)return 'Review the available checks and confirm the process with your shop.';
  const warning=r.issues.find(i=>['critical','warning'].includes(i.severity));
  const n=s?.summary?.blocked;
  let reason=reasonText(s?.reason||v.reason);
  if(v.status==='preliminary'){
    reason=s?.type==='sheet'?reasonText(s.reason)||'No support loss detected in the sampled bend.':
      'Clear approaches at '+(s?.checks.length||0)+' sample points. Verify the full toolpath.';
  }else if(v.title==='示例刀具受阻'&&n)reason='No clear approach at '+n+' sampled point(s). Try another tool or process.';
  else if(warning&&v.status!=='unknown')reason=issueEnglish(warning,r).title;
  if(s?.status==='incomplete'&&v.status!=='unknown')reason+=' Coverage is incomplete.';
  return reason;
}
export function issueEnglish(i,r){
  const m=i.measured,t=i.threshold;
  const find=type=>r.features?.find(f=>f.type===type&&f.faceIds.some(id=>i.faceIds?.includes(id)))||{};
  const bore=find('cylindrical-hole'),pocket=find('rectangular-blind-pocket');
  const sheet=r.sheetMetalReview,th=sheet?.thickness;
  const ref=r.settings?.reviewMode==='supplier'?'Limit':'Guide';
  const feature=r.simulation?.checks?.[i.simulationIndex],p=feature?.poses?.[0];
  const make=(title,detail,action)=>({title,detail,action});
  if(p){
    const hit=p.firstHit||p.hit,alt=feature.poses.find(q=>q.status==='clear'&&q!==p);
    const part=toolPart(hit?.part);
    const prefix=featureName(feature.label)+' · ';
    const tool=(r.simulation.reference?'Sample ':'')+'Ø'+fmt(p.tool.diameter)+' mm · '+approach(p)+' · '+mm(p.tool.stickout)+' stickout';
    if(i.rule==='sim-margin')return make(prefix+'Check clearance',tool+'. Overlap is within mesh tolerance.','Verify the exact surface and cutter profile in CAM.');
    if(i.rule==='sim-extended')return make(prefix+'Longer reach needed',tool+' clears this point.','Check rigidity, chip removal and clamping at this stickout.');
    if(i.rule==='sim-tilt')return make(prefix+'Tilted approach',tool+' clears this point.','Verify workholding, axis travel and tool tilt.');
    const detail=tool+(p.firstHit?'\nFirst interference about '+mm(Number(hit.distanceToTarget.toFixed(2)))+' short of target.':
      hit?'\nOverlap with face '+hit.faceId+' ≈ '+mm(hit.overlap)+'.':'');
    const action=alt?(alt.trial?'Try '+trialText(alt,p):trialText(alt,p))+'. Local check clear. Verify rigidity and setup.':
      part==='Holder'?'Check stickout and rigidity. Try a slimmer holder or another setup.':
      part==='Shank'?'Try a relieved shank or another approach. Verify clamping.':
      'Try a smaller cutter or widen the entry if the design allows.';
    return make(prefix+(part||'Tool')+' interference',detail,action);
  }
  switch(i.rule){
    case 'sim-support':return make('Short flange loses support','First loss near '+fmt(feature?.firstLossAngle)+'° · Minimum margin '+mm(feature?.supportMargin),
      feature?.openingRange&&feature.openingRange.above<feature.openingRange.below?'Check '+feature.openingRange.above+' < V < '+feature.openingRange.below+' mm and verify the forming radius.':'Check the bend radius or extend the short flange.');
    case 'sheet-hole-near-bend':return make('Hole too close to bend','Edge clearance '+mm(m)+' · Guide ≥ '+mm(t),'Allow at least '+mm(t)+' to the bend tangent if possible, or drill after bending.');
    case 'sheet-bend-radius':return make('Small inside bend radius','R/t '+fmt(m)+' · Guide ≥ '+fmt(t)+' · Sheet '+mm(th),'Consider R'+fmt(t*th)+' mm or larger. Confirm grain direction, temper and tooling.');
    case 'sheet-hole-diameter':return make('Small hole for sheet thickness','Hole Ø'+fmt(find('sheet-metal-hole').diameter??m*th)+' mm · Sheet '+mm(th)+' · D/t '+fmt(m),'If possible, increase the diameter to '+mm(t*th)+' or discuss drilling after forming.');
    case 'sheet-thickness-inconsistent':return make('Inconsistent thickness','The measured intervals do not agree on a single gauge.','Check steps, local thickening and the intended stock.');
    case 'sheet-metal-candidate':return make('Partial sheet metal features','Only part of the body meets the constant-thickness criteria.','Verify the original sheet design and forming process.');
    case 'thin-planar-wall':return make('Thin wall','Wall '+mm(m)+' · '+ref+' ≥ '+mm(t),'Increase to '+mm(t)+' if function permits, or review support and operation order.');
    case 'hole-depth-ratio':return make('High hole depth ratio','Ø'+fmt(bore.diameter)+' × '+mm(bore.axialDepth)+' · L/D '+fmt(m)+' · '+ref+' ≤ '+fmt(t),'At this diameter, aim for a depth up to '+mm(bore.diameter*t)+'. For a through hole, consider drilling from both sides or deep-hole tooling.');
    case 'hole-tool-diameter':return make('Hole smaller than tool','Hole Ø'+fmt(m)+' mm · Minimum cutter Ø'+fmt(t)+' mm','Choose a smaller drill or confirm another process.');
    case 'hole-tool-reach':case 'pocket-tool-reach':return make('Insufficient tool reach','Depth '+mm(m)+' · Reach '+mm(t),'Verify effective reach, holder clearance and rigidity.');
    case 'hole-direction':return make('Hole axis misaligned','Tool axis angle '+fmt(m)+'° · Tolerance '+fmt(t)+'°','Reorient the part or consider an angled setup.');
    case 'hole-tool-confirmation':return make('Confirm drilling method','Hole Ø'+fmt(bore.diameter??m)+' mm · Cylindrical depth '+mm(bore.axialDepth),'Confirm drilling direction, drill point and tool length.');
    case 'pocket-depth-width':return make('Deep, narrow pocket','Width '+mm(pocket.width)+' · Depth '+mm(pocket.depth)+' · Ratio '+fmt(m),'Consider widening to '+mm(pocket.depth/t)+' or review tool reach and chip evacuation.');
    case 'pocket-tool-width':return make('Cutter wider than pocket','Width '+mm(m)+' · Minimum diameter '+mm(t),'Use a smaller cutter or widen the opening if possible.');
    case 'pocket-sharp-internal-corners':return make('Sharp inside corners','A standard end mill leaves a radius in the pocket corners.','Confirm the allowed radius, relief or a separate finishing operation.');
    case 'small-internal-radius':return make('Inside radius too small','Inside R'+fmt(m)+' · Tool R'+fmt(t)+' mm','Consider R'+fmt(t)+' mm or a smaller cutter. Check access again.');
    case 'internal-radius-tool-profile':return make('Verify tool profile','Concave cylindrical surface · R'+fmt(find('concave-cylindrical-surface').radius??m)+' mm','Confirm the cutter profile and approach with the shop.');
    case 'curved-surface-entry-review':return make('Restricted access to recess',fmt(m)+' concave samples are hidden from the six principal views.','Check the shank and holder along the actual path.');
    case 'curved-surface-tool-review':return make('Check curved surface','Local curvature alone does not establish tool access.','Review the surface finish, cutter shape and setup.');
    case 'direction-back-faces':return make('Back-facing surfaces',fmt(m)+' faces point away from the selected setup.','Review other orientations or a second setup.');
    case 'direction-sampled-occlusion':return make('Blocked sightlines',fmt(m)+' samples are obscured in the selected view.','Check side cutting and actual tool clearance.');
    case 'six-axis-sample-review':return make('Hidden samples',fmt(m)+' faces have no visible samples in the six principal views.','Check tangential cutting, drilling or tilted approaches.');
    default:return make('Review required',i.rule||'Unclassified feature','Check the measured geometry with the shop.');
  }
}
const coverageLabels={
 'STEP 与实体有效性':['STEP and solid validity','Valid topology and positive volume for the selected solid. Other bodies are excluded.'],
 '公差、粗糙度、螺纹与工艺':['Drawing requirements','Confirm tolerances, finish, threads and processes with the shop.'],
 '六向采样遮挡观察':['Six-direction visibility','Sampled sightlines only. Inspect tangential cutting separately.'],
 '刀头、刀杆与刀柄直线扫掠':['Tool and holder sweep','Local checks along straight approaches to the finished mesh.'],
 '加工方向':['Approach direction','Compare the setup with hole axes, normals and visible faces.'],
 '单折弯展开与支撑':['Flat length and support','One bend between rectangular flanges. Check actual die contact separately.'],
 '圆孔到折弯切线净距':['Hole to bend clearance','Distances to verified tangent edges of 90° bends.'],
 '圆柱孔与深径比':['Holes and depth ratios','Checks confirmed cylindrical walls, including compatible split faces. Verify drill points separately.'],
 '圆柱折弯':['Cylindrical bends','Uses paired inner and outer surfaces with tangent panels.'],
 '复杂曲面与未识别特征':['Complex surfaces','Inspect unclassified surfaces and feature connectivity manually.'],
 '小内圆角':['Inside radii','Diameter comparison applies to inside corners parallel to the selected tool axis.'],
 '展开与 K 因子':['Flat pattern and K-factor','Confirm the production bend allowance with the shop.'],
 '平面薄壁':['Wall thickness','Material samples between opposite parallel planes only.'],
 '开口矩形盲腔':['Rectangular blind pockets','Axis-aligned pockets with a flat floor and four straight walls.'],
 '异形孔与其它成形':['Noncircular holes and forms','Review slots, countersinks, embosses and formed features separately.'],
 '恒厚板识别':['Constant thickness','Check the material intervals between opposing trimmed planes.'],
 '折弯与孔比例':['Bend and hole ratios','Requires a reliable sheet thickness.'],
 '折弯模具与顺序':['Dies and sequence','Verify die geometry and operation order in forming software.'],
 '排样与折弯顺序':['Nesting and bend order','Confirm nesting and operation order separately.'],
 '曲面凹凸与进刀复核':['Curvature and access','Local curvature and visibility samples only.'],
 '板厚及一致性':['Thickness consistency','Review the dominant measured thickness and panel coverage.'],
 '模具碰撞、回弹与工艺':['Die interference and springback','Verify dies, springback and press capacity separately.'],
 '贯穿圆孔 D/t':['Through holes','Checks round through holes relative to thickness.'],
 '钣金几何识别':['Sheet recognition','Confirm thickness and bend geometry manually if detection is incomplete.']
};
export const checksForShop=[
 'Confirm critical dimensions, fits, datums and tolerances against the drawing.',
 'Specify surface finish, tool marks and appearance requirements.',
 'Define threads, usable depths, runout and any special tooling.',
 'Confirm clamp locations, setup sequence and support for thin walls.',
 'Choose stock, operations and the order of setups.',
 'Specify deburring, cleaning, coatings and heat treatment.',
 'Agree on gauges, sampling and the inspection report.'
];
export const noteLabels=['Tolerances','Surface finish','Threads and special processes','Workholding','Process plan','Deburring and finishing','Inspection'];
export const severity={critical:'Blocker',warning:'Risk',info:'Review'};
export const coverageState={checked:'Checked',passed:'Checked',partial:'Partial',warning:'Partial',manual:'Manual',not_checked:'Not checked',unsupported:'Not covered'};
export function coverageEnglish(r){
  return (r.coverage||[]).map(item=>{
    const [name,detail]=coverageLabels[item.name]||['Additional checks','Review details with the shop.'];
    return {...item,name,detail:item.status==='not_checked'?'Not verified. '+detail:detail};
  });
}
export function englishIssue(i,r){
  const {title,detail,action}=issueEnglish(i,r);
  return {...i,title,detail,suggestion:action};
}
export function englishEstimate(e){
  if(!e)return e;
  const lines={material:'Stock material',setup:'Programming and setup',machining:'Machining',inspection:'Basic inspection'};
  const drivers={
    stock:['Stock mass','kg/part','Includes stock allowance and nominal density.'],
    removal:['Removal volume','cm³/part','Stock volume less finished part volume.'],
    'removal-fraction':['Removal fraction','%','A rectangular blank can overstate waste for thin or bent parts.'],
    roughing:['Roughing time','min/part','Based on assumed material removal rates.'],
    machining:['Machining time','min/part','Includes handling, surfaces, and holes.'],
    preparation:['Programming and setup','min/batch','Once per batch.'],
    risk:['Risks to review','items','Verify special operations separately.']
  };
  const descriptions={stale:'Settings changed. Recheck before estimating.',manual_quote:'Resolve the tooling or process conflict before requesting a quote.',
    error:'Check quantity, stock allowance, setups and rates.',unavailable:'Estimate unavailable. Confirm material and geometry.',
    estimated:'Budget in CNY. Ask the shop to confirm the process and rates.'};
  const message=e.code==='SHEET_METAL_QUOTE_REQUIRED'?'Ask the shop to quote cutting, forming and finishing.':descriptions[e.status]||'Check estimate inputs.';
  return {...e,message,reason:e.reason?message:null,scope:'Selected body only',rounding:'Batch cost rounded outwards to cents.',
    manualQuoteReasons:e.needsManualQuote?['Ask the shop to verify the process and price.']:[],
    assumptions:e.code==='SHEET_METAL_QUOTE_REQUIRED'?[]:['Rectangular stock with the selected allowance. Rates and times are estimates.',
      'Programming and setup are shared across the batch. Inspection uses the same hourly rate.'],
    exclusions:['Excludes taxes, shipping, special tooling, finishing and full inspection.'],
    breakdown:(e.breakdown||[]).map(x=>({...x,label:lines[x.id]||x.id,detail:lines[x.id]||x.id})),
    drivers:(e.drivers||[]).map(x=>{const [label,unit,detail]=drivers[x.id]||[x.id,'',''];return {...x,label,unit,detail}})};
}
export function englishReport(r){
  if(!r)return r;
  const issues=(r.issues||[]).map(i=>englishIssue(i,r));
  const v=r.feasibility,sim=r.simulation;
  const display={language:'en',title:verdictTitle(v),reason:verdictReason(r),scope:scope(sim),basis:basis(sim),
    issues,coverage:coverageEnglish(r),shopChecklist:checksForShop,priceEstimate:englishEstimate(r.priceEstimate)};
  // Preserve the engine payload for consumers that depend on exact rule IDs
  // and raw measurements. Only the human-readable presentation is localized.
  return {...r,display,reportLanguage:'en'};
}
export function printEnglish(r,notes,date,estimate,image,escape){
  const d=englishReport(r).display,s=r.settings||{},sheet=s.process==='sheet_metal',st=r.stats||{},snap=r.solidWorksSnapshot;
  const table=rows=>'<table>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+escape(v??'—')+'</td>').join('')+'</tr>').join('')+'</table>';
  const dimensions=(st.dimensions||[]).join(' × '),sim=r.simulation,c=sim?.checks?.[0];
  const details=[['Process',sheet?'Sheet metal':'CNC'],['Material',s.material],['Body',r.selectedBody?(r.selectedBody.index+1)+' / '+r.selectedBody.count:'1'],
    ['Dimensions (mm)',dimensions],['Volume (mm³)',fmt(st.volume)],['Tooling and method',d.basis]];
  if(sheet)details.push(['Thickness',mm(r.sheetMetalReview?.thickness)],['Bends',r.sheetMetalReview?.bends?.length],['Developed length',mm(c?.flatLength)],['Minimum support margin',mm(c?.supportMargin)]);
  else details.push(['Approach',s.direction||'Sample directions'],['Minimum diameter',mm(s.minToolDiameter)],['Stickout',mm(s.maxToolLength)],['Flute length',mm(s.fluteLength)],['Shank / holder',mm(s.shankDiameter)+' / '+mm(s.holderDiameter)],['Wall threshold',mm(s.minWall)],['Maximum hole L/D',s.maxHoleRatio],['Samples',sim?.checks?.length]);
  if(snap)details.push(['SOLIDWORKS document',snap.title],['Configuration',snap.configuration],['Session revision',snap.generation]);
  const price=englishEstimate(estimate);
  const range=v=>v?'CNY '+fmt(v.low)+' – '+fmt(v.high):'—';
  return '<h1>DFM Review · '+escape(r.fileName)+'</h1><p>'+escape(date?.toLocaleString('en-US'))+'</p><h2>'+escape(d.title)+'</h2><p>'+escape(d.reason)+'</p><p>'+escape(d.scope)+' Confirm production requirements with the shop.</p>'+
    image+table(details)+'<h2>Findings</h2>'+d.issues.map(i=>'<div class="print-issue"><h3>'+escape(severity[i.severity])+' · '+escape(i.title)+'</h3><p>'+escape(i.detail)+'</p><p>'+escape(i.suggestion)+'</p><small>Faces '+escape((i.faceIds||[]).join(', '))+'</small></div>').join('')+
    '<h2>Coverage</h2>'+table(d.coverage.map(x=>[x.name,coverageState[x.status],x.detail]))+
    (price?'<h2>Budget estimate</h2><p>'+escape(price.message)+'</p>'+table([['Quantity',price.quantity],['Per part',range(price.unitPrice)],['Batch',range(price.batchPrice)],...price.breakdown.map(x=>[x.label,range({low:x.batchLow,high:x.batchHigh})])]):'')+
    '<h2>Shop checklist</h2>'+table(notes.map((n,i)=>[noteLabels[i],n||'Pending',checksForShop[i]]));
}
