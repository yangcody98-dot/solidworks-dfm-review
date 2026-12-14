import {languageControl,englishText} from './language.js';
import * as EN from './english-report.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createBodyReviews, queueBodyReviews, updateBodyReview, isBodyReviewCurrent, summarizeBodyReviews } from './body-review.js';
import { deriveReviewStatus, orderedReviewIssues } from './review-status.js';
import { createPricePanel } from './price-panel.js';
import { createSwBridge } from './sw-bridge.js';

let english=false,lastReviewError=null;
const $ = (id) => document.getElementById(id);
const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon = (name, cls = '') => `<svg${cls ? ` class="${cls}"` : ''} aria-hidden="true"><use href="#i-${name}"/></svg>`;
const severityLabels = { critical: '加工障碍', warning: '工艺风险', info: '待复核提示' };
const palette = { base: 0xa7b4a0, critical: 0xe53935, warning: 0xe53935, info: 0x92abb5, selected: 0x648bea };
const state = { examples: [], source: null, file: null, swModel:null, bodyIndex: null, bodyCount: null, bodies: [], checkedBodies: new Set(), bodyReviews: new Map(), batch: null, result: null, resultSourceKey: null, selectedIssue: null, selectedFace: null, selectedObservation: null, observationFaceIds: [], filter: 'priority', busy: false, dirty: false, analyzedAt: null, renderer: null, faceMeshes: [], edges: [], wireframe: false, section: false };
const confirmationFields = [
  {id:'confirmTolerance',key:'tolerance',label:'公差要求'},
  {id:'confirmFinish',key:'surfaceFinish',label:'表面粗糙度'},
  {id:'confirmThread',key:'threadsAndProcesses',label:'螺纹与特殊工艺'},
  {id:'confirmFixture',key:'fixturing',label:'装夹与设备'},
  {id:'confirmProcess',key:'processRoute',label:'工艺路线'},
  {id:'confirmDeburr',key:'deburringCleaningPostProcessing',label:'去毛刺、清洁与后处理'},
  {id:'confirmInspection',key:'inspection',label:'检验要求'},
];
const noteFieldIds = confirmationFields.map(field=>field.id);
const observationDirections = ['+X','-X','+Y','-Y','+Z','-Z'];
function sourceKey(bodyIndex = state.bodyIndex) {
  if (!state.source) return null;
  if(state.source==='solidworks') {
    const model=state.swModel;
    if(!model?.documentIdentity||model.generation==null)return null;
    const key=`solidworks:${JSON.stringify([model.documentIdentity,model.generation])}`;
    return bodyIndex==null?key:`${key}:body:${bodyIndex}`;
  }
  const key = state.source === 'upload'
    ? `upload:${state.file.name}:${state.file.size}:${state.file.lastModified}`
    : `sample:${state.source}`;
  return bodyIndex == null ? key : `${key}:body:${bodyIndex}`;
}
function noteStorageKey() { const key = sourceKey(); return key ? `zhiqian-manufacturer-notes:v2:${key}` : null; }
function saveNotes() {
  const key = noteStorageKey();
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(Object.fromEntries(noteFieldIds.map(id => [id,$(id).value])))); } catch { /* Storage is optional. */ }
}
function loadNotes() {
  let notes = {};
  try { const key = noteStorageKey(); if (key) notes = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { /* A fresh part starts empty. */ }
  for (const id of noteFieldIds) $(id).value = typeof notes[id] === 'string' ? notes[id] : '';
  renderConfirmationStatus();
}
function switchSource(source, file = null, swModel = null) {
  saveNotes();
  state.source = source; state.file = file; state.swModel=source==='solidworks'?swModel:null;
  state.bodyIndex = null; state.bodyCount = null; state.bodies = []; state.checkedBodies = new Set(); state.bodyReviews = new Map(); state.batch = null;
  $('bodySelection').classList.add('hidden');
  $('bodyChecklist').innerHTML = ''; $('batchReview').classList.add('hidden');
  loadNotes();
  clearReview();
  renderBodyReviews();
}
function updateExportAvailability() {
  const disabled = state.busy || !state.result || state.resultSourceKey !== sourceKey() || (state.source==='solidworks' && state.dirty);
  $('exportButton').disabled = disabled; $('printButton').disabled = disabled;
  $('exportBodyBatch').disabled = state.busy || ![...state.bodyReviews.values()].some(entry => ['success','error'].includes(entry.status));
}
let scene, camera, controls, modelRoot, grid, bounds, modelCenter, modelSize, clippingPlane;
let activeProgress, toastTimeout, downPoint, pricing, swBridge;
let analysisEpoch=0;
let swPage='review', swEditing=false, isolated=false, markerPoint=null, pendingFrame=0;
const faceFindings=new Map();
let materialProcess='cnc';
const processMaterials=new Map();

function canAnalyzeSw() {
  return !!(swBridge?.enabled&&swBridge.ready&&state.swModel?.hasActivePart&&state.swModel?.isPart&&sourceKey(null));
}
function updateSwHostUi() {
  const enabled=!!swBridge?.enabled;
  document.body.classList.toggle('sw-host',enabled);
  $('swActiveModel').classList.toggle('hidden',!enabled);
  if(!enabled)return;
  const model=state.swModel;
  $('pageTitle').textContent='当前零件审图';$('pageIntro').textContent='选择工艺与材料，检查当前零件。';
  $('workspaceLabel').textContent='零件审图 0.12';
  $('swDocumentName').textContent=model?.fileName||model?.title||(english?'Waiting for a part':'等待活动零件');
  $('swDocumentName').title=$('swDocumentName').textContent;
  $('swModelConfiguration').textContent=model?.configuration?(english?'Config · ':'配置：')+model.configuration:'';
  $('swModelConfiguration').title=$('swModelConfiguration').textContent;
  $('swModelConfiguration').classList.toggle('hidden',!model?.configuration);
  $('swModelStatus').textContent=!swBridge.ready?'正在连接 SolidWorks…':canAnalyzeSw()?'':model?.title&&!model?.isPart?'请切换到零件文档后检查。':'请在 SW 中打开零件。';
  $('connectionStatus').className=`connection ${swBridge.ready?'online':'offline'}`;
  $('connectionStatus').innerHTML=`<i></i> ${swBridge.ready?'已连接':'等待 SW'}`;
}
function applySwModel(message,changed=false) {
  const nested=message.model&&typeof message.model==='object'?message.model:{};
  const model={...nested};
  for(const key of ['generation','documentIdentity','title','fileName','configuration','hasActivePart','isPart'])
    if(message[key]!==undefined)model[key]=message[key];
  const different=state.source!=='solidworks'||model.documentIdentity!==state.swModel?.documentIdentity||model.generation!==state.swModel?.generation;
  if(!changed&&!different){state.swModel=model;updateSwHostUi();renderBodyReviews();return;}
  // Invalidate continuations before clearing state. In particular, an old
  // batch finally block must not restore bodies from another document.
  analysisEpoch++;
  if(state.batch)state.batch.stopRequested=true;
  switchSource('solidworks',null,model);
  setBusy(false);
  updateSwHostUi();
  if(changed){
    $('summaryTitle').textContent='模型已变更，待重新检查';
    $('summaryText').textContent='上次结果已清除，材料与加工方式已保留。';
    $('reportDetails').open=false;
    $('toast').classList.add('hidden');
    window.scrollTo?.(0,0);
  }
}
function initializeSwHost() {
  swBridge=createSwBridge({onReady:message=>applySwModel(message),onModelChanged:message=>applySwModel(message,true)});
  if(!swBridge.enabled)return false;
  document.querySelector('.topbar-right')?.append?.($('reportDetails'));
  if(state.source!=='solidworks')switchSource('solidworks');
  updateSwHostUi();renderBodyReviews();
  window.addEventListener('pagehide',()=>swBridge.dispose(),{once:true});
  return true;
}

function currentProcess() { return $('process').value; }
function syncSwLayout() {
  if(!swBridge?.enabled)return;
  const report=state.result, valid=!!report&&!state.dirty;
  const multi=state.bodyCount>1;
  const flags={'sw-result':valid,'sw-stale':state.dirty,'sw-editing':swEditing,'sw-multi':multi,
    'sw-working':state.busy,'sw-sheet':report?.settings?.process==='sheet_metal'};
  for(const [name,on] of Object.entries(flags))document.body.classList.toggle(name,!!on);
  for(const tab of document.querySelectorAll('[data-sw-page]')){
    const active=swPage===tab.dataset.swPage;
    tab.setAttribute('aria-pressed',String(active));
    document.body.classList.toggle('sw-page-'+tab.dataset.swPage,active);
  }
  $('swEdit').setAttribute('aria-expanded',String(swEditing));
  $('swEdit').title=swEditing?'收起检查条件':'修改工艺、材料和检查条件';
  $('swRepeat').disabled=state.busy||!canAnalyzeSw();
  if(!valid)return;
  const count=report.issues.filter(i=>matchesIssueFilter(i,'priority')).length;
  $('swRiskCount').textContent=count?String(count):'';
  const process=report.settings?.process==='sheet_metal'?(english?'Sheet':'钣金'):'CNC';
  const mode=resultMode(report)==='supplier'?(english?' · Shop':' · 厂家参数'):'';
  $('swConditions').textContent=process+' · '+($('material').selectedOptions?.[0]?.textContent||report.settings?.material||'')+mode;
  if(multi){
    const signature=settingsSignature();
    $('swBody').innerHTML=state.bodies.map(body=>{
      const index=Number(body.index), entry=state.bodyReviews.get(index);
      const ok=entry?.status==='success'&&isBodyReviewCurrent(entry,signature);
      const risk=ok?entry.result.issues.filter(i=>matchesIssueFilter(i,'priority')).length:0;
      const status=ok&&english?EN.verdictTitle(entry.result.feasibility):ok?(entry.result.feasibility?.title||(risk?risk+' 项重点':'待复核')):bodyStatus(entry,signature);
      return `<option value="${index}" ${index===state.bodyIndex?'selected':''}>${escapeHtml(bodyLabel(body.name,index))} · ${escapeHtml(english?englishText(status):status)}</option>`;
    }).join('');
    $('swRepeat').disabled=state.busy||!state.checkedBodies.size;
    $('swRepeat').textContent='检查勾选 ('+state.checkedBodies.size+')';
  }else $('swRepeat').textContent='重新检查';
}
function showSwPage(page){
  if(page!=='review')closeSimulation();
  if(!swBridge?.enabled)return;
  swPage=page;swEditing=false;
  $('reportDetails').open=false;
  syncSwLayout();
  window.scrollTo?.(0,0);
  if(page==='review'){resizeViewer();requestDraw();}
}
function selectFirstFinding(report){
  const ordered=orderedReviewIssues(report.issues);
  const first=ordered.find(i=>matchesIssueFilter(i,'priority')&&i.faceIds?.length)
    ||ordered.find(i=>matchesIssueFilter(i,'priority'));
  if(first)selectIssue(first.id);
  if(swBridge?.enabled){
    $('advancedDetails').open=false;
    $('toast').classList.add('hidden');
    showSwPage('review');
    if(first)revealSwFinding(first);
    else renderSwFinding();
  }
}
function swIssues(){
  const all=orderedReviewIssues(state.result?.issues);
  const current=all.find(i=>String(i.id)===String(state.selectedIssue));
  return current?.severity==='info'?all.filter(i=>i.severity==='info'):all.filter(i=>matchesIssueFilter(i,'priority'));
}
function swAdvice(issue,report){
  if(english)return EN.issueEnglish(issue,report).action;
  const f=type=>report.features?.find(ft=>ft.type===type&&ft.faceIds?.some(id=>issue.faceIds?.includes(id)));
  const limit=issue.threshold;
  const mm=value=>number(value,3)+' mm';
  if(!Number.isFinite(limit))return issueCopy(issue).action;
  switch(issue.rule){
    case 'sheet-bend-radius':
    case 'sheet-hole-diameter':{
      const t=report.sheetMetalReview?.thickness;
      if(!(t>0))break;
      return issue.rule==='sheet-bend-radius'
        ?`可考虑把内半径增至 ${mm(limit*t)}，再向厂家核对材料和模具。`
        :`若配合允许，可把孔径增至 ${mm(limit*t)}。孔径需保留时，向厂家确认后钻孔。`;
    }
    case 'sheet-hole-near-bend':return `若配合允许，将孔边移到距折弯切线至少 ${mm(limit)} 处，或确认折弯后钻孔。`;
    case 'thin-planar-wall':return `功能允许时可增厚至 ${mm(limit)}，否则请厂家核对支撑方式。`;
    case 'hole-depth-ratio':{
      const hole=f('cylindrical-hole');
      if(!hole?.diameter)break;
      return `孔径不变时，参考深度不超过 ${mm(hole.diameter*limit)}。若需贯穿，请确认双面钻或深孔工艺。`;
    }
    case 'pocket-depth-width':{
      const pocket=f('rectangular-blind-pocket');
      if(!pocket?.depth||limit<=0)break;
      return `深度不变时可将短边加宽至 ${mm(pocket.depth/limit)}，或请厂家核对刀具伸出和排屑。`;
    }
    case 'small-internal-radius':return `按所填刀具可考虑增大内圆角至 R${number(limit,3)}，或确认更小的刀具。`;
  }
  return issueCopy(issue).action;
}
function stepFinding(delta){
  const items=swIssues();
  if(!items.length)return;
  const index=items.findIndex(i=>String(i.id)===String(state.selectedIssue));
  const next=items[index<0?0:(index+delta+items.length)%items.length];
  selectIssue(next.id);
  revealSwFinding(next);
}
function swMeasurement(issue,report){
  if(english)return EN.issueEnglish(issue,report).detail;
  const fmt=v=>number(v,3);
  const feature=type=>report.features?.find(f=>f.type===type&&f.faceIds?.some(id=>issue.faceIds?.includes(id)));
  const ref=report.settings?.reviewMode==='supplier'?'设定':'参考';
  const m=issue.measured,t=issue.threshold;
  switch(issue.rule){
    case 'hole-depth-ratio':{
      const f=feature('cylindrical-hole');
      return (f?`孔径 ${fmt(f.diameter)} mm · 深 ${fmt(f.axialDepth)} mm\n`:'')+`深径比 ${fmt(m)} · ${ref}上限 ${fmt(t)}`;
    }
    case 'thin-planar-wall':return `壁厚 ${fmt(m)} mm · ${ref}下限 ${fmt(t)} mm`;
    case 'small-internal-radius':return `内圆角 R${fmt(m)} · 刀具半径 ${fmt(t)} mm`;
    case 'hole-tool-diameter':return `孔径 ${fmt(m)} mm · 最小刀径 ${fmt(t)} mm`;
    case 'hole-direction':return `与刀轴夹角 ${fmt(m)}° · 容差 ${fmt(t)}°`;
    case 'pocket-tool-width':return `腔宽 ${fmt(m)} mm · 最小刀径 ${fmt(t)} mm`;
    case 'pocket-tool-reach':case 'hole-tool-reach':return `深度 ${fmt(m)} mm · 有效刀长 ${fmt(t)} mm`;
    case 'pocket-depth-width':{
      const f=feature('rectangular-blind-pocket');
      return (f?`短边 ${fmt(f.width)} mm · 深 ${fmt(f.depth)} mm\n`:'')+`深宽比 ${fmt(m)} · 参考上限 ${fmt(t)}`;
    }
    case 'sheet-hole-near-bend':return `孔边净距 ${fmt(m)} mm · 参考下限 ${fmt(t)} mm`;
    case 'sheet-bend-radius':case 'sheet-hole-diameter':{
      const bend=issue.rule==='sheet-bend-radius',f=feature(bend?'sheet-metal-bend':'sheet-metal-hole');
      const value=bend?f?.innerRadius:f?.diameter, thickness=f?.thickness??report.sheetMetalReview?.thickness;
      if(!Number.isFinite(value)||!Number.isFinite(thickness))return `${bend?'R/t':'D/t'} ${fmt(m)} · 参考下限 ${fmt(t)}`;
      return `${bend?'内半径':'孔径'} ${fmt(value)} mm · 板厚 ${fmt(thickness)} mm\n参考下限 ${fmt(t*thickness)} mm`;
    }
    case 'curved-surface-entry-review':return `内凹曲面上有 ${fmt(m)} 个采样点在六向观察中均被遮挡。`;
    default:return issueCopy(issue).detail;
  }
}
function renderSwFinding(){
  if(!swBridge?.enabled||!state.result)return;
  const report=state.result,items=swIssues();
  const index=items.findIndex(i=>String(i.id)===String(state.selectedIssue)),issue=items[index];
  const copy=issue&&issueCopy(issue);
  const invalid=report.stats?.valid===false;
  const canLocate=!!(state.renderer&&issue?.faceIds?.length&&state.faceMeshes.length);
  const secondary=issue?.severity==='info';
  $('swFinding').setAttribute('data-tone',(issue&&!secondary)||invalid?'risk':'note');
  $('swSeverity').textContent=issue?severityLabels[issue.severity]:invalid?'几何异常':items.length?'重点问题':'几何预检';
  $('swPosition').textContent=issue?`${index+1} / ${items.length}`:'';
  $('swArrows').hidden=items.length<2;
  $('swFindingTitle').textContent=copy?.title||$('summaryTitle').textContent;
  $('swMeasure').textContent=issue?swMeasurement(issue,report):items.length?'点下方查看重点问题，或在模型上点选红色区域。':$('summaryText').textContent;
  $('swAction').textContent=issue?swAdvice(issue,report):'';
  if(state.selectedObservation){
    $('swFindingTitle').textContent=state.selectedObservation+' 方向采样';
    $('swMeasure').textContent=$('directionSelectionText').textContent;
    $('swArrows').hidden=true;
  }
  $('swLocate').hidden=!canLocate;
  $('swLocate').setAttribute('aria-pressed',String(isolated));
  $('swLocateText').textContent=isolated?'显示整件':'透视定位';
  $('swDetails').textContent=issue?'检测详情':items.length?'查看重点问题':report.issues.length?`查看 ${report.issues.length} 项待复核记录`:'查看检查范围';
}
function currentMode() { return currentProcess()==='sheet_metal'?'general':$('reviewMode').value; }
function resultMode(result) { return result?.reviewContext?.mode || result?.settings?.reviewMode || null; }
function modeLabel(mode) { return mode === 'general' ? '通用参考预检 · 厂家能力待确认' : mode === 'supplier' ? '按厂家参数审查 · 结果受已填条件限制' : '审查条件未标明 · 请重新运行'; }
function modeSettingsNote() { return currentProcess()==='sheet_metal'?'自动识别板厚与折弯，工艺仍需厂家确认。':currentMode() === 'general' ? '参数不清楚，也可以先检查。' : '按已填厂家条件检查。'; }
function revealElement(element) {
  for(let parent=element;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
}
function openPanel(id) {
  if(swBridge?.enabled && ['coveragePanel','directionReviewPanel','modelStatsDetails','confirmationPanel'].includes(id))showSwPage('more');
  const panel=$(id);if(!panel)return;
  revealElement(panel);panel.scrollIntoView({behavior:'smooth',block:'start'});
}
function updateModeUi() {
  const sheet=currentProcess()==='sheet_metal';
  const allowed=sheet?['6061','304','5052','SPCC']:['6061','304','POM'];
  for(const option of $('material').options)option.disabled=!allowed.includes(option.value);
  if(!allowed.includes($('material').value))$('material').value=sheet?'5052':'6061';
  $('advancedDetails').classList.toggle('hidden',sheet);
  $('bendSettings').classList.toggle('hidden',!sheet);
  $('materialHint').innerHTML='<span class="material-swatch"></span>'+ (sheet?({'6061':'材料状态与轧向需确认，板厚由模型识别','5052':'常用铝板，牌号与状态需确认','SPCC':'冷轧钢板，表面处理另行确认','304':'不锈钢板，折弯回弹需确认'}[$('material').value]):({'6061':'通用铝合金 · 适用于切削件','304':'奥氏体不锈钢 · 注意加工硬化','POM':'工程塑料 · 注意夹持变形'}[$('material').value])||'');
  const general = currentMode() === 'general';
  $('generalModeInfo').classList.toggle('hidden', !general); $('supplierSettings').classList.toggle('hidden', general);
  $('supplierSettings').querySelectorAll('input,select').forEach(x => x.disabled = state.busy || general);
  if (!state.result) { $('settingsNote').textContent = modeSettingsNote(); $('reviewModeBannerText').textContent = sheet?'钣金预检':general?'通用预检':'按厂家条件检查'; }
}
function displayCondition(value, unit = '') { return value == null ? '待厂家确认' : `${valueText(value)}${unit ? ` ${unit}` : ''}`; }
function safeReferenceLinks(references, printed = false) {
  return (Array.isArray(references) ? references : []).map(reference => {
    try {
      const url = new URL(reference.url);
      if (!['http:','https:'].includes(url.protocol)) return '';
      return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(reference.title || url.hostname)}</a>${printed ? ` <span class="print-meta">${escapeHtml(url.href)}</span>` : ''}`;
    } catch { return ''; }
  }).filter(Boolean).join(printed ? '<br>' : '');
}
function renderReviewContext() {
  const r = state.result, mode = resultMode(r), s = r.settings || {}, context = r.reviewContext || {};
  const sheet=s.process==='sheet_metal', review=r.sheetMetalReview;
  $('sheetMetalSummary').classList.toggle('hidden',!sheet);
  $('directionReviewPanel').classList.toggle('hidden',sheet);
  if(sheet){
    $('sheetRecognition').setAttribute('data-identified',String(review?.status==='identified'));
    $('reviewModeBannerText').textContent='钣金几何预检';
    $('sheetRecognition').textContent=({identified:'已识别恒厚钣金特征',candidate:'识别到局部钣金特征',unrecognized:'未可靠识别为恒厚钣金',not_checked:'钣金识别未完成'}[review?.status]||'钣金特征待复核');
    $('sheetThickness').textContent=Number.isFinite(review?.thickness)?`${number(review.thickness,2)} mm`:'待确认';
    $('sheetBends').textContent=String(review?.bends?.length||0)+' 处';
    $('sheetHoles').textContent=String(review?.holes?.length||0)+' 个';
    $('sheetRecognitionNote').textContent=review?.status==='identified'?'仅已识别几何；展开与模具碰撞需另行确认。':'存在未识别或未覆盖区域，请结合检查范围复核。';
    if(english)return englishContext(r);
    $('reviewContextPanel').innerHTML=`<strong>${escapeHtml(context.label)}</strong><p>${escapeHtml(context.thresholdBasis)}</p><ul>${(context.pendingConfirmations||[]).map(item=>`<li>${escapeHtml(item)}</li>`).join('')}</ul>${safeReferenceLinks(context.references)}`;
    $('reviewContextPanel').classList.remove('hidden');return;
  }
  $('reviewModeBannerText').textContent = mode==='general'?'通用预检':'按厂家条件检查';
  const general = mode === 'general';
  if(english)return englishContext(r);
  const thresholdLabel = general ? '实际采用的通用参考值' : '本次实际采用的参数';
  const thresholds = general
    ? `薄壁参考 ${displayCondition(s.minWall,'mm')}；孔深径比参考 ${displayCondition(s.maxHoleRatio)}；已识别矩形盲腔深宽比参考 ${displayCondition(r.pocketReview?.referenceDepthWidthRatio)}。参考值用于提示风险，不是设备极限。刀径、刀长与装夹方向待厂家确认。`
    : `最小刀径 ${displayCondition(s.minToolDiameter,'mm')}；薄壁阈值 ${displayCondition(s.minWall,'mm')}；孔深径比 ${displayCondition(s.maxHoleRatio)}；最大刀具伸出 ${displayCondition(s.maxToolLength,'mm')}；方向 ${displayCondition(s.direction)}。`;
  const pending = Array.isArray(context.pendingConfirmations) ? context.pendingConfirmations : [];
  const links = safeReferenceLinks(context.references);
  $('reviewContextPanel').innerHTML = `<strong>${escapeHtml(context.label || modeLabel(mode))}</strong>${context.thresholdBasis ? `<p>${escapeHtml(valueText(context.thresholdBasis))}</p>` : ''}<p><span>${thresholdLabel}：</span>${escapeHtml(thresholds)}</p>${pending.length ? `<div class="context-pending"><span>仍需加工方确认</span><ul>${pending.map(x => `<li>${escapeHtml(valueText(x))}</li>`).join('')}</ul></div>` : ''}${links ? `<div class="reference-links"><span>参考依据</span>${links}</div>` : ''}`;
  $('reviewContextPanel').classList.remove('hidden');
}
function renderReviewStatus() {
  const status=deriveReviewStatus(state.result);
  if(english){
    status.title=status.badge=state.result.stats?.valid===false?'Repair geometry':EN.verdictTitle(state.result.feasibility);
    status.summary=EN.verdictReason(state.result);
  }
  $('modelBadge').className=`model-badge ${status.tone==='critical'?'blockers':status.tone==='attention'?'has-risk':'limited-checks'}`;
  $('modelBadge').innerHTML=`<span></span> ${escapeHtml(status.badge)}`;
  $('reviewSummary').className=`review-summary ${status.tone==='critical'?'critical':status.tone==='attention'?'risk':'neutral'}`;
  $('reviewSummary').querySelector('.summary-symbol').innerHTML=icon(status.tone==='neutral'?'info':'warning');
  const priority=status.counts.critical+status.counts.warning;
  $('summaryTitle').textContent=status.status==='geometry_invalid'?'模型需修复':status.counts.critical?`${priority} 项需要处理`:priority?`${priority} 项需要重点确认`:state.result?.settings?.process==='sheet_metal'&&state.result.sheetMetalReview?.status!=='identified'?'钣金未完整识别，需复核':'暂无明确风险，仍需复核';
  $('summaryText').textContent=status.status==='geometry_invalid'?'请先修复模型，再重新检查。':priority?'先看红色区域；尚未确认可加工。':state.result?.settings?.process==='sheet_metal'?'还需厂家确认展开、模具与折弯工艺。':'还需厂家确认刀具、装夹和图纸要求。';
  if(state.result.feasibility){
    $('summaryTitle').textContent=status.title;
    $('summaryText').textContent=english?status.summary:state.result.feasibility.reason;
  }
  renderSimulation(state.result);
  $('reviewStatusDetails').innerHTML='<button type="button" class="text-button" data-review-coverage>查看检查范围</button>';
  $('reviewStatusDetails').classList.remove('hidden');
}
function observationRatio(value) { return typeof value === 'number' && Number.isFinite(value) ? `${number(value*100,1)}%` : '—'; }
function observationCount(value) { return typeof value === 'number' && Number.isFinite(value) ? number(value,0) : '—'; }
function observationSamplingText(sampling) {
  if(!sampling||typeof sampling!=='object')return '';
  const status=sampling.completed===true?'已完成':sampling.completed===false?'未完成':'完成状态未提供';
  return `采样${status} · 采样面 ${observationCount(sampling.sampledFaceCount)} 个 · 表面采样点 ${observationCount(sampling.surfaceSamples)} 个 · 实际射线 ${observationCount(sampling.raysTested)} 条`;
}
function renderDirectionReview() {
  const review=state.result?.directionReview, available=review?.status==='partial';
  $('directionReviewStatus').textContent=available?'采样观察 · 部分覆盖':state.result?'未覆盖':'待分析';
  $('observationDirections').innerHTML=observationDirections.map(direction=>{
    const item=review?.directions?.find(entry=>entry.direction===direction), enabled=available&&!!item;
    return `<button type="button" data-observe-direction="${direction}" aria-pressed="${state.selectedObservation===direction}" ${enabled?'':'disabled'}><strong>${direction.replace('-','−')}</strong><span>${enabled?`采样可见 ${observationRatio(item.coverageRatio)}`:state.result?'未覆盖':'待分析'}</span><small>${enabled?`遮挡 ${observationCount(item.blockedSamples)} · 候选 ${observationCount(item.candidateSamples)}`:'无观察结论'}</small></button>`;
  }).join('');
  const selected=review?.directions?.find(entry=>entry.direction===state.selectedObservation);
  if(selected){
    const blocked=Array.isArray(selected.blockedFaceIds)&&selected.blockedFaceIds.length>0;
    $('directionSelectionText').textContent=`${selected.direction}：采样可见 ${observationRatio(selected.coverageRatio)}，遮挡 ${observationCount(selected.blockedSamples)} 个采样点。蓝色高亮 ${state.observationFaceIds.length} 个${blocked?'含遮挡采样点的':'含可见采样点的'}面；未修改厂家进刀设置。`;
  }else $('directionSelectionText').textContent=available?'尚未选择观察方向。点击上方按钮定位采样相关面。':'当前没有可选择的观察结果，完成分析后再查看。';
  $('clearObservation').classList.toggle('hidden',!selected);
  if(english){
    const sampling=review?.sampling;
    $('directionMethod').classList.toggle('hidden',!available);
    $('directionMethod').textContent=available?'Mesh visibility · '+(sampling?.surfaceSamples??0)+' samples · '+(sampling?.raysTested??0)+' rays':'';
    $('directionLimitations').textContent='Six axis directions only. Tangential and tilted approaches require a separate tool check.';
    if(selected)$('directionSelectionText').textContent=selected.direction+' · Visible '+observationRatio(selected.coverageRatio)+' · Blocked samples '+observationCount(selected.blockedSamples);
    return;
  }
  const methodTexts=[];
  if(review?.method)methodTexts.push(`方法：${valueText(review.method)}`);
  if(review?.scope)methodTexts.push(`范围：${valueText(review.scope)}`);
  if(review?.sampling)methodTexts.push(observationSamplingText(review.sampling));
  if(available&&Array.isArray(review?.unseenFaceIds))methodTexts.push(`六向均未见到采样点的面：${review.unseenFaceIds.length} 个（不等于不可加工）`);
  $('directionMethod').textContent=methodTexts.join('；'); $('directionMethod').classList.toggle('hidden',!methodTexts.length);
  const limits=['不是刀具或夹具扫掠检查，不能凭可见率判断能否机加工。',...(Array.isArray(review?.limitations)?review.limitations:[])];
  $('directionLimitations').innerHTML=`${icon('info')}<p>${escapeHtml(limits.map(valueText).join('；'))}</p>`;
}
function selectObservation(direction) {
  const review=state.result?.directionReview;
  const item=review?.directions?.find(entry=>entry.direction===direction);
  if(state.busy||review?.status!=='partial'||!item)return;
  clearFocus();
  state.selectedIssue=null;state.selectedFace=null;state.selectedObservation=direction;
  state.observationFaceIds=Array.isArray(item.blockedFaceIds)&&item.blockedFaceIds.length ? [...item.blockedFaceIds] : Array.isArray(item.visibleFaceIds)?[...item.visibleFaceIds]:[];
  renderIssues();renderDirectionReview();colorFaces();renderSwFinding();showSwPage('review');
}
function clearObservation() { state.selectedObservation=null;state.observationFaceIds=[];renderDirectionReview();colorFaces(); }
function confirmationStatuses(values = confirmations()) { return Object.fromEntries(confirmationFields.map(field=>[field.key,typeof values[field.key]==='string'&&values[field.key].trim()?'recorded':'pending'])); }
function renderConfirmationStatus() {
  let count=0;
  for(const field of confirmationFields){
    const recorded=Boolean($(field.id).value.trim()); if(recorded)count++;
    $(field.id+'Status').textContent=recorded?'已记录':'待补充';
    $(field.id+'Status').className=`note-status${recorded?' recorded':''}`;
  }
  $('confirmationProgress').textContent=`${count}/${confirmationFields.length} 已记录`;
}
function manufacturingReviewItems(result=state.result) {
  const review=result?.manufacturingReview;
  const items=Array.isArray(review)?review:review?.items||review?.checks||review?.checklist||[];
  return (Array.isArray(items)?items:[]).filter(item=>item!=null).map(item=>typeof item==='string'?{title:item,detail:''}:{title:item.title||item.name||item.label||item.id||'待复核项目',detail:item.detail||item.description||item.reason||''});
}
function renderManufacturingReview() {
  if(english){
    const box=$('manufacturingChecklist');
    box.classList.toggle('hidden',!state.result);
    box.innerHTML=state.result?'<details><summary>Items for the shop</summary><ul>'+EN.checksForShop.map(t=>'<li>'+escapeHtml(t)+'</li>').join('')+'</ul></details>':'';
    return;
  }
  const items=manufacturingReviewItems(),review=state.result?.manufacturingReview||{},references=safeReferenceLinks(review.references);
  $('manufacturingChecklist').innerHTML=items.length?`<details><summary>系统整理的待复核项目（${items.length}）</summary><p>以下项目仍需人工核对，不表示已验证。</p>${review.scope?`<p>${escapeHtml(valueText(review.scope))}</p>`:''}<ul>${items.map(item=>`<li><strong>${escapeHtml(item.title)}</strong>${item.detail?`<span>${escapeHtml(valueText(item.detail))}</span>`:''}<em>待复核</em></li>`).join('')}</ul>${Array.isArray(review.limitations)&&review.limitations.length?`<p>${escapeHtml(review.limitations.map(valueText).join('；'))}</p>`:''}${references?`<div class="reference-links"><span>清单参考依据</span>${references}</div>`:''}</details>`:'';
  $('manufacturingChecklist').classList.toggle('hidden',!items.length);
}
function directionPrintHtml(result) {
  const review=result.directionReview;
  if(!review||review.status!=='partial')return '<h2>六向几何观察</h2><p>本次未覆盖六向采样观察，不能据此判断刀具或夹具可达性。</p>';
  return `<h2>六向几何观察（采样，部分覆盖）</h2><p>仅观察零件自身对采样点的遮挡，未修改厂家进刀设置。不是刀具或夹具扫掠检查，不是可加工保证。</p>${review.method?`<p>方法：${escapeHtml(valueText(review.method))}</p>`:''}${review.scope?`<p>范围：${escapeHtml(valueText(review.scope))}</p>`:''}<table><tr><th>观察方向</th><th>采样可见率</th><th>候选 / 可见 / 遮挡采样点</th><th>关联遮挡面</th></tr>${(review.directions||[]).map(item=>`<tr><td>${escapeHtml(item.direction)}</td><td>${observationRatio(item.coverageRatio)}</td><td>${observationCount(item.candidateSamples)} / ${observationCount(item.visibleSamples)} / ${observationCount(item.blockedSamples)}</td><td>${escapeHtml((item.blockedFaceIds||[]).join(', ')||'无')}</td></tr>`).join('')}</table>${review.sampling?`<p>${escapeHtml(observationSamplingText(review.sampling))}</p>`:''}<p>六向均未见到采样点的面：${escapeHtml((review.unseenFaceIds||[]).join(', ')||'无')}。这不等于不可加工。</p><ul>${(review.limitations||[]).map(item=>`<li>${escapeHtml(valueText(item))}</li>`).join('')}</ul>`;
}
function currentSourceName() { return state.source==='solidworks'?state.swModel?.fileName||state.swModel?.title||'活动零件':state.source === 'upload' ? state.file?.name : state.examples.find(x=>x.id===state.source)?.name; }
function selectedBodyText(body) { return `仅审查实体 ${Number(body.index)+1}/${body.count}`; }
function updateBodyScope(body = null) {
  const selected = body || (state.bodyIndex != null && state.bodyCount ? {index:state.bodyIndex,count:state.bodyCount} : null);
  const visible = selected && selected.count > 1;
  $('bodyScope').classList.toggle('hidden', !visible);
  $('bodyScopeText').textContent = visible ? state.result ? `${selectedBodyText(selected)} · 此处仅显示该实体的模型和结论，其他实体请切换查看` : `当前选择实体 ${Number(selected.index)+1}/${selected.count} · 尚无有效检测结论` : '';
}
function clearReview() {
  lastReviewError=null;
  renderSimulation(null);
  faceFindings.clear();
  clearFocus();
  swPage='review';swEditing=false;
  $('swFindingTitle').textContent='';$('swMeasure').textContent='';$('swAction').textContent='';
  $('swBody').innerHTML='';
  if(swBridge?.enabled)$('reportDetails').open=false;
  $('sheetMetalSummary').classList.add('hidden');
  $('directionReviewPanel').classList.remove('hidden');
  state.result = null; state.resultSourceKey = null; state.selectedIssue = null; state.selectedFace = null;
  state.selectedObservation=null;state.observationFaceIds=[];
  $('directionDetails').open=false;
  state.analyzedAt = null; state.resultDuration = null; state.filter = 'priority'; state.dirty = false;
  if (modelRoot) {
    for (const child of [...modelRoot.children]) { child.geometry?.dispose(); child.material?.dispose(); modelRoot.remove(child); }
    modelRoot.position.set(0,0,0);
  }
  if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); grid = null; }
  state.faceMeshes = []; state.edges = []; bounds = null; modelCenter = null; modelSize = null;
  state.wireframe = false; state.section = false;
  $('wireframeButton').setAttribute('aria-pressed','false'); $('sectionButton').setAttribute('aria-pressed','false');
  $('sectionControl').classList.add('hidden'); $('faceTooltip').classList.add('hidden'); $('clearSelection').classList.add('hidden');
  $('emptyState').classList.remove('hidden');
  if (state.renderer) $('emptyState').innerHTML = `<div class="empty-cube">${icon('cube')}</div><h3>${state.source==='solidworks'?'SolidWorks 活动零件':state.source?'零件已就绪':'上传你的零件'}</h3><p>${state.source==='solidworks'?'点击“检查当前零件”，查看模型与风险。':state.source?'点击“开始检查”，查看模型与风险。':'支持 STEP / STP 文件'}</p>`;
  $('modelName').textContent = currentSourceName() || (english?'Waiting for a model':'等待载入模型');
  $('modelBadge').className = 'model-badge'; $('modelBadge').innerHTML='<span></span> 尚未完成审查';
  $('viewerMode').textContent='实体 · 边线';
  $('statDimensions').textContent='— × — × —'; $('statVolume').textContent='—'; $('statFaces').textContent='— / —'; $('statValid').textContent='待检查'; $('statValid').className='';
  for (const key of ['critical','warning','info']) $(key+'Count').textContent='—';
  $('resultTotal').textContent='— 项'; $('reviewSummary').className='review-summary'; $('reviewSummary').querySelector('.summary-symbol').innerHTML=icon('target');
  $('summaryTitle').textContent='等待检查'; $('summaryText').textContent=state.source==='solidworks'?'激活零件后，点击“检查当前零件”。':'上传零件后，点击“开始检查”。';
  $('issueList').innerHTML=`<div class="results-empty">${icon('target')}<strong>问题会显示在这里</strong><p>点击问题，定位模型中的红色区域。</p></div>`;
  $('issueFilterLabel').textContent='点击问题查看建议';
  document.querySelectorAll('[data-filter]').forEach(x=>x.classList.toggle('active',x.dataset.filter==='priority'));
  document.querySelectorAll('.metric').forEach(x=>x.classList.remove('is-empty'));
  $('coverageList').innerHTML='<div class="coverage-placeholder">当前实体尚未完成检查，暂未生成规则覆盖记录。</div>';
  $('reviewContextPanel').innerHTML=''; $('reviewContextPanel').classList.add('hidden');
  $('reviewStatusDetails').innerHTML='';$('reviewStatusDetails').classList.add('hidden');
  renderDirectionReview(); renderManufacturingReview();
  $('assumptions').innerHTML=`${icon('info')}<p>公差、粗糙度、材料状态及实际装夹需要结合工程图与加工方确认。</p>`;
  $('resultsFooter').innerHTML=`${icon('clock')}<span>尚未完成当前零件审查</span>`;
  $('analysisError').classList.add('hidden'); updateBodyScope(); updateExportAvailability();
  $('settingsNote').textContent=modeSettingsNote(); $('settingsNote').classList.remove('dirty-note'); updateModeUi();
  syncSwLayout();
  pricing?.render();
  requestDraw();
}
function showAnalysisError(error) {
  const multiple = error.code === 'MULTIPLE_SOLIDS';
  lastReviewError=multiple?null:error;
  if (multiple) {
    saveNotes();
    state.bodyIndex = null; state.bodyCount = Number(error.bodyCount) || error.bodies?.length || 0; state.bodies = Array.isArray(error.bodies) ? error.bodies : [];
    state.bodyReviews = createBodyReviews(state.bodies); state.checkedBodies = new Set(state.bodies.map(body=>Number(body.index))); state.batch = null;
    loadNotes();
    renderBodyReviews();
    $('analysisErrorTitle').textContent=`已识别 ${state.bodyCount} 个独立实体，可分别检测`;
    $('analysisErrorDetail').textContent='已按实体拆分检测范围。可保留全选检测全部，也可仅勾选需要的零件。';
    $('analysisErrorAction').textContent='点击“检测勾选实体”或“全部分别检测”，每个实体的模型和结果会分别保留。';
    $('analysisError').classList.remove('hidden');
    $('modelBadge').className='model-badge'; $('modelBadge').innerHTML='<span></span> 等待分体检测';
    $('summaryTitle').textContent='请选择实体并开始检测'; $('summaryText').textContent=`已发现 ${state.bodyCount} 个独立实体，尚未生成检测结论。`;
    $('resultsFooter').innerHTML=`${icon('layers')}<span>勾选检测范围后，每个实体单独分析</span>`;
    updateExportAvailability(); updateBodyScope(); return;
  }
  $('analysisErrorTitle').textContent='当前实体审查未完成';
  $('analysisErrorDetail').textContent=english?errorEnglish(error):error.message || '模型分析失败，请检查文件和本地服务。';
  $('analysisErrorAction').textContent='当前实体未生成有效结论；可重试该实体，其他已完成实体的结果仍可查看。';
  $('analysisError').classList.remove('hidden');
  $('modelBadge').className='model-badge failed'; $('modelBadge').innerHTML='<span></span> 审查未完成';
  $('reviewSummary').className='review-summary risk'; $('reviewSummary').querySelector('.summary-symbol').innerHTML=icon('warning');
  $('summaryTitle').textContent='当前实体审查未完成'; $('summaryText').textContent='当前实体没有可用的几何审查结论。';
  $('statValid').textContent='未完成检查'; $('resultsFooter').innerHTML=`${icon('warning')}<span>当前审查失败，无有效结果可导出</span>`;
  updateExportAvailability(); updateBodyScope();
}

function settingsSignature(settings = getSettings(false)) {
  const conditions={process:settings.process||'cnc',reviewMode:settings.reviewMode||'general',material:settings.material||'6061'};
  if(conditions.reviewMode==='supplier')for(const key of ['minToolDiameter','minWall','maxHoleRatio','maxToolLength','direction'])conditions[key]=settings[key];
  for(const key of ['kFactor','dieOpening','shankDiameter','fluteLength','holderDiameter'])if(settings[key]!=null)conditions[key]=settings[key];
  return JSON.stringify(conditions);
}
function bodyLabel(name,index){
  return !name||/^实体 [0-9]+$/.test(name)?(english?'Body ':'实体 ')+(index+1):name;
}
function bodyStatus(entry, signature) {
  if(english&&entry?.status==='success'&&isBodyReviewCurrent(entry,signature))return EN.verdictTitle(entry.result.feasibility)+' · '+entry.result.issues.length+' findings';
  if (entry?.status === 'success') return isBodyReviewCurrent(entry,signature) ? `${deriveReviewStatus(entry.result).badge} · ${entry.result.issues.length} 条记录` : '上次结果 · 待重检';
  return {idle:'未检测',queued:'排队中',running:'检测中',error:'检测失败'}[entry?.status] || '未检测';
}
function bodyOutcomeClass(entry){if(entry?.status!=='success')return '';const tone=deriveReviewStatus(entry.result).tone;return tone==='attention'?'needs-review':tone==='critical'?'has-obstacles':'limited-checks';}
function renderBodyReviews() {
  const multiple = state.bodyCount > 1;
  $('bodySelection').classList.toggle('hidden',!multiple); $('batchReview').classList.toggle('hidden',!multiple);
  const unavailable=state.source==='solidworks'&&!canAnalyzeSw();
  if (!multiple) { $('analyzeButton').disabled=state.busy||unavailable; $('analyzeButton').querySelector('span').textContent=state.busy?'检查中…':state.source==='solidworks'?'检查当前零件':'开始检查'; return; }
  const signature=settingsSignature(), summary=summarizeBodyReviews(state.bodyReviews);
  $('bodySelectionTitle').textContent=`已拆分为 ${state.bodyCount} 个实体`;
  $('bodySelectedCount').textContent=`已勾选 ${state.checkedBodies.size} 个`;
  $('bodyChecklist').innerHTML=state.bodies.map(body=>{
    const index=Number(body.index), entry=state.bodyReviews.get(index), name=bodyLabel(body.name,index);
    return `<div class="body-choice${state.bodyIndex===index?' active':''}"><label><input type="checkbox" data-body-check="${index}" aria-label="检测实体 ${index+1}" ${state.checkedBodies.has(index)?'checked':''} ${state.busy?'disabled':''}><span><strong translate="no">${escapeHtml(name)}</strong><small>${(body.dimensions||[]).map(x=>number(x,1)).join(' × ')} mm · ${number(body.volume,1)} mm³</small><em class="body-status ${entry?.status||'idle'} ${bodyOutcomeClass(entry)}">${escapeHtml(bodyStatus(entry,signature))}</em></span></label><button type="button" class="text-button" data-body-view="${index}" aria-label="查看实体 ${index+1}" ${state.busy?'disabled':''}>查看</button></div>`;
  }).join('');
  $('bodyResultTabs').innerHTML=state.bodies.map(body=>{
    const index=Number(body.index),entry=state.bodyReviews.get(index);
    return `<button type="button" class="body-result-tab ${entry?.status||'idle'} ${bodyOutcomeClass(entry)}" data-body-view="${index}" aria-label="切换到实体 ${index+1} 结果" aria-pressed="${state.bodyIndex===index}" ${state.busy?'disabled':''}><strong translate="no">${escapeHtml(bodyLabel(body.name,index))}</strong><span>${escapeHtml(bodyStatus(entry,signature))}</span></button>`;
  }).join('');
  const batch=state.batch;
  $('batchProgress').textContent=batch
    ? `${batch.running?'正在检测':batch.stopped?'已停止':'本批次结束'} · 已处理 ${batch.completed}/${batch.indices.length} · 成功 ${batch.success} · 失败 ${batch.failed}`
    : `共 ${state.bodyCount} 个实体 · 已完成 ${summary.success} · 失败 ${summary.error} · 未检测 ${summary.idle}`;
  $('stopBodyBatch').classList.toggle('hidden',!batch?.running);
  $('stopBodyBatch').textContent=batch?.stopRequested?'当前实体完成后停止':'完成当前实体后停止';
  $('stopBodyBatch').disabled=!!batch?.stopRequested;
  for (const id of ['selectAllBodies','clearBodySelection','analyzeAllBodies']) $(id).disabled=state.busy||unavailable;
  $('analyzeSelectedBodies').disabled=state.busy||unavailable||!state.checkedBodies.size;
  $('analyzeSelectedBodies').textContent=`检测勾选（${state.checkedBodies.size}）`;
  $('analyzeAllBodies').textContent=`全部分别检测（${state.bodyCount}）`;
  $('analyzeButton').disabled=state.busy||unavailable||!state.checkedBodies.size;
  $('analyzeButton').querySelector('span').textContent=state.busy?'检查中…':`检测勾选实体（${state.checkedBodies.size}）`;
  if(state.result)syncSwLayout();
  updateExportAvailability();
}
function showBodyReview(index, duringBatch = false) {
  if (state.busy && !duringBatch) return;
  if (!state.bodyReviews.has(index)) return;
  saveNotes(); state.bodyIndex=index; loadNotes(); clearReview();
  const entry=state.bodyReviews.get(index);
  $('modelName').textContent=currentSourceName()+(english?' · Body ':' · 实体 ')+(index+1);
  if (entry.status==='success' && entry.result) {
    state.result=entry.result; state.resultSourceKey=sourceKey(); state.analyzedAt=new Date(entry.reviewedAt || entry.result.reviewedAt);
    renderResult(entry.duration || 0); drawModel(entry.result);
    selectFirstFinding(entry.result);
    state.dirty=!isBodyReviewCurrent(entry,settingsSignature());
    if(state.dirty) showStaleResult();
  } else if(entry.status==='error') showAnalysisError(new Error(entry.error || '当前实体分析失败，请重试。'));
  else {
    $('summaryTitle').textContent=`实体 ${index+1} 尚未检测`;
    $('summaryText').textContent='勾选此实体后运行检测，结果将单独保留。';
  }
  renderBodyReviews(); updateBodyScope(state.result?.selectedBody); updateExportAvailability();
}
function showStaleResult() {
  renderSimulation(null);
  $('settingsNote').textContent=swBridge?.enabled?'条件已变更，请重新检查。':'条件已变更，当前显示上次结果；请重新检测以更新结论。';
  $('settingsNote').classList.add('dirty-note');
  $('modelBadge').className='model-badge'; $('modelBadge').innerHTML='<span></span> 上次结果 · 待重检';
  if(swBridge?.enabled){swEditing=true;swPage='review';syncSwLayout();updateExportAvailability();}
  pricing?.render();
}

function toast(message, error = false) {
  $('toast').textContent = english?englishMessage(message,error):message;
  $('toast').className = `toast${error ? ' error' : ''}`;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => $('toast').classList.add('hidden'), error ? 7000 : 3500);
}

function setupViewer() {
  try {
    state.renderer = new THREE.WebGLRenderer({ canvas: $('modelCanvas'), antialias: true, alpha: true, preserveDrawingBuffer: true });
    state.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    state.renderer.localClippingEnabled = true;
    state.renderer.setClearColor(0x000000, 0);
    state.renderer.outputColorSpace = THREE.SRGBColorSpace;
    scene = new THREE.Scene();
    camera = new THREE.OrthographicCamera(-100, 100, 100, -100, .01, 10000);
    camera.up.set(0, 0, 1);
    camera.position.set(130, -160, 120);
    controls = new OrbitControls(camera, $('modelCanvas'));
    controls.enableDamping = true;
    controls.dampingFactor = .08;
    controls.screenSpacePanning = true;
    controls.minZoom = .15;
    controls.maxZoom = 20;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x9fae8e, 2.3));
    const key = new THREE.DirectionalLight(0xffffff, 3.0); key.position.set(-80, -100, 180); scene.add(key);
    const fill = new THREE.DirectionalLight(0xeaf3dd, 1.4); fill.position.set(110, 70, 70); scene.add(fill);
    modelRoot = new THREE.Group(); scene.add(modelRoot);
    clippingPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    new ResizeObserver(resizeViewer).observe($('viewer'));
    resizeViewer();
    controls.addEventListener('change',requestDraw);
    requestDraw();
    const canvas = $('modelCanvas');
    canvas.addEventListener('pointerdown', e => { downPoint = [e.clientX, e.clientY]; });
    canvas.addEventListener('pointerup', e => {
      if (activePose||!downPoint || Math.hypot(e.clientX-downPoint[0], e.clientY-downPoint[1]) > 5 || e.button !== 0 || state.busy) return;
      const hit = getHit(e);
      if (!hit) { clearSelection(); return; }
      const faceId = hit.object.userData.faceId;
      const issue = faceFindings.get(String(faceId));
      if (issue) selectIssue(issue.id, true);
      else { clearFocus(); state.selectedIssue = null; state.selectedFace = faceId; state.selectedObservation=null;state.observationFaceIds=[];renderDirectionReview();colorFaces(); renderIssues();renderSwFinding(); toast(`曲面 ${faceId} 未触发本次规则。`); }
    });
    canvas.addEventListener('pointermove', e => {
      if (activePose||e.buttons || !state.result || state.busy) { $('faceTooltip').classList.add('hidden'); return; }
      const hit = getHit(e);
      if (!hit) { canvas.style.cursor = ''; $('faceTooltip').classList.add('hidden'); return; }
      const faceId = hit.object.userData.faceId;
      const issue = faceFindings.get(String(faceId));
      canvas.style.cursor = issue ? 'pointer' : 'grab';
      const rect = canvas.getBoundingClientRect();
      $('faceTooltip').textContent = (english?'Face ':'曲面 ')+faceId+(issue?' · '+issueCopy(issue).title:'');
      $('faceTooltip').style.left = `${Math.min(e.clientX - rect.left + 12, rect.width - 160)}px`;
      $('faceTooltip').style.top = `${Math.max(8, e.clientY - rect.top - 29)}px`;
      $('faceTooltip').classList.remove('hidden');
    });
    canvas.addEventListener('pointerleave', () => $('faceTooltip').classList.add('hidden'));
  } catch (error) {
    state.renderer=null;
    console.error(error);
    $('emptyState').innerHTML = `<div class="empty-cube">${icon('cube')}</div><h3>三维渲染暂不可用</h3><p>请开启浏览器硬件加速。<br>仍可运行审查并查看文字报告。</p>`;
    toast('当前浏览器未能创建 WebGL 视图，文字审查功能仍可使用。', true);
  }
}

// OrbitControls emits another change event while damping is still moving.
// Do not run a permanent render loop inside the SolidWorks task pane.
function requestDraw(){
  if(!state.renderer||pendingFrame)return;
  pendingFrame=requestAnimationFrame(()=>{
    pendingFrame=0;
    if(!state.renderer||!$('viewer').clientHeight||!$('viewer').clientWidth)return;
    controls.update();
    state.renderer.render(scene,camera);
    if(markerPoint){
      const projected=markerPoint.clone().project(camera);
      const marker=$('swMarker');
      marker.hidden=state.section||Math.abs(projected.x)>1||Math.abs(projected.y)>1||Math.abs(projected.z)>1;
      marker.style.left=(projected.x+1)*50+'%';
      marker.style.top=(1-projected.y)*50+'%';
    }
  });
}
function resizeViewer() {
  if (!state.renderer) return;
  const w = $('viewer').clientWidth, h = $('viewer').clientHeight;
  if(!w||!h)return;
  state.renderer.setSize(w, h, false);
  const span = camera.userData.span || 100;
  camera.left = -span * w/h; camera.right = span * w/h; camera.top = span; camera.bottom = -span;
  camera.updateProjectionMatrix();
  requestDraw();
}

function getHit(event) {
  if (!state.faceMeshes.length) return null;
  const r = $('modelCanvas').getBoundingClientRect();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((event.clientX-r.left)/r.width*2-1, -(event.clientY-r.top)/r.height*2+1), camera);
  return ray.intersectObjects(state.faceMeshes).find(h => (!isolated||!h.object.material.transparent)&&(!state.section || clippingPlane.distanceToPoint(h.point) >= 0));
}

function drawModel(result) {
  if (!state.renderer) return;
  for (const child of [...modelRoot.children]) { child.geometry?.dispose(); child.material?.dispose(); modelRoot.remove(child); }
  if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
  state.faceMeshes = []; state.edges = [];
  const faces = result.mesh?.faces || [];
  for (const face of faces) {
    if (!Array.isArray(face.positions) || !face.positions.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(face.positions, 3));
    if (face.indices?.length) geometry.setIndex(face.indices);
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ color: palette.base, roughness: .67, metalness: .22, side: THREE.DoubleSide, clippingPlanes: state.section ? [clippingPlane] : [] });
    const mesh = new THREE.Mesh(geometry, material); mesh.userData.faceId = face.id;
    modelRoot.add(mesh); state.faceMeshes.push(mesh);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 25), new THREE.LineBasicMaterial({ color: 0x4b6345, transparent:true, opacity:.38, clippingPlanes: state.section ? [clippingPlane] : [] }));
    edge.userData.faceId = face.id;
    modelRoot.add(edge); state.edges.push(edge);
  }
  modelRoot.position.set(0,0,0);
  bounds = new THREE.Box3().setFromObject(modelRoot);
  if (bounds.isEmpty()) { toast('分析完成，但未返回可显示的三角网格。', true); return; }
  modelCenter = bounds.getCenter(new THREE.Vector3()); modelSize = bounds.getSize(new THREE.Vector3());
  modelRoot.position.copy(modelCenter).multiplyScalar(-1);
  const longest = Math.max(...modelSize.toArray(), 1);
  const gridSize = Math.ceil(longest * 2.5 / 10) * 10;
  grid = new THREE.GridHelper(gridSize, 20, 0xc8d2bc, 0xd6ddcc);
  grid.rotation.x = Math.PI/2; grid.position.z = -modelSize.z/2 - longest*.035;
  grid.material.transparent = true; grid.material.opacity = .35; scene.add(grid);
  camera.near = .01; camera.far = Math.max(longest * 50, 1000);
  $('emptyState').classList.add('hidden');
  setView('iso'); colorFaces(); setSection(state.section);
}

function setView(view = 'iso') {
  if (!state.renderer) return;
  const size = modelSize || new THREE.Vector3(100,100,100), max = Math.max(...size.toArray(),1);
  const directions = { iso:[1.35,-1.65,1.25], front:[0,-1,0], top:[0,0,1], right:[1,0,0] };
  camera.up.set(0, view === 'top' ? 1 : 0, view === 'top' ? 0 : 1);
  camera.position.copy(new THREE.Vector3(...(directions[view] || directions.iso)).normalize().multiplyScalar(max*4));
  camera.zoom = 1; controls.target.set(0,0,0);
  const aspect = Math.max(1,$('viewer').clientWidth) / Math.max(1,$('viewer').clientHeight);
  camera.userData.span = max * .78 / Math.min(aspect,1);
  resizeViewer(); camera.lookAt(controls.target); controls.update();
  document.querySelectorAll('[data-view]').forEach(el => el.classList.toggle('active', el.dataset.view === view));
}

function colorFaces() {
  const issue = state.result?.issues?.find(x => String(x.id) === String(state.selectedIssue));
  const selectedFaces=new Set(highlightFaces(issue).map(String));
  const observedFaces=new Set(state.observationFaceIds.map(String));
  const edgesByFace=new Map(state.edges.map(edge=>[String(edge.userData.faceId),edge]));
  for (const mesh of state.faceMeshes) {
    const id = mesh.userData.faceId;
    const related = faceFindings.get(String(id));
    const selected = activePose?[activePose.targetId,activePose.hit?.faceId].includes(id):
      selectedFaces.has(String(id)) || String(state.selectedFace) === String(id) || observedFaces.has(String(id));
    const hasRisk=activePose?selected&&activePose.status==='blocked':related?.severity==='critical'||related?.severity==='warning';
    const faded=!!activePose||isolated&&!selected;
    if(mesh.material.transparent!==faded||mesh.material.wireframe!==state.wireframe)mesh.material.needsUpdate=true;
    mesh.material.transparent=faded;
    mesh.material.opacity=activePose&&selected ? .53 : faded ? .2 : 1;
    mesh.material.depthWrite=!faded;
    // A selected or observed risk face stays red; selection must not conceal
    // the actual finding behind the ordinary blue navigation highlight.
    mesh.material.color.setHex(hasRisk ? palette.warning : selected ? palette.selected : (palette[related?.severity] || palette.base));
    mesh.material.emissive.setHex(hasRisk ? 0x8f100b : selected ? 0x162e5c : 0x000000);
    mesh.material.emissiveIntensity = hasRisk ? (selected ? .3 : .12) : selected ? .11 : 0;
    mesh.material.wireframe = state.wireframe;
    const edge=edgesByFace.get(String(id));
    if(edge){
      edge.material.color.setHex(hasRisk ? (selected ? 0x941a16 : 0xbd231e) : selected ? palette.selected : 0x4b6345);
      edge.material.opacity=faded ? .19 : selected ? 1 : hasRisk ? .8 : .38;
      edge.material.depthWrite=!faded;
    }
  }
  $('clearSelection').classList.toggle('hidden', state.selectedIssue == null && state.selectedFace == null && state.selectedObservation == null);
  requestDraw();
}

function setSection(enabled) {
  state.section = enabled;
  $('sectionButton').setAttribute('aria-pressed', String(enabled));
  $('sectionControl').classList.toggle('hidden', !enabled);
  for (const mesh of [...state.faceMeshes,...state.edges]) { mesh.material.clippingPlanes = enabled ? [clippingPlane] : []; mesh.material.needsUpdate = true; }
  updateSection(); updateViewerMode();
}
function updateSection() {
  const value = Number($('sectionRange').value);
  $('sectionValue').textContent = `${value}%`;
  if (clippingPlane) clippingPlane.constant = ((value/100)-.5) * (modelSize?.z || 100);
  requestDraw();
}
function updateViewerMode(){ $('viewerMode').textContent = `${state.wireframe ? '线框' : '实体 · 边线'}${state.section ? ' / Z 平面剖切' : ''}`; }

function getSettings(validate = true) {
  const reviewMode = currentMode(), settings = {process:currentProcess(),reviewMode,material:$('material').value};
  if (reviewMode === 'supplier') {
    const ids = ['minToolDiameter','minWallThickness','maxDepthDiameterRatio','maxToolLength'];
    if (validate) for (const id of ids) if (!$(id).checkValidity()) {revealElement($(id));$(id).reportValidity();throw new Error('请填写有效的加工条件数值。');}
    Object.assign(settings,{minToolDiameter:Number($('minToolDiameter').value), minWall:Number($('minWallThickness').value), maxHoleRatio:Number($('maxDepthDiameterRatio').value), maxToolLength:Number($('maxToolLength').value), direction:document.querySelector('input[name="direction"]:checked').value});
  }
  const optional=settings.process==='sheet_metal'?['kFactor','dieOpening']:reviewMode==='supplier'?['shankDiameter','fluteLength','holderDiameter']:[];
  for(const key of optional){
    const el=$(key);
    if(validate&&!el.checkValidity()){revealElement(el);el.reportValidity();throw new Error('请检查仿真参数范围。');}
    if(el.value)settings[key]=Number(el.value);
  }
  if(validate&&settings.fluteLength>settings.maxToolLength)throw new Error('刃长不能超过刀具伸出长度。');
  if (state.bodyIndex != null) settings.bodyIndex = state.bodyIndex;
  return settings;
}

function markDirty() {
  renderBodyReviews();
  if (!state.result) return;
  const cached=state.bodyReviews.get(state.bodyIndex);
  state.dirty=cached ? !isBodyReviewCurrent(cached,settingsSignature()) : settingsSignature(state.result.requestedSettings || state.result.settings) !== settingsSignature();
  if(state.dirty) showStaleResult();
  else { $('settingsNote').textContent=modeSettingsNote(); $('settingsNote').classList.remove('dirty-note'); renderResult(cached?.duration ?? state.resultDuration ?? 0); }
  if(swBridge?.enabled)syncSwLayout();
}

function acceptFile(file) {
  if(swBridge?.enabled)return;
  if (!file) return;
  if (!/\.(step|stp)$/i.test(file.name)) return toast('请选择 STEP 或 STP 格式的实体零件文件。', true);
  if (file.size > 30 * 1024 * 1024) return toast('文件超过 30 MB，请简化零件模型后再上传。', true);
  if (file.size === 0) return toast('文件为空，请重新导出模型。', true);
  switchSource('upload', file);
  $('exampleSelect').value = '';
  $('uploadTitle').textContent = file.name;
  $('uploadSubtitle').textContent = `${(file.size/1024/1024).toFixed(2)} MB · 已选择，点击可更换`;
  $('sampleDescription').textContent = '文件已就绪，点击“开始检查”。';
  markDirty();
  if (!state.result) $('modelName').textContent = file.name;
}

function setBusy(busy) {
  state.busy = busy;
  $('languageToggle').disabled=busy;
  syncSwLayout();
  $('viewerLoading').classList.toggle('hidden',!busy);
  $('analyzeButton').disabled = busy;
  $('analyzeButton').querySelector('span').textContent = busy ? '检查中…' : '开始检查';
  $('fileInput').disabled = busy; $('exampleSelect').disabled = busy;
  document.querySelectorAll('.setting-fields input,.setting-fields select').forEach(x=>x.disabled=busy);
  updateModeUi();
  renderBodyReviews();
  updateExportAvailability();
  pricing?.render();
  if (busy) {
    closeSimulation();
    $('faceTooltip').classList.add('hidden');
    $('progressTitle').textContent=state.source==='solidworks'?'正在读取活动零件':'正在解析 STEP 模型'; $('progressText').textContent='读取 B-Rep 几何、曲面与拓扑'; $('progressBar').style.width='12%';
    const started=performance.now();
    activeProgress=setInterval(()=>{
      const elapsed=(performance.now()-started)/1000;
      if(state.batch?.running){
        $('progressTitle').textContent=`正在检测实体 ${state.batch.activeIndex+1}（${state.batch.completed+1}/${state.batch.indices.length}）`;
        $('progressText').textContent='独立读取当前实体，检测完成后继续下一实体';
        $('progressBar').style.width=`${Math.round(100*state.batch.completed/state.batch.indices.length)}%`; return;
      }
      if(elapsed>2){$('progressTitle').textContent='正在执行几何规则';$('progressText').textContent=currentMode()==='general'?'检查孔槽几何、薄壁与通用设计风险':'检查孔槽、壁厚与指定方向的可达性';}
      if(elapsed>12){$('progressTitle').textContent='几何计算仍在进行';$('progressText').textContent='复杂拓扑需要更多时间，请保持页面打开';}
      $('progressBar').style.width=`${Math.min(88,20+elapsed*2)}%`;
    },750);
  } else clearInterval(activeProgress);
}

async function requestJson(url, options = {}) {
  const response = await fetch(url,options);
  let data;
  try { data=await response.json(); } catch { throw new Error('服务返回了无法读取的响应，请检查本地几何服务。'); }
  if (!response.ok) {
    const payload = data.detail && typeof data.detail === 'object' && !Array.isArray(data.detail) ? data.detail : data;
    const error = new Error(typeof payload.detail === 'string' ? payload.detail : typeof payload.error==='string' ? payload.error : `请求失败（${response.status}），请检查文件与加工条件。`);
    error.code = payload.code; error.bodyCount = payload.bodyCount; error.bodies = payload.bodies;
    throw error;
  }
  return data;
}

async function analyze() {
  if(state.busy)return;
  if(state.source==='solidworks'&&!canAnalyzeSw())return toast('请等待宿主就绪，并激活一个 SolidWorks 零件。',true);
  if(state.bodyCount>1) return analyzeBodies([...state.checkedBodies]);
  let settings;
  try { settings=getSettings(); } catch(error){toast(error.message,true);return;}
  if(!state.source) return toast('请先上传一个 STEP 模型，或选择演示样件。',true);
  clearReview();
  const epoch=++analysisEpoch;
  setBusy(true);
  const start=performance.now();
  try {
    const result=await requestAnalysis(settings);
    if(epoch!==analysisEpoch)return;
    if (!result.selectedBody && state.bodyIndex != null) result.selectedBody={index:state.bodyIndex,count:state.bodyCount,name:state.bodies.find(x=>Number(x.index)===state.bodyIndex)?.name || `实体 ${state.bodyIndex+1}`};
    state.result=result;state.resultSourceKey=sourceKey();state.selectedIssue=null;state.selectedFace=null;state.filter='priority';state.dirty=false;state.analyzedAt=new Date();
    result.reviewedAt=state.analyzedAt.toISOString();
    $('settingsNote').textContent=modeSettingsNote();$('settingsNote').classList.remove('dirty-note');
    renderResult((performance.now()-start)/1000);
    drawModel(result);
    selectFirstFinding(result);
    const riskCount=result.issues.filter(x=>matchesIssueFilter(x,'priority')).length;
    if(!swBridge?.enabled)toast(riskCount?`检查完成，先看 ${riskCount} 项重点问题。`:'检查完成，仍需厂家复核工艺。');
  }catch(error){if(epoch!==analysisEpoch||error.code==='MODEL_CHANGED')return;showAnalysisError(error);toast(error.code==='MULTIPLE_SOLIDS'?`已识别 ${state.bodyCount} 个实体，请勾选后分别检测。`:error.message||'模型审查失败，请检查本地服务。',error.code!=='MULTIPLE_SOLIDS');$('progressTitle').textContent='审查未完成';}
  finally{if(epoch===analysisEpoch)setBusy(false);}
}

async function requestAnalysis(settings) {
  let result;
  if(state.source==='solidworks') {
    const key=sourceKey(),model=state.swModel;
    if(!canAnalyzeSw())throw Object.assign(new Error('请激活一个 SolidWorks 零件并等待宿主就绪。'),{code:'NOT_READY'});
    const {result:report,snapshot}=await swBridge.request(settings);
    if(state.source!=='solidworks'||key!==sourceKey()
      ||!snapshot||snapshot.documentIdentity!==model.documentIdentity||snapshot.generation!==model.generation)
      throw Object.assign(new Error('活动零件已变更，请重新检查。'),{code:'MODEL_CHANGED'});
    result=report;result.solidWorksSnapshot=snapshot;
  } else if(state.source==='upload') {
    const form=new FormData(); form.append('file',state.file); form.append('settings',JSON.stringify(settings));
    result=await requestJson('/api/analyze',{method:'POST',body:form});
  } else result=await requestJson(`/api/examples/${encodeURIComponent(state.source)}/analyze`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(settings)});
  if(!result || !Array.isArray(result.issues)) throw new Error('几何引擎返回的结果结构不完整，请重试。');
  return result;
}
async function analyzeBodies(requestedIndices) {
  if(state.busy)return;
  if(state.source==='solidworks'&&!canAnalyzeSw())return toast('请先激活一个 SolidWorks 零件。',true);
  const indices=[...new Set(requestedIndices)].filter(index=>state.bodyReviews.has(index));
  if(!indices.length)return toast('请先勾选至少一个实体。',true);
  let settings;
  try { settings=getSettings(); } catch(error){toast(error.message,true);return;}
  delete settings.bodyIndex;
  const signature=settingsSignature(settings);
  saveNotes();
  state.bodyReviews=queueBodyReviews(state.bodyReviews,indices,signature);
  const epoch=++analysisEpoch;
  const batch=state.batch={indices,completed:0,success:0,failed:0,activeIndex:indices[0],running:true,stopRequested:false,stopped:false};
  clearReview(); setBusy(true);
  try {
    for(const index of indices) {
      if(epoch!==analysisEpoch)return;
      if(batch.stopRequested){batch.stopped=true;break;}
      saveNotes(); state.bodyIndex=index; loadNotes(); clearReview();
      batch.activeIndex=index;
      state.bodyReviews=updateBodyReview(state.bodyReviews,index,{status:'running'});
      renderBodyReviews();
      $('progressTitle').textContent=`正在检测实体 ${index+1}（${batch.completed+1}/${indices.length}）`;
      $('progressText').textContent='逐个实体独立分析，并分别保留检测结论';
      const started=performance.now();
      try {
        const result=await requestAnalysis({...settings,bodyIndex:index});
        if(epoch!==analysisEpoch)return;
        if(result.selectedBody?.index!==index || result.stats?.solidCount!==1) throw new Error('返回的实体范围与所选范围不一致，未采用该结果。');
        const reviewedAt=new Date().toISOString(); result.reviewedAt=reviewedAt;
        state.bodyReviews=updateBodyReview(state.bodyReviews,index,{status:'success',result,duration:(performance.now()-started)/1000,reviewedAt});
        batch.success++;
      } catch(error) {
        if(epoch!==analysisEpoch||error.code==='MODEL_CHANGED')return;
        state.bodyReviews=updateBodyReview(state.bodyReviews,index,{status:'error',error:error.message||'当前实体分析失败。',duration:(performance.now()-started)/1000});
        batch.failed++;
      }
      batch.completed++;
      renderBodyReviews();
    }
  } finally {
    batch.running=false;
    if(epoch===analysisEpoch){
      for(const [index,entry] of state.bodyReviews)if(entry.status==='queued')state.bodyReviews=updateBodyReview(state.bodyReviews,index,{status:'idle',signature:null});
      setBusy(false);
      const first=indices.find(index=>state.bodyReviews.get(index)?.status==='success'&&state.bodyReviews.get(index).result.issues.some(i=>matchesIssueFilter(i,'priority')))
        ?? indices.find(index=>state.bodyReviews.get(index)?.status==='success') ?? indices.find(index=>state.bodyReviews.get(index)?.status==='error') ?? indices[0];
      showBodyReview(first);
    }
  }
  if(epoch===analysisEpoch&&(!swBridge?.enabled||batch.failed||batch.stopped))toast(`${batch.stopped?'分体检测已停止':'分体检测完成'}，成功 ${batch.success}，失败 ${batch.failed}。可切换查看各实体。`,!!batch.failed);
}

const number = (v, digits=1) => Number.isFinite(Number(v)) ? Number(v).toLocaleString('zh-CN',{maximumFractionDigits:digits}) : '—';
function valueText(v){if(v==null)return '—';if(typeof v==='object')return Object.entries(v).map(([k,n])=>`${k}: ${typeof n==='number'?number(n,3):String(n)}`).join(' · ');return typeof v==='number'?number(v,3):String(v);}

function renderResult(duration) {
  state.resultDuration=duration;
  const r=state.result, stats=r.stats||{}, issues=r.issues;
  faceFindings.clear();
  for(const issue of orderedReviewIssues(issues))for(const id of highlightFaces(issue)){
    const key=String(id);
    if(!faceFindings.has(key))faceFindings.set(key,issue);
  }
  syncSwLayout();
  updateExportAvailability();
  $('modelName').textContent=`${state.source==='solidworks'?currentSourceName():r.fileName||'零件模型.step'}${r.selectedBody?.count>1?(english?' · Body ':' · 实体 ')+(r.selectedBody.index+1):''}`;
  updateBodyScope(r.selectedBody);
  const counts={critical:0,warning:0,info:0};for(const issue of issues)counts[issue.severity]=(counts[issue.severity]||0)+1;
  for(const key of ['critical','warning','info']) {
    $(key+'Count').textContent=counts[key];
    document.querySelector(`.metric[data-filter="${key}"]`)?.classList.toggle('is-empty',counts[key]===0);
  }
  $('resultTotal').textContent=`${counts.critical+counts.warning} 项重点`;
  renderReviewStatus();
  const dims=stats.dimensions||[];
  $('statDimensions').textContent=Array.isArray(dims)?dims.map(v=>number(v,1)).join(' × '):['x','y','z'].map(k=>number(dims[k],1)).join(' × ');
  $('statVolume').textContent=number(stats.volume,1);
  $('statFaces').textContent=`${number(stats.faceCount,0)} / ${number(stats.solidCount,0)}`;
  $('statValid').textContent=stats.valid===true?'有效实体':stats.valid===false?'需修复':'未提供';
  $('statValid').className=stats.valid===true?'valid':stats.valid===false?'invalid':'';
  renderIssues();renderCoverage();renderReviewContext();renderDirectionReview();renderManufacturingReview();
  $('resultsFooter').innerHTML=`${icon('clock')}<span>检查完成 · ${number(duration,1)} 秒</span>`;
  pricing?.render();
}

function matchesIssueFilter(issue,filter) {
  return filter==='all'||(filter==='priority'?(issue.severity==='critical'||issue.severity==='warning'):issue.severity===filter);
}
function issueCopy(issue) {
  if(english)return EN.issueEnglish(issue,state.result);
  if(issue.rule==='sheet-hole-near-bend')return {title:'孔离折弯区太近',detail:`孔边净距 ${number(issue.measured,2)} mm，参考建议至少 ${number(issue.threshold,2)} mm。`,action:'请厂家确认孔变形风险及加工顺序，必要时讨论移动孔位。'};
  const copies={
    'sheet-bend-radius':['折弯内R偏小','内半径小于板厚参考，需复核开裂风险。','确认材料状态、轧向与模具；必要时讨论增大内R。'],
    'sheet-hole-diameter':['孔径比板厚小','小孔可能影响切割或冲孔质量。','请厂家确认孔的加工方式和精度，必要时放大或后钻孔。'],
    'sheet-metal-candidate':['局部钣金特征待复核','局部能测到板厚，尚未完整识别整件结构。','核对原始钣金设计与实际成形方式。'],
    'curved-surface-entry-review':['内弧处可能难进刀','内弧附近有遮挡，需核对刀具能否进入。','让厂家确认进刀方向，并检查刀具、刀柄是否碰撞。'],
    'thin-planar-wall':['局部壁厚偏薄','这处薄壁加工时可能变形。','请厂家确认支撑和加工顺序，必要时讨论增厚。'],
    'hole-depth-ratio':['孔深径比偏大','孔深相对孔径偏大，可能增加加工难度。','请厂家确认钻削方案，必要时讨论减深或双面加工。'],
    'hole-tool-diameter':['孔径小于已填刀径','当前填写的刀具可能无法直接加工此孔。','确认小直径刀具或其他工艺，再决定是否改孔径。'],
    'hole-tool-reach':['孔深超过已填刀长','当前填写的有效刀长可能不足。','请厂家确认刀长和刀柄间隙。'],
    'hole-direction':['此孔需要其他加工方向','孔轴线与当前填写的进刀方向不一致。','请厂家确认是否需要翻面或换装夹。'],
    'small-internal-radius':['内圆角小于已填刀具半径','当前方向使用该刀具时，可能无法做到这个圆角。','请厂家确认更小刀具，或讨论放大圆角。'],
    'pocket-depth-width':['型腔较深窄','这处型腔可能存在刀具伸出和排屑困难。','请厂家确认有效刀长、刀柄间隙及排屑空间。'],
    'pocket-tool-width':['型腔可能容不下已填刀具','型腔短边小于当前填写的最小刀径。','请厂家确认更小刀具或其他加工方案。'],
    'pocket-tool-reach':['型腔深度超过已填刀长','当前填写的有效刀长可能到不了腔底。','请厂家核对刀具长度，并验证刀柄碰撞。'],
    'internal-radius-tool-profile':['圆角需核对刀具','这个内圆角还未完成实际刀具验证。','请厂家按圆角尺寸和加工方向确认刀具。'],
    'curved-surface-tool-review':['曲面刀具需确认','曲面的刀具轮廓与加工方案尚未确认。','请厂家确认刀具轮廓和表面质量。'],
    'hole-tool-confirmation':['孔加工方案需确认','已测量孔尺寸，实际刀具仍待确认。','请厂家核对孔径、深度及钻削方案。'],
    'pocket-sharp-internal-corners':['内直角需确认加工方案','普通铣刀会留下内圆角，需确认功能是否允许。','请厂家确认圆角、避空或清根方案。'],
    'six-axis-sample-review':['遮挡区域需人工复核','部分区域在坐标轴采样中未见，需补充工艺判断。','请厂家结合刀具和装夹确认加工路径。'],
  };
  const copy=copies[issue.rule];
  const short=value=>String(value||'').split(/[。！？]/)[0].slice(0,68);
  return copy?{title:copy[0],detail:copy[1],action:copy[2]}:{title:issue.title||'需确认的加工问题',detail:short(issue.detail),action:short(issue.suggestion)||'请厂家结合实际刀具和装夹复核。'};
}
function renderIssues(){
  if(!state.result)return;
  document.querySelectorAll('[data-filter]').forEach(x=>x.classList.toggle('active',x.dataset.filter===state.filter));
  const issues=orderedReviewIssues(state.result.issues).filter(x=>matchesIssueFilter(x,state.filter));
  $('issueFilterLabel').textContent=state.filter==='priority'?'先看红色问题':state.filter==='all'?'全部记录':'点击问题查看建议';
  if(!issues.length){
    const otherIssues=state.result.issues.length;
    const title=state.filter==='priority'?'暂无明确风险':'本分类暂无记录';
    const detail=otherIssues?`还有 ${otherIssues} 条待确认记录，需厂家复核。`:'这不代表已确认可加工，仍需厂家复核。';
    $('issueList').innerHTML=`<div class="results-empty">${icon('info')}<strong>${escapeHtml(title)}</strong><p>${escapeHtml(detail)}</p><button type="button" class="empty-review-action" ${otherIssues?'data-show-all-issues':'data-show-review-coverage'}>${otherIssues?'查看其他记录':'查看检查范围'}</button></div>`;
    return;
  }
  $('issueList').innerHTML=issues.map((issue,index)=>{
    const active=String(issue.id)===String(state.selectedIssue), severity=['critical','warning','info'].includes(issue.severity)?issue.severity:'info';
    const copy=issueCopy(issue);
    if(english)issue=EN.englishIssue(issue,state.result);
    return `<article class="issue-card${active?' active':''}" data-issue="${escapeHtml(issue.id)}"><button class="issue-toggle" data-select-issue="${escapeHtml(issue.id)}" aria-expanded="${active}"><span class="issue-index">${String(index+1).padStart(2,'0')}</span><span class="issue-title-group"><strong>${escapeHtml(copy.title)}</strong><span class="issue-tags"><span class="severity-tag ${severity}">${severityLabels[severity]}</span></span></span>${icon('chevron','issue-arrow')}</button><div class="issue-details"><p class="issue-brief">${escapeHtml(copy.detail)}</p><div class="issue-action"><strong>下一步</strong><p>${escapeHtml(copy.action)}</p></div>${issue.faceIds?.length?`<button class="face-link" data-locate-issue="${escapeHtml(issue.id)}">${icon('target')}${severity==='info'?'查看位置':'定位红色问题'}</button>`:''}<details class="issue-evidence"><summary>检测详情</summary><p>${escapeHtml(issue.detail)}</p>${issue.measured!=null||issue.threshold!=null?`<div class="measurement-row"><div class="measurement-box"><span>实测 / 识别结果</span><strong>${escapeHtml(valueText(issue.measured))}</strong></div><div class="measurement-box"><span>参考值 / 条件</span><strong>${escapeHtml(valueText(issue.threshold))}</strong></div></div>`:''}<p>${escapeHtml(issue.suggestion||'请结合实际工艺复核。')}</p><small>${escapeHtml(issue.title)} · ${escapeHtml(issue.rule)}</small></details></div></article>`;
  }).join('');
  $('issueList').querySelectorAll('[data-select-issue]').forEach(x=>x.addEventListener('click',()=>{if(String(state.selectedIssue)===x.dataset.selectIssue)clearSelection();else selectIssue(x.dataset.selectIssue);}));
  $('issueList').querySelectorAll('[data-locate-issue]').forEach(x=>x.addEventListener('click',()=>{
    const id=x.dataset.locateIssue;
    selectIssue(id);
    if(swBridge?.enabled){
      showSwPage('review');
      revealSwFinding(state.result.issues.find(i=>String(i.id)===id),true);
    }else focusIssue(id);
  }));
}

function selectIssue(id, scroll=false){
  clearFocus();
  state.selectedIssue=id;state.selectedFace=null;state.selectedObservation=null;state.observationFaceIds=[];renderDirectionReview();
  const issue=state.result?.issues?.find(x=>String(x.id)===String(id));
  if(issue&&!matchesIssueFilter(issue,state.filter))state.filter=issue.severity==='info'?'info':'priority';
  colorFaces();renderIssues();renderSwFinding();
  if(swBridge?.enabled&&scroll){pointAtFinding(issue);return;}
  if(scroll){const card=[...$('issueList').querySelectorAll('.issue-card')].find(x=>x.dataset.issue===String(id));revealElement(card);card?.scrollIntoView({block:'nearest',behavior:'smooth'});}
}
function clearSelection(){clearFocus();state.selectedIssue=null;state.selectedFace=null;state.selectedObservation=null;state.observationFaceIds=[];renderDirectionReview();colorFaces();renderIssues();renderSwFinding();}
function clearFocus(){
  closeSimulation();
  isolated=false;markerPoint=null;$('swMarker').hidden=true;
  document.body.classList.toggle('sw-isolated',false);
}
function highlightFaces(issue){
  // Near-bend measurements include a reference plane in the report. The
  // panel itself is not defective. Highlight the hole and the bend only.
  if(swBridge?.enabled&&issue?.rule==='sheet-hole-near-bend'){
    const ids=new Set(issue.faceIds);
    const related=state.result.features?.filter(f=>['sheet-metal-hole','sheet-metal-bend'].includes(f.type));
    const marked=related?.flatMap(f=>f.faceIds.filter(id=>ids.has(id)));
    if(marked?.length)return marked;
  }
  return issue?.faceIds||[];
}
function pointAtFinding(issue){
  if(!state.renderer||!swBridge?.enabled||!issue?.faceIds?.length)return;
  const hole=issue.rule==='sheet-hole-near-bend'&&state.result.features?.find(f=>f.type==='sheet-metal-hole'&&f.faceIds.some(id=>issue.faceIds.includes(id)));
  const ids=new Set((hole?.faceIds||issue.faceIds).map(String));
  const box=new THREE.Box3();
  modelRoot.updateMatrixWorld(true);
  for(const mesh of state.faceMeshes)if(ids.has(String(mesh.userData.faceId)))box.expandByObject(mesh);
  if(box.isEmpty())return;
  markerPoint=box.getCenter(new THREE.Vector3());
  const pose=state.result.simulation?.checks?.[issue.simulationIndex]?.poses?.[0];
  if(pose)markerPoint.fromArray(pose.firstHit?.witness||pose.hit?.witness||pose.point).add(modelRoot.position);
  if(issue.rule==='thin-planar-wall'){
    const sample=state.result.features?.find(f=>f.type==='sampled-planar-wall'&&issue.faceIds.every(id=>f.faceIds.includes(id)))?.sample;
    if(sample?.start&&sample?.end)markerPoint.fromArray(sample.start).lerp(new THREE.Vector3(...sample.end),.5).add(modelRoot.position);
  }
  $('swMarker').setAttribute('data-tone',issue.severity==='info'?'note':'risk');
  requestDraw();
}
function revealSwFinding(issue,zoom=false){
  if(!issue)return;
  if(!state.renderer){renderSwFinding();return;}
  if(state.section)setSection(false);
  if(state.wireframe){
    state.wireframe=false;
    $('wireframeButton').setAttribute('aria-pressed','false');updateViewerMode();
  }
  setView('iso');
  pointAtFinding(issue);
  // Keep the whole part as context on first review. Ghost other faces for
  // bores and inner surfaces so the outside skin cannot hide a finding.
  isolated=!!markerPoint&&(zoom||/^(sim-|hole-|curved-surface-entry|small-internal-radius|pocket-|sheet-hole-)/.test(issue.rule));
  document.body.classList.toggle('sw-isolated',isolated);
  colorFaces();renderSwFinding();
  if(zoom)focusIssue(issue.id);
}
function focusIssue(id){
  if(!controls)return;
  const issue=state.result?.issues?.find(x=>String(x.id)===String(id));
  const box=new THREE.Box3();
  const ids=new Set(highlightFaces(issue).map(String));
  state.faceMeshes.filter(mesh=>ids.has(String(mesh.userData.faceId))).forEach(mesh=>box.expandByObject(mesh));
  if(box.isEmpty())return toast('此问题没有可显示的关联曲面。');
  const center=box.getCenter(new THREE.Vector3()), delta=camera.position.clone().sub(controls.target);
  camera.updateMatrixWorld();
  const size=box.getSize(new THREE.Vector3());
  const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0);
  const up=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1);
  const projectedHalf=(axis)=>(Math.abs(axis.x)*size.x+Math.abs(axis.y)*size.y+Math.abs(axis.z)*size.z)/2;
  const aspect=Math.max($('viewer').clientWidth,1)/Math.max($('viewer').clientHeight,1);
  const partSize=Math.max(...(modelSize?.toArray()||size.toArray()),1);
  // Frame the associated faces in the current view, with room for nearby geometry.
  camera.userData.span=Math.max(projectedHalf(up),projectedHalf(right)/aspect)*1.7;
  camera.userData.span=Math.max(camera.userData.span,partSize*.06/Math.min(aspect,1));
  camera.zoom=1;
  controls.target.copy(center);camera.position.copy(center).add(delta);
  resizeViewer();controls.update();
}

function renderCoverage(){
  const r=state.result;
  if(english)return englishCoverage(r);
  const statusLabels={checked:'已检查',partial:'部分覆盖',not_checked:'未覆盖',unsupported:'未覆盖',manual:'人工确认',passed:'已检查',warning:'部分覆盖'};
  $('coverageList').innerHTML=(r.coverage||[]).map(item=>{
    const status=String(item.status||'not_checked'), checked=['checked','passed'].includes(status), partial=['partial','warning','manual'].includes(status);
    return `<div class="coverage-item ${checked?'':partial?'manual':'unsupported'}">${icon(checked?'check':partial?'info':'cross')}<div><strong>${escapeHtml(item.name)}</strong><p>${escapeHtml(item.detail)}</p></div><span class="coverage-status">${escapeHtml(statusLabels[status]||status)}</span></div>`;
  }).join('')||'<div class="coverage-placeholder">引擎未返回检查范围，请人工核对报告适用性。</div>';
  const texts=[...(r.assumptions||[]),...(r.warnings||[])].map(x=>typeof x==='string'?x:valueText(x));
  $('assumptions').innerHTML=`${icon('info')}<p>${escapeHtml(texts.length?texts.join('；'):'本次几何检查不覆盖图纸公差、表面粗糙度、材料状态与真实夹具碰撞。')}</p>`;
}

function confirmations(){return Object.fromEntries(confirmationFields.map(field=>[field.key,$(field.id).value]));}
function reportData(){const values=confirmations();return {...state.result, reviewStatus:deriveReviewStatus(state.result),priceEstimate:pricing?.estimateFor(state.result,sourceKey(),state.dirty), manufacturerConfirmations:values, manufacturerConfirmationStatus:confirmationStatuses(values), reviewScope:`${state.result?.settings?.process==='sheet_metal'?'钣金几何预检':modeLabel(resultMode(state.result))}；几何预审，非投产放行`, settingsChangedSinceReview:state.dirty};}
function safeFileName(){const base=(state.result?.fileName||'part').replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_');const body=state.result?.selectedBody;return body?.count>1?`${base}_${english?'body':'实体'}${Number(body.index)+1}-of-${body.count}`:base;}
function exportJson(){
  if(!state.result)return;
  if(state.resultSourceKey!==sourceKey())return toast('零件已切换，请先运行当前零件的几何审查。',true);
  const exported=reportData();
  const blob=new Blob([JSON.stringify(english?EN.englishReport(exported):exported,null,2)],{type:'application/json;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=safeFileName()+(english?'_dfm-review.json':'_几何审查.json');a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);toast('已导出几何结果、检查条件及厂家确认事项。');
}
function exportBodyBatch(){
  if(state.busy || ![...state.bodyReviews.values()].some(entry=>['success','error'].includes(entry.status)))return;
  saveNotes();
  const currentSignature=settingsSignature();
  const bodies=[...state.bodyReviews.values()].map(entry=>{
    let notes={};
    try{notes=JSON.parse(localStorage.getItem(`zhiqian-manufacturer-notes:v2:${sourceKey(entry.index)}`)||'{}')||{};}catch{/* Optional storage. */}
    const manufacturerConfirmations=Object.fromEntries(confirmationFields.map(field=>[field.key,typeof notes[field.id]==='string'?notes[field.id]:'']));
    const manufacturerConfirmationStatus=confirmationStatuses(manufacturerConfirmations);
    const reviewStatus=entry.result?deriveReviewStatus(entry.result):null;
    const stale=entry.status==='success'?!isBodyReviewCurrent(entry,currentSignature):null;
    const priceEstimate=entry.result?pricing?.estimateFor(entry.result,sourceKey(entry.index),stale):null;
    return {index:entry.index,name:entry.name||`实体 ${entry.index+1}`,status:entry.status,dimensions:entry.dimensions,volume:entry.volume,error:entry.error,reviewedAt:entry.reviewedAt,duration:entry.duration,reviewStatus,priceEstimate,manufacturerConfirmations,manufacturerConfirmationStatus,settingsChangedSinceReview:stale,report:entry.result?{...entry.result,reviewStatus,priceEstimate,manufacturerConfirmations,manufacturerConfirmationStatus,reviewScope:`${modeLabel(resultMode(entry.result))}；仅此实体的几何预检`}:null};
  });
  const report={fileName:currentSourceName(),exportedAt:new Date().toISOString(),bodyCount:state.bodyCount,summary:summarizeBodyReviews(state.bodyReviews),reviewScope:'各实体分别作为独立零件检测；未检测或失败实体无可用结论，未检查实体之间的配合、干涉或装配关系。',currentRequestedSettings:JSON.parse(currentSignature),bodies};
  if(english){report.reportLanguage='en';for(const b of bodies)if(b.report)b.report=EN.englishReport(b.report)}
  const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=`${(currentSourceName()||'part').replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_')}_${english?'body-summary':'分体审查汇总'}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
  toast('已导出分体汇总，包含各实体的检测状态、报告和厂家确认记录。');
}
function printReport(){
  if(!state.result)return;
  if(state.resultSourceKey!==sourceKey())return toast('零件已切换，请先运行当前零件的几何审查。',true);
  const r=state.result,s=r.settings||{},c=confirmations(),stats=r.stats||{},context=r.reviewContext||{},mode=resultMode(r),general=mode==='general';
  const checkStatus=deriveReviewStatus(r);
  const estimate=pricing?.estimateFor(r,sourceKey(),state.dirty);
  const priceRange=value=>value?`¥${number(value.low,2)}～¥${number(value.high,2)}`:'—';
  const priceHtml=estimate?`<h2>价格预算（非厂家报价）</h2><p>数量 ${escapeHtml(estimate.quantity??estimate.inputs?.quantity??'—')} 件；单件 ${escapeHtml(priceRange(estimate.unitPrice))}；本批 ${escapeHtml(priceRange(estimate.batchPrice))}。</p><p>${escapeHtml(s.process==='sheet_metal'?'钣金下料、折弯与后处理待厂家核价。':estimate.status==='stale'?'条件已更改，请重新检查后估算。':estimate.needsManualQuote?'仅常规CNC假设预算，特殊工艺未计入，需厂家核价。':'按本工具演算费率估算，非实时行情或厂家报价。')}</p>${estimate.breakdown?.length?`<table><tr><th>成本项</th><th>本批预算</th></tr>${estimate.breakdown.map(item=>`<tr><td>${escapeHtml(item.label)}</td><td>${escapeHtml(priceRange({low:item.batchLow,high:item.batchHigh}))}</td></tr>`).join('')}</table>`:''}<ul>${[...(estimate.assumptions||[]),...(estimate.exclusions||[])].map(item=>`<li>${escapeHtml(item)}</li>`).join('')}</ul>`:'';
  const scope=r.selectedBody?.count>1 ? `${selectedBodyText(r.selectedBody)}；其他实体请查看各自报告，实体间装配关系未检查。` : '本次提交的单个实体。';
  const conditions=s.process==='sheet_metal'?[
    ['加工方式','钣金几何预检'],['材料',displayCondition(s.material)],['识别板厚',displayCondition(r.sheetMetalReview?.thickness,'mm')],['已识别圆柱折弯',r.sheetMetalReview?.bends?.length??0],['识别状态',r.sheetMetalReview?.status||'not_checked'],['包围盒 / mm',valueText(stats.dimensions)],['体积 / mm³',number(stats.volume)],
  ]:[
    ['审查模式',modeLabel(mode)],['材料',displayCondition(s.material)],
    ['进刀方向',displayCondition(s.direction)],['最小刀具直径',displayCondition(s.minToolDiameter,'mm')],
    [general?'薄壁参考阈值（非设备极限）':'薄壁预警阈值',displayCondition(s.minWall,'mm')],
    [general?'孔深径比参考值（非设备极限）':'最大孔深径比',displayCondition(s.maxHoleRatio)],
    ['矩形盲腔深宽比参考（非设备极限）',displayCondition(r.pocketReview?.referenceDepthWidthRatio)],
    ['最大刀具伸出长度',displayCondition(s.maxToolLength,'mm')],
    ['包围盒 / mm',valueText(stats.dimensions)],['体积 / mm³',number(stats.volume)],
  ];
  const sim=r.simulation;
  if(sim){
    conditions.push(['试算条件',sim.basis||sim.reason||'适用范围未确认']);
    if(sim.type==='cnc'){
      conditions.push(['采样与姿态',sim.checks.length+' 个采样点，试算 '+sim.attempts+' 次']);
      if(!sim.reference)conditions.push(['刃长 / 杆径 / 柄径',[s.fluteLength,s.shankDiameter,s.holderDiameter].map(v=>v==null?'示例':v+' mm').join(' / ')]);
    }else if(sim.checks.length)conditions.push(['展开与支撑','展开约 '+sim.checks[0].flatLength+' mm，最小支撑余量 '+sim.checks[0].supportMargin+' mm']);
  }
  const pending=Array.isArray(context.pendingConfirmations)?context.pendingConfirmations:[];
  const references=safeReferenceLinks(context.references,true);
  const snapshot=state.source==='solidworks'?r.solidWorksSnapshot:null;
  const nativeMetadata=snapshot?`原生零件：${escapeHtml(snapshot.title||r.fileName)}<br>SolidWorks 配置：${escapeHtml(snapshot.configuration||'未提供')}<br>模型版本（本次会话）：${escapeHtml(snapshot.generation??'未提供')}<br>`:'';
  let image='';try{state.renderer?.render(scene,camera);if(state.renderer&&state.faceMeshes.length)image=`<img src="${$('modelCanvas').toDataURL('image/png')}" alt="本次几何视图">`;}catch{/* Text report remains available. */}
  if(english){
    $('printReport').innerHTML=EN.printEnglish(r,confirmationFields.map(f=>c[f.key]),state.analyzedAt,estimate,image,escapeHtml);
    window.print();return;
  }
  const issues=r.issues.length?orderedReviewIssues(r.issues).map((x,i)=>`<div class="print-issue"><h3>${i+1}. [${escapeHtml(severityLabels[x.severity]||'待复核提示')}] ${escapeHtml(x.title)}</h3><p>${escapeHtml(x.detail)}<br>实测：${escapeHtml(valueText(x.measured))}；${general?'参考值 / 条件':'阈值 / 条件'}：${escapeHtml(valueText(x.threshold))}<br>建议：${escapeHtml(x.suggestion)}<br>关联面：${escapeHtml((x.faceIds||[]).join(', ')||'整体问题')}</p></div>`).join(''):`<p>${escapeHtml(checkStatus.summary)}</p>`;
  $('printReport').innerHTML=`
    <h1>制前 · ${s.process==='sheet_metal'?'钣金':'CNC'}设计审查报告</h1>
    <p class="print-meta">零件：${escapeHtml(r.fileName)}<br>${nativeMetadata}审查时间：${escapeHtml(state.analyzedAt?.toLocaleString('zh-CN'))} · 几何引擎：OpenCascade WASM<br>实体范围：${escapeHtml(scope)}</p>
    <h2>检查状态：${escapeHtml(checkStatus.title)}</h2><p>${escapeHtml(checkStatus.summary)}</p>${checkStatus.focusGroups.length?`<ul>${checkStatus.focusGroups.slice(0,3).map(group=>`<li>${escapeHtml(group.title)}：${group.count} 条记录，${group.faceIds.length} 个相关面。</li>`).join('')}</ul>`:''}${checkStatus.keyGaps.length?`<p>尚未验证或仅部分覆盖：${escapeHtml(checkStatus.keyGaps.map(item=>item.name).join('、'))}。</p>`:''}
    <p class="print-note">${escapeHtml(s.process==='sheet_metal'?'钣金几何预检，展开与折弯工艺待厂家确认。':general?'通用参考预检，厂家能力待确认。刀径、刀长及装夹方向未知，不据此判定不能加工。':modeLabel(mode)+'。')}本报告为几何预审，不是投产放行。${state.dirty?'界面设置已变更，本报告保留上次实际运行的分析条件。':''}未标记风险不能证明全部特征可加工。</p>
    ${image}<h2>实际分析条件与几何</h2><table>${conditions.map(([label,value])=>`<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`).join('')}</table>
    ${context.thresholdBasis?`<p>${escapeHtml(valueText(context.thresholdBasis))}</p>`:''}
    ${priceHtml}
    <h2>问题清单（${r.issues.length} 项）</h2>${issues}
    <h2>检查覆盖</h2><table><tr><th>检查项</th><th>覆盖情况</th><th>说明</th></tr>${(r.coverage||[]).map(x=>`<tr><td>${escapeHtml(x.name)}</td><td>${escapeHtml({checked:'已检查',partial:'部分覆盖',not_checked:'未覆盖'}[x.status]||x.status)}</td><td>${escapeHtml(x.detail)}</td></tr>`).join('')}</table>
    <h2>假设及限制</h2><ul>${[...(r.assumptions||[]),...(r.warnings||[])].map(x=>`<li>${escapeHtml(valueText(x))}</li>`).join('')}</ul>
    ${pending.length?`<h2>待加工方确认</h2><ul>${pending.map(x=>`<li>${escapeHtml(valueText(x))}</li>`).join('')}</ul>`:''}
    ${s.process==='sheet_metal'?'':directionPrintHtml(r)}
    ${manufacturingReviewItems(r).length?`<h2>系统整理的待复核项目</h2><p>以下项目未被系统验证，需人工复核。${escapeHtml(valueText(r.manufacturingReview?.scope||''))}</p><ul>${manufacturingReviewItems(r).map(item=>`<li>${escapeHtml(item.title)}${item.detail?`：${escapeHtml(valueText(item.detail))}`:''}（待复核）</li>`).join('')}</ul>${Array.isArray(r.manufacturingReview?.limitations)?`<p>${escapeHtml(r.manufacturingReview.limitations.map(valueText).join('；'))}</p>`:''}${safeReferenceLinks(r.manufacturingReview?.references,true)?`<p>${safeReferenceLinks(r.manufacturingReview.references,true)}</p>`:''}`:''}
    <h2>交厂家前审图清单</h2><p>“已记录”仅表示填写了文字，不表示要求已验证或可投产。</p><table><tr><th>项目</th><th>填写状态</th><th>记录</th></tr>${confirmationFields.map(field=>`<tr><th>${escapeHtml(field.label)}</th><td>${c[field.key].trim()?'已记录':'待补充'}</td><td>${escapeHtml(c[field.key].trim()?c[field.key]:'待与加工方确认').replace(/\n/g,'<br>')}</td></tr>`).join('')}</table>
    ${references?`<h2>参考依据</h2><p>${references}</p>`:''}`;
  window.print();
}

function wireEvents(){
  $('swEdit').addEventListener('click',()=>{
    swEditing=!swEditing;
    syncSwLayout();
  });
  $('swRepeat').addEventListener('click',analyze);
  $('swBody').addEventListener('change',()=>showBodyReview(Number($('swBody').value)));
  $('swPrev').addEventListener('click',()=>stepFinding(-1));
  $('swNext').addEventListener('click',()=>stepFinding(1));
  $('swLocate').addEventListener('click',()=>{
    const issue=state.result?.issues?.find(i=>String(i.id)===String(state.selectedIssue));
    if(!issue)return;
    if(!isolated)return revealSwFinding(issue,true);
    clearFocus();setView('iso');setSection(false);colorFaces();pointAtFinding(issue);renderSwFinding();
  });
  $('swDetails').addEventListener('click',()=>{
    if(!state.result?.issues.length)return openPanel('coveragePanel');
    if(state.selectedIssue==null&&swIssues().length)return selectFirstFinding(state.result);
    state.filter='all';renderIssues();showSwPage('list');
    const card=$('issueList').querySelector('.issue-card.active');
    if(card){card.querySelector('.issue-evidence').open=true;card.scrollIntoView({block:'nearest'});}
  });
  document.addEventListener('click',e=>{if(!e.target.closest('#reportDetails'))$('reportDetails').open=false;});
  for(const tab of document.querySelectorAll('[data-sw-page]'))tab.addEventListener('click',()=>{
    if(tab.dataset.swPage==='list'){state.filter='all';renderIssues();}
    showSwPage(tab.dataset.swPage);
    if(swPage==='review'){
      const issue=state.result?.issues?.find(i=>String(i.id)===String(state.selectedIssue));
      if(issue&&!markerPoint)revealSwFinding(issue);
    }
  });
  $('simOpen').addEventListener('click',toggleSimulation);
  $('simTarget').addEventListener('change',showPose);
  $('simCompare').addEventListener('click',()=>{
    $('simTarget').value=$('simCompare').dataset.pose;
    showPose();
  });
  $('simRange').addEventListener('input',()=>{stopPlayback();moveTool();});
  $('simHit').addEventListener('click',()=>{stopPlayback();seekHit();});
  $('simPlay').addEventListener('click',playApproach);
  $('bendPlay').addEventListener('click',playBend);
  $('bendRange').addEventListener('input',()=>{stopPlayback();drawBend();});
  $('fileInput').addEventListener('change',e=>acceptFile(e.target.files[0]));
  $('dropzone').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();if(!state.busy)$('fileInput').click();}});
  $('dropzone').addEventListener('click',e=>{if(state.busy)e.preventDefault();});
  for(const type of ['dragenter','dragover'])$('dropzone').addEventListener(type,e=>{e.preventDefault();if(!state.busy)$('dropzone').classList.add('dragover');});
  $('dropzone').addEventListener('dragleave',()=>$('dropzone').classList.remove('dragover'));
  $('dropzone').addEventListener('drop',e=>{e.preventDefault();$('dropzone').classList.remove('dragover');if(!state.busy)acceptFile(e.dataTransfer.files[0]);});
  document.addEventListener('dragover',e=>e.preventDefault());document.addEventListener('drop',e=>e.preventDefault());
  $('exampleSelect').addEventListener('change',()=>{
    if(swBridge?.enabled)return;
    const example=state.examples.find(x=>x.id===$('exampleSelect').value);if(!example)return;
    switchSource(example.id);$('fileInput').value='';$('uploadTitle').textContent=english?'Drop a part here':'拖入零件模型';$('uploadSubtitle').textContent='或点击选择 STEP 文件';refreshExample();markDirty();
  });
  $('analyzeButton').addEventListener('click',analyze);
  $('selectAllBodies').addEventListener('click',()=>{if(!state.busy){state.checkedBodies=new Set(state.bodies.map(body=>Number(body.index)));renderBodyReviews();}});
  $('clearBodySelection').addEventListener('click',()=>{if(!state.busy){state.checkedBodies.clear();renderBodyReviews();}});
  $('bodyChecklist').addEventListener('change',event=>{const input=event.target.closest('[data-body-check]');if(!input||state.busy)return;const index=Number(input.dataset.bodyCheck);if(input.checked)state.checkedBodies.add(index);else state.checkedBodies.delete(index);renderBodyReviews();$('bodyChecklist').querySelector(`[data-body-check="${index}"]`)?.focus();});
  for(const id of ['bodyChecklist','bodyResultTabs'])$(id).addEventListener('click',event=>{const button=event.target.closest('[data-body-view]');if(button)showBodyReview(Number(button.dataset.bodyView));});
  $('analyzeSelectedBodies').addEventListener('click',()=>analyzeBodies([...state.checkedBodies]));
  $('analyzeAllBodies').addEventListener('click',()=>{if(state.busy)return;state.checkedBodies=new Set(state.bodies.map(body=>Number(body.index)));analyzeBodies([...state.checkedBodies]);});
  $('stopBodyBatch').addEventListener('click',()=>{if(state.batch?.running){state.batch.stopRequested=true;renderBodyReviews();}});
  $('exportBodyBatch').addEventListener('click',exportBodyBatch);
  $('reviewStatusDetails').addEventListener('click',event=>{const issue=event.target.closest('[data-review-focus]');if(issue){selectIssue(issue.dataset.reviewFocus,true);return;}if(event.target.closest('[data-review-coverage]'))openPanel('coveragePanel');});
  $('issueList').addEventListener('click',event=>{if(event.target.closest('[data-show-all-issues]')){state.filter='all';renderIssues();}else if(event.target.closest('[data-show-review-coverage]'))openPanel('coveragePanel');});
  $('observationDirections').addEventListener('click',event=>{const button=event.target.closest('[data-observe-direction]');if(button)selectObservation(button.dataset.observeDirection);});
  $('clearObservation').addEventListener('click',clearObservation);
  $('process').addEventListener('change',()=>{
    processMaterials.set(materialProcess,$('material').value);materialProcess=currentProcess();
    if(processMaterials.has(materialProcess))$('material').value=processMaterials.get(materialProcess);
    updateModeUi();markDirty();
  });
  document.querySelectorAll('.setting-fields input,.setting-fields select:not(#process)').forEach(x=>x.addEventListener('change',markDirty));
  $('reviewMode').addEventListener('change',updateModeUi);
  $('material').addEventListener('change',updateModeUi);
  document.querySelectorAll('[data-view]').forEach(x=>x.addEventListener('click',()=>setView(x.dataset.view)));
  $('resetButton').addEventListener('click',()=>{
    setView('iso');
    if(!swBridge?.enabled)return clearSelection();
    state.wireframe=false;$('wireframeButton').setAttribute('aria-pressed','false');setSection(false);
    clearFocus();colorFaces();renderSwFinding();
  });
  $('wireframeButton').addEventListener('click',()=>{state.wireframe=!state.wireframe;$('wireframeButton').setAttribute('aria-pressed',String(state.wireframe));colorFaces();updateViewerMode();});
  $('sectionButton').addEventListener('click',()=>setSection(!state.section));$('sectionRange').addEventListener('input',updateSection);
  document.querySelectorAll('[data-filter]').forEach(x=>x.addEventListener('click',()=>{state.filter=x.dataset.filter;renderIssues();}));
  $('clearSelection').addEventListener('click',clearSelection);$('exportButton').addEventListener('click',exportJson);$('printButton').addEventListener('click',printReport);
  document.querySelectorAll('[data-scroll]').forEach(x=>x.addEventListener('click',()=>{openPanel(x.dataset.scroll);document.querySelectorAll('.rail-item').forEach(y=>y.classList.toggle('active',x===y));}));
  // The former shared draft cannot be attributed to a part safely.
  try{localStorage.removeItem('zhiqian-manufacturer-notes');}catch{/* Optional storage. */}
  for(const id of noteFieldIds)$(id).addEventListener('input',()=>{saveNotes();renderConfirmationStatus();});
}

let toolGroup,activePose,playFrame,priorFocus;
function stopPlayback(){
  if(playFrame)cancelAnimationFrame(playFrame);
  playFrame=0;$('simPlay').textContent='播放进刀';
  $('bendPlay').textContent='播放折弯';
}
function disposeTool(){
  stopPlayback();
  if(toolGroup){
    toolGroup.traverse(obj=>{obj.geometry?.dispose();obj.material?.dispose()});
    toolGroup.removeFromParent();toolGroup=null;
  }
  activePose=null;
}
function closeSimulation(){
  disposeTool();
  $('simPanel').hidden=true;
  $('simOpen').setAttribute('aria-expanded','false');
  $('simOpen').textContent='查看仿真';
  if(priorFocus){
    isolated=priorFocus.isolated;markerPoint=priorFocus.markerPoint;priorFocus=null;
    document.body.classList.toggle('sw-isolated',isolated);
    if(state.renderer){setView('iso');colorFaces();}
  }
}
function renderSimulation(report){
  closeSimulation();
  const v=report?.feasibility;
  $('simBar').hidden=!v;
  if(!v)return;
  $('simBar').setAttribute('data-state',v.status);
  $('simTitle').textContent=english?EN.verdictTitle(v):v.title;
  $('simTitle').title=english?EN.verdictReason(report):v.reason;
}
function toggleSimulation(){
  if(!$('simPanel').hidden)return closeSimulation();
  const sim=state.result?.simulation;
  if(!sim||state.busy||state.dirty)return;
  $('simPanel').hidden=false;$('simOpen').textContent='收起仿真';
  $('simOpen').setAttribute('aria-expanded','true');
  $('simScope').textContent=[sim.basis,sim.scope,sim.type==='cnc'?'网格参考偏差 '+number(sim.tolerance,3)+' mm。':'',sim.reason].filter(Boolean).join(' ');
  $('simReason').textContent=english?EN.verdictReason(state.result):state.result.feasibility.reason;
  $('simTools').hidden=true;$('simBend').hidden=true;$('simCompare').hidden=true;
  if(english)$('simScope').textContent=EN.basis(sim)+' · '+EN.scope(sim);
  $('simFact').textContent=english?EN.reasonText(sim.reason):sim.reason||'';$('simDetail').textContent='';
  if(sim.type==='sheet'){
    const b=sim.checks[0];
    if(!b)return;
    $('simBend').hidden=false;
    $('bendRange').max=b.frames.length-1;
    $('bendRange').value=b.frames.length-1;
    drawBend();
    if(english)return;
    $('simDetail').textContent='直边 '+b.flanges[0]+' + 折弯段 '+b.bendAllowance+' + 直边 '+b.flanges[1]+' mm。最小支撑余量 '+b.supportMargin+' mm。'+sim.basis;
    return;
  }
  const id=state.result.issues.find(i=>i.id===state.selectedIssue)?.simulationIndex;
  const labels={clear:'局部畅通',marginal:'间隙待核',blocked:'受阻'};
  const input=$('simTarget');
  input.replaceChildren();
  sim.checks.forEach((c,i)=>c.poses.forEach((p,j)=>{
    const opt=document.createElement('option');opt.value=i+'-'+j;
    opt.textContent=(i+1)+' · '+c.label+' '+c.faceId+' · '+(p.trial?'备选 ':p.alternative?'换向 ':'')+p.direction+' · Ø'+number(p.tool.diameter,3)+' '+(p.tool.extended?'加长':'')+labels[p.status];
    if(english)opt.textContent=poseLabel(c,p,i);
    input.append(opt);
    if(i===id&&j===0)opt.selected=true;
  }));
  if(!input.options.length)return;
  $('simTools').hidden=false;
  priorFocus={isolated,markerPoint};
  if(state.section)setSection(false);
  showPose();
}
function showPose(){
  disposeTool();
  const [i,j]=$('simTarget').value.split('-').map(Number);
  const c=state.result.simulation.checks[i],p=c.poses[j],t=p.tool;
  const hit=p.firstHit||p.hit;
  activePose={...p,hit,targetId:c.faceId};
  const compare=$('simCompare'),other=c.poses.findIndex(q=>q.status==='clear');
  compare.hidden=c.status!=='blocked'||other<1;
  if(!compare.hidden){
    const alt=c.poses[other];
    compare.textContent=j===0?'对比备选方案 · '+(alt.trial||'换向 '+alt.direction):'返回原方案 · 查看受阻处';
    compare.dataset.pose=i+'-'+(j===0?other:0);
  }
  const axis=p.direction==='斜向'?'斜向 ['+p.axis.map(v=>number(v,2)).join(', ')+']':p.direction;
  $('simFact').textContent=hit?(p.status==='blocked'?hit.part+'干涉':'网格间隙待核')+' · '+(c.faceId===hit.faceId?'面 '+c.faceId:'面 '+c.faceId+' → 面 '+hit.faceId):
    c.status==='undersize'?'等径刀小于厂家最小刀径':p.trial?'备选方案局部畅通 · 需确认刚性':p.alternative?'换装夹方向后局部畅通':'此处直线进刀未见干涉';
  $('simDetail').textContent=axis+' · '+({ball:'球刀',flat:'平刀',bore:'孔包络'})[t.kind]+' Ø'+number(t.diameter,3)+' · 刃长 '+number(t.flute,2)+' · 杆 Ø'+number(t.shank,2)+' · 柄 Ø'+number(t.holder,2)+' · 伸出 '+number(t.stickout,2)+' mm。'+(p.trial?'同一采样点已复算。':'原条件试算 '+c.attempts+' 次，受阻 '+c.blocked+' 次。');
  $('simHit').textContent=p.firstHit?'首次干涉':hit?'干涉位':'目标位';
  const summary=state.result.simulation.summary;
  $('simReason').textContent=p.firstHit?'距目标约 '+number(hit.distanceToTarget,2)+' mm 时首次检出干涉。':
    p.trial?'只复核当前点，原方案判定保持不变。':state.result.feasibility.reason;
  $('simScope').textContent=[state.result.simulation.basis,state.result.simulation.scope,
    '按成品网格试算，参考偏差 '+number(state.result.simulation.tolerance,3)+' mm。'+
    (p.firstHit?'二分定位首次超过偏差的重叠，结果受网格精度影响。':hit?'显示一个重叠位置，未定位首次干涉。':''),
    summary?'受阻 '+summary.blocked+' / '+summary.samples+' 点，涉及 '+summary.affectedFaces+' 个目标面。':'',
    hit?'涉及部位 '+p.hits.map(h=>h.part+'（面 '+h.faceId+'）').join('、'):'',
    state.result.simulation.reason].filter(Boolean).join(' ');
  if(english)englishPose(c,p,j);
  $('simPlay').disabled=$('simRange').disabled=$('simHit').disabled=!state.renderer;
  if(!state.renderer)return;
  toolGroup=new THREE.Group();
  const radius=t.diameter/2,ball=t.kind==='ball',offset=ball?radius:0;
  function piece(geometry,y,color){
    const obj=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color,metalness:.24,roughness:.53}));
    obj.position.y=y;toolGroup.add(obj);
  }
  function segment(r,start,end,color){
    if(end>start)piece(new THREE.CylinderGeometry(r,r,end-start,40),(start+end)/2-offset,color);
  }
  if(ball)piece(new THREE.SphereGeometry(radius,32,20,0,Math.PI*2,Math.PI/2,Math.PI/2),0,0xf4ae29);
  segment(radius,offset,t.flute,0xf4ae29);
  segment(t.shank/2,t.flute,t.stickout,0x3989bf);
  segment(t.holder/2,t.stickout,t.stickout+t.holderLength,0x365777);
  const axis3=new THREE.Vector3(...p.axis);
  toolGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),axis3);
  modelRoot.add(toolGroup);
  markerPoint=new THREE.Vector3(...(hit?.witness||p.point)).add(modelRoot.position);
  $('swMarker').setAttribute('data-tone',hit?'risk':'note');
  isolated=true;document.body.classList.toggle('sw-isolated',true);
  colorFaces();
  const center=new THREE.Vector3(...p.center).add(modelRoot.position);
  const reach=t.stickout+(hit?.lift||0)+Math.min(12,t.holderLength);
  const target=center.addScaledVector(axis3,reach*.4);
  const eye=new THREE.Vector3(1.35,-1.65,1.25).normalize();
  if(Math.abs(eye.dot(axis3))>.88)eye.set(.3,1,.4).normalize();
  camera.up.set(0,0,1);camera.zoom=1;
  camera.position.copy(target).addScaledVector(eye,Math.max(100,modelSize.length()*3,reach*2));
  camera.far=Math.max(camera.far,4*reach+1000);
  controls.target.copy(target);
  camera.userData.span=Math.max(reach*.68,t.holder*.86,4)/Math.min(1,$('viewer').clientWidth/Math.max($('viewer').clientHeight,1));
  resizeViewer();controls.update();seekHit();
}
function moveTool(lift){
  if(!toolGroup)return;
  const p=activePose;
  toolGroup.position.fromArray(p.center).addScaledVector(new THREE.Vector3(...p.axis),lift??p.travel*(1-Number($('simRange').value)/1000));
  requestDraw();
}
function seekHit(){
  if(!activePose)return;
  const lift=activePose.hit?.lift||0;
  $('simRange').value=Math.round(1000*(1-lift/activePose.travel));
  moveTool(lift);
}
function playApproach(){
  if(playFrame)return stopPlayback();
  if(!toolGroup)return;
  const start=performance.now(),stop=activePose.hit?.lift||0;
  const current=activePose.travel*(1-Number($('simRange').value)/1000);
  const from=current>stop+activePose.travel*.001?current:activePose.travel;
  $('simPlay').textContent='暂停';
  function advance(now){
    const t=Math.min(1,Math.max(0,(now-start)/2200));
    const lift=stop+(from-stop)*(1-t)**2;
    $('simRange').value=Math.round(1000*(1-lift/activePose.travel));moveTool(lift);
    if(t<1)playFrame=requestAnimationFrame(advance);
    else stopPlayback();
  }
  playFrame=requestAnimationFrame(advance);
}

