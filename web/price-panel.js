import {englishEstimate} from './english-report.js';
import {estimatePrice, PRICE_DEFAULTS, PRICE_MATERIALS} from './price-estimate.js';

const FIELDS={quantity:'priceQuantity',materialPriceKg:'priceMaterialRate',machineHourlyRate:'priceMachineRate',allowance:'priceAllowance',setupCount:'priceSetupCount'};
const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const amount=(value,digits=0)=>Number(value).toLocaleString('zh-CN',{minimumFractionDigits:digits,maximumFractionDigits:digits});
function range(low,high,precise=false){
  if(!Number.isFinite(low)||!Number.isFinite(high))return '—';
  const digits=precise||high<10?2:0,scale=10**digits;
  return `¥${amount(Math.floor(low*scale)/scale,digits)}～${amount(Math.ceil(high*scale)/scale,digits)}`;
}
function driverValue(value){
  if(typeof value==='number')return amount(value,1);
  if(value&&Number.isFinite(value.low)&&Number.isFinite(value.high))return `${amount(value.low,1)}～${amount(value.high,1)}`;
  return String(value??'');
}

// Rates and quantities belong to the current file, body and analyzed material.
// UI changes never mutate geometry settings or another body's estimate.
export function createPricePanel({getReport,getKey,isStale,isBusy,isEnglish=()=>false}){
  const $=id=>document.getElementById(id);
  const fields=Object.fromEntries(Object.entries(FIELDS).map(([name,id])=>[name,$(id)]));
  const drafts=new Map(),editedRates=new Map();let activeKey=null;
  const draftKey=(report,key)=>`${key}:pricing:${report?.settings?.process||'cnc'}:${report?.settings?.material||'unknown'}`;
  function defaults(report){
    return {...PRICE_DEFAULTS,materialPriceKg:PRICE_MATERIALS[report?.settings?.material]?.materialPriceKg};
  }
  function toInputs(draft){
    return Object.fromEntries(Object.keys(FIELDS).map(key=>[key,draft[key]==null||String(draft[key]).trim()===''?NaN:Number(draft[key])]));
  }
  function readDraft(){return Object.fromEntries(Object.entries(fields).map(([name,input])=>[name,input.value]));}
  function writeDraft(draft){for(const [name,input] of Object.entries(fields))input.value=draft[name]==null?'':String(draft[name]);}
  function estimateFor(report,key,stale=false){
    if(!report)return null;
    const storedKey=draftKey(report,key),draft=drafts.get(storedKey)||defaults(report);
    const inputs=toInputs(draft),edited=editedRates.get(storedKey);
    for(const rate of ['materialPriceKg','machineHourlyRate'])if(!edited?.has(rate))delete inputs[rate];
    const estimate=estimatePrice(report,inputs);
    const result={...estimate,generatedAt:new Date().toISOString(),scope:report.settings?.process==='sheet_metal'?'钣金价格待厂家按实际下料与折弯工艺核价。':'当前独立零件的订购数量；常规CNC矩形整料预算，非装配总价或厂家报价。'};
    if(!stale)return result;
    return {...result,status:'stale',message:'材料或检查条件已更改，请重新检查后估算。',unitPrice:null,batchPrice:null,prices:null,breakdown:[]};
  }
  function render(){
    const report=getReport(),busy=isBusy(),stale=!!report&&isStale();
    $('pricePanel').setAttribute('aria-busy',String(busy));
    fields.quantity.disabled=!report||busy||stale;
    for(const [key,input] of Object.entries(fields))if(key!=='quantity')input.disabled=!report||busy||stale;
    $('priceResetRates').disabled=!report||busy||stale;
    $('priceUnit').textContent='—';$('priceBatch').textContent='—';
    $('priceError').classList.add('hidden');$('pricePanel').classList.remove('has-error');
    $('priceBreakdown').innerHTML='';$('priceDrivers').innerHTML='';$('priceAssumptions').innerHTML='';
    for(const input of Object.values(fields))input.removeAttribute('aria-invalid');
    if(report?.settings?.process==='sheet_metal'&&!stale){
      activeKey=null;writeDraft({quantity:1});
      for(const input of Object.values(fields))input.disabled=true;
      $('priceResetRates').disabled=true;
      $('priceSummary').textContent='钣金 · 待厂家核价';
      $('priceNote').textContent='按下料、折弯和后处理报价；暂不套用 CNC 整料估价。';
      return;
    }
    if(!report){
      activeKey=null;
      fields.quantity.value=String(PRICE_DEFAULTS.quantity);
      for(const [key,input] of Object.entries(fields))if(key!=='quantity')input.value='';
      $('priceSummary').textContent=busy?'检查后自动估算':'检查模型后估算';
      $('priceNote').textContent='参考预算，非厂家报价。';
      return;
    }
    const key=draftKey(report,getKey());
    if(activeKey!==key){
      const draft=drafts.get(key)||defaults(report);drafts.set(key,draft);writeDraft(draft);activeKey=key;
    }
    drafts.set(key,readDraft());
    const raw=estimateFor(report,getKey(),stale);
    const estimate=isEnglish()?englishEstimate(raw):raw;
    if(estimate.status==='estimated'&&estimate.unitPrice&&estimate.batchPrice){
      $('priceSummary').textContent=estimate.needsManualQuote?'整料CNC粗估 · 待人工核价':'整料CNC粗估 · 可调整费率';
      $('priceUnit').textContent=range(estimate.unitPrice.low,estimate.unitPrice.high);
      $('priceBatch').textContent=range(estimate.batchPrice.low,estimate.batchPrice.high);
      $('priceNote').textContent=estimate.needsManualQuote?'非报价，特殊工艺与税运另计。':'参考成本，非报价（未税运）。';
    }else{
      $('priceSummary').textContent=estimate.status==='stale'?'请先重新检查':estimate.status==='manual_quote'?'需厂家确认工艺后报价':'暂时无法估算';
      $('priceNote').textContent=estimate.message||estimate.reason||'请核对材料、模型和估算参数。';
    }
    if(estimate.status==='error'){
      $('priceError').textContent=estimate.message||estimate.reason||'请填写有效的数量、费率及加工条件。';
      $('priceError').classList.remove('hidden');$('pricePanel').classList.add('has-error');
      for(const [name,input] of Object.entries(fields))if(!input.value||!input.checkValidity()||(['materialPriceKg','machineHourlyRate'].includes(name)&&Number(input.value)<=0))input.setAttribute('aria-invalid','true');
    }
    const rows=estimate.breakdown||[];
    $('priceBreakdown').innerHTML=rows.length?`<table><thead><tr><th>本批成本</th><th>预算区间</th></tr></thead><tbody>${rows.map(row=>`<tr><td>${escape(row.label)}</td><td>${escape(range(row.batchLow,row.batchHigh,true))}</td></tr>`).join('')}</tbody></table>`:'';
    const drivers=estimate.drivers||[];
    $('priceDrivers').innerHTML=drivers.length?drivers.slice(0,6).map(driver=>`<li><strong>${escape(driver.label)}</strong> ${escape(driverValue(driver.value))}${escape(driver.unit||'')}${driver.detail?`<span>${escape(driver.detail)}</span>`:''}</li>`).join(''):'';
    const assumptions=[...(estimate.manualQuoteReasons||[]),...(estimate.assumptions||[]),...(estimate.exclusions||[])];
    $('priceAssumptions').innerHTML=assumptions.length?[...new Set(assumptions)].map(item=>`<li>${escape(item)}</li>`).join('')+(isEnglish()?'<li>Sample rates only. Request a shop quote.</li>':'<li>成本构成参考：<a href="https://www.rapiddirect.com/blog/cnc-prototyping-cost-calculator/" target="_blank" rel="noopener noreferrer">RapidDirect</a>、<a href="https://www.jlc.com/portal/server_guide_39004.html" target="_blank" rel="noopener noreferrer">嘉立创</a>。默认数值为内部演算假设，非来源报价。</li>'):'';
  }
  for(const [name,input] of Object.entries(fields))input.addEventListener('input',()=>{
    const report=getReport();if(report&&activeKey===draftKey(report,getKey())){
      drafts.set(activeKey,readDraft());
      if(name==='materialPriceKg'||name==='machineHourlyRate'){
        if(!editedRates.has(activeKey))editedRates.set(activeKey,new Set());
        editedRates.get(activeKey).add(name);
      }
    }
    render();
  });
  $('priceResetRates').addEventListener('click',()=>{
    const report=getReport();if(!report)return;
    const quantity=fields.quantity.value,draft={...defaults(report),quantity};
    const key=draftKey(report,getKey());drafts.set(key,draft);editedRates.delete(key);writeDraft(draft);render();
  });
  render();
  return {render,estimateFor};
}
