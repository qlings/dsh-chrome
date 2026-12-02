/**
 * mom-lowcode-page —— MOM v5 低代码页面构建/预览助手（随 dsh-chrome 分发）
 *
 * 用法：
 *   {"action":"eval","snippet":"mom-lowcode-page"}
 *   之后在同一次页面会话里用 window.__lc.* 构造并保存页面（只到“可预览”，不发布）。
 *
 * 设计边界（与 skill mom-lowcode-page-preview 一致）：
 *   - 只写 lowcode_page / content_json；
 *   - 不调 createfilepage（发布）、不写 sm_systemresourcedtl / sm_rolesyspower。
 *
 * 说明：页面 F5 后 window.__lc 会丢，重跑一次 snippet 即可恢复。
 *
 * 与《MOM低代码_AI页面生成说明》对齐的几条：
 *   - 字符串类型保持字符串：pageSizes / dataMapping / parse / $FNX: 不要改成数组/对象/裸函数；
 *   - searchFields 有两份：dynamicConfig.searchFields（设计器配置）与 props.searchFields（运行时）；
 *     本项目实测两处写同一份可用，示例页面里 props.searchFields 为空；
 *   - fcDialog 初始态 value=false / display=false / props.modelValue=false / props.value=false；
 *   - 事件同时写 eventConfig.events 与 handlers.click（语义一致，结构可精简）。
 */