function drawBend(){
  const b=state.result.simulation.checks[0],f=b.frames[Number($('bendRange').value)];
  const a=f.angle*Math.PI/360,half=b.dieOpening/2;
  const s=Math.min(130/Math.max(half,...b.flanges.map(l=>l+b.bendAllowance/2)),92/Math.max(...b.flanges.map(l=>l*Math.sin(a)+f.y)));
  const point=(x,y)=>(150+s*x)+' '+(100-s*y);
  const shoulder=f.y+Math.max(0,half-f.x)*Math.tan(a);
  const arc=f.radius?' A '+f.radius*s+' '+f.radius*s+' 0 0 0 ':' L ';
  const edge=(i,sign)=>point(sign*(f.x+b.flanges[i]*Math.cos(a)),f.y+b.flanges[i]*Math.sin(a));
  $('bendLine').setAttribute('d','M '+edge(0,-1)+' L '+point(-f.x,f.y)+arc+point(f.x,f.y)+' L '+edge(1,1));
  $('bendLine').setAttribute('stroke',f.margin<0?'#cd4133':'#22765e');
  $('dieLine').setAttribute('d','M 5 '+(100-s*shoulder)+' L '+point(-half,shoulder)+' M '+point(half,shoulder)+' L 295 '+(100-s*shoulder));
  $('bendAngle').textContent=f.angle+'°';
  if(english)return englishBend(b,f);
  $('simFact').textContent='展开约 '+b.flatLength+' mm · '+(f.margin<0?'短边悬空 ':f.x>=half?'需复核支点 ':'支撑余量 ')+f.margin+' mm';
  if(b.openingRange&&b.openingRange.above<b.openingRange.below){
    $('simReason').textContent=(b.firstLossAngle!=null?'约 '+b.firstLossAngle+'° 起支撑不足。':'')+
      '按几何支撑估算，'+b.openingRange.above+' < V < '+b.openingRange.below+' mm，实际模具待确认。';
  }
}
function playBend(){
  if(playFrame)return stopPlayback();
  const start=performance.now();
  $('bendPlay').textContent='暂停';
  function advance(now){
    const t=Math.min(1,Math.max(0,(now-start)/2300));
    $('bendRange').value=Math.round(t*Number($('bendRange').max));drawBend();
    if(t<1)playFrame=requestAnimationFrame(advance);else stopPlayback();
  }
  playFrame=requestAnimationFrame(advance);
}

