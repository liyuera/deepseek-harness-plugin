    // ───────────────────────── 通用请求 ─────────────────────────

    const errorText = (body) => {
      const code = typeof body?.code === 'string' && body.code !== '' ? body.code : 'error'
      const message = typeof body?.message === 'string' && body.message !== '' ? body.message : '未知错误'
      return `${code}: ${message}`
    }

    /**
     * 打一条 host `connection.fetch` 路由并返回解析后的 JSON body（形状 `{ok, code?, message?, data?}`）。
     * 网络失败 / 超时 / 非 JSON / 非对象一律转成同形静态失败对象，调用方只判断 `ok`。
     */
    async function requestJson(url, init, timeoutMs = REQUEST_TIMEOUT_MS) {
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined
      const timer = controller === undefined ? undefined : setTimeout(() => controller.abort(), timeoutMs)
      let response
      try {
        response = await fetch(url, { ...init, ...(controller === undefined ? {} : { signal: controller.signal }) })
      } catch {
        return controller !== undefined && controller.signal.aborted
          ? { ok: false, code: 'timeout', message: `Lattice 请求超时（${Math.round(timeoutMs / 1000)}s）` }
          : { ok: false, code: 'network', message: '无法连接宿主路由' }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      const type = typeof response.headers?.get === 'function' ? response.headers.get('content-type') ?? '' : ''
      if (!type.includes('application/json')) {
        return { ok: false, code: `http-${response.status}`, message: `路由返回 HTTP ${response.status}` }
      }
      let body
      try {
        body = await response.json()
      } catch {
        return { ok: false, code: 'invalid-response', message: '路由响应不是合法 JSON' }
      }
      if (body === null || typeof body !== 'object') {
        return { ok: false, code: 'invalid-response', message: '路由响应格式不合法' }
      }
      return body
    }

    /** POST 一个 JSON body（content-type 必须显式给：carrier 只按 JSON 解析 buffered body）。 */
    function postJson(url, payload, timeoutMs = REQUEST_TIMEOUT_MS) {
      // P6-01：写操作统一走命令通道（结果由订阅连接的 command-result 回传）。
      const commandType = COMMAND_TYPES.get(url)
      if (commandType !== undefined) return psSendCommand(commandType, payload, timeoutMs)
      return requestJson(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      }, timeoutMs)
    }

    /**
     * 绕过命令通道，直接 POST 到 route（用于带图片/文件的 plan/draft：命令通道的
     * JSON body 上限仍是 64 KiB，附件 base64 会超限；该路由单独放宽到 24 MiB）。
     * 默认给更长的超时：图片要在宿主侧解码/规范化。
     */
    function postJsonDirect(url, payload, timeoutMs = 60_000) {
      return requestJson(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      }, timeoutMs)
    }

