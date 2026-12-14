import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveReviewStatus,orderedReviewIssues} from './review-status.js';

test('synthetic curved-part state with 25 info findings requires process review',()=>{
  // Reproduce the state combination without customer files or geometry data.
  const report={
    issues:[...Array.from({length:24},(_,i)=>({id:`profile-${i}`,rule:'internal-radius-tool-profile',severity:'info',title:'内弧刀具轮廓待确认',faceIds:[i+1]})),{id:'sample-review',rule:'six-axis-sample-review',severity:'info',title:'采样盲区待复核',faceIds:[25,26]}],
    coverage:[{name:'实体有效性',status:'checked'},{name:'复杂曲面与未识别特征',status:'not_checked'},{name:'加工方向',status:'not_checked'},{name:'薄壁检查',status:'partial'}],
  };
  const status=deriveReviewStatus(report);
  assert.deepEqual(status.counts,{critical:0,warning:0,info:25});
  assert.equal(status.status,'process_review_required');
  assert.equal(status.tone,'attention');
  assert.equal(status.manufacturingApproved,false);
  assert.match(status.title,/需工艺复核/);
  assert.equal(status.focusGroups[0].count,24);
  assert.equal(status.focusGroups[0].faceIds.length,24);
  assert.ok(status.keyGaps.some(item=>/复杂曲面/.test(item.name)));
});

test('partial or unverified checks do not turn into fabricated warning findings',()=>{
  const status=deriveReviewStatus({issues:[],coverage:[{name:'平面薄壁',status:'partial'},{name:'加工方向',status:'not_checked'}]});
  assert.equal(status.status,'process_review_required');
  assert.equal(status.counts.warning,0);
  assert.equal(status.coverage.partial,1);
  assert.equal(status.coverage.notChecked,1);
  assert.equal(status.manufacturingApproved,false);
});

test('empty issue list and completed finite rules never become manufacturing approval',()=>{
  const status=deriveReviewStatus({issues:[],coverage:[{name:'有限几何检查',status:'checked'}]});
  assert.equal(status.status,'limited_checks_complete');
  assert.equal(status.tone,'neutral');
  assert.match(status.title,/待厂家确认/);
  assert.equal(status.manufacturingApproved,false);
});

test('new backend warning is prioritized ahead of existing info and remains locatable',()=>{
  const info={id:'old-info',rule:'profile',severity:'info',title:'轮廓待确认',faceIds:[3]};
  const warning={id:'new-warning',rule:'curved-process-review',severity:'warning',title:'内弧进刀需工艺复核',faceIds:[1,2]};
  const issues=[info,warning],status=deriveReviewStatus({issues,coverage:[{name:'复杂曲面',status:'partial'}]});
  assert.equal(orderedReviewIssues(issues)[0],warning);
  assert.equal(issues[0],info);
  assert.equal(status.focusGroups[0].issueIds[0],'new-warning');
  assert.deepEqual(status.focusGroups[0].faceIds,[1,2]);
  assert.equal(status.counts.info,1);
  assert.equal(status.counts.warning,1);
});

test('critical severity retains priority in general mode',()=>{
  const status=deriveReviewStatus({settings:{reviewMode:'general'},issues:[{severity:'critical',id:'critical-1',title:'规则障碍'}],coverage:[]});
  assert.equal(status.status,'obstacles_found');
  assert.equal(status.tone,'critical');
});

test('missing coverage cannot silently appear as a completed check',()=>{
  const status=deriveReviewStatus({issues:[]});
  assert.equal(status.status,'process_review_required');
  assert.equal(status.incompleteCoverage,true);
  assert.match(status.summary,/未提供完整检查范围/);
});
