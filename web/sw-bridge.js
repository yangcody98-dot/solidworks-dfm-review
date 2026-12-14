/** Limited WebView2 message transport. The caller owns rendering and CAD state.
 *
 * Production usage needs no environment arguments. webview/location/clock and
 * timeoutMs are injectable for tests; they do not bypass the URL/bridge gate.
 * Callbacks receive: onResult({result,snapshot}), onError(Error),
 * onModelChanged({generation,reason}), onReady(hostReadyMessage).
 */
const SETTING_KEYS=new Set(['process','reviewMode','material','minToolDiameter','minWall','maxHoleRatio','maxToolLength','direction','shankDiameter','holderDiameter','fluteLength','kFactor','dieOpening','bodyIndex']);
let bridgeSequence=0;
const plain=value=>value!==null&&typeof value==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const copyJson=value=>JSON.parse(JSON.stringify(value));
function error(code,message,details) {
  const result=new Error(message);result.code=code;
  if(plain(details)) {
    if(Number.isSafeInteger(details.bodyCount)&&details.bodyCount>=0)result.bodyCount=details.bodyCount;
    if(Array.isArray(details.bodies))result.bodies=copyJson(details.bodies);
  }
  return result;
}
function allowedLocation(location) {
  try {
    const url=new URL(location?.href);
    return url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)&&url.port==='8770'
      &&url.searchParams.getAll('sw').length===1&&url.searchParams.get('sw')==='1';
  } catch {return false;}
}
function cloneSettings(settings) {
  if(!plain(settings)||Object.getOwnPropertySymbols(settings).length)throw error('INVALID_SETTINGS','分析设置必须为普通 JSON 对象。');
  const result={};
  for(const [name,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(settings))) {
    const value=descriptor.value;
    if(!SETTING_KEYS.has(name)||descriptor.get||descriptor.set
      ||!(value===null||typeof value==='string'||typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value))))
      throw error('INVALID_SETTINGS',`不支持的分析设置：${name}。`);
    result[name]=value;
  }
  return result;
}

export function createSwBridge({onResult,onError,onModelChanged,onReady,
  webview=globalThis.window?.chrome?.webview,location=globalThis.window?.location,
  clock=globalThis,timeoutMs=150000}={}) {
  const enabled=allowedLocation(location)&&!!webview&&['postMessage','addEventListener','removeEventListener'].every(name=>typeof webview[name]==='function');
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw new TypeError('timeoutMs must be a positive finite duration');
  let disposed=false,hostReady=false,pending=null,lastSnapshot=null;
  const nonce=globalThis.crypto?.randomUUID?.()||`${Date.now().toString(36)}-${++bridgeSequence}-${Math.random().toString(36).slice(2)}`;
  let sequence=0;
  // A view callback must not strand a promise or prevent later host messages.
  function notify(callback,value){try{if(typeof callback==='function')callback(value);}catch{/* View errors do not change transport state. */}}
  function rejectPending(failure,notifyError=true) {
    const request=pending;if(!request)return;
    pending=null;clock.clearTimeout(request.timer);request.reject(failure);
    if(notifyError)notify(onError,failure);
  }
  function hostError(message,defaultCode,defaultMessage) {
    const details=plain(message.error)?message.error:{};
    return error(typeof details.code==='string'&&details.code?details.code:defaultCode,
      typeof details.message==='string'&&details.message?details.message:typeof message.reason==='string'?message.reason:defaultMessage,details);
  }
  function receive(event) {
    if(disposed||!enabled||!plain(event?.data))return;
    const message=event.data;
    if(message.type==='hostReady') {
      hostReady=true;notify(onReady,message);return;
    }
    if(message.type==='modelChanged') {
      const generation=message.generation;
      if(!((Number.isSafeInteger(generation)&&generation>=0)||(typeof generation==='string'&&generation.length)))return;
      lastSnapshot=null;
      const reason=typeof message.reason==='string'?message.reason:'活动模型已变更，请重新分析。';
      rejectPending(error('MODEL_CHANGED',reason));
      const change={generation,reason};
      for(const key of ['documentIdentity','title','fileName','configuration','hasActivePart','isPart'])
        if(['string','boolean'].includes(typeof message[key]))change[key]=message[key];
      if(plain(message.model))change.model=copyJson(message.model);
      notify(onModelChanged,change);return;
    }
    // Strict identity, including type: no unsolicited results, old replies or
    // cancellation for another request may replace the caller's current part.
    if(!pending||typeof message.requestId!=='string'||message.requestId!==pending.id)return;
    if(message.type==='analysisError') {
      rejectPending(hostError(message,'ANALYSIS_FAILED','活动模型分析失败。'));return;
    }
    if(message.type==='analysisCancelled') {
      rejectPending(hostError(message,'ANALYSIS_CANCELLED','活动模型分析已取消。'));return;
    }
    if(message.type!=='analysisResult')return;
    if(!plain(message.result)||(message.snapshot!=null&&!plain(message.snapshot))) {
      rejectPending(error('INVALID_RESPONSE','宿主返回的分析结果或模型快照格式不正确。'));return;
    }
    let snapshot;
    try{snapshot=message.snapshot==null?null:copyJson(message.snapshot);}catch{
      rejectPending(error('INVALID_RESPONSE','宿主模型快照不是有效 JSON 数据。'));return;
    }
    const request=pending;pending=null;clock.clearTimeout(request.timer);
    lastSnapshot=snapshot==null?null:copyJson(snapshot);
    const payload={result:message.result,snapshot};
    request.resolve(payload);notify(onResult,payload);
  }
  function request(settings) {
    if(disposed)return Promise.reject(error('DISPOSED','SolidWorks 桥接已关闭。'));
    if(!enabled)return Promise.reject(error('BRIDGE_DISABLED','当前页面未启用 SolidWorks 宿主桥接。'));
    if(!hostReady)return Promise.reject(error('NOT_READY','SolidWorks 宿主尚未就绪。'));
    if(pending)return Promise.reject(error('BUSY','已有模型正在分析，请等待当前请求完成。'));
    let copied;
    try{copied=cloneSettings(settings);}catch(failure){return Promise.reject(failure);}
    return new Promise((resolve,reject)=>{
      const id=`sw-${nonce}-${++sequence}`;
      const active={id,resolve,reject,timer:null};pending=active;
      active.timer=clock.setTimeout(()=>{
        if(pending===active)rejectPending(error('ANALYSIS_TIMEOUT','活动模型分析超过等待时间，请重试。'));
      },timeoutMs);
      try{webview.postMessage({type:'analyzeActiveModel',requestId:id,settings:copied});}
      catch{rejectPending(error('BRIDGE_SEND_FAILED','无法向 SolidWorks 宿主发送分析请求。'));}
    });
  }
  function dispose() {
    if(disposed)return;
    disposed=true;hostReady=false;lastSnapshot=null;
    if(enabled)webview.removeEventListener('message',receive);
    rejectPending(error('DISPOSED','SolidWorks 桥接已关闭。'),false);
  }
  if(enabled) {
    webview.addEventListener('message',receive);
    try{webview.postMessage({type:'ready'});}catch{notify(onError,error('BRIDGE_SEND_FAILED','无法与 SolidWorks 宿主握手。'));}
  }
  return {
    get enabled(){return enabled&&!disposed;},get ready(){return enabled&&!disposed&&hostReady;},
    get busy(){return pending!==null;},get lastSnapshot(){return lastSnapshot==null?null:copyJson(lastSnapshot);},
    request,dispose,
  };
}
