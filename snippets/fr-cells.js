// 仅读取当前帧。由宿主校验 vars.ids 后按 JSON 数组插入。
(() => {
  const input = '{{ids}}'
  if (!input.startsWith('[')) throw new Error('请传 vars.ids 数组')
  const ids = JSON.parse(input).map(id => id.includes('-') ? id : id.toUpperCase() + '-0-0')
  const cells = ids.map(id => {
    const node = document.getElementById(id)
    if (!node) return { id, found: false }
    const style = getComputedStyle(node)
    const visible = !!node.getClientRects().length && !['hidden','collapse'].includes(style.visibility)
    const text = (node.innerText ?? node.textContent ?? '').trim()
    const attr = key => node.getAttribute(key)?.slice(0, 220) ?? null
    const control = node.querySelector('input:not([type=hidden]),textarea,select,[contenteditable=true]')
    return {
      id, found: true, visible, text: text.slice(0, 220), truncated: text.length > 220,
      cv: attr('cv'), editor: attr('editor'), editable: attr('editable'),
      readOnly: control ? !!(control.disabled || control.readOnly) : null,
      possibleOverflow: visible && (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1),
      possibleError: /#(REF!|DIV\/0!|NAME\?|NUM!|VALUE!|N\/A)|<\/?(span|strong|br)\b/i.test(text)
    }
  })
  const missing = cells.filter(cell => !cell.found).map(cell => cell.id)
  return { title: document.title, ready: document.readyState, frames: document.querySelectorAll('iframe').length,
    allFound: missing.length === 0, missing, cells }
})()
