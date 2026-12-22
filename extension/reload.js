// reload() 的 Promise 只确认调用完成。旧页的 complete 不能作为新页面的完成信号。
export function reloadTab(tabs, tabId, params = {}) {
  const timeoutMs = Math.min(80000, Math.max(1, Number(params.timeoutMs) || 20000))
  return new Promise(resolve => {
    let started = false, accepted = false, completed = null, done = false
    function finish(result) {
      if (done) return
      done = true
      clearTimeout(timer)
      tabs.onUpdated.removeListener(update)
      tabs.onRemoved.removeListener(remove)
      resolve({ tabId, accepted, started, loaded: false, ...result })
    }
    function check() {
      if (accepted && completed) finish({ ok: true, loaded: true, tab: completed })
    }
    function update(id, change, tab) {
      if (id !== tabId) return
      if (change.status === 'loading') { started = true; completed = null }
      if (started && change.status === 'complete') { completed = tab; check() }
    }
    function remove(id) {
      if (id === tabId) finish({ ok: false, errorCode: 'TAB_CLOSED', error: '刷新期间目标标签已关闭' })
    }
    const timer = setTimeout(() => finish({ ok: false, errorCode: 'RELOAD_TIMEOUT',
      error: `等待刷新超过 ${timeoutMs} ms，尚未确认新页面加载完成。先检查标签和目标内容，不要重复刷新。` }), timeoutMs)
    tabs.onUpdated.addListener(update)
    tabs.onRemoved.addListener(remove)
    try {
      tabs.reload(tabId, { bypassCache: params.bypassCache === true }).then(() => {
        accepted = true
        check()
      }, failed)
    } catch (error) { failed(error) }
    function failed(error) {
      const closed = /No tab with id|tab was closed/i.test(error.message)
      finish({ ok: false, errorCode: closed ? 'TAB_CLOSED' : 'RELOAD_FAILED', error: error.message })
    }
  })
}
