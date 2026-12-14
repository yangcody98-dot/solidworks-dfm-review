import test from 'node:test';
import assert from 'node:assert/strict';
import {createPricePanel} from './price-panel.js';
import {PRICE_DEFAULTS, PRICE_MATERIALS} from './price-estimate.js';

const report=(material='6061')=>({units:'mm',settings:{material},stats:{valid:true,solidCount:1,dimensions:[20,10,5],volume:800,area:700,faceCount:6,holeCount:0},issues:[]});
const rateFields=['priceMaterialRate','priceMachineRate','priceAllowance','priceSetupCount'];

// Only the DOM surface used by the controller. Price calculation is the real
// imported module; the fixture neither calculates prices nor inspects drafts.
function harness(t,initialReport=report(),initialKey='file-a:body:0') {
  const previous=globalThis.document,elements=new Map();
  function element(id) {
    if(!elements.has(id)) {
      const classes=new Set(),listeners=new Map();
      elements.set(id,{
        value:id==='priceQuantity'?'1':'',disabled:false,textContent:'',innerHTML:'',attributes:new Map(),
        classList:{add:name=>classes.add(name),remove:name=>classes.delete(name)},
        setAttribute(name,value){this.attributes.set(name,value);},
        removeAttribute(name){this.attributes.delete(name);},
        addEventListener(name,callback){if(!listeners.has(name))listeners.set(name,[]);listeners.get(name).push(callback);},
        emit(name){for(const callback of listeners.get(name)||[])callback({target:this});},
        checkValidity(){return this.value!==''&&Number.isFinite(Number(this.value));},
      });
    }
    return elements.get(id);
  }
  globalThis.document={getElementById:element};
  t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
  const state={report:initialReport,key:initialKey,stale:false,busy:false};
  const panel=createPricePanel({getReport:()=>state.report,getKey:()=>state.key,isStale:()=>state.stale,isBusy:()=>state.busy});
  return {
    state,panel,element,
    show(nextReport,nextKey=state.key){state.report=nextReport;state.key=nextKey;panel.render();},
    edit(id,value){const input=element(id);assert.equal(input.disabled,false,`${id} must be editable`);input.value=String(value);input.emit('input');},
    reset(){assert.equal(element('priceResetRates').disabled,false);element('priceResetRates').emit('click');},
    estimate(){return panel.estimateFor(state.report,state.key,state.stale);},
  };
}

test('quantities stay with their file, body and material, including unseen export entries',t=>{
  const h=harness(t),aluminium=h.state.report;
  h.edit('priceQuantity',25);
  assert.equal(h.estimate().quantity,25);
  assert.equal(h.panel.estimateFor(aluminium,'file-a:body:1').quantity,1,'an unvisited body keeps its own default');
  assert.equal(h.panel.estimateFor(aluminium,'file-b:body:0').quantity,1,'another file does not inherit quantity');
  assert.equal(h.panel.estimateFor(report('POM'),'file-a:body:0').quantity,1,'another analyzed material does not inherit quantity');

  h.show(report(),'file-a:body:1');
  assert.equal(h.element('priceQuantity').value,'1');
  h.edit('priceQuantity',4);
  h.show(aluminium,'file-a:body:0');
  assert.equal(h.element('priceQuantity').value,'25');
  assert.equal(h.estimate().quantity,25);
  assert.equal(h.panel.estimateFor(report(),'file-a:body:1').quantity,4);
});

test('untouched rates remain assumptions; user rates are scoped and reset restores provenance',t=>{
  const h=harness(t),aluminium=h.state.report;
  const assertDefaultRates=estimate=>{
    assert.equal(estimate.inputs.materialPriceKg,PRICE_MATERIALS['6061'].materialPriceKg);
    assert.equal(estimate.inputs.machineHourlyRate,PRICE_DEFAULTS.machineHourlyRate);
    assert.match(estimate.inputs.rateSource.materialPriceKg,/本工具演算假设/);
    assert.match(estimate.inputs.rateSource.machineHourlyRate,/本工具演算假设/);
  };
  assertDefaultRates(h.estimate());
  h.edit('priceQuantity',7);
  assertDefaultRates(h.estimate());
  h.edit('priceMaterialRate',50);
  assert.match(h.estimate().inputs.rateSource.materialPriceKg,/用户输入/);
  assert.match(h.estimate().inputs.rateSource.machineHourlyRate,/本工具演算假设/);
  h.edit('priceMachineRate',250);
  assert.match(h.estimate().inputs.rateSource.machineHourlyRate,/用户输入/);

  h.show(report(),'file-a:body:1');
  assertDefaultRates(h.estimate());
  h.show(aluminium,'file-a:body:0');
  assert.equal(h.estimate().inputs.materialPriceKg,50);
  assert.equal(h.estimate().inputs.machineHourlyRate,250);
  h.reset();
  assertDefaultRates(h.estimate());
  assert.equal(h.estimate().quantity,7,'reset rates preserves this body\'s quantity');
});

test('missing, busy and stale models disable edits; clearing and stale results publish no amounts',t=>{
  const h=harness(t,null);
  assert.equal(h.element('priceQuantity').disabled,true);
  assert.equal(h.element('priceUnit').textContent,'—');
  const current=report();h.show(current);
  assert.equal(h.element('priceQuantity').disabled,false);
  assert.match(h.element('priceUnit').textContent,/¥/);
  h.state.busy=true;h.panel.render();
  for(const id of ['priceQuantity',...rateFields])assert.equal(h.element(id).disabled,true);
  h.state.busy=false;h.state.stale=true;h.panel.render();
  for(const id of ['priceQuantity',...rateFields])assert.equal(h.element(id).disabled,true);
  assert.equal(h.estimate().status,'stale');
  assert.equal(h.estimate().unitPrice,null);
  assert.equal(h.estimate().batchPrice,null);
  assert.equal(h.element('priceUnit').textContent,'—');
  assert.equal(h.element('priceBatch').textContent,'—');
  assert.equal(h.element('priceBreakdown').innerHTML,'');
  h.state.stale=false;h.show(null);
  assert.equal(h.element('priceQuantity').disabled,true);
  assert.equal(h.element('priceUnit').textContent,'—');
  assert.equal(h.element('priceBatch').textContent,'—');
  assert.equal(h.element('priceBreakdown').innerHTML,'');
});

test('invalid quantity or edited rate clears visible and exported prices instead of using defaults',t=>{
  const h=harness(t);
  const assertNoPrice=()=>{
    const estimate=h.estimate();
    assert.equal(estimate.status,'error');
    assert.equal(estimate.unitPrice,null);assert.equal(estimate.batchPrice,null);
    assert.deepEqual(estimate.breakdown,[]);
    assert.equal(h.element('priceUnit').textContent,'—');
    assert.equal(h.element('priceBatch').textContent,'—');
    assert.equal(h.element('priceBreakdown').innerHTML,'');
  };
  h.edit('priceQuantity','');assertNoPrice();
  h.edit('priceQuantity','1.5');assertNoPrice();
  h.edit('priceQuantity',1);
  h.edit('priceMaterialRate','');assertNoPrice();
  h.reset();
  h.edit('priceMachineRate',0);assertNoPrice();
  h.reset();
  assert.equal(h.estimate().status,'estimated');
  assert.match(h.element('priceUnit').textContent,/¥/);
});
