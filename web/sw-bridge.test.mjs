import test from 'node:test';
import assert from 'node:assert/strict';
import {createSwBridge} from './sw-bridge.js';

function fakeWebview() {
  const listeners=new Set();
  return {messages:[],
    postMessage(message){this.messages.push(message);},
    addEventListener(type,callback){assert.equal(type,'message');listeners.add(callback);},
    removeEventListener(type,callback){assert.equal(type,'message');listeners.delete(callback);},
    receive(data){for(const callback of [...listeners])callback({data});},
    get listenerCount(){return listeners.size;},
  };
}
function fakeClock() {
  let now=0,sequence=0;const timers=new Map();
  return {
    setTimeout(callback,delay){const id=++sequence;timers.set(id,{callback,due:now+delay});return id;},
    clearTimeout(id){timers.delete(id);},
    tick(milliseconds){now+=milliseconds;for(const [id,timer] of [...timers])if(timer.due<=now){timers.delete(id);timer.callback();}},
    get count(){return timers.size;},
  };
}
function setup(options={}) {
  const webview=fakeWebview(),clock=fakeClock();
  const bridge=createSwBridge({webview,clock,location:new URL('http://127.0.0.1:8770/?sw=1'),...options});
  return {bridge,webview,clock,ready(){webview.receive({type:'hostReady',generation:0});},
    get command(){return webview.messages.at(-1);}};
}
const result=()=>({issues:[],stats:{valid:true},mesh:{faces:[]}});
const failure=code=>value=>value instanceof Error&&value.code===code;

test('only the opted-in local plugin page with a real message surface enables the bridge',async()=>{
  for(const href of ['http://127.0.0.1:8770/','http://127.0.0.1:8770/?sw=0','http://127.0.0.1:8770/?sw=1&sw=0',
    'http://127.0.0.1:8767/?sw=1','https://localhost:8770/?sw=1','http://127.0.0.1.evil.example:8770/?sw=1']) {
    const h=setup({location:new URL(href)});
    assert.equal(h.bridge.enabled,false);assert.equal(h.webview.messages.length,0);assert.equal(h.webview.listenerCount,0);
    await assert.rejects(h.bridge.request({process:'cnc'}),failure('BRIDGE_DISABLED'));
  }
  assert.equal(setup({webview:undefined}).bridge.enabled,false);
  assert.equal(setup({location:new URL('http://localhost:8770/?sw=1')}).bridge.enabled,true);
});

test('ready handshake precedes analysis and does not enable arbitrary commands',async()=>{
  const ready=[],h=setup({onReady:message=>ready.push(message)});
  assert.equal(h.bridge.enabled,true);assert.equal(h.bridge.ready,false);
  assert.deepEqual(h.webview.messages,[{type:'ready'}]);
  await assert.rejects(h.bridge.request({process:'cnc'}),failure('NOT_READY'));
  h.ready();assert.equal(h.bridge.ready,true);assert.equal(ready.length,1);
  for(const invalid of [{command:'run'},[],null,{material:()=> '6061'},{bodyIndex:NaN},{process:{name:'cnc'}}])
    await assert.rejects(h.bridge.request(invalid),failure('INVALID_SETTINGS'));
  assert.equal(h.webview.messages.length,1);
  h.bridge.dispose();
});

test('CNC and sheet settings are cloned unchanged and only a strictly matched result resolves',async()=>{
  const delivered=[],h=setup({onResult:payload=>delivered.push(payload)});h.ready();
  for(const settings of [{process:'cnc',reviewMode:'supplier',material:'304',minToolDiameter:3,minWall:1,maxHoleRatio:5,maxToolLength:40,direction:'-X',bodyIndex:0},
    {process:'sheet_metal',reviewMode:'general',material:'5052',minToolDiameter:null,bodyIndex:1}]) {
    const expected={...settings},pending=h.bridge.request(settings),command=h.command;
    assert.equal(command.type,'analyzeActiveModel');assert.equal(typeof command.requestId,'string');
    settings.material='changed-after-request';assert.deepEqual(command.settings,expected);
    assert.equal(h.bridge.busy,true);
    h.webview.receive({type:'analysisResult',requestId:command.requestId+'old',result:result()});
    h.webview.receive(JSON.stringify({type:'analysisResult',requestId:command.requestId,result:result()}));
    h.webview.receive({type:'analysisCancelled',requestId:123});
    assert.equal(h.bridge.busy,true);
    const report=result(),snapshot={generation:1,documentId:'active-part',configuration:'Default'};
    h.webview.receive({type:'analysisResult',requestId:command.requestId,result:report,snapshot});
    assert.deepEqual(await pending,{result:report,snapshot});assert.equal(h.bridge.busy,false);
    snapshot.documentId='host-object-mutated';
    const copy=h.bridge.lastSnapshot;copy.documentId='caller-mutated';
    assert.equal(h.bridge.lastSnapshot.documentId,'active-part');
    h.webview.receive({type:'analysisResult',requestId:command.requestId,result:result()});
  }
  assert.equal(delivered.length,2);h.bridge.dispose();
});

