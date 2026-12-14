/**
 * A deliberately transparent, local budgeting model, not a supplier quote.
 * Rates, MRR and cycle-time allowances below are internal calculation
 * assumptions. No live market data, CAM path or risk-to-machinability premium
 * is inferred. This module has no DOM, network or mutable report state.
 */
export const PRICE_DEFAULTS=Object.freeze({quantity:1,allowance:2,setupCount:2,machineHourlyRate:180});
export const PRICE_MODEL_VERSION='CNC-BUDGET-0.1';
export const PRICE_DEFAULTS_VERSION='2026-10-15';
export const PRICE_MATERIALS=Object.freeze({
  '6061':Object.freeze({label:'6061 铝合金',densityKgMm3:2.7e-6,materialPriceKg:35,mrrLow:6000,mrrHigh:18000,surfaceRateLow:600,surfaceRateHigh:1800}),
  '304':Object.freeze({label:'304 不锈钢',densityKgMm3:7.9e-6,materialPriceKg:25,mrrLow:1200,mrrHigh:4000,surfaceRateLow:250,surfaceRateHigh:750}),
  POM:Object.freeze({label:'POM',densityKgMm3:1.4e-6,materialPriceKg:40,mrrLow:8000,mrrHigh:24000,surfaceRateLow:700,surfaceRateHigh:2200}),
});
const ASSUMPTIONS=[
  '所有默认材料单价、机床时价、密度、去除率及工时系数均为本工具演算假设，待厂家校准；不是实时市场价、供应商报价或实测工时。',
  '按所选独立实体的轴对齐包围盒、每侧毛坯余量计算矩形实心毛坯；未优化毛坯方向，不采用铸件、挤压型材、板材套料或余料回收抵扣。',
  '去除体积=矩形毛坯体积−零件体积；去除时间按材料内部 MRR 区间演算，另加表面积、已识别孔和换位的工时预留，没有生成真实刀路。',
  '面数和已识别整周孔仅作内部工时预留，未完成拆分孔、螺纹、曲面等完整工序识别；特别是 L 形、薄壳或弯曲件，整块矩形毛坯可能显著放大去除量。',
  '编程及装夹准备费在本批次收取一次，按数量摊销；逐件加工包含取放、换位预留，检验仅按常规抽检/尺寸检查演算。',
  '本模型将输入的机床时价同时作为编程、装夹和常规检验的综合工时费率演算；实际厂家可分别计费，须另行校准。',
  '上下限是常规 CNC 成本假设的保守区间端点，不是统计置信区间；数量变化只摊销一次成本，不自动假设批量折扣或设备优化。',
  '只估所选单个实体；多个实体逐个预算不代表装配总价，也未合并编程、采购、装夹和检验成本。',
];
const EXCLUSIONS=[
  '不含税、运输、包装、加急、最低订单收费、商业利润与供应商产能排期。',
  '不含特殊公差、特殊粗糙度、螺纹、去毛刺、表面处理、热处理、全检报告及未定义工程图要求的附加费用。',
  '不含解决受遮挡内凹区域、倒扣、深腔等问题所需的特殊刀具、特殊夹具、多轴路径、电火花或设计修改；没有对风险自动加价并假设它已可加工。',
];
class InputError extends Error {constructor(code,message,status='error'){super(message);this.code=code;this.status=status;}}
const fail=(code,message,status)=>{throw new InputError(code,message,status);};
const own=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);
const isRecord=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function number(value,name,{minimum=0,positive=false,integer=false,maximum=Infinity}={}) {
  if(typeof value!=='number'||!Number.isFinite(value)||(integer&&!Number.isInteger(value))||(positive?value<=minimum:value<minimum)||value>maximum)
    fail('INVALID_OPTION',`${name} 必须为${integer?'整数':'有限数值'}，${positive?'大于':'不小于'} ${minimum}${Number.isFinite(maximum)?` 且不大于 ${maximum}`:''}。`);
  return value;
}
function geometry(report) {
  if(!isRecord(report)||!isRecord(report.stats))fail('INVALID_GEOMETRY','缺少可用于预算的实体几何报告。','unavailable');
  const s=report.stats;
  if(report.units!==undefined&&report.units!=='mm')fail('UNSUPPORTED_UNITS','价格模型仅接受毫米单位的几何报告。','unavailable');
  if(s.valid===false)fail('INVALID_GEOMETRY','实体有效性未通过，不能建立常规 CNC 价格预算。','unavailable');
  if(s.solidCount!==undefined&&s.solidCount!==1)fail('INVALID_GEOMETRY','请先选择并分析一个有效独立实体，再估算价格。','unavailable');
  if(!Array.isArray(s.dimensions)||s.dimensions.length!==3||!s.dimensions.every(v=>typeof v==='number'&&Number.isFinite(v)&&v>0))
    fail('INVALID_GEOMETRY','包围盒必须包含三个正的有限尺寸。','unavailable');
  const dimensions=[...s.dimensions],bboxVolume=dimensions.reduce((a,b)=>a*b,1);
  if(!Number.isFinite(bboxVolume)||bboxVolume<=0||typeof s.volume!=='number'||!Number.isFinite(s.volume)||s.volume<=0||s.volume>bboxVolume)
    fail('INVALID_GEOMETRY','实体体积必须为正数且不超过其矩形包围盒体积。','unavailable');
  if(typeof s.area!=='number'||!Number.isFinite(s.area)||s.area<=0||!Number.isSafeInteger(s.faceCount)||s.faceCount<1||!Number.isSafeInteger(s.holeCount)||s.holeCount<0||s.holeCount>s.faceCount)
    fail('INVALID_GEOMETRY','表面积、面数或已识别孔数量无效，不能建立价格预算。','unavailable');
  return {dimensions,bboxVolume,volume:s.volume,area:s.area,faceCount:s.faceCount,holeCount:s.holeCount};
}
function riskState(report) {
  const issues=Array.isArray(report.issues)?report.issues:[];
  const critical=issues.filter(issue=>issue?.severity==='critical'),warnings=issues.filter(issue=>issue?.severity==='warning');
  const curvedEntry=warnings.some(issue=>issue.rule==='curved-surface-entry-review');
  const unknownCurves=report.curvedSurfaceReview?.status==='not_checked'||report.curvedSurfaceReview?.faces?.some(face=>face.classification==='unknown');
  const reasons=[];
  if(report.feasibility?.status==='unknown')reasons.push('刀具可达性或几何覆盖仍待确认，请厂家核价。');
  if(critical.length)reasons.push('报告含加工障碍：需先确认工艺可行性，暂不提供可直接制造的价格区间。');
  if(warnings.length)reasons.push(`报告含 ${warnings.length} 项工艺风险；预算仅适用于常规 CNC 假设，须由供应商确认可行工艺后报价。`);
  if(curvedEntry)reasons.push('内凹曲面存在采样未见区域；下列常规预算不包含解决进刀遮挡所需的特殊刀具、夹具或其它工艺，不能作为可加工证明。');
  if(unknownCurves)reasons.push('曲面审查未完成或凹凸证据未知，实际加工方法及成本仍需人工确认。');
  return {criticalCount:critical.length,warningCount:warnings.length,curvedEntryReview:curvedEntry,unknownCurveReview:Boolean(unknownCurves),warningRules:[...new Set(warnings.map(issue=>issue.rule).filter(Boolean))],manualQuoteReasons:reasons};
}
function line(id,label,batchLowRaw,batchHighRaw,quantity,detail) {
  const lowCents=Math.floor(batchLowRaw*100),highCents=Math.ceil(batchHighRaw*100);
  if(!Number.isSafeInteger(lowCents)||!Number.isSafeInteger(highCents)||lowCents<0||highCents<lowCents)
    fail('OUTSIDE_COST_MODEL','估算金额超出可可靠计算范围，请人工询价。','unavailable');
  return {id,label,unitLow:lowCents/(100*quantity),unitHigh:highCents/(100*quantity),batchLow:lowCents/100,batchHigh:highCents/100,detail};
}
/** Return a result for every input; never coerce, silently clamp or mutate it. */
export function estimatePrice(report,options={}) {
  const base={status:'error',currency:'CNY',modelVersion:PRICE_MODEL_VERSION,defaultsVersion:PRICE_DEFAULTS_VERSION,quantity:null,prices:null,unitPrice:null,batchPrice:null,breakdown:[],assumptions:[...ASSUMPTIONS],exclusions:[...EXCLUSIONS],inputs:null,drivers:[],confidence:'low',needsManualQuote:true,manualQuoteReasons:[]};
  try {
    if(!isRecord(options))fail('INVALID_OPTION','预算选项必须为对象。');
    if(report?.settings?.process==='sheet_metal')return {...base,status:'unavailable',code:'SHEET_METAL_QUOTE_REQUIRED',message:'钣金需按下料、折弯、焊接等工艺核价，暂不套用 CNC 整料估价。',assumptions:['本次为钣金几何预检，尚未建立下料、折弯与后处理的成本模型。'],exclusions:[]};
    const quantity=number(own(options,'quantity')?options.quantity:PRICE_DEFAULTS.quantity,'数量',{integer:true,minimum:1,maximum:100000});
    base.quantity=quantity;
    const g=geometry(report);
    const material=own(options,'material')?options.material:report.settings?.material??report.material;
    if(typeof material!=='string'||!own(PRICE_MATERIALS,material))fail('UNSUPPORTED_MATERIAL','材料未知或不在演算范围内；请选择 6061、304 或 POM 并由厂家确认，不能从文件名推断材质。','unavailable');
    const profile=PRICE_MATERIALS[material];
    const materialPriceKg=number(own(options,'materialPriceKg')?options.materialPriceKg:profile.materialPriceKg,'材料单价（元/kg）',{positive:true});
    const machineHourlyRate=number(own(options,'machineHourlyRate')?options.machineHourlyRate:PRICE_DEFAULTS.machineHourlyRate,'机床时价（元/小时）',{positive:true});
    const allowance=number(own(options,'allowance')?options.allowance:PRICE_DEFAULTS.allowance,'每侧毛坯余量（mm）',{maximum:1000});
    const setupCount=number(own(options,'setupCount')?options.setupCount:PRICE_DEFAULTS.setupCount,'装夹次数',{integer:true,minimum:1,maximum:100});
    const stockDimensions=g.dimensions.map(v=>v+2*allowance),stockVolume=stockDimensions.reduce((a,b)=>a*b,1);
    const stockMassKg=stockVolume*profile.densityKgMm3,removalVolume=stockVolume-g.volume;
    if(![stockVolume,stockMassKg,removalVolume].every(Number.isFinite)||stockVolume<=0||stockMassKg<=0||removalVolume<0)
      fail('INVALID_GEOMETRY','矩形毛坯体积、质量或去除体积无效，不能估算。','unavailable');
    const risks=riskState(report);
    const inputs={quantity,material,materialLabel:profile.label,materialPriceKg,machineHourlyRate,allowance,allowanceBasis:'每侧',setupCount,...g,stockDimensions,stockVolume,stockMassKg,removalVolume,removalFraction:removalVolume/stockVolume,densityKgMm3:profile.densityKgMm3,mrrMm3PerMinute:{low:profile.mrrLow,high:profile.mrrHigh},surfaceRateMm2PerMinute:{low:profile.surfaceRateLow,high:profile.surfaceRateHigh},rateSource:{materialPriceKg:own(options,'materialPriceKg')?'用户输入，待厂家确认':'本工具演算假设，待厂家校准',machineHourlyRate:own(options,'machineHourlyRate')?'用户输入，待厂家确认':'本工具演算假设，待厂家校准'}};
    const result={...base,inputs,risks,manualQuoteReasons:risks.manualQuoteReasons,needsManualQuote:report.feasibility?.status==='unknown'||risks.criticalCount>0||risks.warningCount>0||risks.unknownCurveReview};
    if(risks.criticalCount||report.feasibility?.status==='blocked')return {...result,status:'manual_quote',needsManualQuote:true,code:'CRITICAL_MANUFACTURING_ISSUE',message:'先确认制造工艺，再向供应商询价；暂不输出制造价格。',reason:'当前工艺存在障碍，请先核对刀具和装夹方案。'};
    // These coefficients are declared assumptions, never a path simulation.
    const programming={low:15+.3*g.faceCount+.5*g.holeCount,high:45+.8*g.faceCount+1.5*g.holeCount};
    const setup={low:8*setupCount,high:20*setupCount};
    const roughing={low:removalVolume/profile.mrrHigh,high:removalVolume/profile.mrrLow};
    const machining={low:roughing.low+g.area/profile.surfaceRateHigh+.15*g.holeCount+1.5*setupCount,high:roughing.high+g.area/profile.surfaceRateLow+.5*g.holeCount+4*setupCount};
    const inspection={low:1+.015*g.faceCount+.08*g.holeCount,high:3+.05*g.faceCount+.25*g.holeCount};
    const hourlyPerMinute=machineHourlyRate/60;
    const breakdown=[
      line('material','矩形毛坯材料',stockMassKg*materialPriceKg*quantity,stockMassKg*materialPriceKg*1.2*quantity,quantity,'按整块毛坯质量计价；上限另留 20% 采购/损耗演算余量，不抵扣切屑。'),
      line('setup','编程与装夹准备（批次摊销）',(programming.low+setup.low)*hourlyPerMinute,(programming.high+setup.high)*hourlyPerMinute,quantity,'编程按面数/已识别孔的内部系数估时，装夹准备每次 8–20 分钟；整批收取一次。'),
      line('machining','逐件加工',machining.low*hourlyPerMinute*quantity,machining.high*hourlyPerMinute*quantity,quantity,'去除体积/MRR 加表面积预留、已识别孔预留和逐件取放换位；无真实刀路或特殊工艺费用。'),
      line('inspection','逐件常规检验',inspection.low*hourlyPerMinute*quantity,inspection.high*hourlyPerMinute*quantity,quantity,'常规检查按面数/已识别孔的内部系数预留，采用相同时价作为演算费率；不含全尺寸报告。'),
    ];
    const unitPrice={low:breakdown.reduce((sum,item)=>sum+item.unitLow,0),high:breakdown.reduce((sum,item)=>sum+item.unitHigh,0)};
    const batchPrice={low:breakdown.reduce((sum,item)=>sum+Math.round(item.batchLow*100),0)/100,high:breakdown.reduce((sum,item)=>sum+Math.round(item.batchHigh*100),0)/100};
    if(!Number.isSafeInteger(Math.round(batchPrice.high*100)))fail('OUTSIDE_COST_MODEL','批次金额超出可可靠计算范围，请人工询价。','unavailable');
    const drivers=[
      {id:'stock',label:'矩形毛坯质量',value:stockMassKg,unit:'kg/件',detail:'包含每侧余量，按名义密度演算。'},
      {id:'removal',label:'去除体积',value:removalVolume/1000,unit:'cm³/件',detail:'毛坯减成品体积，未优化毛坯形状。'},
      {id:'removal-fraction',label:'矩形整料假设下的去除比例',value:100*removalVolume/stockVolume,unit:'%',detail:'L 形、薄壳或弯曲件可能因矩形整料假设出现很高去除比例；这不是实测刀路，厂家可另选型材、板材或其它毛坯。'},
      {id:'roughing',label:'仅体积去除时间',value:roughing,unit:'分钟/件',detail:'材料内部 MRR 假设；不是 CAM 工时。'},
      {id:'machining',label:'常规逐件加工时间',value:machining,unit:'分钟/件',detail:'包含表面、孔及取放换位的内部预留，不含特殊工艺。'},
      {id:'preparation',label:'批次编程及装夹准备时间',value:{low:programming.low+setup.low,high:programming.high+setup.high},unit:'分钟/批',detail:'批次一次成本，按数量摊销。'},
      {id:'risk',label:'待厂家确认的工艺风险',value:risks.warningCount,unit:'项',detail:'风险不转换为可加工性，也未通过自动加价将其视为解决。'},
    ];
    return {...result,status:'estimated',code:null,message:result.needsManualQuote?'常规 CNC 假设预算；有待复核风险，请厂家确认工艺后正式报价。':'常规 CNC 假设预算，费率与工时仍须厂家校准。',reason:null,unitPrice,batchPrice,prices:{unit:unitPrice,batch:batchPrice},breakdown,drivers,rounding:'批次下限向下取分，上限向上取分；单价保留批次摊销精度，界面四舍五入后可能产生显示尾差。'};
  } catch(error) {
    return {...base,status:error instanceof InputError?error.status:'error',code:error instanceof InputError?error.code:'INVALID_INPUT',message:error instanceof InputError?error.message:'预算输入无法读取，请核对几何报告及参数。',reason:error instanceof InputError?error.message:'预算输入无法读取，请核对几何报告及参数。',manualQuoteReasons:[error instanceof InputError?error.message:'预算未完成，需人工询价。']};
  }
}
