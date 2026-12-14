/** Present rule findings and check coverage without implying manufacturing approval. */
const severityRank = { critical: 0, warning: 1, info: 2 };

export function orderedReviewIssues(issues = []) {
  return [...issues].sort((a,b)=>(severityRank[a.severity]??3)-(severityRank[b.severity]??3));
}

function groupIssues(issues) {
  const groups=new Map();
  for(const issue of orderedReviewIssues(issues)) {
    const key=`${issue.severity}:${issue.rule||issue.title||issue.id}`;
    let group=groups.get(key);
    if(!group){group={rule:issue.rule||'',severity:issue.severity||'info',title:issue.title||'待复核提示',detail:issue.detail||'',suggestion:issue.suggestion||'',count:0,issueIds:[],faceIds:[]};groups.set(key,group);}
    group.count++;group.issueIds.push(issue.id);
    group.faceIds=[...new Set([...group.faceIds,...(Array.isArray(issue.faceIds)?issue.faceIds:[])])];
  }
  return [...groups.values()];
}

function gapPriority(item) {
  const name=String(item.name||'');
  if(/复杂曲面|未识别特征|内弧|刀具|刀柄|装夹/.test(name))return 0;
  if(/加工方向|内圆角|型腔|盲腔/.test(name))return 1;
  if(/壁|孔/.test(name))return 2;
  return 3;
}

export function deriveReviewStatus(report = {}) {
  const issues=Array.isArray(report.issues)?report.issues:[];
  const counts={critical:0,warning:0,info:0};
  for(const issue of issues)if(Object.hasOwn(counts,issue.severity))counts[issue.severity]++;
  const coverageItems=Array.isArray(report.coverage)?report.coverage:[];
  const coverage={checked:0,partial:0,notChecked:0,unknown:0,total:coverageItems.length};
  for(const item of coverageItems){
    if(item.status==='checked')coverage.checked++;
    else if(item.status==='partial')coverage.partial++;
    else if(item.status==='not_checked')coverage.notChecked++;
    else coverage.unknown++;
  }
  const gaps=coverageItems.filter(item=>item.status!=='checked').map(item=>({name:item.name||'未命名检查',status:item.status||'unknown',detail:item.detail||''}));
  const keyGaps=[...gaps].sort((a,b)=>gapPriority(a)-gapPriority(b));
  const focusGroups=groupIssues(issues);
  const incompleteCoverage=coverage.total===0||gaps.length>0;
  let status,tone,title,badge,summary;
  if(report.stats?.valid===false){
    status='geometry_invalid';tone='critical';title='实体几何需修复，不能完成加工审查';badge='几何需修复';summary='先修复实体，再重新运行几何规则。';
  }else if(counts.critical){
    status='obstacles_found';tone='critical';title=`规则检出 ${counts.critical} 项加工障碍`;badge='有加工障碍 · 需处理';summary=`另有 ${counts.warning} 项工艺风险、${counts.info} 项待复核提示。先定位障碍，再制定可行工艺。`;
  }else if(counts.warning){
    status='process_review_required';tone='attention';title=`需工艺复核：${counts.warning} 项风险待处理`;badge='需工艺复核';summary=`未检出确定加工障碍；仍有 ${counts.warning} 项工艺风险、${counts.info} 项待复核提示，尚未确认可加工。`;
  }else if(issues.length||incompleteCoverage){
    status='process_review_required';tone='attention';title='需工艺复核，尚未确认可加工';badge='需工艺复核';summary=counts.info
      ? `0 项确定障碍，仍有 ${counts.info} 项待复核提示。请先查看相关面及刀具、进刀方案。`
      : coverage.total===0?'本次未提供完整检查范围，不能形成可加工结论。':'本次未报告规则障碍，但检查范围仍有未覆盖或仅部分覆盖项目。';
  }else{
    status='limited_checks_complete';tone='neutral';title='有限检查已完成，待厂家确认';badge='有限检查已完成';summary='当前列明的规则未报告问题；该结果不包含厂家工艺确认。';
  }
  if(report.settings?.process==='sheet_metal'&&!counts.critical&&!counts.warning){
    const recognized=report.sheetMetalReview?.status;
    title=recognized==='identified'?'钣金几何特征已识别，工艺待确认':recognized==='candidate'?'局部钣金特征需复核':'钣金特征未可靠识别，需人工复核';
    badge=recognized==='identified'?'钣金工艺待确认':'钣金识别待复核';
    summary='没有触发已覆盖的钣金参考风险；不代表展开、模具、折弯顺序与实际成形已验证。';
  }
  if(report.feasibility&&report.stats?.valid!==false){
    const v=report.feasibility;
    tone=v.status==='blocked'?'critical':v.status==='preliminary'?'neutral':'attention';
    title=badge=v.title;
    summary=v.reason+' '+v.scope;
  }
  return {status,tone,title,badge,summary,counts,coverage,incompleteCoverage,keyGaps,focusGroups,manufacturingApproved:false};
}