function refreshExample(){
  const demo=state.examples.find(x=>x.id===state.source);
  if(!demo)return;
  const descriptions={
    reference:'60 × 40 × 12 mm plate with an 8 mm through hole.',
    warnings:'Deep hole, 0.7 mm wall and R0.6 inside corners.',
    'external-cylinder':'20 mm diameter solid cylinder, 30 mm long.',
    'rectangular-pocket':'4 × 16 mm opening, 26 mm deep. Check holder access.',
    'overhang-observation':'Compare visible and hidden areas below a narrow opening.',
    'sheet-bend':'Switch to sheet metal to check a hole near a 90° bend.'
  };
  $('sampleDescription').textContent=english?descriptions[demo.id]||'Run a review to inspect this sample.':demo.description;
  if(!state.result)$('modelName').textContent=english?englishText(demo.name):demo.name;
}
function poseLabel(c,p,i){
  const status={clear:'Clear',blocked:'Blocked',marginal:'Verify'};
  return (i+1)+' · '+EN.featureName(c.label)+' '+c.faceId+' · '+(p.trial?'Trial ':p.alternative?'Alt ':'')+
    (p.direction==='斜向'?'Tilt':p.direction)+' Ø'+number(p.tool.diameter,3)+' · '+status[p.status];
}
function englishPose(c,p,j){
  const hit=p.firstHit||p.hit,t=p.tool,sim=state.result.simulation;
  const comparison=c.poses.find(q=>q.status==='clear');
  if(!$('simCompare').hidden)$('simCompare').textContent=j===0?'Compare · '+EN.trialText(comparison,p):'Back to original setup';
  $('simFact').textContent=hit?(p.status==='blocked'?EN.toolPart(hit.part)+' interference':'Check clearance')+' · Face '+c.faceId+(hit.faceId===c.faceId?'':' → '+hit.faceId):
    c.status==='undersize'?'Bore below minimum diameter':p.trial?'Trial clear at this point':p.alternative?'Clear from another direction':'Clear at this point';
  const kind={ball:'Ball mill',flat:'End mill',bore:'Bore envelope'};
  $('simDetail').textContent=EN.approach(p)+' · '+kind[t.kind]+' Ø'+number(t.diameter,3)+' · Flute '+number(t.flute,2)+' · Shank Ø'+number(t.shank,2)+' · Holder Ø'+number(t.holder,2)+' · Stickout '+number(t.stickout,2)+' mm.';
  $('simReason').textContent=p.firstHit?'First interference about '+number(hit.distanceToTarget,2)+' mm short of target.':
    p.trial?'Only this point cleared. Verify rigidity and clamping.':EN.verdictReason(state.result);
  $('simScope').textContent=[EN.basis(sim),EN.scope(sim),'Mesh tolerance '+number(sim.tolerance,3)+' mm.',
    'Original trials '+c.attempts+' · Blocked '+c.blocked+'.',p.firstHit?'First overlap above mesh tolerance.':hit?'An overlap is shown. First contact was not refined.':'',
    sim.summary?'Blocked samples '+sim.summary.blocked+' / '+sim.summary.samples+' across '+sim.summary.affectedFaces+' face(s).':'',
    EN.reasonText(sim.reason)].filter(Boolean).join(' ');
}
function englishBend(b,f){
  const sim=state.result.simulation;
  $('simFact').textContent='Flat length '+b.flatLength+' mm · '+(f.margin<0?'Unsupported ':f.x>=b.dieOpening/2?'Check support ':'Margin ')+f.margin+' mm';
  $('simDetail').textContent='Straight + bend + straight = '+b.flanges[0]+' + '+b.bendAllowance+' + '+b.flanges[1]+' mm. Minimum margin '+b.supportMargin+' mm. '+EN.basis(sim);
  $('simReason').textContent=(b.firstLossAngle!=null?'First loss near '+b.firstLossAngle+'°. ':'')+
    (b.openingRange&&b.openingRange.above<b.openingRange.below?'Support only · '+b.openingRange.above+' < V < '+b.openingRange.below+' mm. Verify the die.':EN.verdictReason(state.result));
}
function englishContext(r){
  const panel=$('reviewContextPanel'),s=r.settings||{};
  const items=[EN.basis(r.simulation),EN.scope(r.simulation)];
  if(s.process!=='sheet_metal')items.push('Wall limit '+number(s.minWall,3)+' mm · Hole L/D '+number(s.maxHoleRatio,2)+' · '+(s.direction||'Sample approaches'));
  panel.innerHTML=items.map(t=>'<p>'+escapeHtml(t)+'</p>').join('');
  panel.classList.remove('hidden');
}
function englishCoverage(r){
  $('coverageList').innerHTML=EN.coverageEnglish(r).map(x=>{
    const checked=x.status==='checked';
    return '<div class="coverage-item '+(checked?'':'manual')+'">'+icon(checked?'check':'info')+'<div><strong>'+escapeHtml(x.name)+'</strong><p>'+escapeHtml(x.detail)+'</p></div><span class="coverage-status">'+escapeHtml(EN.coverageState[x.status]||'Check')+'</span></div>';
  }).join('');
  $('assumptions').textContent='Geometry screening only. Confirm drawing requirements, material, tooling and capabilities with the shop.';
}
function errorEnglish(error){
  const code=error?.code;
  const messages={MODEL_CHANGED:'The active part changed. Run the check again.',NO_ACTIVE_PART:'Open a part document first.',
    NOT_READY:'Wait for the add-in to connect and activate a part.',STEP_SIZE_LIMIT:'The STEP file exceeds 30 MB.',
    BODY_INDEX_OUT_OF_RANGE:'Select a valid body and run the check again.',INVALID_SETTINGS:'Review the process settings.',
    TIMEOUT:'The check timed out. Try simplifying the part.',INVALID_GEOMETRY:'Check for a valid closed solid.'};
  if(messages[code])return messages[code];
  const msg=String(error?.message||'');
  if(/多|独立实体/.test(msg)&&code==='MULTIPLE_SOLIDS')return 'Select the bodies to check.';
  if(/30 MB|30MB/.test(msg))return messages.STEP_SIZE_LIMIT;
  if(/超时|超过 120/.test(msg))return messages.TIMEOUT;
  if(/实体|壳体|STEP/.test(msg))return 'Check the STEP file for a closed solid. Re-export and retry.';
  return 'Review failed. Check the active part, settings and local service.'+(code?' ('+code+')':'');
}
function englishMessage(message,error){
  const t=englishText(message);
  if(!/[一-龥]/.test(t))return t;
  return error?errorEnglish({message}):'Review updated. Check the selected body.';
}
function changeLanguage(en){
  english=en;
  const open=!$('simPanel').hidden,chosen=$('simTarget').value,progress=$('simRange').value;
  const bend=$('bendRange').value,expanded=$('simPanel').querySelector('details').open;
  const cameraState=state.renderer&&open?{position:camera.position.clone(),up:camera.up.clone(),target:controls.target.clone(),zoom:camera.zoom,span:camera.userData.span}:null;
  const issueExpanded=[...document.querySelectorAll('.issue-evidence[open]')].map(el=>el.closest('[data-issue]').dataset.issue);
  $('faceTooltip').classList.add('hidden');$('toast').classList.add('hidden');
  if(open)closeSimulation();
  updateSwHostUi();updateModeUi();renderBodyReviews();renderConfirmationStatus();
  if(!state.file)$('uploadTitle').textContent=english?'Drop a part here':'拖入零件模型';
  if(state.examples.length&&state.source!=='upload')refreshExample();
  if(lastReviewError&&!$('analysisError').classList.contains('hidden'))$('analysisErrorDetail').textContent=english?errorEnglish(lastReviewError):lastReviewError.message;

  if(!state.result&&!state.source)$('modelName').textContent=english?'Waiting for a model':'等待载入模型';
  if(state.result&&!state.dirty){
    renderResult(state.resultDuration||0);
    renderSwFinding();
    for(const d of document.querySelectorAll('.issue-evidence'))d.open=issueExpanded.includes(d.closest('[data-issue]').dataset.issue);
    if(open){
      toggleSimulation();
      if(state.result.simulation?.type==='cnc'&&chosen){
        $('simTarget').value=chosen;showPose();$('simRange').value=progress;moveTool();
      }else if(state.result.simulation?.checks?.length){
        $('bendRange').value=bend;drawBend();
      }
      $('simPanel').querySelector('details').open=expanded;
      if(cameraState){
        camera.position.copy(cameraState.position);camera.up.copy(cameraState.up);controls.target.copy(cameraState.target);
        camera.zoom=cameraState.zoom;camera.userData.span=cameraState.span;controls.update();resizeViewer();
      }
    }
  }else{
    renderDirectionReview();renderManufacturingReview();
    if(state.dirty)showStaleResult();
    pricing?.render();
  }
  syncSwLayout();resizeViewer();
}

