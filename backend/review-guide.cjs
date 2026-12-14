// Original Chinese review checklist, informed by manufacturing review practice.
// The external skill is a scope reference, not an embedded or executed skill.
const REVIEW_SOURCES=[
  {title:'FreeCAD DFM Review：审查范围与 CNC 工艺关注点',url:'https://github.com/vindu939/freecad-skills/tree/main/freecad-production-suite-marketplace/plugins/freecad-production-suite/skills/freecad-dfm-review',usage:'参考审查范围，独立编写本工具的中文清单；未复制其文档或执行其指令。'},
  {title:'Palmetto / DFM：特征识别、方向分析与规则分层',url:'https://github.com/jaideepsingh08/DFM',usage:'参考特征→实测→规则的架构，独立实现本机算法；未调用外部平台或采用未完成的默认可达分支。'},
];
function manufacturingReview() {
  return {
    scope:'CNC 铣削相关几何初筛及交外协前的要求整理；车削、成形、线切割等路线需要单独制定工艺。',
    status:'supplier_review_required',
    references:REVIEW_SOURCES,
    checklist:[
      {id:'process',field:'processRoute',label:'工艺路线与工序',status:'needs_confirmation',detail:'记录拟用铣削/车削/其它工艺、毛坯和翻面次序；确认功能面在相应工序中如何形成。'},
      {id:'fixturing',field:'fixturing',label:'基准与装夹',status:'needs_confirmation',detail:'说明定位基准、夹持面、薄壁保护和跨工序基准传递；几何方向观察不能验证夹具或刀柄碰撞。'},
      {id:'tolerance',field:'tolerance',label:'尺寸与形位要求',status:'needs_confirmation',detail:'按工程图明确关键尺寸、配合及基准；结合厂家工艺与测量能力确认，不能从模型小数位推断公差。'},
      {id:'finish',field:'surfaceFinish',label:'表面质量',status:'needs_confirmation',detail:'定位需要控制粗糙度、刀纹或外观的功能表面，明确何时加工及如何验收。'},
      {id:'thread',field:'threadsAndProcesses',label:'孔螺纹与专用工艺',status:'needs_confirmation',detail:'补齐螺纹制式、规格、有效深度、退刀空间和清根要求；普通 STEP 圆柱面不能替代螺纹标注。'},
      {id:'deburr',field:'deburringCleaningPostProcessing',label:'去毛刺与后处理',status:'needs_confirmation',detail:'标明需保护的锐边、允许的边缘处理，以及清洗、热处理或涂层对最终尺寸的影响。'},
      {id:'inspection',field:'inspection',label:'检验与交付',status:'needs_confirmation',detail:'明确关键特征的测量方式、量具可达性，以及后处理后的复检和交付记录。'},
    ],
    limitations:['文字填入仅表示要求已记录，不表示已由厂家确认或完成验证。','本工具不会自动签发制造合格或投产放行结论。'],
  };
}
module.exports={manufacturingReview,REVIEW_SOURCES};