(() => {
  const T = () => localStorage.getItem('m5_token') || ''
  const TY = () => localStorage.getItem('m5_tokenType') || 'Bearer'
  let __seq = 0
  const uid = (prefix) => (prefix || 'F') + Date.now().toString(36) + '_' + (++__seq)
  const H = () => ({
    authorization: TY() + ' ' + T(),
    'content-type': 'application/json',
    language: 'zh-CN',
    modulecode: '',
    platform: 'pc',
  })
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: H(), body: JSON.stringify(body) })
    const text = await r.text()
    try { return JSON.parse(text) } catch { return { code: r.status, msg: text.slice(0, 300) } }
  }
  /** 只读 SQL（BI 取数） */
  const q = async (sql) => post('/api/v1/bi/querydata', { query: String(sql), paramter: '' })

  const pageByCode = async (code) => {
    const r = await post('/api/v1/lowcode/lowcode_page/query', {
      conditions: JSON.stringify([{ name: 'page_code', value: code, compare: 0, character: 0, child: [] }]),
      pageIndex: 1, pageSize: 1,
    })
    return (r && r.data && r.data.datas && r.data.datas[0]) || null
  }
  /** 设计器预览地址（type=view，不发布） */
  const previewUrl = (p) =>
    location.origin + '/lowcode/designer/pc/index.html?page_code=' + encodeURIComponent(p.page_code) +
    '&page_version=' + encodeURIComponent(p.page_version || 1) +
    '&id=' + encodeURIComponent(p.id) +
    '&type=view&page_type=' + encodeURIComponent(p.page_type || 1)

  /** 撑满屏幕：页签/表单/表格在 flex 容器里默认按内容收缩，缩放后右侧/底部会留白。 */
  const FIT_CSS = `html,body{margin:0!important;padding:0!important;height:100%!important;overflow:hidden!important}
#app{height:100%!important}
#app .el-form{height:100%!important}
#app .fc-form-row,#app .fc-form-col,#app .el-form-item,#app .el-form-item__content{height:100%!important}
.el-tabs{width:100%!important;height:100%!important;display:flex!important;flex-direction:column!important}
.el-tabs__content{flex:1 1 auto!important;min-height:0!important;height:auto!important;overflow:hidden!important}
.el-tab-pane{height:100%!important;overflow:hidden!important}
.editable-table{height:100%!important;min-height:0!important;display:flex!important;flex-direction:column!important}
.editable-table>.table-container{flex:1 1 auto!important;min-height:0!important;height:auto!important}
.editable-table .el-table{height:100%!important}
.el-table__body-wrapper{overflow-y:auto!important}`

  const col = (label, prop, width, extra) => Object.assign({
    label, prop, displayMode: 'text', isButton: false, hasAction: false,
    actionType: '', actionConfig: '', buttonColorConditions: [],
    enableTextReplace: false, replaceText: '', width: width || '140',
    showAttachmentIcon: false, showThumbnail: false, iconUrl: '', thumbnailUrl: '',
  }, extra || {})
  /** 超时标红列：prop 指向 0/1 的 *_over，显示 {*_hours}，>0 变红 */
  const hourCol = (label, overProp, hourProp, width) => col(label, overProp, width || '88', {
    enableTextReplace: true,
    replaceText: '{' + hourProp + '}',
    buttonColorConditions: [{ operator: '>', value: '0', shaderColor: '#F56C6C' }],
  })

  const table = (o) => {
    const opts = o || {}
    const search = (opts.search || []).map(([label, field]) => ({ label, field, type: 'string', customOptions: [] }))
    return {
      type: 'MomTableExtended', field: opts.field || uid('F_tbl_'), name: 'ref_' + (opts.field || uid('tbl_')),
      style: { width: '100%', height: (opts.height || 620) + 'px' },
      value: { tableData: [], columns: [] },
      props: {
        dynamicConfig: { columns: opts.columns || [], searchFields: search, properties: {}, modelCodeDelData: null, language: {} },
        initialFetch: true, border: true, stripe: false, size: 'default',
        showSelection: true, selectionType: true, showIndex: true,
        headerAlign: 'center', contentAlign: 'left',
        enableMerge: false, mergeRules: [], showPagination: true,
        pageSize: opts.pageSize || 50, pageSizes: '50,100,200',
        paginationSize: 'default', paginationBackground: true,
        showButtons: opts.buttons !== false, showSearch: true, showDownload: false, showSetting: false,
        searchFields: search, tableButtonConfig: opts.buttons || [], dataTransferConfig: [], height: opts.height || 620,
      },
      effect: {
        fetch: {
          to: 'props.options', resParseType: 'option', errorHandleType: 'option',
          labelField: 'label', valueField: 'value', disabledField: 'disabled',
          modelCode: opts.model, componentType: 'table',
          action: '/api/v1/lowcode/lowcode_model/querydata', method: 'POST', dataType: 'json',
          headers: {}, query: {}, data: { model_code: opts.model },
          dataPath: 'data.datas',
          parse: 'function(res){ var d=(res&&res.data&&res.data.datas)?res.data.datas:res; return Array.isArray(d)?d:[]; }',
        },
      },
      display: true, hidden: false,
    }
  }

  const tabs = (items, props) => ({
    type: 'elTabs', field: uid('F_tabs_'), props: Object.assign({ type: 'border-card' }, props || {}),
    children: (items || []).map((it) => ({ type: 'elTabPane', props: { label: it.label }, children: it.children || [] })),
  })

  const input = (field, title, extra) => Object.assign({
    type: 'input', field, title, value: '', props: { disabled: true }, display: true, hidden: false,
  }, extra || {})
  const row = (children, span) => ({
    type: 'fcRow', children: (children || []).map((c) => ({ type: 'col', props: { span: span || 12 }, children: [c] })),
  })
  const dialog = (o) => {
    const opts = o || {}
    return {
      type: 'fcDialog', field: opts.field, name: 'ref_' + opts.field, title: opts.title || '详情', value: false, display: false,
      props: {
        title: opts.title || '详情', formType: opts.formType || 'detail',
        modelCode: opts.modelCode || '', formApi: opts.formApi || '',
        // 示例页面四个初始态都保留 false，不要因为“要显示弹窗”改成 true
        modelValue: false, value: false,
        defaultDataConfig: opts.defaultDataConfig || '',
        width: opts.width || '62%', fullscreen: false, disabled: false, modal: true, showFooter: true,
        autoCloseAfterSubmit: opts.autoClose !== false, closeOnClickModal: true, closeOnPressEscape: true,
        showClose: true, center: false, draggable: false, destroyOnClose: false,
        cancelText: '取消', confirmText: opts.confirmText || '确定',
        rule: opts.rule || [],
      },
    }
  }
  /** 工具栏按钮：刷新 + 打开弹层（选中一行后可用） */
  const buttons = (dialogField, label) => [
    { id: 'btnRefresh_M', text: '刷新', buttonType: 'refresh', disableCondition: 'always', dataConditionConfig: [] },
    {
      id: 'btnView_M', text: label || '查看明细', buttonType: 'other', event: 'view',
      eventConfig: {
        events: [{ id: 'h1', enabled: true, eventType: 'click', trigger: 'always', actions: [{ type: 'openDialogWithData', target: dialogField, dataSource: 'selectedRows', dataMapping: '{}' }] }],
        handlers: { click: [{ id: 'h1', trigger: 'always', actions: [{ type: 'openDialogWithData', target: dialogField, dataSource: 'selectedRows' }] }] },
      },
      disableCondition: 'single', dataConditionConfig: [],
    },
  ]

  /** 只保存页面（草稿），返回 { id, preview }；不发布 */
  const savePage = async (o) => {
    const opts = o || {}
    const option = Object.assign({ form: { inline: false, labelWidth: '110px' }, resetBtn: { show: false }, submitBtn: { show: false } }, opts.option || {})
    // 默认注入撑满屏幕的全局样式；需要原样时传 fit:false
    if (option.style == null && opts.fit !== false) option.style = FIT_CSS
    const content = {
      option: JSON.stringify(option),
      rule: JSON.stringify(opts.rule || []),
      formData: JSON.stringify({}),
    }
    let page = await pageByCode(opts.code)
    if (!page) {
      const a = await post('/api/v1/lowcode/lowcode_page/add', {
        page_code: opts.code, page_name: opts.name || opts.code, page_type: '1',
        module_code: opts.module || '', page_status: '0', page_version: 1, remark: opts.remark || '',
      })
      if (!a || a.code !== 0) return { ok: false, step: 'add', resp: a }
      page = await pageByCode(opts.code)
      if (!page) return { ok: false, step: 'reload', resp: a }
    }
    const rowObj = Object.assign({}, page, { content_json: JSON.stringify(content) })
    const up = await post('/api/v1/lowcode/lowcode_page/updateforid', [rowObj])
    return { ok: up && up.code === 0, id: page.id, preview: previewUrl(page), resp: up }
  }

  window.__lc = { T, TY, post, q, pageByCode, previewUrl, col, hourCol, table, tabs, input, row, dialog, buttons, savePage, FIT_CSS }
  return {
    ok: true,
    helper: 'window.__lc',
    methods: ['post', 'q', 'pageByCode', 'previewUrl', 'col', 'hourCol', 'table', 'tabs', 'input', 'row', 'dialog', 'buttons', 'savePage', 'FIT_CSS'],
    note: '只保存 content_json 用于设计器预览；不发布、不写菜单/权限。用法：const p=await __lc.savePage({code,name,module,rule}); location.href=p.preview',
  }
})()
