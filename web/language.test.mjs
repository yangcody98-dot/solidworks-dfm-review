import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {englishText,languageControl} from './language.js';
import {issueEnglish,englishReport,printEnglish,trialText,verdictTitle,englishEstimate} from './english-report.js';
import {analyze} from '../backend/geometry.cjs';
import {fileURLToPath} from 'node:url';

const file=name=>fileURLToPath(new URL('../examples/'+name+'.step',import.meta.url));
const han=/[一-龥]/;
const settings={reviewMode:'supplier',minToolDiameter:3,maxToolLength:10,minWall:1,maxHoleRatio:5,direction:'+Z',fluteLength:8};

test('controls, option text, ARIA and field hints have English labels',async()=>{
  const html=await readFile(new URL('./index.html',import.meta.url),'utf8');
  const entries=[...html.matchAll(/>([^<>]+)</g),...html.matchAll(/(?:title|aria-label|placeholder|alt)="(.*?)"/g)];
  const missing=entries.map(m=>m[1].trim()).filter(t=>han.test(t)&&t!=='启动审图.cmd'&&han.test(englishText(t)));
  assert.deepEqual(missing,[]);
  assert.equal(englishText('遮挡 12 · 候选 32'),'Blocked 12 of 32');
  assert.equal(englishText('3/7 已记录'),'3/7 recorded');
  assert.equal(englishText('螺钉.SLDPRT'),'螺钉.SLDPRT');
});
test('switch persists, restores original nodes and works with disabled storage',t=>{
  const globals=['document','localStorage','MutationObserver'];
  const original=globals.map(k=>globalThis[k]);
  t.after(()=>globals.forEach((k,i)=>{if(original[i]===undefined)delete globalThis[k];else globalThis[k]=original[i]}));
  const label={nodeType:3,data:'检查当前零件',parentElement:{closest:()=>null}};
  const root={nodeType:1,matches:()=>false,hasAttribute:()=>false,childNodes:[label]};
  const memory=new Map();
  globalThis.document={documentElement:root};
  globalThis.localStorage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
  globalThis.MutationObserver=class{observe(){}};
  const button={addEventListener:(_,f)=>button.click=f};
  let active;
  assert.equal(languageControl(button,x=>active=x),false);
  button.click();assert.equal(active,true);assert.equal(label.data,'Check active part');
  button.click();assert.equal(label.data,'检查当前零件');button.click();
  label.data='检查当前零件';
  assert.equal(languageControl(button,x=>active=x),true);
  assert.equal(root.lang,'en');
  globalThis.localStorage={getItem(){throw Error()},setItem(){throw Error()}};
  assert.equal(languageControl(button,x=>active=x),false);
  assert.doesNotThrow(()=>button.click());
});
test('English presentation retains CNC rule values, original verdict, file and notes',async()=>{
  const r=await analyze(file('rectangular-pocket'),settings);
  r.fileName='报告.SLDPRT';r.manufacturerConfirmations={finish:'按图加工'};
  const before=JSON.stringify(r);
  const translated=englishReport(r);
  const c=r.simulation.checks[0];
  assert.equal(translated.display.title,'Tool interference');
  assert.match(translated.display.issues[0].detail,/16 mm short/);
  assert.match(translated.display.issues[0].suggestion,/27 mm/);
  assert.equal(trialText(c.poses[1],c.poses[0]),'27 mm stickout');
  assert.equal(translated.fileName,r.fileName);
  assert.equal(translated.manufacturerConfirmations.finish,'按图加工');
  assert.equal(translated.display.issues[0].measured,r.issues[0].measured);
  assert.equal(JSON.stringify(r),before);
});
test('English bend review, print, and notes preserve user text without markup injection',async()=>{
  const r=await analyze(file('sheet-bend'),{process:'sheet_metal',dieOpening:56,kFactor:.5});
  const i=r.issues.find(i=>i.rule==='sim-support');
  assert.match(issueEnglish(i,r).detail,/72°/);
  assert.equal(verdictTitle(r.feasibility),'Check forming or cutting');
  const print=printEnglish(r,['<b>图纸</b>'],new Date(),null,'',s=>String(s).replaceAll('<','&lt;'));
  assert.ok(print.includes('&lt;b>图纸')&&!print.includes('<b>图纸'));
  assert.match(print,/Minimum support margin/);
  for(const x of r.issues)assert.equal(han.test(JSON.stringify(issueEnglish(x,r))),false);
});
test('English budget labels preserve currency, quantity and cost',()=>{
  const e={status:'estimated',quantity:4,currency:'CNY',unitPrice:{low:50,high:85},breakdown:[{id:'setup',label:'编程'}]};
  const d=englishEstimate(e);
  assert.equal(d.quantity,4);assert.equal(d.currency,'CNY');assert.deepEqual(d.unitPrice,e.unitPrice);
  assert.equal(d.breakdown[0].label,'Programming and setup');assert.equal(e.breakdown[0].label,'编程');
});
