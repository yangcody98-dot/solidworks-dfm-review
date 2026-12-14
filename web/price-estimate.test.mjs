import test from 'node:test';
import assert from 'node:assert/strict';
import {estimatePrice,PRICE_DEFAULTS} from './price-estimate.js';

const report=()=>({units:'mm',fileName:'budget-block.step',stats:{dimensions:[10,20,5],volume:1000,area:700,faceCount:6,holeCount:0,solidCount:1,valid:true},settings:{material:'6061'},issues:[],features:[]});
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<=Math.max(1e-10,Math.abs(expected)*1e-12),`${actual} != ${expected}`);

test('rectangular stock includes allowance on both sides and subtracts true volume',()=>{
  const result=estimatePrice(report());
  assert.equal(result.status,'estimated');assert.equal(result.currency,'CNY');
  assert.deepEqual(result.inputs.stockDimensions,[14,24,9]);
  assert.equal(result.inputs.stockVolume,3024);assert.equal(result.inputs.removalVolume,2024);
  near(result.inputs.stockMassKg,.0081648);
  const material=result.breakdown.find(item=>item.id==='material');
  assert.equal(material.batchLow,.28);assert.equal(material.batchHigh,.35);
  assert.equal(result.confidence,'low');
  assert.ok(result.assumptions.some(item=>/不是实时市场价/.test(item)));
  assert.ok(result.modelVersion);assert.equal(result.defaultsVersion,'2026-10-15');
});

test('all subtotal endpoints sum to the published unit and batch ranges',()=>{
  for(const quantity of [1,7,100000]) {
    const result=estimatePrice(report(),{quantity});
    assert.deepEqual(result.breakdown.map(item=>item.id),['material','setup','machining','inspection']);
    for(const bound of ['Low','High']) {
      const key=bound.toLowerCase();
      assert.equal(result.unitPrice[key],result.breakdown.reduce((sum,item)=>sum+item['unit'+bound],0));
      assert.equal(result.batchPrice[key],result.breakdown.reduce((sum,item)=>sum+Math.round(item['batch'+bound]*100),0)/100);
      near(result.unitPrice[key]*quantity,result.batchPrice[key]);
    }
    assert.ok(result.unitPrice.high>=result.unitPrice.low);
  }
});

test('batch quantity amortizes preparation once while recurring costs scale',()=>{
  const single=estimatePrice(report()),batch=estimatePrice(report(),{quantity:100});
  const preparation=result=>result.breakdown.find(item=>item.id==='setup');
  assert.equal(preparation(single).batchLow,preparation(batch).batchLow);
  assert.equal(preparation(single).batchHigh,preparation(batch).batchHigh);
  near(preparation(batch).unitLow*100,preparation(single).unitLow);
  assert.ok(batch.unitPrice.high<single.unitPrice.high);
  assert.ok(batch.batchPrice.high>single.batchPrice.high);
  for(const quantity of [7,13,37,99991,100000]) {
    const other=preparation(estimatePrice(report(),{quantity}));
    assert.equal(other.batchLow,preparation(single).batchLow);
    assert.equal(other.batchHigh,preparation(single).batchHigh);
  }
});

test('material and hourly rate overrides change only their intended cost drivers',()=>{
  const a=estimatePrice(report(),{quantity:10}),b=estimatePrice(report(),{quantity:10,materialPriceKg:70}),c=estimatePrice(report(),{quantity:10,machineHourlyRate:360});
  for(const id of ['setup','machining','inspection'])assert.deepEqual(a.breakdown.find(x=>x.id===id),b.breakdown.find(x=>x.id===id));
  assert.ok(b.breakdown[0].batchLow>a.breakdown[0].batchLow);
  assert.deepEqual(a.breakdown[0],c.breakdown[0]);
  assert.ok(c.breakdown[1].batchLow>a.breakdown[1].batchLow);
  assert.equal(b.inputs.rateSource.materialPriceKg,'用户输入，待厂家确认');
});

test('same envelope with more removed material costs at least as much machining',()=>{
  const solid=report();solid.stats.volume=1000;
  const hollow=report();hollow.stats.volume=100;
  const a=estimatePrice(solid),b=estimatePrice(hollow);
  assert.equal(a.inputs.stockMassKg,b.inputs.stockMassKg);
  assert.ok(b.breakdown.find(x=>x.id==='machining').batchLow>a.breakdown.find(x=>x.id==='machining').batchLow);
});

test('a sparse L-shaped envelope explains the rectangular-stock removal assumption',()=>{
  const r=report();r.stats.dimensions=[30,300,80];r.stats.volume=50000;r.stats.area=25000;r.stats.faceCount=50;
  const result=estimatePrice(r),driver=result.drivers.find(item=>item.id==='removal-fraction');
  assert.ok(driver.value>90);assert.ok(result.inputs.removalFraction>.9);
  assert.match(driver.detail,/不是实测刀路/);assert.match(driver.detail,/其它毛坯/);
});

test('allowance zero is explicit and more setups increase preparation',()=>{
  const zero=estimatePrice(report(),{allowance:0,setupCount:1}),many=estimatePrice(report(),{allowance:0,setupCount:3});
  assert.equal(zero.inputs.stockVolume,1000);assert.equal(zero.inputs.removalVolume,0);
  assert.ok(many.breakdown[1].batchLow>zero.breakdown[1].batchLow);
  assert.ok(zero.breakdown[2].batchLow>0,'finishing, handling and inspection remain when removal is zero');
});