test('one in-flight analysis cannot be replaced by another request',async()=>{
  const h=setup();h.ready();const pending=h.bridge.request({process:'cnc'}),id=h.command.requestId;
  await assert.rejects(h.bridge.request({process:'sheet_metal'}),failure('BUSY'));
  assert.equal(h.command.requestId,id);
  h.webview.receive({type:'analysisResult',requestId:id,result:result(),snapshot:{generation:1}});
  await pending;assert.equal(h.bridge.busy,false);h.bridge.dispose();
});

test('model changes reject pending work and late replies cannot replace a new model',async()=>{
  const changes=[],h=setup({onModelChanged:change=>changes.push(change)});h.ready();
  const old=h.bridge.request({process:'cnc'}),oldId=h.command.requestId;
  h.webview.receive({type:'modelChanged',generation:1,reason:'configuration changed'});
  await assert.rejects(old,failure('MODEL_CHANGED'));assert.equal(h.bridge.busy,false);
  assert.equal(h.bridge.lastSnapshot,null);assert.deepEqual(changes,[{generation:1,reason:'configuration changed'}]);
  const current=h.bridge.request({process:'sheet_metal'}),currentId=h.command.requestId;
  assert.notEqual(currentId,oldId);
  for(const type of ['analysisResult','analysisError','analysisCancelled'])h.webview.receive({type,requestId:oldId,result:result(),snapshot:{generation:0},error:{message:'old error'}});
  assert.equal(h.bridge.busy,true);assert.equal(h.bridge.lastSnapshot,null);
  h.webview.receive({type:'analysisResult',requestId:currentId,result:result(),snapshot:{generation:1}});
  await current;assert.equal(h.bridge.lastSnapshot.generation,1);h.bridge.dispose();
});

test('structured multi-body errors preserve selection data and allow a fresh body export request',async()=>{
  const errors=[],h=setup({onError:value=>errors.push(value)});h.ready();
  const pending=h.bridge.request({process:'cnc'}),id=h.command.requestId;
  const bodies=[{index:0,name:'body-one',dimensions:[1,2,3]},{index:1,name:'body-two',dimensions:[4,5,6]}];
  h.webview.receive({type:'analysisError',requestId:id,error:{message:'Select one body',code:'MULTIPLE_SOLIDS',bodyCount:2,bodies}});
  await assert.rejects(pending,value=>{
    assert.ok(value instanceof Error);assert.equal(value.message,'Select one body');assert.equal(value.code,'MULTIPLE_SOLIDS');
    assert.equal(value.bodyCount,2);assert.deepEqual(value.bodies,bodies);return true;
  });
  bodies[0].name='changed';assert.equal(errors[0].bodies[0].name,'body-one');
  const selected=h.bridge.request({process:'cnc',bodyIndex:1});
  assert.notEqual(h.command.requestId,id);assert.equal(h.command.settings.bodyIndex,1);
  h.webview.receive({type:'analysisCancelled',requestId:h.command.requestId,reason:'user cancelled'});
  await assert.rejects(selected,failure('ANALYSIS_CANCELLED'));assert.equal(h.bridge.busy,false);h.bridge.dispose();
});

test('150-second timeout releases busy state and ignores the timed-out result',async()=>{
  const h=setup();h.ready();const pending=h.bridge.request({process:'cnc'}),id=h.command.requestId;
  h.clock.tick(149999);assert.equal(h.bridge.busy,true);
  h.clock.tick(1);await assert.rejects(pending,failure('ANALYSIS_TIMEOUT'));
  assert.equal(h.bridge.busy,false);assert.equal(h.clock.count,0);
  h.webview.receive({type:'analysisResult',requestId:id,result:result(),snapshot:{generation:1}});
  assert.equal(h.bridge.lastSnapshot,null);h.bridge.dispose();
});

test('malformed matched results and send failures reject instead of stranding the controller',async()=>{
  const h=setup();h.ready();const invalid=h.bridge.request({process:'cnc'});
  h.webview.receive({type:'analysisResult',requestId:h.command.requestId,result:null});
  await assert.rejects(invalid,failure('INVALID_RESPONSE'));assert.equal(h.clock.count,0);
  h.webview.postMessage=()=>{throw new Error('transport closed');};
  await assert.rejects(h.bridge.request({process:'cnc'}),failure('BRIDGE_SEND_FAILED'));
  assert.equal(h.bridge.busy,false);assert.equal(h.clock.count,0);h.bridge.dispose();
});

test('dispose rejects pending work, removes the listener and prevents later callbacks or commands',async()=>{
  const delivered=[],h=setup({onResult:value=>delivered.push(value)});h.ready();
  const pending=h.bridge.request({process:'cnc'}),id=h.command.requestId;
  h.bridge.dispose();h.bridge.dispose();
  await assert.rejects(pending,failure('DISPOSED'));
  assert.equal(h.webview.listenerCount,0);assert.equal(h.clock.count,0);
  assert.equal(h.bridge.enabled,false);assert.equal(h.bridge.ready,false);assert.equal(h.bridge.busy,false);
  h.webview.receive({type:'analysisResult',requestId:id,result:result()});h.clock.tick(150000);
  assert.deepEqual(delivered,[]);
  await assert.rejects(h.bridge.request({process:'cnc'}),failure('DISPOSED'));
});
