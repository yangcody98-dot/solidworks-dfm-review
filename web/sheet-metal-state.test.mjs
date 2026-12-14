import test from 'node:test';
import assert from 'node:assert/strict';
import {estimatePrice} from './price-estimate.js';
import {deriveReviewStatus} from './review-status.js';

const geometry=()=>({valid:true,solidCount:1,dimensions:[40,35,35],volume:5296.371639,area:5700,faceCount:11,holeCount:1});
const sheetReport=(material='5052')=>({units:'mm',settings:{process:'sheet_metal',material},stats:geometry(),issues:[]});
function assertNoCncBudget(result) {
  assert.equal(result.status,'unavailable');
  assert.equal(result.code,'SHEET_METAL_QUOTE_REQUIRED');
  assert.equal(result.unitPrice,null);assert.equal(result.batchPrice,null);assert.equal(result.prices,null);
  assert.deepEqual(result.breakdown,[]);
  assert.deepEqual(result.drivers,[]);
  assert.equal(result.inputs,null,'no rectangular CNC stock or machine-hour inputs are inferred');
  assert.doesNotMatch([...(result.assumptions||[]),...(result.exclusions||[])].join('\n'),/矩形毛坯|去除体积|MRR|机床时价/);
}

test('explicit sheet-metal process never uses CNC pricing, even for CNC-supported material or overrides',()=>{
  for(const material of ['6061','304','POM','5052','SPCC','unknown']) {
    assertNoCncBudget(estimatePrice(sheetReport(material)));
    assertNoCncBudget(estimatePrice(sheetReport(material),{material:'6061',quantity:25,machineHourlyRate:180,materialPriceKg:35}));
  }
});

test('missing or invalid sheet geometry does not fall back to a CNC estimate',()=>{
  const missing=sheetReport();delete missing.stats;
  const invalid=sheetReport('6061');invalid.stats={valid:false};
  const unknown=sheetReport();unknown.stats={};
  for(const report of [missing,invalid,unknown])assertNoCncBudget(estimatePrice(report));
});

test('changing process back to CNC restores its own budget without mutating either report',()=>{
  const sheet=sheetReport('6061'),cnc={...sheet,settings:{...sheet.settings,process:'cnc'}},before=JSON.stringify([sheet,cnc]);
  assertNoCncBudget(estimatePrice(sheet));
  const budget=estimatePrice(cnc);
  assert.equal(budget.status,'estimated');
  assert.ok(budget.unitPrice.low>0&&budget.batchPrice.low>0);
  assertNoCncBudget(estimatePrice(sheet));
  assert.equal(JSON.stringify([sheet,cnc]),before);
});

test('unidentified sheet features and missing coverage require review, never approval',()=>{
  for(const sheetMetalReview of [undefined,{status:'not_checked'},{status:'unrecognized'},{status:'candidate'}]) {
    const report={...sheetReport(),sheetMetalReview,coverage:[{name:'实体有效性',status:'checked'},{name:'板厚与折弯识别',status:'not_checked'}]};
    const result=deriveReviewStatus(report);
    assert.equal(result.manufacturingApproved,false);
    assert.equal(result.incompleteCoverage,true);
    assert.equal(result.status,'process_review_required');
    assert.equal(result.tone,'attention');
    assert.match(result.title,/复核/);
    assert.doesNotMatch(result.title,/已识别|通过|可生产/);
  }
  const missing=deriveReviewStatus({...sheetReport(),sheetMetalReview:{status:'not_checked'}});
  assert.equal(missing.manufacturingApproved,false);
  assert.equal(missing.incompleteCoverage,true);
  assert.equal(missing.status,'process_review_required');
});

test('even recognized finite sheet checks cannot approve forming or manufacturing',()=>{
  const result=deriveReviewStatus({...sheetReport(),sheetMetalReview:{status:'identified'},coverage:[{name:'板厚与圆柱折弯',status:'checked'},{name:'展开与折弯顺序',status:'not_checked'}]});
  assert.equal(result.manufacturingApproved,false);
  assert.equal(result.incompleteCoverage,true);
  assert.notEqual(result.status,'limited_checks_complete');
  assert.match(result.title,/待确认/);
});