test('supported materials use separate density and internal removal assumptions',()=>{
  const aluminium=estimatePrice(report());
  const steel=report();steel.settings.material='304';
  const plastic=report();plastic.settings.material='POM';
  const s=estimatePrice(steel),p=estimatePrice(plastic);
  assert.ok(s.inputs.stockMassKg>aluminium.inputs.stockMassKg);
  assert.ok(p.inputs.stockMassKg<aluminium.inputs.stockMassKg);
  assert.ok(s.inputs.mrrMm3PerMinute.high<aluminium.inputs.mrrMm3PerMinute.high);
});

test('unknown material and a PET filename never silently become aluminium',()=>{
  const unknown=report();unknown.fileName='sample-PET.STEP';delete unknown.settings.material;
  const result=estimatePrice(unknown);
  assert.equal(result.status,'unavailable');assert.equal(result.code,'UNSUPPORTED_MATERIAL');
  assert.equal(result.unitPrice,null);assert.deepEqual(result.breakdown,[]);
  unknown.settings.material='PET';assert.equal(estimatePrice(unknown).status,'unavailable');
  assert.equal(estimatePrice(unknown,{material:'POM'}).inputs.material,'POM','an explicit user choice is permitted');
});

test('critical findings suppress every price and charge row',()=>{
  const r=report();r.issues=[{severity:'critical',rule:'blocked',title:'需先解决'}];
  const result=estimatePrice(r);
  assert.equal(result.status,'manual_quote');assert.equal(result.needsManualQuote,true);
  assert.equal(result.prices,null);assert.equal(result.unitPrice,null);assert.equal(result.batchPrice,null);assert.deepEqual(result.breakdown,[]);
});

test('entry warnings request a real quote without an automatic risk premium',()=>{
  const plain=estimatePrice(report());
  const r=report();r.issues=[{severity:'warning',rule:'curved-surface-entry-review'}];
  const risk=estimatePrice(r);
  assert.equal(risk.status,'estimated');assert.equal(risk.needsManualQuote,true);
  assert.deepEqual(risk.unitPrice,plain.unitPrice,'a warning is not priced as if its process were solved');
  assert.deepEqual(risk.batchPrice,plain.batchPrice);
  assert.ok(risk.manualQuoteReasons.some(item=>/不包含/.test(item)&&/特殊/.test(item)));
  assert.ok(risk.exclusions.some(item=>/没有对风险自动加价/.test(item)));
});

test('unknown curved review remains a manual confirmation even with no warning',()=>{
  const r=report();r.curvedSurfaceReview={status:'not_checked',faces:[]};
  const result=estimatePrice(r);assert.equal(result.needsManualQuote,true);
  assert.ok(result.manualQuoteReasons.some(item=>/未完成/.test(item)));
});

test('invalid options are rejected rather than coerced, defaulted, or clamped',()=>{
  const options=[{quantity:0},{quantity:-1},{quantity:1.5},{quantity:100001},{quantity:NaN},{quantity:Infinity},{quantity:'2'},{quantity:null},{materialPriceKg:NaN},{materialPriceKg:-1},{materialPriceKg:0},{machineHourlyRate:Infinity},{machineHourlyRate:0},{allowance:-.1},{allowance:NaN},{allowance:1001},{setupCount:0},{setupCount:1.2},{setupCount:101}];
  for(const option of options){const result=estimatePrice(report(),option);assert.equal(result.status,'error',JSON.stringify(option));assert.equal(result.prices,null);assert.deepEqual(result.breakdown,[]);}
  for(const option of [null,[],3,'bad'])assert.equal(estimatePrice(report(),option).status,'error');
});

test('invalid geometric facts never produce a positive price',()=>{
  const mutations=[r=>r.stats.dimensions=[0,20,5],r=>r.stats.dimensions=[NaN,20,5],r=>r.stats.dimensions=[10,20],r=>r.stats.volume=1000.01,r=>r.stats.volume=-1,r=>r.stats.volume=0,r=>r.stats.volume=Infinity,r=>r.stats.area=NaN,r=>r.stats.faceCount=0,r=>r.stats.faceCount=3.2,r=>r.stats.holeCount=-1,r=>r.stats.holeCount=7,r=>r.stats.valid=false,r=>r.stats.solidCount=2,r=>r.units='inch'];
  for(const mutate of mutations){const r=report();mutate(r);const result=estimatePrice(r);assert.equal(result.status,'unavailable');assert.equal(result.unitPrice,null);assert.deepEqual(result.breakdown,[]);}
  for(const r of [null,{},[],{stats:null}])assert.equal(estimatePrice(r).status,'unavailable');
});

test('unrepresentable totals fail explicitly without publishing partial prices',()=>{
  const result=estimatePrice(report(),{materialPriceKg:Number.MAX_VALUE});
  assert.equal(result.status,'unavailable');assert.equal(result.code,'OUTSIDE_COST_MODEL');assert.equal(result.prices,null);assert.deepEqual(result.breakdown,[]);
});

test('estimates are deterministic and leave reports, settings and defaults unchanged',()=>{
  const r=report(),before=JSON.stringify(r),options=Object.freeze({quantity:7});
  assert.deepEqual(estimatePrice(r,options),estimatePrice(r,options));
  assert.equal(JSON.stringify(r),before);assert.equal(PRICE_DEFAULTS.quantity,1);
});
