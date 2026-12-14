import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {File} from 'node:buffer';
import {createSwBridge} from './sw-bridge.js';
import {createBodyReviews,queueBodyReviews,updateBodyReview,isBodyReviewCurrent,summarizeBodyReviews} from './body-review.js';
import {deriveReviewStatus,orderedReviewIssues} from './review-status.js';

const [appSource,html,css]=await Promise.all(['app.js','index.html','styles.css'].map(name=>readFile(new URL(name,import.meta.url),'utf8')));
const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]);
const info=(identity='doc-a',generation=1)=>({documentIdentity:identity,generation,title:`${identity}.SLDPRT`,fileName:`${identity}.SLDPRT`,configuration:'Default',hasActivePart:true,isPart:true});
const report=name=>({fileName:name,issues:[],settings:{process:'cnc',reviewMode:'general',material:'6061'},stats:{valid:true,solidCount:1}});

// Execute the real app state functions without initializing WebGL. DOM nodes
// come only from the actual HTML ID inventory. Drawing/render-result are view
// sinks; source changes, bridge messages and async batch control remain real.
function harness({native=true}={}) {
  const nodes=new Map(),storage=new Map(),timers=new Map(),listeners=new Set(),messages=[],fetches=[],priceRenders=[];
  let timerSequence=0;
  function node(id) {
    assert.ok(ids.includes(id),`app refers to absent HTML id ${id}`);
    if(!nodes.has(id)) {
      const classes=new Set(),children=new Map();
      const value={value:({process:'cnc',reviewMode:'general',material:'6061'})[id]||'',textContent:'',innerHTML:'',style:{},disabled:false,
        classList:{add:name=>classes.add(name),remove:name=>classes.delete(name),contains:name=>classes.has(name),toggle(name,force){const add=force??!classes.has(name);if(add)classes.add(name);else classes.delete(name);return add;}},
        options:id==='material'?['6061','304','POM','5052','SPCC'].map(value=>({value})):[],
        setAttribute(){},removeAttribute(){},querySelector(selector){if(!children.has(selector))children.set(selector,{textContent:'',innerHTML:''});return children.get(selector);},
        querySelectorAll(){return [];},checkValidity(){return true;},scrollIntoView(){},addEventListener(){},
      };
      nodes.set(id,value);
    }
    return nodes.get(id);
  }
  const bodyClasses=new Set(),document={getElementById:node,body:{classList:{toggle(name,on){if(on)bodyClasses.add(name);else bodyClasses.delete(name);}}},
    querySelectorAll(selector){return selector.startsWith('.setting-fields')?['process','material','reviewMode'].map(node):[];},
    querySelector(){return {value:'+Z'};},addEventListener(){}};
  const clock={setTimeout(callback,delay){const id=++timerSequence;timers.set(id,{callback,delay});return id;},clearTimeout(id){timers.delete(id);}};
  const webview={postMessage:value=>messages.push(value),addEventListener(type,callback){listeners.add(callback);},removeEventListener(type,callback){listeners.delete(callback);}};
  const context=vm.createContext({document,window:{addEventListener(){},print(){}},Map,Set,Date,URL,Promise,FormData,File,console,
    createSwBridge:options=>{
      const bridge=createSwBridge({...options,webview:native?webview:undefined,location:new URL(native?'http://127.0.0.1:8770/?sw=1':'http://127.0.0.1:8767/'),clock});
      // The VM and test module have different Object prototypes. Transport
      // sees the same plain settings DTO that a browser module would receive.
      return {get enabled(){return bridge.enabled;},get ready(){return bridge.ready;},get busy(){return bridge.busy;},
        request:settings=>bridge.request(JSON.parse(JSON.stringify(settings))),dispose:()=>bridge.dispose()};
    },
    createBodyReviews,queueBodyReviews,updateBodyReview,isBodyReviewCurrent,summarizeBodyReviews,deriveReviewStatus,orderedReviewIssues,
    performance:{now:()=>0},setTimeout:clock.setTimeout,clearTimeout:clock.clearTimeout,setInterval:clock.setTimeout,clearInterval:clock.clearTimeout,
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    fetch:async(url,options)=>{fetches.push({url,options});return {ok:true,json:async()=>report('web.step')};},
    recordPrice:()=>priceRenders.push({key:context.appTest.sourceKey(),result:context.appTest.state.result}),
  });
  const executable=appSource.replace(/^import[^\n]+;\r?$/gm,'').replace(/\ninit\(\);\s*$/,'\n');
  vm.runInContext(executable+`\nrenderResult=()=>{};drawModel=()=>{};pricing={render:()=>recordPrice(),estimateFor:()=>null};
    globalThis.appTest={state,sourceKey,currentSourceName,initializeSwHost,requestAnalysis,analyze,analyzeBodies,canAnalyzeSw,printReport};`,context);
  const api=context.appTest;
  return {api,node,storage,messages,fetches,priceRenders,bodyClasses,
    initialize(){return api.initializeSwHost();},
    receive(message){for(const listener of [...listeners])listener({data:message});},
    ready(model=info()){this.receive({type:'hostReady',...model});},
    get command(){return messages.filter(message=>message.type==='analyzeActiveModel').at(-1);},
  };
}

