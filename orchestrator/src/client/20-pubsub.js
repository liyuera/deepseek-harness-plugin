
    // ───────────────────────── P6-01 订阅发布（pub-sub）─────────────────────────
    //
    // 读：`GET /api/orchestrator/subscribe`（SSE，EventSource）——连接即推
    //     `hello`→`projects`→（指定项目时）`state`，之后宿主写操作触发
    //     `project-dirty/projects-dirty` 时由服务端合并重建快照再推 `state/projects`。
    // 写：`POST /api/orchestrator/command`（命令通道）——结果通过同一订阅连接的
    //     `command-result` 事件回传，客户端不再依赖“请求-响应拿状态”。
    // 降级：SSE 不可用/未就绪时，命令响应会携带 `delivered:false + result`，客户端
    //       直接用响应结果；读取仅在订阅断线时用一次 GET /state 兜底（见 silentRefresh）。

    const PUBSUB_PATH = '/api/orchestrator/subscribe'
    const COMMAND_PATH = '/api/orchestrator/command'
    /** POST 路由 → 命令类型（写操作统一走命令通道）。 */
    const COMMAND_TYPES = new Map([
      [API.project, 'project'],
      [API.node, 'node'],
      [API.sessionOpen, 'sessionOpen'],
      [API.sessionEnsure, 'sessionEnsure'],
      [API.planDraft, 'planDraft'],
      [API.action, 'action'],
      [API.engine, 'engine'],
      [API.proposal, 'proposal'],
      [API.gate, 'gate'],
      [API.retry, 'retry'],
    ])

    const newClientId = () => {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `orch-${crypto.randomUUID()}`
      } catch { /* fall through */ }
      return `orch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    }

    const pubsubClient = {
      clientId: newClientId(),
      es: null,
      projectId: null,
      sessionId: null,
      connected: false,
      ready: null,
      readyResolve: null,
      pending: new Map(),
      stateWaiters: new Set(),
      onEvent: null,
      onStatus: null,
    }

    const psStatus = (status) => {
      if (typeof pubsubClient.onStatus === 'function') {
        try { pubsubClient.onStatus(status) } catch { /* 忽略渲染层错误 */ }
      }
    }

    function psClose() {
      const es = pubsubClient.es
      pubsubClient.es = null
      pubsubClient.connected = false
      if (es !== null && es !== undefined) {
        try { es.close() } catch { /* 已关闭 */ }
      }
      pubsubClient.ready = null
      pubsubClient.readyResolve = null
      for (const resolve of pubsubClient.stateWaiters) resolve(null)
      pubsubClient.stateWaiters.clear()
      psStatus('closed')
    }

    function psConnect({ projectId = null, sessionId = null, onEvent, onStatus } = {}) {
      psClose()
      pubsubClient.projectId = typeof projectId === 'string' && projectId !== '' ? projectId : null
      pubsubClient.sessionId = typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
      pubsubClient.onEvent = typeof onEvent === 'function' ? onEvent : null
      pubsubClient.onStatus = typeof onStatus === 'function' ? onStatus : null
      const Ctor = typeof window !== 'undefined' ? window.EventSource : undefined
      if (typeof Ctor !== 'function') {
        psStatus('unsupported')
        return null
      }
      const params = new URLSearchParams()
      params.set('clientId', pubsubClient.clientId)
      if (pubsubClient.projectId !== null) params.set('projectId', pubsubClient.projectId)
      if (pubsubClient.sessionId !== null) params.set('sessionId', pubsubClient.sessionId)
      pubsubClient.ready = new Promise((resolve) => { pubsubClient.readyResolve = resolve })
      const source = new Ctor(`${PUBSUB_PATH}?${params.toString()}`)
      pubsubClient.es = source
      source.onmessage = (message) => {
        let event
        try { event = JSON.parse(message.data) } catch { return }
        if (event === null || typeof event !== 'object') return
        if (event.type === 'hello') {
          pubsubClient.connected = true
          if (typeof pubsubClient.readyResolve === 'function') pubsubClient.readyResolve(true)
          psStatus('connected')
          return
        }
        if (event.type === 'ping') return
        if (event.type === 'command-result') {
          const resolve = pubsubClient.pending.get(event.commandId)
          if (resolve !== undefined) {
            pubsubClient.pending.delete(event.commandId)
            resolve(event.result)
          }
          return
        }
        if (event.type === 'state') {
          for (const resolve of [...pubsubClient.stateWaiters]) {
            pubsubClient.stateWaiters.delete(resolve)
            resolve(event)
          }
        }
        if (typeof pubsubClient.onEvent === 'function') pubsubClient.onEvent(event)
      }
      source.onerror = () => {
        pubsubClient.connected = false
        psStatus('reconnecting')
      }
      return source
    }

    /** 等订阅就绪（hello）；超时则按降级路径继续（命令响应会带回结果）。 */
    function psWaitReady(timeoutMs = 2500) {
      const ready = pubsubClient.ready
      if (ready === null) return Promise.resolve(false)
      return Promise.race([
        ready,
        new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
      ])
    }

    /** 等下一次 `state` 事件（命令后刷新用；超时返回 null 由调用方兜底）。 */
    function psWaitState(timeoutMs = 6000) {
      return new Promise((resolve) => {
        const done = (event) => {
          clearTimeout(timer)
          pubsubClient.stateWaiters.delete(done)
          resolve(event)
        }
        const timer = setTimeout(() => {
          pubsubClient.stateWaiters.delete(done)
          resolve(null)
        }, timeoutMs)
        pubsubClient.stateWaiters.add(done)
      })
    }

    /**
     * 发布写命令并等待 `command-result`。
     * 返回与旧 POST 相同的 `{ ok, code?, message?, data? }` 形状。
     */
    async function psSendCommand(type, payload, timeoutMs = REQUEST_TIMEOUT_MS) {
      const commandId = newClientId()
      const body = {
        clientId: pubsubClient.clientId,
        commandId,
        type,
        payload: payload ?? {},
        // 认证身份：session/open 等命令的 payload.sessionId 是项目工作区的 driver，
        // 必须优先用它；否则宿主按“当前外壳会话的 cwd”校验项目所有权 → 404 unknown-project。
        sessionId: (typeof payload?.sessionId === 'string' && payload.sessionId !== '')
          ? payload.sessionId
          : (currentDriverSessionId() ?? undefined),
      }
      // 先挂 pending 再发请求，避免结果比响应先到。
      const resultPromise = new Promise((resolve) => {
        pubsubClient.pending.set(commandId, (result) => resolve(result))
        setTimeout(() => {
          if (pubsubClient.pending.delete(commandId)) {
            resolve({ ok: false, code: 'command-timeout', message: '命令结果超时（订阅通道未回传）' })
          }
        }, timeoutMs)
      })
      await psWaitReady()
      const accepted = await requestJson(COMMAND_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      }, timeoutMs)
      if (accepted.ok !== true) {
        pubsubClient.pending.delete(commandId)
        return accepted
      }
      if (accepted.data?.delivered === false && accepted.data?.result !== undefined) {
        pubsubClient.pending.delete(commandId)
        return accepted.data.result
      }
      return resultPromise
    }
    /**
     * P6-04：上报一条画布人工操作（只记日志，不改变宿主状态）。
     * 失败静默：日志不能影响 UI。
     */
    function reportUiAction(action, detail = null) {
      const name = typeof action === 'string' ? action : ''
      if (name === '') return
      const commandId = newClientId()
      const body = {
        clientId: pubsubClient.clientId,
        commandId,
        type: 'ui-action',
        sessionId: currentDriverSessionId() ?? undefined,
        payload: {
          action: name,
          projectId: currentProjectIdForAudit(),
          target: detail?.target ?? null,
          detail: detail === null || detail === undefined ? null : detail,
        },
      }
      try {
        void requestJson(API.command, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
        }, 4000).catch(() => undefined)
      } catch {
        /* 忽略 */
      }
    }

    /** 由主面板注册：上报日志时带当前项目 id。 */
    let currentProjectIdForAudit = () => null
    function setAuditProjectId(projectId) {
      currentProjectIdForAudit = () => (typeof projectId === 'string' && projectId !== '' ? projectId : null)
    }