async function init(){
  english=languageControl($('languageToggle'),changeLanguage);
  if(english)$('uploadTitle').textContent='Drop a part here';
  setupViewer();
  pricing=createPricePanel({isEnglish:()=>english,getReport:()=>state.resultSourceKey===sourceKey()?state.result:null,getKey:()=>sourceKey(),isStale:()=>state.dirty,isBusy:()=>state.busy});
  wireEvents();updateModeUi();renderDirectionReview();renderConfirmationStatus();
  if(initializeSwHost())return;
  const [health,examples]=await Promise.allSettled([requestJson('/api/health'),requestJson('/api/examples')]);
  if(health.status==='fulfilled'&&health.value.ready){$('connectionStatus').className='connection online';$('connectionStatus').innerHTML='<i></i> 本机处理';}
  else{$('connectionStatus').className='connection offline';$('connectionStatus').innerHTML='<i></i> 服务未连接';}
  if(examples.status==='fulfilled'){
    state.examples=Array.isArray(examples.value)?examples.value:examples.value.examples||[];
    $('exampleSelect').innerHTML='<option value="" disabled selected>选择演示样件</option>'+state.examples.map(x=>`<option value="${escapeHtml(x.id)}">${escapeHtml(x.name)}</option>`).join('');
    clearReview();
  }else{$('exampleSelect').innerHTML='<option value="">样件暂不可用</option>';$('sampleDescription').textContent='请检查本地服务，或直接上传 STEP 文件。';}
}

init();
