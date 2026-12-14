import {labels} from './labels.js';
const key='zhiqian.language.v1';
const text={
  ...labels,
  '当前零件审图':'Review active part','选择工艺与材料，检查当前零件。':'Choose a process and material to review the active part.',
  '零件审图 0.12':'Review 0.12','请切换到零件文档后检查。':'Switch to a part document to run the check.',
  '请在 SW 中打开零件。':'Open a part in SOLIDWORKS.','已连接':'Ready','等待 SW':'Waiting',
  '模型已变更，待重新检查':'Model changed. Recheck to continue.','上次结果已清除，材料与加工方式已保留。':'Previous results cleared. Material and process retained.',
  '收起检查条件':'Hide settings','修改工艺、材料和检查条件':'Edit process, material and limits','钣金':'Sheet metal',
  '几何异常':'Invalid geometry','检查当前零件':'Check active part','确认加工要求':'Confirm requirements',
  '点下方查看重点问题，或在模型上点选红色区域。':'Select a finding or a red face in the model.',
  '显示整件':'Show part','查看重点问题':'Show issues','查看检查范围':'Review scope',
  '按厂家参数审查 · 结果受已填条件限制':'Shop settings · entered limits only',
  '自动识别板厚与折弯，工艺仍需厂家确认。':'Check thickness and bends. Confirm tooling with the shop.',
  '参数不清楚，也可以先检查。':'Use the sample tools if you do not know the shop limits.',
  '按已填厂家条件检查。':'Checking the entered shop limits.',
  '材料状态与轧向需确认，板厚由模型识别':'Thickness from geometry. Check temper and grain.',
  '常用铝板，牌号与状态需确认':'Check aluminum grade and temper.',
  '冷轧钢板，表面处理另行确认':'Cold-rolled steel. Confirm finish.',
  '不锈钢板，折弯回弹需确认':'Stainless steel. Verify springback.',
  '奥氏体不锈钢 · 注意加工硬化':'Austenitic steel · watch for work hardening',
  '工程塑料 · 注意夹持变形':'POM · check clamping distortion',
  '钣金预检':'Sheet metal review','通用预检':'General review','按厂家条件检查':'Shop settings',
  '钣金几何预检':'Sheet metal geometry','已识别恒厚钣金特征':'Constant thickness detected',
  '识别到局部钣金特征':'Partial sheet features','未可靠识别为恒厚钣金':'Thickness uncertain','钣金识别未完成':'Sheet check incomplete',
  '钣金特征待复核':'Check sheet features','待确认':'Check','待厂家确认':'Ask shop',
  '仅已识别几何；展开与模具碰撞需另行确认。':'Verify production flat length and tool clearance.',
  '存在未识别或未覆盖区域，请结合检查范围复核。':'Some regions need manual review.',
  '已记录':'Recorded','加工障碍':'Blocker','工艺风险':'Risk','几何预检':'Geometry',
  '采样观察 · 部分覆盖':'Partial','未覆盖':'Not checked','待分析':'Pending','部分覆盖':'Partial','人工确认':'Manual','已检查':'Checked',
  '尚未选择观察方向。点击上方按钮定位采样相关面。':'Choose a view to highlight the sampled faces.',
  '当前没有可选择的观察结果，完成分析后再查看。':'Run a check first to see visibility samples.',
  '活动零件':'Active part','零件已就绪':'Ready','上传你的零件':'Select a part','支持 STEP / STP 文件':'STEP / STP files',
  '点击“检查当前零件”，查看模型与风险。':'Select Check active part to see the model and findings.',
  '点击“开始检查”，查看模型与风险。':'Run a check to see the model and findings.',
  '尚未完成审查':'Pending','等待检查':'Ready to review','激活零件后，点击“检查当前零件”。':'Activate a part and run the check.',
  '上传零件后，点击“开始检查”。':'Select a part and run the check.',
  '问题会显示在这里':'Findings appear here','点击问题，定位模型中的红色区域。':'Select a finding to locate the red faces.',
  '点击问题查看建议':'Select a finding for advice','当前实体尚未完成检查，暂未生成规则覆盖记录。':'Check this body to see the scope.',
  '公差、粗糙度、材料状态及实际装夹需要结合工程图与加工方确认。':'Check the drawing, finish, material and workholding with your shop.',
  '尚未完成当前零件审查':'No result yet','已按实体拆分检测范围。可保留全选检测全部，也可仅勾选需要的零件。':'Check all bodies or select a subset.',
  '点击“检测勾选实体”或“全部分别检测”，每个实体的模型和结果会分别保留。':'Each body keeps its own model and results.',
  '等待分体检测':'Select bodies','请选择实体并开始检测':'Select bodies to review','勾选检测范围后，每个实体单独分析':'Each selected body is checked separately.',
  '当前实体审查未完成':'Body review incomplete','当前实体没有可用的几何审查结论。':'No valid geometry result for this body.',
  '当前实体未生成有效结论；可重试该实体，其他已完成实体的结果仍可查看。':'Retry this body. Results for other bodies are still available.',
  '未完成检查':'Incomplete','当前审查失败，无有效结果可导出':'Review failed. No result to export.',
  '上次结果 · 待重检':'Previous result · Recheck','未检测':'Unchecked','排队中':'Queued','检测中':'Running','检测失败':'Failed','检查中…':'Checking…',
  '查看':'View','当前实体完成后停止':'Stopping after this body','勾选此实体后运行检测，结果将单独保留。':'Select this body and run the check.',
  '条件已变更，请重新检查。':'Settings changed. Recheck this part.',
  '条件已变更，当前显示上次结果；请重新检测以更新结论。':'Showing a previous result. Recheck after changing settings.',
  '三维渲染暂不可用':'3D unavailable','请开启浏览器硬件加速。':'Enable graphics acceleration.',
  '仍可运行审查并查看文字报告。':'Text review is still available.',
  '线框':'Wireframe','实体 · 边线 · 平面剖切':'Solid + section','线框 · 平面剖切':'Wireframe + section',
  '请填写有效的加工条件数值。':'Enter valid machining limits.','请检查仿真参数范围。':'Check the simulation parameters.',
  '刃长不能超过刀具伸出长度。':'Flute length cannot exceed stickout.',
  '请选择 STEP 或 STP 格式的实体零件文件。':'Select a STEP or STP solid.',
  '文件超过 30 MB，请简化零件模型后再上传。':'Reduce the file size to 30 MB or less.',
  '文件为空，请重新导出模型。':'Empty file. Export the part again.','文件已就绪，点击“开始检查”。':'File ready. Run the check.',
  '正在读取活动零件':'Reading active part','正在解析 STEP 模型':'Reading STEP','读取 B-Rep 几何、曲面与拓扑':'Reading B-rep geometry and topology',
  '独立读取当前实体，检测完成后继续下一实体':'Checking each body separately.',
  '正在执行几何规则':'Checking geometry','检查孔槽几何、薄壁与通用设计风险':'Reviewing geometry and process risks',
  '检查孔槽、壁厚与指定方向的可达性':'Checking holes, walls and access','几何计算仍在进行':'Still computing',
  '复杂拓扑需要更多时间，请保持页面打开':'Keep this page open for complex geometry.',
  '请先上传一个 STEP 模型，或选择演示样件。':'Choose a STEP file or sample first.',
  '请先勾选至少一个实体。':'Select at least one body.','逐个实体独立分析，并分别保留检测结论':'Checking and saving each body separately.',
  '检查完成，仍需厂家复核工艺。':'Review complete. Verify the process with your shop.',
  '有效实体':'Valid solid','需修复':'Repair needed','未提供':'Unavailable',
  '先看红色问题':'Priority findings','暂无明确风险':'No priority findings','本分类暂无记录':'No findings here',
  '这不代表已确认可加工，仍需厂家复核。':'Confirm production feasibility with your shop.','查看其他记录':'All findings',
  '下一步':'Next step','查看位置':'Locate','定位红色问题':'Locate in 3D','实测 / 识别结果':'Measured','参考值 / 条件':'Reference',
  '此问题没有可显示的关联曲面。':'No associated faces available.',
  '已导出几何结果、检查条件及厂家确认事项。':'Exported geometry, settings and shop notes.',
  '已导出分体汇总，包含各实体的检测状态、报告和厂家确认记录。':'Exported body results and notes.',
  '暂停':'Pause','收起仿真':'Close','首次干涉':'First hit','目标位':'Target','本机处理':'Local','服务未连接':'Offline',
  '选择演示样件':'Choose a sample','样件暂不可用':'Samples unavailable','请检查本地服务，或直接上传 STEP 文件。':'Check the local service or select a file.',
  '钣金 · 待厂家核价':'Sheet metal · Quote required','按下料、折弯和后处理报价；暂不套用 CNC 整料估价。':'Ask the shop to quote cutting, bending and finishing.',
  '检查后自动估算':'Estimating after the check','参考预算，非厂家报价。':'Budget only. Request a shop quote.',
  '整料CNC粗估 · 待人工核价':'CNC estimate · Verify rates','整料CNC粗估 · 可调整费率':'CNC estimate · Adjustable rates',
  '非报价，特殊工艺与税运另计。':'Excludes special processes, tax and shipping.','参考成本，非报价（未税运）。':'Estimate excludes tax and shipping.',
  '请先重新检查':'Recheck first','需厂家确认工艺后报价':'Shop review needed','暂时无法估算':'Estimate unavailable',
  '本批成本':'Batch costs','预算区间':'Range','成本构成参考：':'Cost references','嘉立创':'JLC','。默认数值为内部演算假设，非来源报价。':' · Sample rates only.',
  '参考安装板':'Mounting plate','深孔与薄壁风险件':'Deep hole and thin wall','外圆柱对照件':'External cylinder',
  '矩形深腔与内锐角':'Deep rectangular pocket','悬壁遮挡观察件':'Overhang','钣金折弯与近孔风险件':'Hole near bend',
  '参考值':'Reference','待复核项目':'Shop checks','已完成':'Complete','未完成':'Incomplete','配置':'Configuration',
  '请先激活一个 SolidWorks 零件。':'Activate a SOLIDWORKS part first.',
  '请激活一个 SolidWorks 零件并等待宿主就绪。':'Activate a SOLIDWORKS part and wait for the add-in.',
  '请等待宿主就绪，并激活一个 SolidWorks 零件。':'Wait for the add-in, then activate a part.',
  '活动零件已变更，请重新检查。':'Active part changed. Run the check again.',
};
const patterns=[
 [/^遮挡 (.+) · 候选 (.+)$/,'Blocked $1 of $2'],
 [/^无观察结论$/,'No data'],
 [/^(.+) · 平面剖切$/,(_,v)=>englishText(v)+' · Section'],
 [/^分体检测(已停止|完成)，成功 (\d+)，失败 (\d+)。可切换查看各实体。$/,'Body checks · $2 done · $3 failed'],
 [/^(\d+) 处$|^(\d+) 个$/,(_,a,b)=>a||b],
 [/^(\d+\/\d+) 已记录$/,'$1 recorded'],[/^查看 (\d+) 项待复核记录$/,'View $1 open items'],
 [/^已识别 (\d+) 个独立实体，可分别检测$/,'$1 separate bodies detected'],
 [/^已拆分为 (\d+) 个实体$/,'$1 bodies detected'],[/^已勾选 (\d+) 个$/,'$1 selected'],
 [/^检测实体 (\d+)$/,'Check body $1'],[/^查看实体 (\d+)$/,'View body $1'],[/^切换到实体 (\d+) 结果$/,'View results for body $1'],
 [/^实体 (\d+) 尚未检测$/,'Body $1 not checked'],[/^实体 (\d+)$/,'Body $1'],
 [/^已发现 (\d+) 个独立实体，尚未生成检测结论。$/,'$1 bodies found. Run a check first.'],
 [/^(?:检测勾选实体|检测勾选|检查勾选) ?[（(](\d+)[)）]$/,'Check ($1)'],
 [/^全部分别检测（(\d+)）$/,'Check all ($1)'],
 [/^共 (\d+) 个实体 · 已完成 (\d+) · 失败 (\d+) · 未检测 (\d+)$/,'$1 bodies · $2 done · $3 failed · $4 pending'],
 [/^(正在检测|已停止|本批次结束) · 已处理 (\d+\/\d+) · 成功 (\d+) · 失败 (\d+)$/,'$2 processed · $3 done · $4 failed'],
 [/^正在检测实体 (\d+)（(.+)）$/,'Checking body $1 ($2)'],
 [/^仅审查实体 (.+?) · 此处.+$/,'Body $1 · Individual results'],[/^当前选择实体 (.+?) · 尚无.+$/,'Body $1 · Pending'],
 [/^采样可见 (.+)$/,'Visible $1'],[/^([+-][XYZ]) 方向采样$/,'$1 samples'],
 [/^检查完成 · (.+) 秒$/,'Checked in $1 s'],[/^(\d+) 项重点$/,'$1 priority'],
 [/^还有 (\d+) 条待确认记录，需厂家复核。$/,'$1 other items to verify with the shop.'],
 [/^检查完成，先看 (\d+) 项重点问题。$/,'Review complete · $1 priority findings.'],
 [/^已识别 (\d+) 个实体，请勾选后分别检测。$/,'Select from $1 bodies to review.'],
 [/^(.+) MB · 已选择，点击可更换$/,'$1 MB · Click to replace'],
 [/^曲面 (\d+) 未触发本次规则。$/,'No findings for face $1.']
];
export function englishText(value){
  if(!value||!/[一-龥]/.test(value))return value;
  const t=value.trim();
  let out=Object.hasOwn(text,t)?text[t]:undefined;
  if(out===undefined)for(const [re,replacement] of patterns)if(re.test(t)){out=t.replace(re,replacement);break}
  return out===undefined?value:value.replace(t,()=>out);
}
// The initial markup and dynamically inserted controls share one catalog.
// Keep the original per DOM node, including after a text or title update.
// Text nodes preserve focus, WebGL, inputs and attached event handlers.
export function languageControl(button,onChange){
  const originals=new WeakMap(),attrs=['aria-label','placeholder','title','alt'];
  let en=false;
  try{en=localStorage.getItem(key)==='en'}catch{}
  function apply(node,attr){
    const value=attr?node.getAttribute(attr):node.data;
    if(!value)return;
    const values=originals.get(node)||{};
    const k=attr||'text',last=values[k];
    const source=last?.display===value?last.source:value;
    const display=en?englishText(source):source;
    if(source===display&&!last)return;
    values[k]={source,display};originals.set(node,values);
    if(display!==value){
      if(attr)node.setAttribute(attr,display);else node.data=display;
    }
  }
  function visit(node){
    if(node.nodeType===3){
      if(!node.parentElement?.closest('script,style,textarea,[translate="no"],#printReport'))apply(node);
      return;
    }
    if(node.nodeType!==1||node.matches('script,style,[translate="no"],#printReport'))return;
    for(const a of attrs)if(node.hasAttribute(a))apply(node,a);
    for(const child of node.childNodes)visit(child);
  }
  function refresh(){
    document.documentElement.lang=en?'en':'zh-CN';
    button.textContent=en?'中文':'English';
    button.title=button.ariaLabel=en?'切换为简体中文':'Switch to English';
    visit(document.documentElement);
  }
  const observer=new MutationObserver(records=>{
    for(const r of records){
      if(r.type==='childList'){for(const n of r.addedNodes)if(n.isConnected)visit(n)}
      else if(r.type==='attributes'&&!r.target.closest('[translate="no"],#printReport'))apply(r.target,r.attributeName);
      else if(r.type==='characterData')visit(r.target);
    }
  });
  refresh();
  observer.observe(document.documentElement,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:attrs});
  button.addEventListener('click',()=>{
    en=!en;
    try{localStorage.setItem(key,en?'en':'zh-CN')}catch{}
    refresh();onChange(en);
  });
  return en;
}