test('native UI controls exist once and upload hiding is scoped to host mode',()=>{
  assert.equal(new Set(ids).size,ids.length);
  const references=[...appSource.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map(match=>match[1]);
  for(const id of references)assert.ok(ids.includes(id),id);
  for(const id of ['swActiveModel','swDocumentName','swModelConfiguration','swModelStatus','bodyChecklist','process','material','pricePanel'])assert.ok(ids.includes(id));
  const hiddenUploadRules=[...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(match=>match[1].includes('#dropzone')&&/display:\s*none/.test(match[2]));
  assert.ok(hiddenUploadRules.length);
  for(const rule of hiddenUploadRules)for(const selector of rule[1].split(','))assert.match(selector,/body\.sw-host/);
});

test('host readiness exposes native title and document/generation keys, independent of export IDs',async()=>{
  const h=harness();assert.equal(h.initialize(),true);
  assert.equal(h.api.state.source,'solidworks');assert.equal(h.node('analyzeButton').disabled,true);
  h.ready();assert.equal(h.api.canAnalyzeSw(),true);assert.equal(h.node('analyzeButton').disabled,false);
  assert.equal(h.node('swDocumentName').textContent,'doc-a.SLDPRT');assert.equal(h.api.currentSourceName(),'doc-a.SLDPRT');
  const key=h.api.sourceKey();assert.notEqual(h.api.sourceKey(0),h.api.sourceKey(1));
  for(const id of ['export-first','export-second']) {
    const pending=h.api.requestAnalysis({process:'cnc',material:'6061'});
    const snapshot={...info(),id};
    h.receive({type:'analysisResult',requestId:h.command.requestId,result:report('temporary.step'),snapshot});
    const result=await pending;
    assert.equal(result.solidWorksSnapshot.id,id);assert.equal(h.api.sourceKey(),key);
  }
  assert.equal(h.fetches.length,0,'active parts never use upload or example HTTP routes');
});

test('model changes clear reports, bodies and price scope while preserving process, material and old notes scope',()=>{
  const h=harness();h.initialize();h.ready();
  h.node('process').value='sheet_metal';h.node('material').value='SPCC';
  const bodies=[{index:0},{index:1}],state=h.api.state;
  state.bodies=bodies;state.bodyCount=2;state.bodyIndex=0;state.checkedBodies=new Set([0,1]);state.bodyReviews=createBodyReviews(bodies);
  state.result=report('old.step');state.resultSourceKey=h.api.sourceKey();state.batch={running:true,stopRequested:false};
  const oldKey=h.api.sourceKey();h.node('confirmTolerance').value='old document tolerance';
  h.receive({type:'modelChanged',...info('doc-b',2),reason:'active document changed'});
  assert.equal(state.result,null);assert.equal(state.resultSourceKey,null);
  assert.equal(state.bodyReviews.size,0);assert.equal(state.checkedBodies.size,0);assert.equal(state.bodyIndex,null);assert.equal(state.batch,null);
  assert.notEqual(h.api.sourceKey(),oldKey);assert.match(h.api.sourceKey(),/doc-b/);
  assert.equal(h.node('process').value,'sheet_metal');assert.equal(h.node('material').value,'SPCC');
  assert.equal(h.node('confirmTolerance').value,'');
  assert.match(h.storage.get(`zhiqian-manufacturer-notes:v2:${oldKey}`),/old document tolerance/);
  assert.equal(h.priceRenders.at(-1).result,null);assert.equal(h.priceRenders.at(-1).key,h.api.sourceKey());
});

test('an old analysis rejection/finally cannot overwrite or unlock a new document analysis',async()=>{
  const h=harness();h.initialize();h.ready();
  const oldRun=h.api.analyze(),oldId=h.command.requestId;
  h.receive({type:'modelChanged',...info('doc-b',2),reason:'rebuild'});
  const newRun=h.api.analyze(),newId=h.command.requestId;
  await oldRun;assert.equal(h.api.state.busy,true);assert.equal(h.api.state.result,null);
  h.receive({type:'analysisResult',requestId:oldId,result:report('old.step'),snapshot:{...info(),id:'old'}});
  assert.equal(h.api.state.result,null);
  h.receive({type:'analysisResult',requestId:newId,result:report('new.step'),snapshot:{...info('doc-b',2),id:'new'}});
  await newRun;assert.equal(h.api.state.busy,false);assert.equal(h.api.state.result.fileName,'new.step');
  assert.equal(h.api.state.resultSourceKey,h.api.sourceKey());
});

test('model changes stop a multi-body batch without restoring old caches or sending its next body',async()=>{
  const h=harness();h.initialize();h.ready();const state=h.api.state;
  state.bodies=[{index:0},{index:1}];state.bodyCount=2;state.bodyReviews=createBodyReviews(state.bodies);state.checkedBodies=new Set([0,1]);
  const run=h.api.analyzeBodies([0,1]);assert.equal(h.command.settings.bodyIndex,0);
  h.receive({type:'modelChanged',...info('doc-b',2),reason:'configuration changed'});
  await run;
  assert.equal(state.batch,null);assert.equal(state.bodyReviews.size,0);assert.equal(state.bodies.length,0);assert.equal(state.result,null);assert.equal(state.busy,false);
  assert.equal(h.messages.filter(message=>message.type==='analyzeActiveModel').length,1);
});

test('closing a part disables native analysis and keeps the prior result cleared',async()=>{
  const h=harness();h.initialize();h.ready();
  h.api.state.result=report('previous.step');h.api.state.resultSourceKey=h.api.sourceKey();
  h.receive({type:'modelChanged',generation:2,documentIdentity:'',title:'',fileName:'',configuration:'',hasActivePart:false,isPart:false});
  assert.equal(h.api.state.result,null);assert.equal(h.api.sourceKey(),null);
  assert.equal(h.api.canAnalyzeSw(),false);assert.equal(h.node('analyzeButton').disabled,true);
  await h.api.analyze();
  assert.equal(h.messages.filter(message=>message.type==='analyzeActiveModel').length,0);
});

test('ordinary webpage mode keeps both HTTP source routes and does not adopt host layout',async()=>{
  const h=harness({native:false});assert.equal(h.initialize(),false);
  assert.equal(h.bodyClasses.has('sw-host'),false);assert.equal(h.api.state.source,null);
  h.api.state.source='reference';await h.api.requestAnalysis({process:'cnc',material:'6061'});
  assert.equal(h.fetches.at(-1).url,'/api/examples/reference/analyze');
  h.api.state.source='upload';h.api.state.file=new File(['ISO-10303-21;'],'local.step');
  await h.api.requestAnalysis({process:'sheet_metal',material:'5052'});
  assert.equal(h.fetches.at(-1).url,'/api/analyze');
  assert.equal(h.fetches.at(-1).options.body.get('file').name,'local.step');
});

test('SW print identifies the analyzed snapshot configuration and generation; ordinary print keeps its metadata',()=>{
  const h=harness();h.initialize();h.ready(info('current-document',9));
  const result=report('analyzed-part.step');
  result.solidWorksSnapshot={title:'审查<&>.SLDPRT',configuration:'配置<&>',generation:7};
  h.api.state.result=result;h.api.state.resultSourceKey=h.api.sourceKey();
  h.api.printReport();
  const nativePrint=h.node('printReport').innerHTML;
  assert.match(nativePrint,/原生零件：审查&lt;&amp;&gt;\.SLDPRT/);
  assert.match(nativePrint,/SolidWorks 配置：配置&lt;&amp;&gt;/);
  assert.match(nativePrint,/模型版本（本次会话）：7/);
  assert.doesNotMatch(nativePrint,/current-document|模型版本（本次会话）：9/);
  const ordinary=harness({native:false});ordinary.initialize();ordinary.api.state.source='reference';
  ordinary.api.state.result=report('reference.step');ordinary.api.state.resultSourceKey=ordinary.api.sourceKey();
  ordinary.api.printReport();
  const ordinaryPrint=ordinary.node('printReport').innerHTML;
  assert.match(ordinaryPrint,/零件：reference\.step<br>审查时间：/);
  assert.doesNotMatch(ordinaryPrint,/原生零件：|SolidWorks 配置：|模型版本（本次会话）：/);
});
