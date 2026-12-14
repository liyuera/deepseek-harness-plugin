    // ───────────────────────── 悬浮面板 ─────────────────────────

    /** createdAt（ms）→ 本地 `YYYY-MM-DD HH:mm`；非法值返回 null（UI 显示「未知」）。 */
    function formatDetailTimestamp(value) {
      if (!Number.isFinite(value)) return null
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return null
      const pad = (part) => String(part).padStart(2, '0')
      return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /**
     * P2 计划审批面：只在 `sys:plan-approval-vN` 门禁节点、且项目 `awaiting-approval` 时
     * 渲染真实动作；其它节点保留只读说明。所有动作走 `POST /api/orchestrator/action`，
     * 带 `expectedVersion = project.planVersion`，成功后父层 refresh。
     *
     * @param {{node: object, plan: object|null, project: object|null, approval?: object|null, busy?: boolean,
     *   onApprove?: Function, onReject?: Function}} props
     */
    // 策略引擎风险标签的中文名（与 engine/policy.js 的 RISK_TAG_RULES 一一对应）。
    const RISK_TAG_LABELS = {
      'data-migration': '数据迁移',
      'external-side-effect': '外部副作用',
      destructive: '破坏性操作',
      permission: '权限/角色',
      security: '认证/鉴权',
      secrets: '密钥/凭证',
    }

    function PlanApproval({ node, plan, project, approval, escalation, nodes, onLocate, busy, onApprove, onReject, onRetry }) {
      const [reason, setReason] = React.useState('')
      const isPlanGate = node.system === true && typeof node.id === 'string' && /^sys:plan-approval-v\d+$/.test(node.id)
      const isSubApproval = node.system === true && typeof node.id === 'string' && /^sys:plan-approval-v\d+-sub-\d+$/.test(node.id)
      // 门禁 id 里的版本号：`sys:plan-approval-v3` → 3。只有「当前版本 + 仍在待审批 + 门禁
      // 未结束」才渲染批准/驳回；已结束（cancelled/done）或旧版本的门禁只显示结论，不再给按钮。
      const gateVersion = isPlanGate ? Number.parseInt(node.id.slice('sys:plan-approval-v'.length), 10) : NaN
      const currentVersion = project !== null && project !== undefined && Number.isInteger(project.planVersion) ? project.planVersion : null
      const isCurrentGate = isPlanGate && currentVersion !== null && gateVersion === currentVersion
      const gateOpen = node.status === 'awaiting-human'
      const awaiting = isCurrentGate && gateOpen && project.status === 'awaiting-approval'
      const isFinalReview = node.system === true && node.id === 'sys:plan-final-review'
      const awaitingFinalReview = project !== null && project !== undefined && project.status === 'awaiting-final-review'
      const needsHumanApproval = awaiting && approval !== null && approval !== undefined && approval.needsHuman?.approval === true
      // 没有审批员服务（旧宿主/未注入）时，人工仍是唯一路径；正常自动路径不显示按钮。
      const canHumanAct = awaiting && (needsHumanApproval || approval === null || approval === undefined || approval.available === false)
      const needsHumanFinal = isFinalReview && awaitingFinalReview && approval !== null && approval !== undefined && approval.needsHuman?.finalReview === true
      const finalReviewRunning = approval !== null && approval !== undefined && approval.inFlight === true && approval.stage === 'final-review'
      const summary = plan !== null && plan !== undefined && typeof plan === 'object' ? plan : null
      // 审批员子代理在审：项目仍是 awaiting-approval，但不需要用户动手，先把这个事实说清楚。
      const reviewing = awaiting && approvingGateIdOf(approval) === node.id
      const reviewingNote = reviewing
        ? h('div', {
          className: 'orch-note',
          'data-orch-approval': 'reviewing',
        }, `审批员（会话 ${typeof approval.sessionId === 'string' ? `${String(approval.sessionId).slice(0, 8)}…` : '—'}）正在审这份计划；`
          + '通过后进入终审，终审通过才开工；驳回会把理由回传规划代理重改。通常一两分钟内出结论。'
          + (Array.isArray(approval.chunks) && approval.chunks.length > 0 ? ` 本计划分片 ${String(approval.chunks.length)} 个，分片结果会汇总后再给审批结论。` : ''))
        : null
      if (isSubApproval) {
        const approved = node.status === 'done'
        const blocked = node.status === 'blocked'
        const running = node.status === 'running'
        const cancelled = node.status === 'cancelled'
        const reason = typeof node.lastFail === 'string' ? node.lastFail : ''
        const sessionId = typeof node.chatSessionId === 'string' ? node.chatSessionId : null
        const note = approved
          ? '本分片已通过；最终审批结论以父审批节点的汇总判断为准。'
          : blocked
            ? `本分片未通过：${reason === '' ? '未给出理由' : reason}`
            : cancelled
              ? '本分片所属计划版本已被新提交取代，不再参与审批。'
              : running
                ? '本分片正在审批；结论会汇总到父审批节点。'
                : '等待自动审批。'
        return h('div', {
          className: 'orch-approval',
          'data-orch-approval': 'sub-approval',
          'data-orch-approval-status': node.status,
        },
        h('div', { className: 'orch-approval-h' }, typeof node.name === 'string' && node.name !== '' ? node.name : '分片审批'),
        h('div', { className: 'orch-kv' },
          h('span', { className: 'k' }, '状态'), h('span', { className: 'v' }, approved ? '已通过' : blocked ? '未通过' : cancelled ? '已取消' : running ? '审批中' : '待审批'),
          h('span', { className: 'k' }, '父审批'), h('span', { className: 'v' }, typeof node.parentId === 'string' ? node.parentId : '—'),
          h('span', { className: 'k' }, '会话'), h('span', { className: 'v' }, sessionId === null ? '—' : `${sessionId.slice(0, 8)}…`)),
        h('div', { className: 'orch-note' }, note))
      }
      if (isFinalReview) {
        const approved = node.status === 'done'
        const blocked = node.status === 'blocked'
        const running = node.status === 'running' || finalReviewRunning
        const finalSession = approval !== null && approval !== undefined
          && approval.finalReview !== null && approval.finalReview !== undefined
          ? approval.finalReview.sessionId
          : (typeof node.chatSessionId === 'string' ? node.chatSessionId : null)
        const reasonText = typeof node.lastFail === 'string' ? node.lastFail : ''
        const note = approved
          ? '终审已通过，计划已生效。'
          : blocked
            ? `终审未通过：${reasonText === '' ? '未给出理由' : reasonText}`
            : running
              ? `终审进行中${typeof finalSession === 'string' ? `（会话 ${String(finalSession).slice(0, 8)}…）` : ''}；通过后计划自动生效。`
              : awaitingFinalReview
                ? '等待终审审批员；如终审不可用，可在下面人工批准/驳回。'
                : '审批通过后才会派发终审。'
        return h('div', {
          className: 'orch-approval',
          'data-orch-approval': 'final-review',
          'data-orch-approval-status': node.status,
        },
        h('div', { className: 'orch-approval-h' }, '计划终审'),
        h('div', { className: 'orch-kv' },
          h('span', { className: 'k' }, '状态'), h('span', { className: 'v' }, approved ? '已通过' : blocked ? '未通过' : running ? '终审中' : '待终审'),
          h('span', { className: 'k' }, '对应审批'), h('span', { className: 'v' }, typeof node.targetNodeId === 'string' ? node.targetNodeId : '—'),
          h('span', { className: 'k' }, '会话'), h('span', { className: 'v' }, typeof finalSession === 'string' ? `${String(finalSession).slice(0, 8)}…` : '—')),
        h('div', { className: 'orch-note' }, note),
        needsHumanFinal === true
          ? h('div', { className: 'orch-approval-actions' },
            h('input', {
              className: 'orch-approval-reason',
              type: 'text',
              value: reason,
              placeholder: '驳回理由（可选）',
              'aria-label': '驳回理由',
              onChange: (event) => { setReason(event.target.value) },
            }),
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'retry-final-review',
              disabled: busy === true,
              onClick: () => { if (typeof onRetry === 'function') onRetry('final') },
            }, '重试终审'),
            h('button', {
              type: 'button',
              className: 'orch-btn orch-btn-success',
              'data-orch-act': 'approve-final-review',
              disabled: busy === true,
              onClick: () => { if (typeof onApprove === 'function') onApprove('final') },
            }, busy === true ? '处理中…' : '批准终审'),
            h('button', {
              type: 'button',
              className: 'orch-btn orch-btn-danger',
              'data-orch-act': 'reject-final-review',
              disabled: busy === true,
              onClick: () => { if (typeof onReject === 'function') onReject(reason, 'final') },
            }, '驳回终审'))
          : (awaitingFinalReview === true && running !== true
            ? h('div', { className: 'orch-note' },
              '等待终审；如长时间无进展可重试。',
              h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'retry-final-review',
                disabled: busy === true,
                onClick: () => { if (typeof onRetry === 'function') onRetry('final') },
              }, '重试终审'))
            : null))
      }
      if (!awaiting) {
        // 已经结束的门禁：给结论，不给操作（用户点错「批准」会去批一个已关闭的版本）。
        if (isPlanGate && !gateOpen) {
          const approved = node.status === 'done'
          const verdict = approved
            ? (awaitingFinalReview ? '已通过，等待终审' : '已批准')
            : node.status === 'cancelled' ? '已驳回' : '已结束'
          const at = Number.isFinite(node.updatedAt) ? formatDetailTimestamp(node.updatedAt) : null
          const approvalRecord = approved && project !== null && project !== undefined && Array.isArray(project.planApprovals)
            ? project.planApprovals.find((item) => item !== null && typeof item === 'object' && item.version === gateVersion) ?? null
            : null
          const reasonText = approved
            ? (approvalRecord !== null && typeof approvalRecord.note === 'string' ? approvalRecord.note : '')
            : (typeof node.lastFail === 'string' ? node.lastFail : '')
          const byText = approved && approvalRecord !== null && typeof approvalRecord.by === 'string'
            ? (approvalRecord.by === 'agent' ? '审批员' : '人工')
            : null
          const superseded = !approved && currentVersion !== null && gateVersion < currentVersion
          return h('div', {
            className: 'orch-approval orch-approval-done',
            'data-orch-approval': 'result',
            'data-orch-approval-version': String(gateVersion),
            'data-orch-approval-verdict': approved ? 'approved' : 'rejected',
          },
          h('div', { className: 'orch-approval-h' }, `计划审批 v${String(gateVersion)} · ${verdict}`),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, '结论'), h('span', { className: 'v' }, verdict),
            h('span', { className: 'k' }, '时间'), h('span', { className: 'v' }, at ?? '未知'),
            ...(byText !== null ? [h('span', { className: 'k' }, '审批者'), h('span', { className: 'v' }, byText)] : []),
            ...(reasonText !== ''
              ? [h('span', { className: 'k' }, approved ? '备注' : '驳回理由'), h('span', { className: 'v' }, reasonText)]
              : [])),
          h('div', { className: 'orch-note' },
            superseded
              ? `本门禁已被计划 v${String(currentVersion)} 的新审批取代，不再接受操作。`
              : awaitingFinalReview
                ? '审批已通过，计划将在终审通过后生效；到终审节点查看进度。'
                : '本门禁已结束，不再接受批准/驳回；新的 orch_plan 会生成新的审批门禁。'))
        }
        const note = !isPlanGate
          ? t('detail.approvalNote')
          : project !== null && project !== undefined && project.status === 'running' && Number.isInteger(project.approvedPlanVersion)
            ? `计划 v${String(project.approvedPlanVersion)} 已批准，项目运行中；新的 orch_plan 会生成新的审批门禁。`
            : project !== null && project !== undefined && project.status === 'planning'
              ? '当前没有待审批的计划；让主 agent 提交 orch_plan 后会出现新的审批节点。'
              : '当前没有待审批的计划。'
        return h('div', {
          className: 'orch-note',
          'data-orch-approval': 'idle',
          'data-orch-approval-note': 'true',
        }, note)
      }
      const planVersion = summary?.planVersion ?? project.planVersion
      // 「为什么这次没有自动通过」：策略升级（escalate 决策）和审批员复核驳回（lastFail）都要说清楚。
      const whyNotes = []
      if (escalation !== null && escalation !== undefined) {
        const riskClass = escalation.risk !== null && typeof escalation.risk === 'object' && typeof escalation.risk.class === 'string'
          ? escalation.risk.class
          : 'high'
        whyNotes.push(h('div', { className: 'orch-note', 'data-orch-approval-why': 'escalated' },
          `策略把本计划判为 ${riskClass} 风险，自动批准已升级为人工裁决：${typeof escalation.reason === 'string' && escalation.reason !== '' ? escalation.reason : '需人工确认'}`))
      }
      if (typeof node.lastFail === 'string' && node.lastFail !== '') {
        whyNotes.push(h('div', { className: 'orch-note', 'data-orch-approval-why': 'reviewer' }, `上次自动审批：${node.lastFail}`))
      }
      const checks = Array.isArray(summary?.checks) ? summary.checks : []
      const scopeUnion = Array.isArray(summary?.scopeUnion) ? summary.scopeUnion : []
      const firstWave = Array.isArray(summary?.firstWave) ? summary.firstWave : []
      const risks = Array.isArray(summary?.risks) ? summary.risks : []
      // 风险明细：把「high 风险」落到具体节点与命中文本上，人工才判断得了该不该批。
      const riskInfo = summary !== null && typeof summary.risk === 'object' && summary.risk !== null ? summary.risk : null
      const riskReasons = riskInfo !== null && Array.isArray(riskInfo.reasons) ? riskInfo.reasons : []
      const riskTags = riskInfo !== null && Array.isArray(riskInfo.tags) ? riskInfo.tags : []
      const nodeNameOf = (nodeId) => {
        if (typeof nodeId !== 'string' || nodeId === '') return '（项目级）'
        const hit = (Array.isArray(nodes) ? nodes : []).find((entry) => entry !== null && typeof entry === 'object' && entry.id === nodeId)
        return hit !== undefined && typeof hit.name === 'string' && hit.name !== '' ? hit.name : nodeId
      }
      // 风险标签语义 + 全计划兜底水平（后端 risk.tagMeta / risk.safeguards 给）。
      const riskTagMeta = riskInfo !== null && Array.isArray(riskInfo.tagMeta) ? riskInfo.tagMeta : []
      const riskSafeguards = riskInfo !== null && riskInfo.safeguards !== null && typeof riskInfo.safeguards === 'object'
        ? riskInfo.safeguards
        : null
      const RISK_LEVEL_ORDER = { critical: 0, high: 1, medium: 2, low: 3 }
      const riskGroups = []
      for (const item of riskReasons) {
        let group = riskGroups.find((entry) => entry.tag === item.tag)
        if (group === undefined) {
          group = { tag: item.tag, level: item.level, items: [] }
          riskGroups.push(group)
        }
        group.items.push(item)
      }
      riskGroups.sort((a, b) => (RISK_LEVEL_ORDER[a.level] ?? 3) - (RISK_LEVEL_ORDER[b.level] ?? 3))
      const RISK_CONTEXT_LABELS = { prod: '生产代码', test: '测试任务', doc: '文档任务' }
      const RISK_CONTEXT_ORDER = { prod: 0, test: 1, doc: 2 }
      for (const group of riskGroups) {
        group.items.sort((a, b) => (RISK_CONTEXT_ORDER[a.context] ?? 9) - (RISK_CONTEXT_ORDER[b.context] ?? 9))
      }
      const riskContextCounts = riskInfo !== null && riskInfo.contextCounts !== null && typeof riskInfo.contextCounts === 'object'
        ? riskInfo.contextCounts
        : null
      const metaOf = (tag) => riskTagMeta.find((entry) => entry !== null && typeof entry === 'object' && entry.tag === tag) ?? null
      const factLine = (item) => {
        const scope = Array.isArray(item.scope) ? item.scope : []
        const where = item.readOnly === true
          ? '只读任务（不改文件）'
          : scope.length === 0
            ? '未声明写范围'
            : `写入 ${String(scope.length)} 个路径：${scope.slice(0, 3).join('、')}${scope.length > 3 ? ' 等' : ''}`
        const impact = []
        if (Number.isFinite(item.downstream) && item.downstream > 0) impact.push(`下游 ${String(item.downstream)} 个节点依赖它`)
        if (Number.isFinite(item.upstream) && item.upstream > 0) impact.push(`上游 ${String(item.upstream)} 个`)
        return `${where}${impact.length > 0 ? ` · ${impact.join(' · ')}` : ''}`
      }
      const safeguardLine = (item) => {
        const checks = Number.isFinite(item.checks) ? item.checks : 0
        const acceptance = Number.isFinite(item.acceptance) ? item.acceptance : 0
        const commands = Array.isArray(item.acceptanceCommands) ? item.acceptanceCommands.length : 0
        const undo = Array.isArray(item.undoSignals) ? item.undoSignals : []
        const gap = checks === 0
        return {
          gap,
          text: `兜底：${gap ? '无节点级 checks' : `${String(checks)} 条节点级 checks`}；验收 ${String(acceptance)} 条${commands > 0 ? `（含 ${String(commands)} 条可执行命令）` : '（无可执行命令）'}`
            + (undo.length > 0 ? `；提到回滚/备份：${undo[0]}` : ''),
        }
      }
      const safeguardsNote = riskSafeguards === null
        ? null
        : h('div', {
          className: 'orch-note',
          'data-orch-risk-safeguards': riskSafeguards.leafChecks === 0 ? 'none' : 'some',
        }, `全计划 ${String(riskSafeguards.leaves ?? '?')} 个叶子，${String(riskSafeguards.leavesWithChecks ?? '?')} 个带节点级 checks（共 ${String(riskSafeguards.leafChecks ?? 0)} 条）`
          + (riskSafeguards.leafChecks === 0
            ? ' —— 合入门禁只能按节点状态判过，上面这些高风险任务没有任何机器可验证的检查，风险只能靠人工判断。'
            : ''))
      const riskBlock = riskReasons.length === 0 && riskTags.length === 0
        ? h('div', { className: 'orch-risk-sec' },
          h('div', { className: 'orch-dsec-h' }, '风险明细（策略引擎）'),
          h('div', { className: 'orch-note', 'data-orch-risk': 'none' }, '策略引擎未命中高风险标签（low/medium），无需人工复核风险项。'))
        : h('div', {
          className: 'orch-risk-sec',
          'data-orch-risk': riskInfo?.class ?? 'high',
        },
        h('div', { className: 'orch-dsec-h' }, '风险明细（策略引擎）'),
        h('div', { className: 'orch-note' },
          `按任务文本 / 写范围 / kind 做启发式命中（不等于已确认事故）：命中 ${riskTags.length === 0 ? '—' : riskTags.map((tag) => RISK_TAG_LABELS[tag] ?? tag).join('、')}。`
          + (riskContextCounts === null
            ? ''
            : ` 其中改生产代码 ${String(riskContextCounts.prod ?? 0)} 条、测试任务 ${String(riskContextCounts.test ?? 0)} 条、文档任务 ${String(riskContextCounts.doc ?? 0)} 条。`)
          + ' 下面每条给出「会出什么事 / 会动什么 / 有没有兜底」。'),
        safeguardsNote,
        h('div', { className: 'orch-risk-list' }, riskGroups.map((group) => {
          const meta = metaOf(group.tag)
          return h('div', { className: 'orch-risk-group', key: `risk-group:${group.tag}` },
            h('div', { className: 'orch-risk-why' },
              h('span', { className: 'orch-risk-tag' }, RISK_TAG_LABELS[group.tag] ?? String(group.tag)),
              h('span', null, meta !== null && typeof meta.why === 'string' && meta.why !== '' ? meta.why : '命中高风险规则。')),
            meta !== null && Array.isArray(meta.verify) && meta.verify.length > 0
              ? h('div', { className: 'orch-risk-verify' }, `人工核验：${meta.verify.join(' · ')}`)
              : null,
            group.items.map((item, index) => {
              const safeguard = safeguardLine(item)
              return h('div', {
                className: 'orch-risk-item',
                key: `risk:${group.tag}:${String(index)}`,
                'data-orch-risk-context': item.context ?? 'prod',
              },
                h('div', { className: 'orch-risk-item-head' },
                  h('button', {
                  type: 'button',
                  className: 'orch-risk-node',
                  'data-orch-act': 'locate-risk-node',
                  'data-orch-risk-node': item.nodeId ?? '',
                  title: item.nodeId === null || item.nodeId === undefined ? '项目级命中' : `定位 ${String(item.nodeId)}`,
                  onClick: () => {
                    if (typeof onLocate === 'function' && typeof item.nodeId === 'string' && item.nodeId !== '') onLocate(item.nodeId)
                  },
                }, nodeNameOf(item.nodeId)),
                  h('span', {
                    className: `orch-risk-context orch-risk-context-${item.context ?? 'prod'}`,
                  }, RISK_CONTEXT_LABELS[item.context ?? 'prod'] ?? '生产代码')),
                h('div', { className: 'orch-risk-facts' }, factLine(item)),
                h('div', {
                  className: safeguard.gap ? 'orch-risk-gap' : 'orch-risk-ok',
                }, safeguard.text),
                (() => {
                  const commands = [
                    ...(Array.isArray(item.checkCommands) ? item.checkCommands : []).map((command) => ({ kind: 'check', command })),
                    ...(Array.isArray(item.acceptanceCommands) ? item.acceptanceCommands : []).map((command) => ({ kind: 'acceptance', command })),
                  ].slice(0, 3)
                  return commands.length === 0
                    ? null
                    : h('div', { className: 'orch-risk-cmds' }, commands.map((entry, index) => h('div', {
                      className: 'orch-risk-cmd',
                      key: `cmd:${String(index)}`,
                    }, h('span', null, entry.kind === 'check' ? 'check' : '验收命令'), h('code', {
                      title: String(entry.command),
                    }, String(entry.command).length > 160 ? `${String(entry.command).slice(0, 160)}…` : String(entry.command)))))

                })(),
                h('div', { className: 'orch-risk-hit' }, `命中原文：${String(item.match ?? '')}`))
            }))
        })))
      return h('div', {
        className: 'orch-approval',
        'data-orch-approval': 'ready',
        'data-orch-approval-version': String(planVersion),
        ...(reviewing ? { 'data-orch-approval-reviewing': '1' } : {}),
      },
      h('div', { className: 'orch-approval-h' }, `计划审批 v${String(planVersion)}`),
      reviewingNote,
      ...whyNotes,
      h('div', { className: 'orch-kv' },
        h('span', { className: 'k' }, '节点'), h('span', { className: 'v' }, `${String(summary?.nodeCount ?? '?')} 个（叶子 ${String(summary?.leafCount ?? '?')}）`),
        h('span', { className: 'k' }, '首波'), h('span', { className: 'v' }, `${String(firstWave.length)} 个`),
        h('span', { className: 'k' }, '预算估算'), h('span', { className: 'v' }, `attempts ≈ ${String(summary?.attemptsEstimate ?? '?')} · token ≈ ${String(summary?.tokenEstimate ?? '?')}`)),
      h('div', { className: 'orch-dsec-h' }, 'checks（全量）'),
      checks.length === 0
        ? h('div', { className: 'orch-note' }, '没有节点级 checks；项目 checks 仍会在执行时生效。')
        : h('div', { className: 'orch-plan-checks' }, checks.slice(0, 20).map((check, index) => h('div', {
          className: 'orch-plan-check',
          key: `check:${String(index)}`,
        }, h('code', null, check.command === '' ? check.name : check.command), h('span', null, check.nodeId)))),
      h('div', { className: 'orch-dsec-h' }, '写范围并集'),
      scopeUnion.length === 0
        ? h('div', { className: 'orch-note' }, '无写范围（设计/审批类计划）')
        : h('div', { className: 'orch-scopelist' }, scopeUnion.slice(0, 20).map((scope, index) => h('code', { key: `scope:${String(index)}` }, scope))),
      h('div', { className: 'orch-dsec-h' }, '首波节点'),
      h('div', { className: 'orch-plan-wave' }, firstWave.length === 0
        ? h('div', { className: 'orch-note' }, '首波没有候选（检查依赖/空容器）')
        : firstWave.map((item, index) => h('div', { className: 'orch-plan-wave-item', key: `wave:${String(index)}` },
          h('span', null, item.title),
          h('code', null, item.cat === null || item.cat === undefined ? item.kind : `${item.kind} · ${item.cat}`)))),
      riskBlock,
      risks.length > 0 && riskReasons.length === 0
        ? h('div', { className: 'orch-plan-risk' }, risks.slice(0, 5).map((risk, index) => h('div', { key: `risk:${String(index)}` }, `⚠ ${String(risk)}`)))
        : null,
      canHumanAct === true
        ? h('div', { className: 'orch-approval-actions' },
          h('input', {
            className: 'orch-approval-reason',
            type: 'text',
            value: reason,
            placeholder: '驳回理由（可选）',
            'aria-label': '驳回理由',
            onChange: (event) => { setReason(event.target.value) },
          }),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-act': 'retry-approval',
            disabled: busy === true,
            onClick: () => { if (typeof onRetry === 'function') onRetry('approval') },
          }, '重试审批'),
          h('button', {
            type: 'button',
            className: 'orch-btn orch-btn-success',
            'data-orch-act': 'approve-plan',
            disabled: busy === true,
            onClick: () => { if (typeof onApprove === 'function') onApprove('approval') },
          }, busy === true ? '处理中…' : '批准计划'),
          h('button', {
            type: 'button',
            className: 'orch-btn orch-btn-danger',
            'data-orch-act': 'reject-plan',
            disabled: busy === true,
            onClick: () => { if (typeof onReject === 'function') onReject(reason, 'approval') },
          }, '驳回'))
        : h('div', { className: 'orch-note' },
          approval !== null && approval !== undefined && approval.inFlight === true
            ? '自动审批进行中；需要人工时这里会出现批准/驳回。'
            : '等待自动审批；如长时间无进展可重试。',
          approval === null || approval === undefined || approval.inFlight !== true
            ? h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'retry-approval',
              disabled: busy === true,
              onClick: () => { if (typeof onRetry === 'function') onRetry('approval') },
            }, '重试审批')
            : null))
    }

    /**
     * 详情 tab（Task 7）：只读完整详情 + 唯一审批面占位（P2 接 `sys:plan-approval-v*`）。
     *
     * 数据来自 shared `buildDetailModel`（构建时内联，纯函数可测）；字段标题 / AX
     * 标签 / 空态文案全部走 `t()`。区块顺序：概览 → 意图 → 验收标准 → 写范围 → 依赖 →
     * 会话信息 → 最近执行/证据（P1 占位）→ 审批（`data-approval="placeholder"`）。
     *
     * @param {{node: object|null, nodes: Array<object>, edges: Array<object>, driverId: string|null,
     *   project?: object|null, plan?: object|null, approvalBusy?: boolean,
     *   onApprovePlan?: Function, onRejectPlan?: Function}} props
     */
    function NodeDetail({ node, nodes, edges, driverId, project, plan, approval, execution, proposals, approvalBusy, versions, onApprovePlan, onRejectPlan, onRetryPlan, onProposalAction, onGateAction, onRetryNode, onChangesetAction, onAuditAction, onEvidenceReplay, onLocateNode }) {
      // S6：版本快照与变更集 diff 展开（只读回看）。
      const [expandedVersion, setExpandedVersion] = React.useState(null)
      const [expandedChangeset, setExpandedChangeset] = React.useState(null)
      // 第三层验收：选中验收子节点时按需读取验收文档/截图（只读路由，不接受任意路径）。
      const acceptanceReviewId = node !== null && node !== undefined && typeof node.acceptanceOf === 'string' ? node.id : null
      const acceptanceProjectId = project !== null && project !== undefined && typeof project.id === 'string'
        ? project.id
        : (node !== null && node !== undefined && typeof node.projectId === 'string' ? node.projectId : '')
      const [acceptanceDoc, setAcceptanceDoc] = React.useState(null)
      const [acceptanceDocState, setAcceptanceDocState] = React.useState('idle')
      React.useEffect(() => {
        setAcceptanceDoc(null)
        setAcceptanceDocState('idle')
        if (acceptanceReviewId === null || acceptanceProjectId === '') return undefined
        let cancelled = false
        setAcceptanceDocState('loading')
        requestJson(
          `/api/orchestrator/acceptance?projectId=${encodeURIComponent(acceptanceProjectId)}&reviewId=${encodeURIComponent(acceptanceReviewId)}`,
          { method: 'GET', headers: { accept: 'application/json' } },
          30000,
        ).then((body) => {
          if (cancelled) return
          if (body !== null && body !== undefined && body.ok === true) {
            setAcceptanceDoc(body.data ?? null)
            setAcceptanceDocState('ready')
          } else {
            setAcceptanceDoc({ error: body ?? {} })
            setAcceptanceDocState('error')
          }
        }).catch(() => {
          if (!cancelled) {
            setAcceptanceDoc({ error: { code: 'network', message: 'network' } })
            setAcceptanceDocState('error')
          }
        })
        return () => { cancelled = true }
      }, [acceptanceReviewId, acceptanceProjectId, node?.status, node?.acceptanceVerdict, node?.acceptanceReviewedAt])
      const model = buildDetailModel(node, { nodes, edges, driverId, execution })
      const nodeProposals = proposals !== null && proposals !== undefined && Array.isArray(proposals.pending)
        ? proposals.pending.filter((item) => item.nodeId === model.id)
        : []
      // 影响门禁只认提议派生的 `sys:gate-<proposalId>`；计划审批门禁是
      // `sys:plan-approval-vN`，由下方「审批」块单独渲染（否则同一节点会渲染两组
      // 批准/驳回，且顶部那组走 decideGate 会报“门禁/提议不存在”）。
      const gatePending = node !== null && node !== undefined && node.kind === 'gate' && node.system === true
        && node.status === 'awaiting-human' && typeof node.id === 'string' && node.id.startsWith('sys:gate-')
      if (model === null) {
        return h(PanelPlaceholder, { title: t('detail.noNodeTitle'), detail: t('detail.noNodeText') })
      }
      const meta = kindMeta(model.kind)
      const status = statusMeta(model.status)
      // 审批进行中：节点在 store 里仍是 awaiting-human，详情要显示「自动审批中」而不是「待人工」。
      const approvingNode = node !== null && node !== undefined && approvingGateIdOf(approval) !== null
        && node.id === approvingGateIdOf(approval)
      const catLabel = node !== null && node !== undefined && typeof node.cat === 'string' ? CAT_LABELS[node.cat] : undefined
      const section = (titleKey, children) => h('div', {
        className: 'orch-dsec',
        'data-orch-detail-section': titleKey,
      },
      h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t(titleKey)),
      children)
      const subheading = (titleKey) => h('div', { className: 'orch-subh' }, t(titleKey))
      const dependencyBlock = (titleKey, items, emptyKey, edgeOf) => h('div', {
        className: 'orch-dsec',
        'data-orch-detail-section': titleKey,
      },
      subheading(titleKey),
      items.length === 0
        ? h('div', { className: 'orch-note' }, t(emptyKey))
        : h('div', { className: 'orch-dep' }, items.map((item, index) => h('div', {
          className: 'orch-dep-item',
          key: `${titleKey}:${item.id}:${String(index)}`,
        },
        h('span', null, item.name),
        h('code', null, edgeOf(item))))))
      const createdText = model.createdAt === null
        ? t('detail.unknown')
        : (formatDetailTimestamp(model.createdAt) ?? t('detail.unknown'))
      const shortHash = (value) => (typeof value === 'string' && value.length > 10 ? `${value.slice(0, 10)}…` : (typeof value === 'string' ? value : '—'))
      const staleReason = node !== null && node !== undefined && node.staleReason !== null && node.staleReason !== undefined
        ? node.staleReason
        : null
      const staleBlock = node !== null && node !== undefined && (node.status === 'stale' || staleReason !== null)
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'stale', 'data-orch-stale': '1' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.stale')),
          h('div', { className: 'orch-note' },
            staleReason === null ? '节点被标记过期，等待重新验证/重做。' : `${staleReason.code}${staleReason.message === '' ? '' : ` — ${staleReason.message}`}`),
          staleReason !== null && Number.isFinite(staleReason.at)
            ? h('div', { className: 'orch-note' }, formatDetailTimestamp(staleReason.at) ?? t('detail.unknown'))
            : null)
        : null
      const requirementIds = node !== null && node !== undefined && Array.isArray(node.requirementIds) ? node.requirementIds : []
      const requirementBlock = requirementIds.length === 0
        ? null
        : h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'requirements' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.requirements')),
          h('div', { className: 'orch-scopelist' }, requirementIds.map((id) => {
            // 只显示 R11/R12 无法分辨是哪个节点：把该需求点击后要定位的承载节点名一起展示。
            const target = locateRequirementTarget(nodes, id, model.id)
            const targetNode = target === null
              ? undefined
              : (Array.isArray(nodes) ? nodes : []).find((entry) => entry !== null && typeof entry === 'object' && entry.id === target)
            const targetName = targetNode !== undefined && typeof targetNode.name === 'string' ? targetNode.name.trim() : ''
            return h('button', {
              type: 'button',
              className: 'orch-req-tag',
              key: `req:${id}`,
              'data-orch-act': 'locate-requirement',
              'data-orch-requirement': id,
              title: targetName === '' ? `定位 ${id} 关联的节点` : `定位 ${id} 关联节点：${targetName}`,
              onClick: () => {
                if (target !== null && typeof onLocateNode === 'function') onLocateNode(target)
              },
            },
            h('span', { className: 'orch-req-id' }, id),
            targetName === '' ? null : h('span', { className: 'orch-req-name' }, targetName))
          })))
      const versionsData = versions !== null && versions !== undefined && typeof versions === 'object' ? versions : null
      const nodeEvidence = versionsData !== null && Array.isArray(versionsData.evidence)
        ? versionsData.evidence.filter((entry) => entry.nodeId === model.id)
        : []
      const evidenceChainBlock = nodeEvidence.length === 0
        ? null
        : h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'evidence-chain' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.evidenceChain')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            nodeEvidence.slice(0, 10).map((item) => h('div', {
              className: 'orch-note',
              key: `ev-chain:${item.evidenceId}`,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
            },
            h('span', null,
              `${String(item.evidenceId)} · ${String(item.kind)} · ${item.status === 'valid' ? t('detail.evidenceValid') : (item.status === 'stale' ? t('detail.evidenceStale') : String(item.status))} · ${String(item.trustLevel ?? 'E1')} · ${shortHash(item.contentHash)}${Number.isFinite(item.capturedAt) ? ` · ${formatDetailTimestamp(item.capturedAt) ?? ''}` : ''}${Array.isArray(item.acceptanceIds) && item.acceptanceIds.length > 0 ? ` · ${String(item.acceptanceIds.length)} 验收项` : ''}`),
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'replay-evidence',
              onClick: () => { if (typeof onEvidenceReplay === 'function') onEvidenceReplay(item.evidenceId) },
            }, t('detail.evidenceReplay'))))))
      const versionListBlock = (title, items) => (items.length === 0 ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
        h('div', { className: 'orch-subh' }, title),
        items.map((entry, index) => h('div', { className: 'orch-note', key: `${title}:${String(index)}` }, entry))))
      const pendingChangesets = versionsData !== null && Array.isArray(versionsData.changesets)
        ? versionsData.changesets.filter((item) => item.status === 'pending-approval')
        : []
      const pendingChangesetRow = (item) => h('div', {
        className: 'orch-note',
        key: `pending-cs:${item.changesetId}`,
        style: { borderColor: 'var(--orch-amber, #d9a23b)', display: 'flex', flexDirection: 'column', gap: 4 },
      },
      h('div', null, `${String(item.changesetId)} · v${String(item.baseVersion)}→v${String(item.toVersion)} · 风险 ${String(item.risk?.class ?? 'low')} · ${String(item.counts?.updated ?? 0)} 更新 · ${String(item.changeClass ?? '')}`),
      (() => {
        const related = Array.isArray(versionsData?.decisions)
          ? versionsData.decisions.filter((decision) => decision.subjectHash === item.subjectHash)
          : []
        const requiredByRisk = item.risk?.class === 'critical' ? 2 : 1
        const required = related.reduce((max, decision) => Math.max(max, Number(decision.requiredApprovals) || 1), requiredByRisk)
        if (required <= 1) return null
        const approverIds = [...new Set(related
          .filter((decision) => decision.verdict === 'approve' && decision.status === 'active')
          .flatMap((decision) => (Array.isArray(decision.approvals) ? decision.approvals : []).map((vote) => vote.approverId))
          .filter((id) => typeof id === 'string' && id !== ''))]
        return h('div', { className: 'orch-note' }, `审批：${String(approverIds.length)}/${String(required)}（需 ${String(required)} 名独立审批者）`)
      })(),
      Array.isArray(item.invalidation?.stale) && item.invalidation.stale.length > 0
        ? h('div', { className: 'orch-note' }, `影响：${String(item.invalidation.stale.length)} 个节点失效`)
        : null,
      h('div', { style: { display: 'flex', gap: 6 } },
        h('button', { type: 'button', className: 'orch-btn orch-btn-success', 'data-orch-act': 'approve-changeset', onClick: () => { if (typeof onChangesetAction === 'function') onChangesetAction(item.changesetId, 'approve') } }, t('detail.approveApply')),
        h('button', { type: 'button', className: 'orch-btn orch-btn-danger', 'data-orch-act': 'reject-changeset', onClick: () => { if (typeof onChangesetAction === 'function') onChangesetAction(item.changesetId, 'reject') } }, t('detail.reject'))))
      const pendingChangesetBlock = node !== null && node !== undefined && node.kind === 'project' && pendingChangesets.length > 0
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'pending-changesets', 'data-orch-changeset': 'pending' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.pendingChangesets')),
          pendingChangesets.map(pendingChangesetRow))
        : null
      const mergesBlock = node !== null && node !== undefined && node.kind === 'project' && versionsData !== null
        && Array.isArray(versionsData.merges) && versionsData.merges.length > 0
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'merges' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.merges')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            versionsData.merges.map((item) => h('div', { className: 'orch-note', key: `merge:${String(item.mergeId)}` },
              `${String(item.nodeId)} · ${String(item.status)}${item.queuedAt === null || item.queuedAt === undefined ? '' : ' · 延迟队列'} · ${String((item.files ?? []).length)} 文件`
              + `${item.integration?.projectChecks > 0 ? ` · 集成 ${String(item.integration.projectChecks)}` : ''}`
              + `${Array.isArray(item.conflicts) && item.conflicts.length > 0 ? ` · 冲突 ${String(item.conflicts.length)}` : ''}`
              + `${Array.isArray(item.integration?.driftedNodes) && item.integration.driftedNodes.length > 0 ? ` · 漂移 ${String(item.integration.driftedNodes.length)}` : ''}`
              + `${Number.isFinite(item.finishedAt) ? ` · ${formatDetailTimestamp(item.finishedAt) ?? ''}` : ''}`))))
        : null
      const locksBlock = node !== null && node !== undefined && node.kind === 'project' && versionsData !== null
        && Array.isArray(versionsData.locks) && versionsData.locks.length > 0
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'locks' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.locks')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            versionsData.locks.map((item) => h('div', { className: 'orch-note', key: `lock:${String(item.nodeId)}` },
              `${String(item.nodeId)} · ${String((item.files ?? []).length)} 文件 · tree v${String(item.treeVersion ?? '?')}`
              + `${Number.isFinite(item.updatedAt) ? ` · ${formatDetailTimestamp(item.updatedAt) ?? ''}` : ''}`))))
        : null
      const securityData = versionsData !== null && versionsData !== undefined ? versionsData.security : null
      const securityBlock = node !== null && node !== undefined && node.kind === 'project' && securityData !== null && securityData !== undefined
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'security' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.security')),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.securityRisk')),
            h('span', { className: 'v' }, String(securityData.riskLevel ?? 'low')),
            h('span', { className: 'k' }, t('detail.securityScope')),
            h('span', { className: 'v' }, `${String(Math.round((Number(securityData.scopeCoverage) || 0) * 100))}%`),
            h('span', { className: 'k' }, t('detail.securityUnsafe')),
            h('span', { className: 'v' }, String((securityData.unsafeChecks ?? []).length)),
            h('span', { className: 'k' }, t('detail.securityUnscoped')),
            h('span', { className: 'v' }, String((securityData.unscopedWritable ?? []).length))),
          h('div', { className: 'orch-note' },
            `隔离：${securityData.settings?.isolateWorktrees === true ? '开' : '关'} · 合并队列：${securityData.settings?.mergeQueue === true ? '开' : '关'} · 质量门禁：${securityData.settings?.qualityGate === true ? '开' : '关'}`
            + `${securityData.settings?.allowDangerousChecks === true ? ' · 危险命令放行：开' : ''}`),
          h('div', { className: 'orch-note' }, `安全清单：${securityData.checklistOk === true ? '通过' : '未通过'}`),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
            (Array.isArray(securityData.checklist) ? securityData.checklist : []).map((item) => h('div', { className: 'orch-note', key: `sec-check:${String(item.id)}` },
              `${item.ok === true ? '✓' : '✗'} ${String(item.id)} · ${String(item.detail ?? '')}`))),
          (Array.isArray(securityData.unsafeChecks) ? securityData.unsafeChecks : []).slice(0, 5).map((item) => h('div', { className: 'orch-note', key: `unsafe:${String(item.checkId ?? '')}:${String(item.nodeId ?? '')}` },
            `${String(item.nodeId ?? '项目级')} · ${String(item.checkId ?? '')} · ${item.blocked === true ? '已拦截' : '警告'} · ${(item.findings ?? []).map((finding) => finding.reason).join('；')}`)),
          (Array.isArray(securityData.recommendations) && securityData.recommendations.length > 0)
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              h('div', { className: 'orch-subh' }, t('detail.securityAdvice')),
              securityData.recommendations.map((text, index) => h('div', { className: 'orch-note', key: `sec-advice:${String(index)}` }, text)))
            : null)
        : null
      const auditData = versionsData !== null && versionsData !== undefined ? versionsData.audit : null
      const auditReviewRows = versionsData !== null && versionsData !== undefined && Array.isArray(versionsData.auditReviews) ? versionsData.auditReviews : []
      const blindReviewRows = versionsData !== null && versionsData !== undefined && Array.isArray(versionsData.blindReviews) ? versionsData.blindReviews : []
      const auditBlock = node !== null && node !== undefined && node.kind === 'project' && auditData !== null && auditData !== undefined
        && ((auditData.pending ?? 0) > 0 || auditReviewRows.length > 0 || blindReviewRows.length > 0)
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'audit' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.audit')),
          h('div', { className: 'orch-note' },
            `${t('detail.auditPending')}：${String(auditData.pending ?? 0)} · ${t('detail.auditReviewed')}：${String(auditData.reviewed ?? 0)}`
            + `${(auditData.rejected ?? 0) > 0 ? `（误放 ${String(auditData.rejected)}）` : ''}`),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            (Array.isArray(auditData.pendingItems) ? auditData.pendingItems : []).map((item) => h('div', {
              className: 'orch-note',
              key: `audit-pending:${String(item.decisionId)}`,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderColor: 'var(--orch-amber, #d9a23b)' },
            },
            h('span', null, `${String(item.decisionId)} · ${String(item.risk ?? 'low')} · bucket ${String(item.bucket ?? '?')}`),
            h('span', { style: { display: 'flex', gap: 6 } },
              h('button', { type: 'button', className: 'orch-btn orch-btn-success', 'data-orch-act': 'approve-audit', onClick: () => { if (typeof onAuditAction === 'function') onAuditAction(item.decisionId, 'approve') } }, t('detail.auditApprove')),
              h('button', { type: 'button', className: 'orch-btn orch-btn-danger', 'data-orch-act': 'reject-audit', onClick: () => { if (typeof onAuditAction === 'function') onAuditAction(item.decisionId, 'reject') } }, t('detail.auditReject'))))),
            auditReviewRows.map((item) => h('div', { className: 'orch-note', key: `audit-review:${String(item.decisionId)}` },
              `复核 · ${String(item.verdict)} · ${String(item.targetDecisionId ?? '')}${item.reason ? ` · ${String(item.reason).slice(0, 60)}` : ''}`)),
            blindReviewRows.map((item) => h('div', { className: 'orch-note', key: `blind-review:${String(item.decisionId)}` },
              `${t('detail.auditBlind')} · ${String(item.verdict)} · ${String(item.nodeId ?? '')}${item.reason ? ` · ${String(item.reason).slice(0, 60)}` : ''}`))))
        : null
      const qualityBlock = node !== null && node !== undefined && node.kind === 'project' && versionsData !== null && versionsData.quality !== null && versionsData.quality !== undefined
        ? (() => {
          const quality = versionsData.quality
          const labelOf = {
            'evidence-coverage': '证据覆盖',
            'stale-evidence-rate': '失效证据率',
            'audit-reject-rate': '抽样误放率',
            'integration-failure-rate': '集成失败率',
          }
          const pct = (value) => `${String(Math.round((Number(value) || 0) * 100))}%`
          return h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'quality' },
            h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.quality')),
            h('div', { className: 'orch-note' }, `门禁：${quality.ok === true ? t('detail.qualityPass') : t('detail.qualityFail')}`),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
              (Array.isArray(quality.gates) ? quality.gates : []).map((gate) => h('div', { className: 'orch-note', key: `quality:${String(gate.id)}` },
                `${labelOf[gate.id] ?? String(gate.id)}：${pct(gate.actual)} ${gate.ok === true ? '✓' : '✗'}（阈值 ${gate.direction === 'min' ? '≥' : '≤'} ${pct(gate.threshold)}）`))),
            h('div', { className: 'orch-note' },
              `${t('detail.qualityMissRate')}：${pct(quality.metrics?.missRate)} · ${t('detail.qualityImpactRecall')}：${pct(quality.metrics?.impactRecall)} · ${t('detail.qualityConfidence')}：${pct(quality.metrics?.autoAcceptanceConfidence)}`))
        })()
        : null
      const versionsBlock = node !== null && node !== undefined && node.kind === 'project' && versionsData !== null
        && ((versionsData.treeVersions ?? []).length > 0 || (versionsData.changesets ?? []).length > 0)
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'versions', 'data-orch-versions': '1' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.versions')),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.currentTree')),
            h('span', { className: 'v' }, versionsData.current?.treeVersion === null || versionsData.current?.treeVersion === undefined
              ? t('detail.unknown')
              : `v${String(versionsData.current.treeVersion.version)} · ${shortHash(versionsData.current.treeVersion.hash)} · ${versionsData.current.treeVersion.approval === null || versionsData.current.treeVersion.approval === undefined ? t('detail.unapproved') : t('detail.approved')}`),
            h('span', { className: 'k' }, t('detail.evidenceCount')),
            h('span', { className: 'v' }, versionsData.evidence === null || versionsData.evidence === undefined
              ? '0'
              : `${String(versionsData.evidence.length)} · ${t('detail.evidenceValid')} ${String(versionsData.evidence.filter((entry) => entry.status === 'valid').length)}`),
            h('span', { className: 'k' }, t('hub.done')),
            h('span', { className: 'v' }, versionsData.progress === null || versionsData.progress === undefined
              ? t('detail.unknown')
              : `${String(Math.round((versionsData.progress.ratio ?? 0) * 100))}%${versionsData.progress.legacy === true ? '（按状态）' : ''}${versionsData.progress.staleEvidence > 0 ? ` · ${String(versionsData.progress.staleEvidence)} 条失效证据` : ''}`)),
          (versionsData.treeVersions ?? []).length === 0 ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            h('div', { className: 'orch-subh' }, t('detail.treeVersions')),
            (versionsData.treeVersions ?? []).map((item) => h('div', { className: 'orch-note', key: `axis:v${String(item.version)}` },
              h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'version-snapshot',
                'aria-expanded': expandedVersion === item.version ? 'true' : 'false',
                style: { width: '100%', textAlign: 'left' },
                onClick: () => setExpandedVersion(expandedVersion === item.version ? null : item.version),
              }, `v${String(item.version)} · ${shortHash(item.hash)} · ${item.approval === null || item.approval === undefined ? t('detail.unapproved') : t('detail.approved')} · ${String(item.nodeCount ?? '?')} 节点`),
              expandedVersion === item.version
                ? h('div', { className: 'orch-note', 'data-orch-version-snapshot': String(item.version) },
                  `${t('detail.versionSnapshot')}：${(Array.isArray(item.nodes) ? item.nodes : []).map((n) => `${String(n.name || n.id)}(${String(n.status ?? '')})`).join('、').slice(0, 300) || '—'}`)
                : null))),
          (versionsData.changesets ?? []).length === 0 ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            h('div', { className: 'orch-subh' }, t('detail.changesets')),
            (versionsData.changesets ?? []).map((item) => h('div', { className: 'orch-note', key: `cs-axis:${String(item.changesetId)}` },
              h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'changeset-diff',
                'aria-expanded': expandedChangeset === item.changesetId ? 'true' : 'false',
                style: { width: '100%', textAlign: 'left' },
                onClick: () => setExpandedChangeset(expandedChangeset === item.changesetId ? null : item.changesetId),
              }, `${String(item.changesetId)} · ${String(item.status)} · v${String(item.baseVersion)}→v${String(item.toVersion)} · ${String(item.counts?.updated ?? 0)} 更新 · 风险 ${String(item.risk?.class ?? 'low')}`),
              expandedChangeset === item.changesetId
                ? h('div', { className: 'orch-note', 'data-orch-changeset-diff': String(item.changesetId) },
                  `${t('detail.changesetOps')}：${(Array.isArray(item.ops) ? item.ops : []).map((op) => `${String(op.op)} ${String(op.nodeId ?? '')}`).join('、') || '—'}`
                  + `${item.progress !== null && item.progress !== undefined ? ` · 进度 ${String(Math.round((item.progress.before ?? 0) * 100))}%→${String(Math.round((item.progress.after ?? 0) * 100))}%` : ''}`
                  + `${Array.isArray(item.invalidation?.stale) && item.invalidation.stale.length > 0 ? ` · 需重开 ${String(item.invalidation.stale.length)}` : ''}`)
                : null))),
          versionListBlock(t('detail.decisions'), (versionsData.decisions ?? []).map((item) => `${String(item.decisionId)} · ${String(item.verdict)} · ${String(item.approver?.kind ?? '?')} · ${String(item.status)}${typeof item.consumedBy === 'string' && item.consumedBy !== '' ? ` · ${item.consumedBy}` : ''}`)),
          versionListBlock(t('detail.requirementsList'), (versionsData.requirements ?? []).map((item) => `${String(item.requirementId)} · ${String(item.status)} · ${String(item.statement).slice(0, 60)} · ${String((item.nodes ?? []).length)} 节点`)))
        : null
      // 第三层验收：任务看状态/历史，验收子节点看核对项/结论/文档/截图。
      const acceptanceStatusText = (value) => {
        if (value === 'passed') return t('detail.acceptancePassed')
        if (value === 'rejected') return t('detail.acceptanceRejected')
        if (value === 'pending') return t('detail.acceptancePending')
        return t('detail.unknown')
      }
      const acceptanceReviews = (Array.isArray(nodes) ? nodes : [])
        .filter((entry) => entry !== null && typeof entry === 'object' && entry.acceptanceOf === model.id)
        .sort((a, b) => (a.acceptanceRound ?? 0) - (b.acceptanceRound ?? 0))
      const acceptanceFeedback = node !== null && node !== undefined && node.acceptanceFeedback !== null
        && typeof node.acceptanceFeedback === 'object' ? node.acceptanceFeedback : null
      const taskAcceptanceBlock = model.kind === 'task'
        && ((node !== null && node !== undefined && typeof node.acceptanceStatus === 'string') || acceptanceReviews.length > 0)
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'acceptance', 'data-orch-acceptance-status': String(node?.acceptanceStatus ?? '') },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.acceptanceReview')),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.acceptanceStatus')),
            h('span', { className: 'v' }, acceptanceStatusText(node?.acceptanceStatus)),
            h('span', { className: 'k' }, t('detail.acceptanceRound')),
            h('span', { className: 'v' }, Number.isInteger(node?.acceptanceRound) ? String(node.acceptanceRound) : t('detail.unknown'))),
          acceptanceFeedback !== null && Array.isArray(acceptanceFeedback.issues) && acceptanceFeedback.issues.length > 0
            ? h('div', { className: 'orch-note', 'data-orch-acceptance-feedback': '1' },
              `${t('detail.acceptanceFeedback')}：${acceptanceFeedback.issues.slice(0, 6).join('；')}`)
            : null,
          acceptanceReviews.length === 0
            ? h('div', { className: 'orch-note' }, t('detail.acceptanceEmpty'))
            : h('div', { className: 'orch-acc-list' }, acceptanceReviews.map((review) => h('button', {
              type: 'button',
              className: 'orch-acc-row',
              key: `acc-review:${String(review.id)}`,
              'data-orch-acceptance-review': review.id,
              onClick: () => { if (typeof onLocateNode === 'function') onLocateNode(review.id) },
            },
            h('span', { className: 'orch-acc-row-round' }, `第 ${String(review.acceptanceRound ?? '?')} 轮`),
            h('span', { className: 'orch-acc-row-status' }, `${String(statusMeta(review.status).label)}${review.acceptanceVerdict === 'pass' ? ' · ✓' : review.acceptanceVerdict === 'reject' ? ' · ✗' : ''}`),
            h('span', { className: 'orch-acc-row-doc' }, review.acceptanceDocPath ?? t('detail.acceptanceDocMissing'))))),
          h('div', { className: 'orch-note' }, `${t('detail.acceptanceHistory')}：${String(acceptanceReviews.length)} 轮`))
        : null
      const reviewChecklist = node !== null && node !== undefined && Array.isArray(node.acceptanceChecklist) ? node.acceptanceChecklist : []
      const acceptanceTargetNode = node !== null && node !== undefined && typeof node.acceptanceOf === 'string'
        ? (Array.isArray(nodes) ? nodes : []).find((entry) => entry !== null && typeof entry === 'object' && entry.id === node.acceptanceOf) ?? null
        : null
      const reviewResultMap = new Map((Array.isArray(node?.acceptanceResults) ? node.acceptanceResults : []).map((item) => [item.id, item]))
      const docReady = acceptanceDocState === 'ready' && acceptanceDoc !== null && typeof acceptanceDoc === 'object'
      const docResultMap = docReady && Array.isArray(acceptanceDoc.results)
        ? new Map(acceptanceDoc.results.map((item) => [item.id, item]))
        : reviewResultMap
      const acceptanceReviewBlock = node !== null && node !== undefined && typeof node.acceptanceOf === 'string'
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'acceptance-review', 'data-orch-acceptance-review': node.id },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, `${t('detail.acceptanceReview')} · ${t('detail.acceptanceRound')} ${String(node.acceptanceRound ?? '?')}`),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.acceptanceTarget')),
            h('span', { className: 'v' }, acceptanceTargetNode !== null && typeof acceptanceTargetNode.name === 'string' && acceptanceTargetNode.name !== '' ? acceptanceTargetNode.name : node.acceptanceOf),
            h('span', { className: 'k' }, t('detail.acceptanceStatus')),
            h('span', { className: 'v' }, acceptanceStatusText(node.acceptanceVerdict === 'pass' ? 'passed' : node.acceptanceVerdict === 'reject' ? 'rejected' : 'pending')),
            h('span', { className: 'k' }, t('detail.acceptanceDoc')),
            h('span', { className: 'v' }, node.acceptanceDocPath ?? t('detail.acceptanceDocMissing'))),
          reviewChecklist.length === 0
            ? null
            // 用户 2026-12-07：404 面板里三列表格会被「整条核对命令」的最大内容宽度撑爆，
            // ID/状态两列被挤成一字一行、整表横向溢出。核对项改成一列卡片：
            // 头行（结论 + 核对项 id + 结论文案）+ 核对项全文 + 实测备注，整行跟面板同宽。
            : h('div', { className: 'orch-acc-checks', 'data-orch-acceptance-checklist': String(reviewChecklist.length) },
              h('div', { className: 'orch-subh' }, t('detail.acceptanceChecklist')),
              reviewChecklist.map((item) => {
                const result = docResultMap.get(item.id) ?? null
                const tone = result === null ? 'pending' : (result.ok === true ? 'pass' : 'fail')
                const verdict = result === null
                  ? t('detail.acceptanceCheckPending')
                  : (result.ok === true ? t('detail.acceptanceCheckPass') : t('detail.acceptanceCheckFail'))
                return h('div', {
                  key: `acc-check:${String(item.id)}`,
                  className: 'orch-acc-check',
                  'data-orch-acc-check': String(item.id),
                  'data-tone': tone,
                },
                h('div', { className: 'orch-acc-check-head' },
                  h('span', { className: 'orch-acc-check-mark', 'aria-hidden': 'true' }, result === null ? '—' : (result.ok === true ? '✓' : '✗')),
                  h('code', { className: 'orch-acc-check-id' }, String(item.id)),
                  h('span', { className: 'orch-acc-check-verdict' }, verdict)),
                h('div', { className: 'orch-acc-check-text' }, item.text),
                result !== null && typeof result.note === 'string' && result.note !== ''
                  ? h('div', { className: 'orch-acc-check-note' }, result.note)
                  : null)
              })),
          Array.isArray(node.acceptanceIssues) && node.acceptanceIssues.length > 0
            ? h('div', { className: 'orch-note', 'data-orch-acceptance-issues': '1' },
              `${t('detail.acceptanceIssues')}：${node.acceptanceIssues.slice(0, 8).join('；')}`)
            : null,
          h('div', { className: 'orch-subh' }, t('detail.acceptanceDoc')),
          acceptanceDocState === 'loading'
            ? h('div', { className: 'orch-note' }, t('detail.acceptanceDocLoading'))
            : acceptanceDocState === 'error'
              ? h('div', { className: 'orch-note' },
                acceptanceDoc?.error?.code === 'doc-missing'
                  ? t('detail.acceptanceDocMissing')
                  : `${t('detail.acceptanceDocFailed')}${acceptanceDoc?.error?.message ? `：${String(acceptanceDoc.error.message)}` : ''}`)
              : docReady
                ? h('div', { className: 'orch-acc-doc-wrap' },
                  h('pre', { className: 'orch-acc-doc' }, String(acceptanceDoc.doc ?? '')),
                  Array.isArray(acceptanceDoc.screenshots) && acceptanceDoc.screenshots.length > 0
                    ? h('div', { className: 'orch-acc-shots' }, acceptanceDoc.screenshots.map((shot) => h('img', {
                      key: `acc-shot:${String(shot.path)}`,
                      src: `data:${String(shot.mime)};base64,${String(shot.base64)}`,
                      alt: String(shot.path),
                      title: String(shot.path),
                    })))
                    : null)
                : h('div', { className: 'orch-note' }, t('detail.acceptanceDocMissing')))
        : null
      return h('div', {
        className: 'orch-detail',
        'data-orch-detail': 'full',
        'data-orch-detail-node': model.id,
      },
      section('detail.overview', h('div', { className: 'orch-kv' },
        h('span', { className: 'k' }, t('detail.name')), h('span', { className: 'v' }, model.name),
        h('span', { className: 'k' }, t('detail.kind')), h('span', { className: 'v' }, `${meta.label}${catLabel === undefined ? '' : ` · ${catLabel}`}（${model.kind}）`),
        h('span', { className: 'k' }, t('detail.status')), h('span', { className: 'v', 'data-orch-status': approvingNode ? 'approving' : model.status }, approvingNode ? '自动审批中' : status.label),
        h('span', { className: 'k' }, t('detail.executor')), h('span', { className: 'v' }, model.executor === '' ? t('detail.executorUnset') : model.executor),
        h('span', { className: 'k' }, t('detail.level')), h('span', { className: 'v' }, `L${String(model.level)}`),
        h('span', { className: 'k' }, t('detail.system')), h('span', { className: 'v' }, model.system ? t('detail.systemYes') : t('detail.systemNo')),
        h('span', { className: 'k' }, t('detail.specVersion')), h('span', { className: 'v' }, `v${String(node !== null && node !== undefined && Number.isInteger(node.version) ? node.version : 1)}`),
        h('span', { className: 'k' }, t('detail.createdAt')), h('span', { className: 'v' }, createdText))),
      staleBlock,
      requirementBlock,
      section('detail.intent', model.intent === ''
        ? h('div', { className: 'orch-note' }, t('detail.intentEmpty'))
        : h('div', { className: 'orch-tag' }, model.intent)),
      section('detail.acceptance', model.acceptance.length === 0
        ? h('div', { className: 'orch-note' }, t('detail.acceptanceEmpty'))
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          model.acceptance.map((item, index) => h('div', { className: 'orch-check', key: `accept:${String(index)}` },
            h('span', {
              className: 'b',
              'data-orch-check': item.done ? 'done' : 'unverified',
              'aria-hidden': 'true',
            }, item.done ? '✓' : '—'),
            h('span', { className: 'orch-sr-only' }, t(item.done ? 'detail.acceptanceDone' : 'detail.acceptanceUnverified')),
            h('span', { className: 'orch-check-text' }, item.text))))),
      taskAcceptanceBlock,
      acceptanceReviewBlock,
      section('detail.scope', model.scope.length === 0
        ? h('div', { className: 'orch-note' }, t('detail.scopeEmpty'))
        : h('div', { className: 'orch-scopelist' },
          model.scope.map((item, index) => h('code', { key: `scope:${String(index)}` }, item)))),
      section('detail.dependencies', h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        dependencyBlock('detail.upstream', model.dependencies.upstream, 'detail.noUpstream', (item) => `${item.id} → ${model.id}`),
        dependencyBlock('detail.downstream', model.dependencies.downstream, 'detail.noDownstream', (item) => `${model.id} → ${item.id}`))),
      section('detail.session', h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
        model.session.hasSession
          ? h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.sessionNode')), h('span', { className: 'v' }, h('code', { className: 'orch-session-id' }, model.session.node)),
            h('span', { className: 'k' }, t('detail.sessionParent')), h('span', { className: 'v' }, model.session.parent === null ? t('detail.unknown') : h('code', { className: 'orch-session-id' }, model.session.parent)),
            h('span', { className: 'k' }, t('detail.sessionDriver')), h('span', { className: 'v' }, model.session.driver === null ? t('detail.unknown') : h('code', { className: 'orch-session-id' }, model.session.driver)))
          : h('div', { className: 'orch-note' }, t('detail.sessionNone')),
        h('div', { className: 'orch-kv' },
          h('span', { className: 'k' }, t('detail.sessionPinned')), h('span', { className: 'v' }, model.session.sandboxPinned ? t('detail.sessionPinnedYes') : t('detail.sessionPinnedNo'))))),
      section('detail.attempts', model.attempts.available && model.attempts.items.length > 0
        ? h('div', { 'data-orch-attempts': 'available', className: 'orch-attempts' },
          model.attempts.items.map((item) => {
            const stop = item.stopReason === '' ? '进行中' : item.stopReason
            const tone = stop === 'completed' ? 'green' : (stop === 'failed' || stop === 'error' ? 'red' : 'slate')
            const ended = item.endedAt === null ? null : formatDetailTimestamp(item.endedAt)
            const meta = [
              item.correctionRounds > 0 ? `continuation 轮次 ${String(item.correctionRounds)}` : '',
              ended === null ? '' : `结束 ${ended}`,
            ].filter((text) => text !== '').join(' · ')
            return h('div', {
              className: 'orch-attempt',
              key: `attempt:${String(item.attemptNo ?? '?')}`,
              'data-orch-attempt': String(item.attemptNo ?? ''),
            },
            h('div', { className: 'orch-attempt-head' },
              h('span', { className: 'orch-attempt-no' }, `#${String(item.attemptNo ?? '?')}`),
              h('span', { className: `orch-chip orch-chip-${tone}` }, stop),
              item.trigger === '' ? null : h('span', { className: 'orch-attempt-trigger' }, `触发 ${item.trigger}`)),
            item.failure === null
              ? null
              : h('div', { className: 'orch-attempt-fail' },
                `失败：${item.failure.code}${item.failure.message === '' ? '' : ` — ${item.failure.message}`}`),
            meta === '' ? null : h('div', { className: 'orch-attempt-meta' }, meta),
            item.resultSummary === '' ? null : h('div', { className: 'orch-attempt-summary' }, item.resultSummary))
          }),
          h('div', { className: 'orch-attempts-count' }, `共 ${String(model.attempts.count)} 次 attempt`))
        : h('div', { className: 'orch-note', 'data-orch-attempts': 'empty' }, t('detail.attemptsEmpty'))),
      section('detail.evidence', model.evidence.available && model.evidence.latest !== null
        ? h('div', { 'data-orch-evidence': 'available', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, '改动文件'),
            h('span', { className: 'v' }, String(Array.isArray(model.evidence.latest.files) ? model.evidence.latest.files.length : 0)),
            h('span', { className: 'k' }, '删除'),
            h('span', { className: 'v' }, String(Array.isArray(model.evidence.latest.deleted) ? model.evidence.latest.deleted.length : 0)),
            h('span', { className: 'k' }, '范围外'),
            h('span', { className: 'v' }, String(Array.isArray(model.evidence.latest.outOfScope) ? model.evidence.latest.outOfScope.length : 0))),
          Array.isArray(model.evidence.latest.files) && model.evidence.latest.files.length > 0
            ? h('div', { className: 'orch-scopelist' }, model.evidence.latest.files.slice(0, 8).map((file, index) => h('code', { key: `ev-file:${String(index)}` }, file)))
            : null,
          Array.isArray(model.evidence.latest.checks) && model.evidence.latest.checks.length > 0
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              model.evidence.latest.checks.slice(0, 8).map((check, index) => h('div', { className: 'orch-check', key: `ev-check:${String(index)}`, 'data-orch-check': check.ok === true ? 'done' : 'unverified' },
                h('span', { className: 'b', 'aria-hidden': 'true' }, check.ok === true ? '✓' : '✗'),
                h('span', null, `${String(check.id ?? check.name ?? 'check')}${check.exitCode === null || check.exitCode === undefined ? '' : ` (exit ${String(check.exitCode)})`}${check.timedOut === true ? ' · timeout' : ''}`))))
            : null)
        : h('div', { className: 'orch-note', 'data-orch-evidence': 'empty' }, t('detail.evidenceEmpty'))),
      evidenceChainBlock,
      model.budget !== null
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'budget' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, '预算'),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, 'attempts'),
            h('span', { className: 'v' }, `${String(model.budget.used?.attemptsBudgetCounted ?? 0)} / ${String(model.budget.limits?.attempts ?? '?')}`),
            h('span', { className: 'k' }, 'tokens'),
            h('span', { className: 'v' }, `${String((model.budget.used?.tokensIn ?? 0) + (model.budget.used?.tokensOut ?? 0))} / ${String(model.budget.limits?.tokens ?? '?')}`),
            h('span', { className: 'k' }, 'activeMs'),
            h('span', { className: 'v' }, `${String(model.budget.used?.activeMs ?? 0)} ms`),
            h('span', { className: 'k' }, 'dayTokens'),
            h('span', { className: 'v' }, `${String(model.budget.used?.dayTokensUsed ?? 0)} / ${String(model.budget.limits?.dayTokens ?? '?')}`)))
        : null,
      node !== null && node !== undefined && model.status === 'blocked'
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'retry', 'data-orch-retry': 'blocked' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, '受阻'),
          h('div', { className: 'orch-note' }, node.blockedReason !== null && node.blockedReason !== undefined && typeof node.blockedReason.message === 'string'
            ? node.blockedReason.message
            : '节点受阻，可人工重试。'),
          h('div', { style: { display: 'flex', gap: 6 } },
            h('button', { type: 'button', className: 'orch-btn', 'data-orch-act': 'retry-node', onClick: () => { if (typeof onRetryNode === 'function') onRetryNode(model.id) } }, '重试')))
        : null,
      nodeProposals.length > 0
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'proposals', 'data-orch-proposals': 'pending' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, `待确认变更（${nodeProposals.length}）`),
          nodeProposals.map((item) => h('div', {
            className: 'orch-note',
            key: `proposal:${item.proposalId}`,
            'data-orch-proposal': item.proposalId,
            style: { borderColor: 'var(--orch-amber, #d9a23b)', display: 'flex', flexDirection: 'column', gap: 4 },
          },
          h('div', null, `影响面 · ${item.changeClass} · ${item.status}`),
          item.rationale === '' ? null : h('div', null, item.rationale),
          h('div', { style: { display: 'flex', gap: 6 } },
            h('button', { type: 'button', className: 'orch-btn orch-btn-success', 'data-orch-act': 'approve-proposal', onClick: () => { if (typeof onProposalAction === 'function') onProposalAction(item.proposalId, 'approve') } }, '批准'),
            h('button', { type: 'button', className: 'orch-btn orch-btn-danger', 'data-orch-act': 'reject-proposal', onClick: () => { if (typeof onProposalAction === 'function') onProposalAction(item.proposalId, 'reject') } }, '驳回'),
            h('button', { type: 'button', className: 'orch-btn', 'data-orch-act': 'snooze-proposal', onClick: () => { if (typeof onProposalAction === 'function') onProposalAction(item.proposalId, 'snooze') } }, '稍后')))))
        : null,
      gatePending
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'gate', 'data-orch-gate': 'pending' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, '影响门禁等待确认'),
          h('div', { className: 'orch-note' }, '批准后受影响分支将解阻并标记 stale 重排。'),
          h('div', { style: { display: 'flex', gap: 6 } },
            h('button', { type: 'button', className: 'orch-btn orch-btn-success', 'data-orch-act': 'approve-gate', onClick: () => { if (typeof onGateAction === 'function') onGateAction(model.id, 'approve') } }, '批准'),
            h('button', { type: 'button', className: 'orch-btn orch-btn-danger', 'data-orch-act': 'reject-gate', onClick: () => { if (typeof onGateAction === 'function') onGateAction(model.id, 'reject') } }, '驳回')))
        : null,
      versionsBlock,
      securityBlock,
      auditBlock,
      qualityBlock,
      mergesBlock,
      locksBlock,
      pendingChangesetBlock,
      section('detail.approval', h(PlanApproval, {
        node,
        plan,
        project,
        approval,
        // 当前计划的 escalate 决策：审批卡用它解释「为什么这次不自动通过」。
        nodes,
        onLocate: onLocateNode,
        escalation: Array.isArray(versionsData?.decisions)
          ? versionsData.decisions.find((item) => item !== null && typeof item === 'object'
            && item.kind === 'plan' && item.verdict === 'escalate' && item.status === 'active') ?? null
          : null,
        busy: approvalBusy === true,
        onApprove: onApprovePlan,
        onReject: onRejectPlan,
        onRetry: onRetryPlan,
      })))
    }

    /**
     * 悬浮对话面板（原型 `.chatpanel`）。收起/关闭都只加隐藏 class；区别是关闭会把
     * 「对话」tab 体 unmount（→ release），收起保持 mounted。
     */
    function ChatPanel(props) {
      const {
        panel, panelHidden, selectedNode, nodes, edges, driverId, project, plan, approval, execution, proposals, approvalBusy, inlineChat, versions,
        projectChatSessionId,
        target, nativeTarget, opening, error,
        sessions: sessionsService, SessionProvider, renderFactorySlot, panelRef,
        onSetTab, onCollapse, onOpenChat, onApprovePlan, onRejectPlan, onRetryPlan, onProposalAction, onGateAction, onRetryNode, onChangesetAction, onAuditAction, onEvidenceReplay, onLocateNode,
      } = props
      const noSelection = panel.selectedNodeId === null
      const meta = selectedNode === null ? DEFAULT_KIND_META : kindMeta(selectedNode.kind)
      const status = selectedNode === null ? null : statusMeta(selectedNode.status)
      const title = selectedNode === null ? '未选择节点' : selectedNode.name
      // v0.5：去掉 L0–L4 层级字样（深度只是布局，不是语义）；显示 kind + 执行者。
      const catLabel = selectedNode !== null && typeof selectedNode.cat === 'string' ? CAT_LABELS[selectedNode.cat] : undefined
      const subline = selectedNode === null
        ? 'Lattice · 画布'
        : `${meta.label}${catLabel === undefined ? '' : ` · ${catLabel}`} · ${selectedNode.executor === '' || selectedNode.executor === undefined ? 'worker' : selectedNode.executor}`
      // 审批进行中（审批员子代理在审）不是「等你决定」：同一门禁节点在 state 里仍是
      // awaiting-human，靠 `approval.inFlight` + planVersion 换成「自动审批中」。
      const approvingGateId = approvingGateIdOf(approval)
      const approving = selectedNode !== null && approvingGateId !== null && selectedNode.id === approvingGateId
      const reminder = selectedNode === null
        ? null
        : approving
          ? {
            tone: 'approving',
            text: `审批员正在审计划 v${String(Number.isInteger(approval.planVersion) ? approval.planVersion : project?.planVersion ?? '?')}`
              + `${typeof approval.sessionId === 'string' ? `（会话 ${String(approval.sessionId).slice(0, 8)}…）` : ''}；`
              + '出结论后自动继续 —— 驳回会把理由回传给规划代理，通过则直接开工。也可以现在直接批准/驳回覆盖。',
          }
          : selectedNode.status === 'awaiting-human'
            ? { tone: 'awaiting-human', text: `${typeof selectedNode.waitFor === 'string' && selectedNode.waitFor !== '' ? selectedNode.waitFor : '需要你的决定'}。引擎已暂停此节点，处理后才继续。` }
            : selectedNode.stalled === true
              ? { tone: 'stalled', text: '已停滞 20 分钟：会话仍在运行但无活动。可等待、看对话，或让阶段会话决定继续/延长/重试。' }
              : null

      // 隐藏面板（收起 / 关闭后仍 mounted）不能被 Tab / 读屏访问。宿主所有 client-ui 包的
      // react peerDeps 是 ^18.2.0，React 18 里 `inert` 作为字符串属性透传（`inert=''`）；
      // 这里再用 ref 兜底 setAttribute，避免 React 19 把空字符串当 false 时失效。
      React.useEffect(() => {
        const root = panelRef === null || panelRef === undefined ? null : panelRef.current
        if (root === null) return
        if (panelHidden) root.setAttribute('inert', '')
        else root.removeAttribute('inert')
      }, [panelHidden, panelRef])

      // 权限选择器隐藏：原生 Chat composer 的 `conversation.input.permission` 触发
      // 对子会话无效（权限由编排台 pin），命中 `isPermissionTriggerLabel` 的
      // `button[aria-label]` 一律隐藏并打标记；聊天内容异步渲染，用 MutationObserver 跟进。
      React.useEffect(() => {
        const root = panelRef === null || panelRef === undefined ? null : panelRef.current
        if (root === null) return undefined
        const applyHiding = () => {
          for (const node of root.querySelectorAll('button[aria-label]')) {
            const label = node.getAttribute('aria-label')
            if (!isPermissionTriggerLabel(label)) continue
            if (node.getAttribute('data-orch-permission-trigger') === 'hidden') continue
            node.setAttribute('data-orch-permission-trigger', 'hidden')
            node.setAttribute('hidden', '')
            node.setAttribute('tabindex', '-1')
            node.style.display = 'none'
          }
          diag.permissionTriggersHidden = root.querySelectorAll('[data-orch-permission-trigger="hidden"]').length
        }
        applyHiding()
        if (typeof MutationObserver !== 'function') return undefined
        const observer = new MutationObserver(() => { applyHiding() })
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['aria-label'],
        })
        return () => {
          observer.disconnect()
          diag.permissionTriggersHidden = 0
        }
      }, [panelRef])

      // tabs（role=tablist + role=tab）：没有选中时 tabs 禁用；方向键/Home/End 在
      // 两个 tab 间移动并切换（roving tabindex：只有当前 tab 进 Tab 顺序）。
      const tabOrder = ['chat', 'detail']
      const focusTabButton = (tab) => {
        const root = panelRef === null || panelRef === undefined ? null : panelRef.current
        const button = root === null ? null : root.querySelector(`[data-tab="${tab}"]`)
        if (button !== null && typeof button.focus === 'function') {
          try {
            button.focus()
          } catch {
            /* 忽略焦点异常 */
          }
        }
      }
      const onTabsKeyDown = (event) => {
        if (noSelection) return
        const current = tabOrder.indexOf(panel.tab)
        if (current === -1) return
        let next = null
        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          next = tabOrder[(current - 1 + tabOrder.length) % tabOrder.length]
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          next = tabOrder[(current + 1) % tabOrder.length]
        } else if (event.key === 'Home') {
          next = tabOrder[0]
        } else if (event.key === 'End') {
          next = tabOrder[tabOrder.length - 1]
        }
        if (next === null) return
        event.preventDefault()
        onSetTab(next)
        focusTabButton(next)
      }

      const tabButton = (tab, label) => h('button', {
        type: 'button',
        role: 'tab',
        id: `orch-tab-${tab}`,
        className: `orch-cptab${panel.tab === tab ? ' on' : ''}`,
        'data-tab': tab,
        'aria-selected': panel.tab === tab ? 'true' : 'false',
        'aria-controls': `orch-tabpanel-${tab}`,
        // roving tabindex：只有当前 tab 在 Tab 顺序里，其余用方向键到达。
        tabIndex: panel.tab === tab ? 0 : -1,
        disabled: noSelection,
        onClick: () => { if (!noSelection) onSetTab(tab) },
      }, label)

      // 「对话」tab 体：open 时始终 mounted（切到详情 tab 也保持 mounted，不 release）；
      // 头部「关闭」= collapse 时 `open` 仍为 true，因此对话体保持 mounted（只加隐藏 class）
      // ——release 只发生在换节点 / 退出主面板（unmount）。
      const isProjectNode = selectedNode !== null && selectedNode.kind === 'project'
      let chatBody = null
      if (!noSelection && panel.open) {
        let inner
        if (isProjectNode) {
          // 项目节点 = 项目主控会话（普通会话，直接按 SessionId retain；不建子代理）。
          inner = typeof projectChatSessionId === 'string' && projectChatSessionId !== ''
            ? h(ChatBoundary, {
              key: `plain\u0000${projectChatSessionId}`,
              onClose: onCollapse,
            }, h(PanelChatBody, {
              plainSessionId: projectChatSessionId,
              sessions: sessionsService,
              SessionProvider,
              renderFactorySlot,
            }))
            : h(PanelPlaceholder, {
              title: '项目主控会话还没有创建',
              detail: '点「生成计划」后，项目在主控会话里拆解任务，这里会显示该会话。',
            })
        } else if (opening === panel.selectedNodeId) {
          inner = h(PanelPlaceholder, {
            title: '正在打开节点会话…',
            detail: '宿主正在创建/唤醒节点会话（等首轮，最长约 90s）。',
          })
        } else if (error !== null) {
          inner = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'center' } },
            h(PanelPlaceholder, { title: '节点会话打开失败', detail: error, danger: true }),
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'retry-open',
              onClick: () => { onOpenChat() },
            }, svgIcon('refresh', 12), '重试'))
        } else if (target === null && nativeTarget !== null && nativeTarget !== undefined) {
          inner = h(PanelPlaceholder, {
            title: t('panel.nativeOpenedTitle'),
            detail: t('panel.nativeOpenedText'),
          })
          inner = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'center' } },
            inner,
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'reopen-native-chat',
              onClick: () => { onOpenChat() },
            }, svgIcon('chat', 13), t('panel.reopenNative')))
        } else if (target !== null) {
          inner = h(ChatBoundary, {
            key: `${target.parentSessionId}\u0000${target.childSessionId}`,
            // 错误兜底里的「关闭面板」同样只是收起（不释放会话）。
            onClose: onCollapse,
          }, h(PanelChatBody, {
            parentSessionId: target.parentSessionId,
            childSessionId: target.childSessionId,
            sessions: sessionsService,
            SessionProvider,
            renderFactorySlot,
          }))
        } else {
          // 文案与「打开节点会话」作为一组居中（按钮紧贴文案下方，不再被 placeholder 的
          // flex:1 撑到面板底部）。
          inner = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'center', textAlign: 'center' } },
            h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 } },
              h(PanelPlaceholder, {
                title: '这个节点还没有打开对话',
                detail: '点「打开节点会话」，在悬浮窗内与节点子代理对话（原生 DSH Chat）。',
              }),
              h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'open-chat',
                onClick: () => { onOpenChat() },
              }, svgIcon('chat', 13), '打开节点会话')))
        }
        chatBody = h('div', {
          className: 'orch-cp-chat',
          role: 'tabpanel',
          id: 'orch-tabpanel-chat',
          'aria-labelledby': 'orch-tab-chat',
          // 非当前 tab 用 display:none（同时移出 AX 树），保持 mounted（不 release 会话）。
          style: { display: panel.tab === 'chat' ? 'flex' : 'none' },
        }, inner)
      }

      const detailBody = !noSelection && panel.open && panel.tab === 'detail'
        ? h('div', {
          className: 'orch-cp-body',
          role: 'tabpanel',
          id: 'orch-tabpanel-detail',
          'aria-labelledby': 'orch-tab-detail',
        }, h(NodeDetail, { node: selectedNode, nodes, edges, driverId, project, plan, approval, execution, proposals, approvalBusy, versions, onApprovePlan, onRejectPlan, onRetryPlan, onProposalAction, onGateAction, onRetryNode, onChangesetAction, onAuditAction, onEvidenceReplay, onLocateNode }))
        : null

      return h('section', {
        id: 'orch-chat-panel',
        ref: panelRef,
        tabIndex: -1,
        inert: panelHidden ? '' : undefined,
        className: `orch-panel${noSelection ? ' orch-no-selection' : ''}${panelHidden ? ' orch-hidden' : ''}`,
        'data-orch-panel': 'chat',
        'data-native-chat': 'true',
        'data-hidden': panelHidden ? 'true' : 'false',
        'data-no-selection': noSelection ? 'true' : 'false',
        'data-panel-tab': panel.tab,
        role: 'region',
        'aria-label': t('panel.region'),
        'aria-hidden': panelHidden ? 'true' : 'false',
      },
      h('div', { className: 'orch-cp-head' },
        h('span', {
          className: 'orch-kindicon',
          'data-orch-kind': selectedNode === null ? '' : selectedNode.kind,
          style: {
            background: `var(--orch-${meta.tone}-soft)`,
            color: `var(--orch-${meta.tone})`,
          },
        }, svgIcon(meta.icon, 14)),
        h('div', { className: 'orch-cp-title' },
          h('h3', { title }, title),
          h('div', { className: 'orch-cp-sub' },
            h('span', { 'data-orch-node-sub': 'true' }, subline),
            // 用户 2026-12-03：头部「权限固定」chip 移除；会话权限仍由宿主 pin 住。
            status === null
              ? null
              : h('span', {
                className: `orch-chip orch-chip-${approving ? 'warn' : status.tone}`,
                'data-orch-status': approving ? 'approving' : selectedNode.status,
              }, approving ? '自动审批中' : status.label))),
        // 用户 2026-12-03：「原生 Chat」徽标移除（面板体仍由宿主渲染，见 section 的 data-native-chat）。
        // 用户 2026-11-18 明确语义：头部只保留**一个**「关闭」icon，点击 = 缩小（collapse）——
        // 面板隐藏到右下角 FAB，不释放会话（对话 tab 保持 mounted）；有选中/无选中一致。
        // 只有离开编排台主面板（返回对话 / Esc 级联到顶层）才 unmount 面板并 release。
        h('button', {
          type: 'button',
          className: 'orch-cp-btn',
          'data-orch-act': 'collapse',
          title: '关闭面板（收起，右下角 FAB 可恢复）',
          'aria-label': '关闭面板（收起）',
          onClick: onCollapse,
        }, svgIcon('close', 14))),
      h('div', {
        className: 'orch-cp-tabs',
        role: 'tablist',
        'aria-label': t('panel.tabList'),
        onKeyDown: onTabsKeyDown,
      },
        tabButton('chat', t('panel.tab.chat')),
        tabButton('detail', t('panel.tab.detail'))),
      // v0.5：选中节点待人工 / 停滞时的面板强提醒（不在头部按钮区，不破坏「头部唯一关闭」）
      reminder === null
        ? null
        : h('div', {
          className: 'orch-cp-alert',
          role: 'alert',
          'data-tone': reminder.tone === 'stalled' || reminder.tone === 'approving' ? 'warn' : 'danger',
          'data-orch-reminder': reminder.tone,
        },
        h('span', { className: 'a-ic', 'aria-hidden': 'true' }, reminder.tone === 'approving' ? '…' : '!'),
        h('div', { className: 'a-text' }, h('b', null, reminder.tone === 'approving' ? '自动审批中' : reminder.tone === 'awaiting-human' ? '待人工处理' : '已停滞'), '：', reminder.text),
        h('button', {
          type: 'button',
          className: 'a-act',
          'data-orch-act': 'reminder-go',
          onClick: () => { onSetTab('detail') },
        }, reminder.tone === 'awaiting-human' ? '去处理' : '看详情')),
      noSelection
        ? h('div', { className: 'orch-cp-body' },
          h(PanelPlaceholder, {
            title: t('panel.noSelectionTitle'),
            detail: t('panel.noSelectionText'),
          }))
        : chatBody,
      detailBody)
    }

    /** 收起/关闭后出现的 FAB（原型 `.chatfab`）。 */
    function ChatFab({ visible, expanded, buttonRef, onExpand, alert }) {
      return h('button', {
        ref: buttonRef,
        className: `orch-fab${visible ? ' show' : ''}`,
        'data-orch-panel': 'fab',
        type: 'button',
        title: '打开对话面板（O）',
        'aria-label': '打开对话面板（O）',
        'aria-controls': 'orch-chat-panel',
        'aria-expanded': expanded ? 'true' : 'false',
        onClick: onExpand,
      }, svgIcon('chat', 20),
      h('span', { className: 'orch-fab-dot', 'aria-hidden': 'true', 'data-alert': alert === true ? 'true' : undefined }))
    }

    /* ───────────────────────── 文件链接预览（面板模式下宿主的右侧栏不可用）───────────────────────── */

    /*
     * 真机 2026-12-07：编排台是 `main` 一级面板，面板占用主列时宿主
     * `ui-sidebar-right` 把「在屏会话」置空（`show(activePanelId === null ? … : undefined)`），
     * 于是 `ctx.sidebarRight.openResource()` 的写路径在 `require()` 里抛
     * `sidebarRight: no session surface is mounted` —— 聊天里点任何文件链接都弹「无法打开文件」，
     * 和 subagent / 路径 / 权限都无关。
     *
     * 这里包一层 `openResource`：**只**捕获这一条错误，把 `dsh-resource://file/…` 地址转成
     * 面板内预览（`GET /api/orchestrator/file` 读文件）。其它错误原样抛给宿主；面板没挂载时
     * 桥保持透明（opener 为 null），面板外的行为完全不变。
     */

    /**
     * 桥本体在 `src/shared/file-link.js`（`createFilePreviewBridge`）：纯逻辑可单测，
     * client 只负责「服务就绪时 install」与「面板挂载时 arm」。
     */
    const filePreviewBridge = createFilePreviewBridge()

    /** 字节数（面板内预览的元信息，不参与任何判定）。 */
    function formatFileBytes(value) {
      const bytes = Number(value)
      if (!Number.isFinite(bytes) || bytes < 0) return ''
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    }

    /** 文本页：每行一个 div（行号 + 内容），目标行高亮（`data-target`）。 */
    function FilePreviewTextPage({ data, line }) {
      const rows = String(data.text ?? '').split('\n')
      // 文件以换行结尾时 split 多出一个空串：保留行号语义，但不渲染这条空行。
      if (rows.length > 1 && rows[rows.length - 1] === '') rows.pop()
      const offset = Number.isInteger(data.offset) && data.offset > 0 ? data.offset : 1
      return h('div', { className: 'orch-file-code' }, rows.map((row, index) => {
        const number = offset + index
        return h('div', {
          key: number,
          className: 'orch-file-line',
          'data-orch-line': number,
          'data-target': line !== null && number === line ? 'true' : undefined,
        },
        h('span', { className: 'ln', 'aria-hidden': 'true' }, String(number)),
        h('span', { className: 'lc' }, row === '' ? ' ' : row))
      }))
    }

    /**
     * 面板内文件预览弹窗：文本一页 / 图片一张；读不到时给静态原因。
     *
     * @param {{request: {path: string, line: number | null, sessionId: string | null, cwd: string | null} | null, onClose: () => void}} props
     */
    function FilePreviewModal({ request, onClose }) {
      const [state, setState] = React.useState({ phase: 'loading' })
      const bodyRef = React.useRef(null)
      const line = request === null ? null : request.line
      const key = request === null ? '' : `${request.path}\u0000${line ?? ''}\u0000${request.sessionId ?? ''}`
      React.useEffect(() => {
        if (request === null) return undefined
        const params = new URLSearchParams({ path: request.path })
        if (request.sessionId !== null) params.set('sessionId', request.sessionId)
        if (request.cwd !== null && request.cwd !== undefined && request.cwd !== '') params.set('cwd', request.cwd)
        if (line !== null) params.set('line', String(line))
        let cancelled = false
        setState({ phase: 'loading' })
        requestJson(`${API.file}?${params.toString()}`, { method: 'GET', headers: { accept: 'application/json' } })
          .then((body) => {
            if (cancelled) return
            if (body === null || typeof body !== 'object' || body.ok !== true) {
              setState({ phase: 'error', message: errorText(body) })
              return
            }
            setState({ phase: 'ready', data: body.data })
          })
          .catch(() => {
            if (!cancelled) setState({ phase: 'error', message: 'network: 预览请求失败' })
          })
        return () => { cancelled = true }
      }, [key])
      // 有行号时把目标行滚到视口中间（openFile(path, {line}) 的语义）。
      React.useEffect(() => {
        if (line === null || state.phase !== 'ready') return
        const root = bodyRef.current
        if (root === null || root === undefined || typeof root.querySelector !== 'function') return
        const target = root.querySelector(`[data-orch-line="${line}"]`)
        if (target !== null && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' })
      }, [state, line])
      const data = state.phase === 'ready' ? state.data : null
      const name = request === null ? '' : (fileNameOf(request.path) === '' ? request.path : fileNameOf(request.path))
      const meta = data === null
        ? null
        : data.kind === 'image'
          ? `${data.mime} · ${formatFileBytes(data.bytes)}`
          : `${data.totalLines} 行 · ${formatFileBytes(data.bytes)}`
      const note = data === null
        ? null
        : data.kind === 'text' && data.truncated === true
          ? `只显示第 ${data.offset}–${data.offset + data.lines - 1} 行（共 ${data.totalLines} 行）· ${formatFileBytes(data.bytes)}`
          : line === null ? null : `定位到第 ${line} 行`
      return h('div', {
        className: 'orch-modal-backdrop',
        'data-orch-modal': 'file-preview',
        onClick: (event) => { if (event.target === event.currentTarget) onClose() },
      },
      h('div', {
        className: 'orch-modal orch-file-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': `文件预览：${name}`,
      },
      h('div', { className: 'orch-file-head' },
        h('div', { className: 'orch-file-title' },
          h('strong', { 'data-orch-file-name': 'true' }, name),
          h('code', { className: 'orch-file-path', title: request === null ? '' : request.path }, request === null ? '' : request.path)),
        meta === null ? null : h('span', { className: 'orch-file-meta' }, meta),
        h('button', {
          type: 'button',
          className: 'orch-cp-btn',
          'data-orch-act': 'close-file-preview',
          title: '关闭预览',
          'aria-label': '关闭预览',
          onClick: onClose,
        }, svgIcon('close', 14))),
      h('div', { className: 'orch-file-body', ref: bodyRef },
        state.phase === 'loading'
          ? h('div', { className: 'orch-file-placeholder', 'data-orch-file-state': 'loading' }, '正在读取…')
          : state.phase === 'error'
            ? h('div', { className: 'orch-file-placeholder', 'data-orch-file-state': 'error', 'data-tone': 'danger' }, state.message)
            : data.kind === 'image'
              ? h('img', { className: 'orch-file-image', src: `data:${data.mime};base64,${data.base64}`, alt: name })
              : h(FilePreviewTextPage, { data, line })),
      note === null ? null : h('div', { className: 'orch-file-note', 'data-orch-file-note': 'true' }, note)))
    }

    /* ───────────────────────── Task 6b：原型画布（Shadow DOM 直接复用原型 stage/CSS/JS）───────────────────────── */

    /*
     * 用户反馈：Task 6 自绘画布与原型差距大、180% 放大文字模糊。根因是自绘实现给 `#world`
     * 加了 `will-change:transform`：浏览器把图层按 100% 栅格化后整体 scale，文字必然发虚。
     * 这里改成**直接把原型 v0.4 的 stage 标记 + CSS + 画布脚本搬进 Shadow DOM**：
     *   - CSS：`docs/superpowers/mocks/orchestrator-ui.html` 的 `<style>` 原样拷贝，只做
     *     `:root → :host`、`html[data-theme="dark"] → :host([data-theme="dark"])`，色板用原型字面值；
     *     删除 DSH 外壳（`.app/.side/.main/...`）与右侧对话面板（`.chatpanel/.chatfab/.cp-*`，
     *     面板仍由 Task 5 的 React 层渲染）；**不含任何 will-change / translateZ**；
     *   - 标记：`#viewport/#world/#worldInside/#edges/#orchHumanBanner/#nodes` + project-card（含 ?）+
     *     topbar-right（搜索/筛选/返回对话/网格/关联线/折叠展开/主题/刷新）+ zoombar + minimap +
     *     legend + hint + 右键菜单 `#ctxMenu` + 快捷键浮层 `#shortcuts` + `#overlayNotice`；
     *   - JS：原型 `render/computeLayout/edges/select/relations/applyView/fitAll/minimap/
     *     filter/search/collapse/zoom/pan` 搬进 `createPrototypeCanvas(shadowRoot, data)`，
     *     数据换成 host `state` 适配后的原型节点形状，回调桥接父层（选中/对话/详情/空白/
     *     返回对话/刷新）。
     */

    const PROTOTYPE_CANVAS_CSS = `/* 原型 v0.4 画布 CSS（docs/superpowers/mocks/orchestrator-ui.html）原样搬入 shadow root：
   :root → :host，html[data-theme="dark"] → :host([data-theme="dark"])；已删除 DSH 外壳与右侧
   对话面板（面板由 Task 5 的 React 层渲染）。
   刻意不写 will-change:transform：原型没有，加了会让 #world 按 100% 栅格化后整体放大 → 文字模糊。 */
/* 原型 v0.4 字面色板（docs/superpowers/mocks/orchestrator-ui.html 的 :root / html[data-theme="dark"]）：
   画布 token 直接取原型字面值，**不再映射 --dsw-alias-***（DSH 主题的 brand/state 色与原型不同，
   曾导致选中 outline 变琥珀、项目卡按钮/图例/卡片整体偏色）。宿主暗色只决定用哪一套。 */
:host{
  --bg:#ffffff; --bg-app:#f6f6f4; --bg-side:#f2f2ef; --bg-canvas:#fafaf8;
  --card:#ffffff; --card-hover:#ffffff; --border:#e7e7e2; --border-strong:#d9d9d3;
  --text:#1d1e20; --text-2:#5f6368; --text-3:#6b7178;
  --accent:#4d6bfe; --accent-soft:#eef1ff;
  --green:#1f9d55; --green-soft:#e9f7ef;
  --amber:#8a4f08; --amber-solid:#a3630a; --amber-soft:#fdf3e2;
  --red:#d64545; --red-solid:#cf3d3d; --red-soft:#fdecec;
  --violet:#7b61ff; --violet-soft:#f1eeff;
  --slate:#64748b; --slate-soft:#eef1f5; --blue-soft:#eaf0ff;
  --shadow-card:0 1px 2px rgba(16,24,40,.06), 0 6px 16px rgba(16,24,40,.06);
  --shadow-panel:0 8px 16px rgba(16,24,40,.06), 0 24px 48px rgba(16,24,40,.10);
  --shadow-float:0 2px 6px rgba(16,24,40,.06), 0 12px 28px rgba(16,24,40,.10);
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  --font:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  position:absolute;inset:0;display:flex;min-width:0;min-height:0;overflow:hidden;
  color:var(--text);background:var(--bg-canvas);font-family:var(--font);font-size:16px;line-height:normal;
  -webkit-font-smoothing:antialiased;
  /* Task 6e（macOS Desktop 命中区域）：页头 [data-window-drag] 的拖动区不按绘制层级裁剪，
     会盖住画布顶部按钮。shadow 宿主/浮层/卡片/按钮全部显式 no-drag；主面板根另有
     [data-window-drag-exclude]（ui-web base.css 的官方排除机制）。 */
  -webkit-app-region:no-drag;
}
/* 原型 html[data-theme="dark"] 深色块（宿主主题切换后由 engine 同步 data-theme）。 */
:host([data-theme="dark"]){
  --bg:#141517; --bg-app:#141517; --bg-side:#1a1c1f; --bg-canvas:#151619;
  --card:#1f2125; --card-hover:#23252a; --border:#2c2f35; --border-strong:#3a3e45;
  --text:#ececec; --text-2:#a1a7ae; --text-3:#9aa1a8;
  --accent:#7c92ff; --accent-soft:#22283f;
  --green:#59c98a; --green-soft:#1c2c24;
  --amber:#f0b873; --amber-solid:#8f5a12; --amber-soft:#2e2519;
  --red:#ef7d7d; --red-solid:#a93333; --red-soft:#2f1e1e;
  --violet:#a894ff; --violet-soft:#262138;
  --slate:#94a3b8; --slate-soft:#23272e; --blue-soft:#1d2438;
  --shadow-card:0 1px 2px rgba(0,0,0,.35), 0 6px 16px rgba(0,0,0,.3);
  --shadow-panel:0 8px 16px rgba(0,0,0,.4), 0 24px 48px rgba(0,0,0,.5);
  --shadow-float:0 2px 8px rgba(0,0,0,.4), 0 12px 28px rgba(0,0,0,.5);
}
*{box-sizing:border-box}
button{font-family:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-app-region:no-drag}
svg{display:block;flex:none}
.stage{position:relative;flex:1;min-height:0;overflow:hidden;background:var(--bg-canvas)}
#viewport{position:absolute;inset:0;overflow:hidden;cursor:grab;touch-action:none}
#viewport.dragging{cursor:grabbing}
#world{position:absolute;left:0;top:0;width:24000px;height:18000px;transform-origin:0 0;
  background-image:radial-gradient(circle at 1px 1px,rgba(30,34,45,.13) 1.1px,transparent 0);background-size:22px 22px}
:host([data-theme="dark"]) #world{background-image:radial-gradient(circle at 1px 1px,rgba(255,255,255,.10) 1.1px,transparent 0)}
#world.no-grid{background-image:none}
#worldInside{position:absolute;left:0;top:0;width:0;height:0}
#edges{position:absolute;overflow:visible;pointer-events:none}
.edge{fill:none;stroke:var(--border-strong);stroke-width:1.7;transition:opacity .16s,stroke .16s}
.edge.dep{stroke-dasharray:5 5;stroke-width:1.2;opacity:.42}
.edge.dep.hidden{display:none}
.edge.up{stroke:var(--amber);opacity:1;stroke-width:2.2}
.edge.down{stroke:var(--accent);opacity:1;stroke-width:2.2}
.edge.dep.up,.edge.dep.down{stroke-dasharray:6 4}
.edge.dim{opacity:.06}
.edge.echo{display:none;stroke-width:2.2}
.edge.echo.on{display:block}
/* v0.5：删除列刻度（.colguide/.collabel）——树深度只是布局，不是语义 */
.node{position:absolute;width:268px;background:var(--card);border:1px solid var(--border);border-radius:12px;
  box-shadow:var(--shadow-card);cursor:default;user-select:none;overflow:visible;
  transition:box-shadow .16s,border-color .16s,opacity .18s,outline-color .16s,transform .16s}
.node .body{position:absolute;inset:0;padding:10px 12px 10px;overflow:hidden;border-radius:11px}
.node:hover{border-color:var(--border-strong);box-shadow:var(--shadow-float);transform:translateY(-1px)}
.node:active{transform:translateY(0) scale(.994);box-shadow:0 1px 2px rgba(16,24,40,.06)}
.node:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.node.is-disabled{opacity:.5;filter:grayscale(.35);cursor:not-allowed}
.node.is-disabled:hover{border-color:var(--border);box-shadow:var(--shadow-card);transform:none}
.node.s-loading .dot{background:transparent;border:2px solid color-mix(in srgb,var(--accent) 28%,transparent);border-top-color:var(--accent);animation:spin .8s linear infinite}
.node.s-loading .metrics{opacity:.55}
@keyframes spin{to{transform:rotate(360deg)}}
.node .row1{display:flex;align-items:flex-start;gap:8px}
.kindicon{width:22px;height:22px;flex:none;border-radius:6px;display:flex;align-items:center;justify-content:center;margin-top:1px}
.kindicon svg{width:13px;height:13px}
.node .tt{flex:1;min-width:0}
.node .title{font-size:13.5px;line-height:18px;font-weight:650;color:var(--text);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.node .intent{margin-top:3px;font-size:11px;line-height:15px;color:var(--text-2);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.node .dot{width:8px;height:8px;border-radius:50%;flex:none;margin-top:5px;background:var(--text-3)}
.node .meta{display:flex;align-items:center;gap:6px;margin-top:7px;font-size:10.5px;color:var(--text-3);white-space:nowrap}
.node .meta .sp{color:var(--text-3);opacity:.6}
.node .metrics{display:flex;align-items:center;gap:4px;margin-top:7px;flex-wrap:wrap}
.metric{font-size:10px;line-height:17px;padding:0 6px;border-radius:5px;background:var(--slate-soft);color:var(--text-2);white-space:nowrap;font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.metric.long{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;white-space:normal;overflow:hidden}
.metric b{font-weight:650;color:var(--text)}
.metric.ok{background:var(--green-soft);color:var(--green)}
.metric.warn{background:var(--amber-soft);color:var(--amber)}
.metric.err{background:var(--red-soft);color:var(--red)}
.node .foot{display:flex;align-items:center;gap:4px;margin-top:7px;min-height:18px}
.node .badges{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.badge{font-size:9.5px;line-height:16px;padding:0 6px;border-radius:4px;background:var(--slate-soft);color:var(--text-2);white-space:nowrap}
.badge.lock{background:var(--violet-soft);color:var(--violet)}
.badge.gate{background:var(--amber-soft);color:var(--amber)}
.badge.human{background:var(--slate-soft);color:var(--text-2)}
.badge.muted{background:var(--slate-soft);color:var(--text-2)}
.node .progress{margin-top:6px;display:flex;align-items:center;gap:7px}
.node .bar{flex:1;height:5px;border-radius:3px;background:var(--slate-soft);overflow:hidden}
.node .bar i{display:block;height:100%;border-radius:3px;background:var(--green);transition:width .3s}
.node .num{font-size:10px;color:var(--text-3);font-variant-numeric:tabular-nums}
.node .actions{display:none;gap:3px;margin-left:auto;flex:none}
.node:hover .actions,.node.sel .actions{display:flex}
/* Task 7 修复轮：键盘焦点在卡片/卡片动作上时同样展示动作行（Tab 进入对话/详情可见）。 */
.node:focus .actions,.node:focus-within .actions{display:flex}
.act{font-size:10.5px;padding:2px 8px;border-radius:5px;color:var(--text-2);display:flex;align-items:center;gap:4px;white-space:nowrap}
.act svg{width:11px;height:11px}
.act:hover{background:var(--accent-soft);color:var(--accent)}
.node.s-running .dot{background:var(--accent);animation:pulse 1.8s infinite}
.node.s-running{border-color:color-mix(in srgb,var(--accent) 36%,var(--border))}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(77,107,254,.4)}70%{box-shadow:0 0 0 7px rgba(77,107,254,0)}100%{box-shadow:0 0 0 0 rgba(77,107,254,0)}}
.node.s-done .dot{background:var(--green)}
.node.s-ready .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--text-3)}
.node.s-blocked .dot{background:var(--red)}
.node.s-stale .dot{background:var(--amber)}
.node.s-awaiting-human{border-color:color-mix(in srgb,var(--red) 52%,var(--border))}
.node.s-awaiting-human .dot{background:var(--red);animation:pulse-red 1.6s infinite}
/* 自动审批中（审批员子代理在审）：琥珀色提示「正在推进」，不是红色的「等你动手」。 */
.node.s-approving{border-color:color-mix(in srgb,var(--amber) 46%,var(--border))}
.node.s-approving .dot{background:var(--amber);animation:pulse 1.8s infinite}
.badge.approving{background:var(--amber-soft);color:var(--amber)}
.badge.accepting{background:var(--amber-soft);color:var(--amber)}
.node.is-stalled{border-color:color-mix(in srgb,var(--amber-solid) 48%,var(--border))}
.node.is-stalled .dot{background:var(--amber);animation:pulse-red 2.2s infinite}
@keyframes pulse-red{0%{box-shadow:0 0 0 0 rgba(214,69,69,.42)}70%{box-shadow:0 0 0 8px rgba(214,69,69,0)}100%{box-shadow:0 0 0 0 rgba(214,69,69,0)}}
.node.s-draft{border-style:dashed;background:transparent}
.node.s-draft .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--text-3)}
.node.sel{outline:2.5px solid var(--accent);outline-offset:2px;border-color:transparent}
/* 关联需求定位（用户 2026-12-03 确认方案 A）：柔光晕脉冲，不改边框/不描边，避免和「选中」蓝框混淆。 */
@keyframes locate-halo{
  0%{box-shadow:0 0 10px 1px color-mix(in srgb,var(--accent) 34%,transparent), 0 0 22px 4px color-mix(in srgb,var(--accent) 18%,transparent), var(--shadow-card)}
  100%{box-shadow:0 0 26px 14px transparent, 0 0 40px 22px transparent, var(--shadow-card)}
}
.node.locate{animation:locate-halo .8s ease-out 2}
.node.rel-up{outline:2px solid var(--amber);outline-offset:2px}
.node.rel-down{outline:3px double var(--accent);outline-offset:2px}
.node.rel-sib{outline:2px dashed var(--violet);outline-offset:2px}
/* Task 6e：淡化加强（用户明确要求强于原型 58% 混色，记录为已批准偏差）。
   搜索/筛选未匹配（.dim）与「与选中节点无关」的关系节点（.rel-dim）都走这里；
   选中节点自身与 up/down/sib 关系节点**不**带这两个 class，因此不受影响。
   组合手段：整体 opacity + 背景向画布混更多 + 去阴影 + 图标/指标/文字再压暗。 */
.node.dim,.node.rel-dim{opacity:.5;background:color-mix(in srgb,var(--card) 34%,var(--bg-canvas));
  border-color:color-mix(in srgb,var(--border) 55%,var(--bg-canvas));box-shadow:none}
.node.dim .kindicon,.node.rel-dim .kindicon{opacity:.4;filter:grayscale(.55)}
.node.dim .metrics,.node.dim .foot,.node.rel-dim .metrics,.node.rel-dim .foot{opacity:.45}
.node.dim .title,.node.rel-dim .title{color:color-mix(in srgb,var(--text) 52%,var(--bg-canvas))}
.node.dim .intent,.node.dim .meta,.node.rel-dim .intent,.node.rel-dim .meta{
  color:color-mix(in srgb,var(--text-2) 52%,var(--bg-canvas))}
.node.dim .dot,.node.rel-dim .dot{opacity:.45}
.node .collapse{position:absolute;right:-12px;top:50%;transform:translateY(-50%);height:22px;min-width:22px;padding:0 5px;border-radius:11px;
  background:var(--card);border:1px solid var(--border);color:var(--text-2);display:flex;align-items:center;justify-content:center;
  box-shadow:var(--shadow-card);font-size:10.5px;line-height:1;z-index:3;font-variant-numeric:tabular-nums}
.node .collapse:hover{background:var(--accent-soft);color:var(--accent);border-color:transparent}
.stage::before,.stage::after{content:'';position:absolute;left:0;right:0;pointer-events:none;z-index:20}
.stage::before{top:0;height:108px;background:linear-gradient(var(--bg-canvas),transparent)}
.stage::after{bottom:0;height:156px;background:linear-gradient(transparent,var(--bg-canvas))}
.float{position:absolute;z-index:30;pointer-events:auto;-webkit-app-region:no-drag}
/* v0.5：awaiting-human 强提醒——画布顶栏中央，role=alert，折叠子树也计入。
   P2.7 样式修复：横幅与面板一致用「圆点徽标 + 常规文字 + 链接式动作」，
   不再整段红色加粗，避免和错误态混淆。 */
.human-banner{left:50%;top:64px;transform:translateX(-50%);display:flex;align-items:center;gap:8px;
  padding:6px 12px;border-radius:999px;border:1px solid color-mix(in srgb,var(--red) 34%,var(--border));
  background:color-mix(in srgb,var(--red-soft) 88%,var(--card));color:var(--text);box-shadow:var(--shadow-float);
  font-size:11.5px;font-weight:500;z-index:50;cursor:pointer;font-family:inherit;text-align:left}
.human-banner[hidden]{display:none}
.human-banner .hb-ic{width:14px;height:14px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
  background:var(--red);color:#fff;font-size:9px;font-weight:800;line-height:1;flex:none}
.human-banner .hb-go{margin-left:2px;font-size:11px;font-weight:650;color:var(--red);white-space:nowrap}
.human-banner{transition:border-color .16s ease,box-shadow .16s ease,background-color .16s ease}
.human-banner:hover{border-color:color-mix(in srgb,var(--red) 60%,var(--border));box-shadow:var(--shadow-panel)}
/* 面板内待人工/停滞提示：与 .orch-note/.orch-btn 同一套 tokens（soft 底、细边框、小号按钮）。 */
.orch-cp-alert{display:flex;align-items:flex-start;gap:8px;margin:8px 10px 0;padding:8px 10px;border-radius:10px;
  font-size:11px;line-height:1.55;font-weight:400;border:1px solid color-mix(in srgb,var(--red) 30%,var(--border));
  background:color-mix(in srgb,var(--red-soft) 82%,var(--card));color:var(--text-2)}
.orch-cp-alert[hidden]{display:none}
.orch-cp-alert[data-tone="warn"]{border-color:color-mix(in srgb,var(--amber-solid) 30%,var(--border));background:var(--amber-soft)}
.orch-cp-alert .a-ic{width:14px;height:14px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
  background:var(--red);color:#fff;font-size:9px;font-weight:800;line-height:1;flex:none;margin-top:1px}
.orch-cp-alert[data-tone="warn"] .a-ic{background:var(--amber-solid)}
.orch-cp-alert .a-text{flex:1;min-width:0;color:var(--text-2)}
.orch-cp-alert .a-text b{color:var(--text);font-weight:650}
.orch-cp-alert[data-tone="warn"] .a-text b{color:var(--text)}
.orch-cp-alert .a-act{flex:none;align-self:center;border:1px solid color-mix(in srgb,var(--red) 34%,var(--border));
  background:var(--card);padding:2px 9px;border-radius:7px;font:inherit;font-size:10.5px;font-weight:650;
  color:var(--red);cursor:pointer;white-space:nowrap}
.orch-cp-alert .a-act:hover{background:var(--red-soft);border-color:color-mix(in srgb,var(--red) 52%,var(--border))}
.orch-cp-alert[data-tone="warn"] .a-act{color:var(--amber-solid);border-color:color-mix(in srgb,var(--amber-solid) 34%,var(--border))}
.orch-cp-alert[data-tone="warn"] .a-act:hover{background:var(--amber-soft)}
/* 侧栏收起时让出 DSH 左上角窗口 chrome（展开按钮所在的 leading seat），否则项目卡压住它。 */
.project-card{left:calc(16px + max(0px, var(--dsh-frame-leading-clearance, 0px) - 16px));top:14px;display:flex;flex-direction:column;gap:8px;padding:11px 12px;background:var(--card);
  border:1px solid var(--border);border-radius:12px;box-shadow:var(--shadow-float);min-width:274px}
.project-card .line1{display:flex;align-items:center;gap:7px}
.project-card .pname{font-size:13px;font-weight:650;color:var(--text)}
.modechip{font-size:10px;padding:1px 7px;border-radius:20px;background:var(--accent-soft);color:var(--accent);font-weight:600;display:flex;align-items:center;gap:4px}
.modechip .live{width:5px;height:5px;border-radius:50%;background:var(--accent);animation:pulse 1.8s infinite}
/* P5-07：运行态色板与总览卡统一（运行中=green，待启动/已暂停=amber，已停止=red）。 */
.modechip.ok{background:var(--green-soft);color:var(--green)}
.modechip.ok .live{background:var(--green)}
/* Task 6d：暂停/停止的可见状态（原型没有这两个状态，扩自同一套状态色板）。 */
.modechip.warn{background:var(--amber-soft);color:var(--amber)}
.modechip.warn .live{background:var(--amber);animation:none}
.modechip.danger{background:var(--red-soft);color:var(--red)}
.modechip.danger .live{background:var(--red);animation:none}
/* 项目终态（quality-gate-passed）：与总览卡「已完成」同为 accent 色，不用运行中的脉冲点。 */
.modechip.done{background:var(--accent-soft);color:var(--accent)}
.modechip.done .live{background:var(--accent);animation:none}
.project-card .line2{display:flex;align-items:center;gap:7px;font-size:10.5px;color:var(--text-2);flex-wrap:wrap}
.project-card .line2 b{color:var(--text);font-weight:650;font-variant-numeric:tabular-nums}
.project-card .line3{display:flex;gap:6px;flex-wrap:wrap}
.tbtn{display:flex;align-items:center;gap:4px;font-size:11px;padding:3px 10px;border-radius:7px;border:1px solid var(--border);background:var(--card);color:var(--text-2);white-space:nowrap;
  transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease}
.tbtn:hover{background:rgba(0,0,0,.04)}
:host([data-theme="dark"]) .tbtn:hover{background:rgba(255,255,255,.06)}
/* 画布内语义按钮与面板同规范：常态镂空，hover 填充 + 白字。 */
.tbtn.warn{background:transparent;border-color:color-mix(in srgb,var(--amber) 40%,var(--border));color:var(--amber);font-weight:650;
  transition:background-color .14s ease,color .14s ease,border-color .14s ease}
.tbtn.warn:hover{background:var(--amber-solid);border-color:var(--amber-solid);color:#fff}
.tbtn.danger{background:transparent;border-color:color-mix(in srgb,var(--red) 40%,var(--border));color:var(--red);font-weight:650;
  transition:background-color .14s ease,color .14s ease,border-color .14s ease}
.tbtn.danger:hover{background:var(--red-solid);border-color:var(--red-solid);color:#fff}
/* 终态项目：启停按钮禁用（保留可见，说明「为什么不能点」）。 */
.tbtn:disabled{opacity:.5;cursor:not-allowed}
.tbtn:disabled:hover{background:var(--card)}
.tbtn.warn:disabled:hover{background:transparent;border-color:color-mix(in srgb,var(--amber) 40%,var(--border));color:var(--amber)}
.tbtn.danger:disabled:hover{background:transparent;border-color:color-mix(in srgb,var(--red) 40%,var(--border));color:var(--red)}
.tbtn.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.tbtn.primary:hover{filter:brightness(1.05)}
.topbar-right{right:16px;top:14px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:calc(100% - 340px)}
/* P2.5：顶栏四个模块统一 34px 高；内部控件按 32/26 层级对齐。 */
.topbar-right > .search,
.topbar-right > .filters,
.topbar-right > .toolgroup{height:34px;box-sizing:border-box}
.search{display:flex;align-items:center;gap:6px;padding:0 9px;background:var(--card);border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.search input{border:0;outline:0;background:transparent;font-size:11.5px;color:var(--text);width:146px;height:32px;line-height:32px;padding:0;font-family:inherit}
.search input::placeholder{color:var(--text-3)}
.search svg{width:12px;height:12px;color:var(--text-3)}
.filters{display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.fchip{display:flex;align-items:center;justify-content:center;height:26px;font-size:10.5px;padding:0 8px;border-radius:6px;color:var(--text-2);line-height:1}
.fchip.on{background:var(--accent-soft);color:var(--accent);font-weight:600}
.iconbtn{width:28px;height:28px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text-2);
  display:flex;align-items:center;justify-content:center;box-shadow:var(--shadow-float)}
.iconbtn svg{width:14px;height:14px}
.iconbtn:hover{background:rgba(0,0,0,.04)}
:host([data-theme="dark"]) .iconbtn:hover{background:rgba(255,255,255,.06)}
.iconbtn.on{background:var(--accent-soft);border-color:transparent;color:var(--accent)}
.toolgroup{display:flex;gap:4px;align-items:center;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:10px;box-shadow:var(--shadow-float)}
.toolgroup .iconbtn{box-shadow:none;border-color:transparent;width:26px;height:26px}
.zoombar{right:16px;bottom:16px;display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);
  border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.zoombar .z{font-size:10.5px;color:var(--text-2);padding:0 6px;min-width:40px;text-align:center;font-variant-numeric:tabular-nums}
.legend{left:16px;bottom:16px;display:flex;align-items:center;gap:8px;font-size:10px;color:var(--text-2);
  /* P2.13：图例强制单行（原来 max-width:400px 会折成两行，把高度顶到小地图上造成重叠）。 */
  padding:5px 10px;background:color-mix(in srgb,var(--card) 90%,transparent);border:1px solid var(--border);border-radius:9px;backdrop-filter:blur(6px);
  flex-wrap:nowrap;white-space:nowrap;max-width:min(680px,calc(100% - 32px));overflow:hidden}
.legend i{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:4px;vertical-align:1px}
.legend .ln{display:inline-block;width:14px;height:9px;margin-right:4px;vertical-align:-2px}
.legend .ln-up{background:linear-gradient(var(--amber),var(--amber)) center/100% 2px no-repeat}
.legend .ln-down{background:linear-gradient(var(--accent),var(--accent)) top/100% 2px no-repeat,linear-gradient(var(--accent),var(--accent)) bottom/100% 2px no-repeat}
.legend .ln-sib{background:repeating-linear-gradient(90deg,var(--violet) 0 3px,transparent 3px 6px) center/100% 2px no-repeat}
.hint{left:50%;bottom:18px;transform:translateX(-50%);font-size:10.5px;color:var(--text-3);background:color-mix(in srgb,var(--bg-canvas) 70%,transparent);
  padding:4px 12px;border-radius:20px;pointer-events:none;white-space:nowrap}
.minimap{left:16px;bottom:56px;width:184px;height:118px;background:var(--card);border:1px solid var(--border);border-radius:10px;
  box-shadow:var(--shadow-float);overflow:hidden;cursor:pointer}
.mm-node{position:absolute;border-radius:1.5px;opacity:.75}
.mm-view{position:absolute;border:1.5px solid var(--accent);border-radius:5px;background:color-mix(in srgb,var(--accent) 10%,transparent);pointer-events:none}
.tbtn[disabled]{opacity:.55;cursor:not-allowed}
#nodes.measuring .node .actions{display:flex}
/* 用户 2026-12-06：最小缩放 45%，取消原型 <50% 的「small」精简档——
   节点正文（intent/meta/metrics/progress）与徽标文案在任何缩放级别都保持可见。 */
/* 右键菜单 / 快捷键面板 / 覆盖层提示（原型 v0.4 原样：.menu、.shortcuts、.overlay-notice） */
.menu{position:fixed;z-index:90;background:var(--card);border:1px solid var(--border);border-radius:10px;box-shadow:var(--shadow-panel);padding:5px;min-width:186px}
.menu button{display:flex;align-items:center;gap:8px;width:100%;padding:6px 9px;border-radius:6px;font-size:12px;color:var(--text);text-align:left}
.menu button:hover{background:var(--accent-soft);color:var(--accent)}
.menu button svg{width:13px;height:13px;color:var(--text-3)}
.menu button:hover svg{color:var(--accent)}
.menu .sep{height:1px;background:var(--border);margin:4px 2px}
.shortcuts{position:fixed;inset:0;z-index:95;background:rgba(0,0,0,.28);display:none;align-items:center;justify-content:center}
.shortcuts.show{display:flex}
.sc-card{width:360px;background:var(--card);border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow-panel);padding:16px 18px}
.sc-card h4{margin:0 0 10px;font-size:13px}
.sc-row{display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--text-2);padding:4px 0}
kbd{font-family:var(--mono);font-size:10.5px;background:var(--slate-soft);border:1px solid var(--border);border-radius:5px;padding:1px 6px;color:var(--text)}
/* 节点六态演示（快捷键面板内） */
.states{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-top:4px}
.state{display:flex;flex-direction:column;gap:5px}
.state .cap{font-size:10.5px;color:var(--text-3);text-align:center}
.demo-card{position:relative;height:56px;border:1px solid var(--border);border-radius:9px;background:var(--card);padding:8px 9px;overflow:hidden}
.demo-card .t{display:block;font-size:11px;font-weight:650;line-height:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-right:12px}
.demo-card .m{display:block;font-size:9.5px;color:var(--text-3);margin-top:3px}
.demo-card .d{position:absolute;right:8px;top:9px;width:6px;height:6px;border-radius:50%;background:var(--green)}
.demo-card.hover{border-color:var(--border-strong);box-shadow:var(--shadow-float);transform:translateY(-1px)}
.demo-card.active{transform:scale(.99);box-shadow:inset 0 1px 4px rgba(16,24,40,.14);background:var(--bg-canvas)}
.demo-card .demo-acts{position:absolute;right:6px;bottom:5px;font-size:8.5px;line-height:14px;padding:0 5px;border-radius:4px;background:var(--accent-soft);color:var(--accent);font-weight:600}
.demo-card.disabled{opacity:.5;filter:grayscale(.35)}
.demo-card.disabled .d{background:var(--text-3)}
.demo-card.loading .d{background:transparent;border:2px solid color-mix(in srgb,var(--accent) 28%,transparent);border-top-color:var(--accent);animation:spin .8s linear infinite;width:8px;height:8px;right:7px;top:8px}
.demo-card.focused{outline:2px solid var(--accent);outline-offset:2px}
.overlay-notice{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(6px);z-index:110;background:var(--card);border:1px solid var(--border);
  box-shadow:var(--shadow-panel);border-radius:9px;padding:6px 12px;font-size:11px;color:var(--text-2);opacity:0;pointer-events:none;
  transition:opacity .16s,transform .16s;max-width:calc(100% - 40px);text-align:center;line-height:1.5}
.overlay-notice.show{opacity:1;transform:translateX(-50%) translateY(0)}
/* Task 7：AX 辅助文本（读屏可见、视觉隐藏）。节点内的 .rel-text 是依赖替代文本；
   #orchAnnouncer 是 aria-live 播报器（选中/折叠/搜索无结果/操作提示）。 */
.orch-sr-only,.node .rel-text{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}
  .node.locate{box-shadow:0 0 0 10px color-mix(in srgb,var(--accent) 16%,transparent), var(--shadow-card)}}`

    const PROTOTYPE_CANVAS_STAGE = `<div class="stage" id="stage" data-surface="canvas" data-orch-stage="canvas">
  <div id="viewport">
    <div id="world"><div id="worldInside">
      <svg id="edges" aria-hidden="true" focusable="false"></svg>
      <div id="nodes" role="tree" aria-multiselectable="false"></div>
    </div></div>
  </div>

  <!-- v0.5：待人工强提醒（role=alert；折叠子树也计入） -->
  <button class="float human-banner" id="orchHumanBanner" type="button" role="alert" aria-live="assertive" hidden
    title="有待人工处理的节点；点击定位到第一个">
    <span class="hb-ic" aria-hidden="true">!</span>
    <span id="orchHumanBannerText">有节点等待人工处理</span>
    <span class="hb-go">去处理 →</span>
  </button>

  <!-- 左上：项目 / 运行控制（P1 无执行引擎：暂停/停止点击给原型同款 overlay-notice 占位反馈） -->
  <div class="float project-card">
    <div class="line1">
      <span class="pname" id="projName">未选择项目</span>
      <span class="modechip" id="modeChip" title="P1 只读：暂无执行引擎，暂停/停止为占位反馈"><span class="live"></span>只读</span>
      <span style="flex:1"></span>
      <button class="iconbtn" id="shortcutBtn" title="快捷键" style="width:22px;height:22px;box-shadow:none;border-color:transparent;font-size:12px;color:var(--text-3)">?</button>
    </div>
    <div class="line2" id="projStats"></div>
    <div class="line3">
      <button class="tbtn" id="engineRunBtn" data-action="start" title="启动执行引擎（未启动时）/ 继续（暂停或停止后）">启动引擎</button>
      <button class="tbtn warn" data-action="pause">暂停</button>
      <button class="tbtn danger" data-action="stop">停止</button>
      <button class="tbtn" id="fitBtn2" data-action="fit">适应画面</button>
      <button class="tbtn" id="tidyBtn" data-action="tidy">整理布局</button>
    </div>
  </div>

  <!-- 右上：搜索 / 筛选 / 视图开关 -->
  <div class="float topbar-right">
    <div class="search">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 14 14"/></svg>
      <input id="search" placeholder="搜索节点…（⏎ 定位）" />
    </div>
    <div class="filters" id="filters">
      <button class="fchip on" data-f="all">全部</button>
      <button class="fchip" data-f="running">运行</button>
      <button class="fchip" data-f="ready">就绪</button>
      <button class="fchip" data-f="blocked">异常</button>
      <button class="fchip" data-f="done">完成</button>
    </div>
    <div class="toolgroup">
      <button class="iconbtn on" id="gridBtn" title="网格"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 6h12M2 10h12M6 2v12M10 2v12"/></svg></button>
      <button class="iconbtn on" id="depBtn" title="关联线"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M6.5 9.5 9.5 6.5M5 11.5l-1 1a2.4 2.4 0 0 1-3.4-3.4l2.2-2.2A2.4 2.4 0 0 1 6.2 7M11 4.5l1-1a2.4 2.4 0 0 1 3.4 3.4l-2.2 2.2a2.4 2.4 0 0 1-3.4 0"/></svg></button>
      <button class="iconbtn" id="collapseAllBtn" title="全部折叠"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 5h10M5 8h6M6.5 11h3"/></svg></button>
      <button class="iconbtn" id="expandAllBtn" title="全部展开"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 11h10M5 8h6M6.5 5h3"/></svg></button>
      <button class="iconbtn" id="themeBtn" title="主题"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M13 9.6A5.6 5.6 0 0 1 6.4 3a5.6 5.6 0 1 0 6.6 6.6Z"/></svg></button>
      <button class="iconbtn" id="refreshBtn" title="刷新项目与节点（重新 fit、清选中）"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V5H11"/></svg></button>
    </div>
  </div>

  <!-- 左下：小地图 + 图例 -->
  <div class="float minimap" id="minimap" role="group" aria-label="画布小地图：点击或拖动导航" title="小地图：点击/拖动导航"><div id="mmNodes"></div><div class="mm-view" id="mmView"></div></div>
  <div class="float legend">
    <span><i style="background:var(--accent)"></i>运行中</span>
    <span><i style="background:transparent;box-shadow:inset 0 0 0 1.5px var(--text-3)"></i>就绪</span>
    <span><i style="background:var(--green)"></i>完成</span>
    <span><i style="background:var(--amber)"></i>过期</span>
    <span><i style="background:var(--red)"></i>受阻</span>
    <span><i style="background:var(--red);box-shadow:0 0 0 2px color-mix(in srgb,var(--red) 22%,transparent)"></i>待人工</span>
    <span><i style="background:var(--amber)"></i>停滞</span>
    <span style="color:var(--text-3)">|</span>
    <span><i class="ln ln-up"></i>上游</span>
    <span><i class="ln ln-down"></i>下游</span>
    <span><i class="ln ln-sib"></i>兄弟</span>
  </div>
  <div class="float hint" id="hint">拖动空白平移 · ⌘/Ctrl + 滚轮缩放 · 点击节点看关系 · 点击空白取消选中 · 双击节点直接对话</div>

  <!-- 右下：缩放 / 聚焦 -->
  <div class="float zoombar">
    <button class="iconbtn" id="zoomOut" style="box-shadow:none;border-color:transparent"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3.5 8h9"/></svg></button>
    <span class="z" id="zoomLabel">100%</span>
    <button class="iconbtn" id="zoomIn" style="box-shadow:none;border-color:transparent"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3.5v9M3.5 8h9"/></svg></button>
    <button class="iconbtn" id="focusBtn" title="居中选中节点" style="box-shadow:none;border-color:transparent"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="2.4"/><path d="M8 1.5v2.4M8 12.1v2.4M1.5 8h2.4M12.1 8h2.4"/></svg></button>
    <button class="iconbtn" id="fitBtn" title="适应画面" style="box-shadow:none;border-color:transparent"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg></button>
  </div>

  <!-- 右键菜单 / 快捷键浮层 / 覆盖层提示（原型 v0.4 标记原样；补 AX role） -->
  <div class="menu" id="ctxMenu" role="menu" style="display:none"></div>
  <div class="shortcuts" id="shortcuts" role="dialog" aria-modal="true">
    <div class="sc-card">
      <h4 data-i18n="shortcuts.title">画布快捷键与节点状态</h4>
      <div class="sc-row"><span data-i18n="shortcuts.pan">平移画布</span><span><kbd data-i18n="shortcuts.kbd.dragBlank">拖动空白</kbd> / <kbd data-i18n="shortcuts.kbd.wheel">滚轮</kbd></span></div>
      <div class="sc-row"><span data-i18n="shortcuts.zoom">缩放</span><span><kbd>⌘/Ctrl</kbd> + <kbd data-i18n="shortcuts.kbd.wheel">滚轮</kbd> / <kbd>+</kbd> <kbd>-</kbd></span></div>
      <div class="sc-row"><span data-i18n="shortcuts.fit">适应画面</span><kbd>0</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.focus">居中选中节点</span><kbd>F</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.expandCollapse">展开 / 折叠</span><kbd>E</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.search">搜索</span><kbd>/</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.panel">打开 / 收起对话面板</span><kbd>O</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.menu">聚焦卡片上打开菜单</span><span><kbd>Shift+F10</kbd> / <kbd>M</kbd></span></div>
      <div class="sc-row"><span data-i18n="shortcuts.escape">取消选中 → 收起面板</span><kbd>Esc</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.closeOverlay">关闭覆盖层（回原生会话）</span><span><kbd>Esc</kbd> / <span data-i18n="shortcuts.kbd.toolbarExit">工具栏「返回对话」</span></span></div>
      <div class="sc-row"><span data-i18n="shortcuts.help">显示本快捷键</span><kbd>?</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.dblclick">双击节点</span><span data-i18n="shortcuts.dblclickAction">直接打开对话</span></div>
      <div class="sc-row"><span data-i18n="shortcuts.contextmenu">右键节点 / 空白</span><span data-i18n="shortcuts.contextmenuAction">上下文菜单</span></div>
      <div class="sc-row"><span data-i18n="shortcuts.blankClick">点击画布空白</span><span data-i18n="shortcuts.blankClickAction">取消选中与关联高亮</span></div>
      <h4 style="margin:14px 0 2px;font-size:12.5px" data-i18n="shortcuts.statesTitle">节点六态</h4>
      <div class="states">
        <div class="state"><div class="demo-card"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.default">默认</span></div>
        <div class="state"><div class="demo-card hover"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span><span class="demo-acts">对话 详情</span></div><span class="cap" data-i18n="shortcuts.state.hover">悬停</span></div>
        <div class="state"><div class="demo-card active"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.active">按下</span></div>
        <div class="state"><div class="demo-card disabled"><span class="t">会员删除接口</span><span class="m">接口 · 禁用</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.disabled">禁用</span></div>
        <div class="state"><div class="demo-card loading"><span class="t">积分规则接口</span><span class="m">接口 · 加载中</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.loading">加载</span></div>
        <div class="state"><div class="demo-card focused"><span class="t">会员资料接口</span><span class="m">接口 · 已聚焦</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.focused">聚焦</span></div>
      </div>
      <div style="text-align:right;margin-top:12px"><button class="tbtn" id="scClose" data-i18n="shortcuts.close">知道了</button></div>
    </div>
  </div>
  <div class="overlay-notice" id="overlayNotice" role="status" aria-live="polite"></div>
  <!-- Task 7：aria-live 播报器（选中变化 / 折叠 / 搜索无结果 / 操作 toast 文本；与 light DOM toast 同源） -->
  <div class="orch-sr-only" id="orchAnnouncer" role="status" aria-live="polite" aria-atomic="true"></div>
</div>`

    /** 原型样式的 HTML 转义：宿主节点名/说明来自 agent 写入，必须当文本而不是标签。 */
    function escapeCanvasHtml(value) {
      return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
    }

    /** 原型同款图标的字符串版本（shadow root 内的 innerHTML 用；React 版是 `svgIcon`）。 */
    function iconHtml(name, cls) {
      const parts = ICONS[name] === undefined ? ICONS.file : ICONS[name]
      const body = parts.map((part) => {
        const attributes = Object.keys(part[1]).map((key) => `${key}="${String(part[1][key])}"`).join(' ')
        return `<${part[0]} ${attributes}/>`
      }).join('')
      return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" class="${cls || ''}">${body}</svg>`
    }

    /**
     * 把原型 v0.4 的画布脚本装进 `host` 的 shadow root（纯 DOM，不经过 React）。
     *
     * @param {HTMLElement} host 挂载点（React 渲染的普通 div）
     * @param {object} options
     * @param {{project: {id: string, name: string}|null, nodes: Array<object>}} options.data
     *   已由 `adaptCanvasNodes` 适配成原型节点形状的数据
     * @param {string|null} [options.selected] 初始选中节点 id
     * @param {boolean} [options.panelVisible] 右侧面板是否可见（fit 让位用）
     * @param {(id: string) => void} [options.onSelect] 单选（不切面板 tab）
     * @param {(id: string) => void} [options.onOpenChat] 「对话」/双击 → 父层开节点会话
     * @param {(id: string) => void} [options.onDetail] 「详情」→ 父层切 detail tab
     * @param {() => void} [options.onDeselect] 点空白 → 父层 deselect
     * @param {() => void} [options.onCloseOverlay] 「返回对话」→ 父层回 conversation
     * @param {() => void} [options.onRefresh] 「刷新」→ 父层重读数据
     * @param {(text: string) => void} [options.onNotice] 画布内任何动作的可见提示 →
     *   主面板 React 层的 light DOM toast（`data-orch-toast`）；shadow 内的 `#overlayNotice`
     *   只作为没有宿主回调时的兜底（会被 light DOM 面板/层叠裁剪，不能依赖）。
     * @param {(diag: object) => void} [options.onDiag] 画布诊断快照（内部诊断）
     * @returns {object} 引擎 API（setData/setSelected/setPanelVisible/getPerfSnapshot/destroy…）
     */
    function createPrototypeCanvas(host, options) {
      const opts = options === null || typeof options !== 'object' ? {} : options
      const root = host.shadowRoot === null || host.shadowRoot === undefined
        ? host.attachShadow({ mode: 'open' })
        : host.shadowRoot
      root.innerHTML = `<style>${PROTOTYPE_CANVAS_CSS}</style>${PROTOTYPE_CANVAS_STAGE}`

      const q = (selector) => root.querySelector(selector)
      const world = q('#world')
      const viewport = q('#viewport')
      const nodesEl = q('#nodes')
      const edgesEl = q('#edges')
      const humanBannerEl = q('#orchHumanBanner')
      const humanBannerTextEl = q('#orchHumanBannerText')
      const zoomLabelEl = q('#zoomLabel')
      const minimapEl = q('#minimap')
      const mmNodesEl = q('#mmNodes')
      const mmViewEl = q('#mmView')
      const projNameEl = q('#projName')
      const projStatsEl = q('#projStats')
      const searchEl = q('#search')
      const filterEls = [...root.querySelectorAll('#filters [data-f]')]
      const ctxMenuEl = q('#ctxMenu')
      const shortcutsEl = q('#shortcuts')
      const overlayNoticeEl = q('#overlayNotice')
      const modeChipEl = q('#modeChip')
      // Task 7：aria-live 播报器（选中/折叠/搜索无结果/操作提示；与 React toast 同源）。
      const announcerEl = q('#orchAnnouncer')
      /** 引擎侧翻译入口：新增 AX aria-label / 播报文案走字典（locale 变化后 refresh() 重渲染）。 */
      const translate = typeof opts.translate === 'function' ? opts.translate : (key) => key
      // 快捷键浮层要盖住 light DOM 里的 React 面板（原型 z-index:95 > 面板 40）：
      // 打开时把整个画布宿主抬到面板之上，关闭后恢复（CSS 里 `.orch-canvas-host{z-index:0}`）。
      const hostElement = host

      /** 静态 AX 标签（aria-label 不进原型模板，统一走字典，locale 变化时 refresh 重写）。 */
      function applyStaticAriaLabels() {
        if (nodesEl !== null) nodesEl.setAttribute('aria-label', translate('ax.tree'))
        if (ctxMenuEl !== null) ctxMenuEl.setAttribute('aria-label', translate('ax.menu'))
        if (shortcutsEl !== null) shortcutsEl.setAttribute('aria-label', translate('ax.shortcuts'))
        applyShortcutsI18n()
      }

      /**
       * `?` 帮助浮层的文案走字典（含 O 行）：原型模板带 `data-i18n` 标记，locale 变化时
       * `refresh()` 重写 textContent。演示卡的样例标题（「会员资料接口」等）是原型视觉示例，
       * P1 保持字面值（已知限制）。
       */
      function applyShortcutsI18n() {
        if (shortcutsEl === null) return
        for (const element of shortcutsEl.querySelectorAll('[data-i18n]')) {
          const key = element.getAttribute('data-i18n')
          if (typeof key !== 'string' || key === '') continue
          element.textContent = translate(key)
        }
      }
      applyStaticAriaLabels()

      // 原型冻结常量（NW/GAPX/GAPY/OX/OY/LEAF_H/CONT_H）。
      // P2.8：节点间距整体加宽 100%（原 84/26 → 168/52），画布更疏朗。
      // 用户 2026-12-06：横向间距再 +50%（168 → 252），纵向 52 不变。
      const NW = 268
      const GAPX = 252
      const GAPY = 52
      const OX = 9000
      const OY = 7000
      const LEAF_H = 136
      const CONT_H = 124
      // 用户 2026-12-06：最小缩放 45%（原 20% 太远，节点不可读）。
      const ZOOM_MIN = 0.45
      const ZOOM_MAX = 1.8

      let nodes = []
      let byId = Object.create(null)
      let roots = []
      let project = null
      let selected = null
      let panelVisible = true
      /** 运行态（P1 占位）：live / paused / stopped，见 shared `canvas-run-state.js`。 */
      let runState = 'live'
      let engineRunning = false
      let offsets = new Map()
      let collapsed = new Set()
      let filterMode = 'all'
      let query = ''
      let showDeps = true
      let showGrid = true
      let view = { x: 0, y: 0, k: 1 }
      /** 关联需求定位时短暂高亮目标卡片（不改选中）。 */
      let locateTimer = null
      const pos = new Map()
      const ownH = new Map()
      const subH = new Map()
      const cardH = new Map()
      let renderPass = 1
      let destroyed = false
      let hasFit = false
      let mmScale = 1
      let mmBounds = null
      let measuredCards = null
      let lastData = null
      let frameId = null
      /** 是否已按数据里的 `collapsed` 播种过折叠态（只播种一次，避免数据刷新重置用户手动折叠）。 */
      let collapsedSeeded = false
      /** shadow 内兜底提示（原型 `.overlay-notice`）的自动隐藏计时器。 */
      let noticeTimer = null
      /** 最近一次 toast 文案（诊断快照用）。 */
      let lastNotice = ''
      /** 当前右键菜单项（菜单 DOM 每次重建，回调用这个数组查）。 */
      let menuItems = []
      /** 右键菜单打开前的焦点元素（菜单 role=menu，关闭时还原焦点）。 */
      let menuReturnFocus = null
      /** 快捷键浮层（role=dialog）打开前的焦点元素。 */
      let shortcutsReturnFocus = null
      /**
       * roving tabindex 的焦点节点 id（Task 7）。整棵树里只有它/选中节点 tabindex=0，
       * 其余 -1：Tab 只进出整棵树，树内移动用方向键（spec §11.17）。
       */
      let rovingId = null

      // ── 数据（原型 NODES 的替代：host state 经 adaptCanvasNodes 适配）──
      const childrenOf = (id) => nodes.filter(node => node.parent === id)
      const isContainer = (node) => childrenOf(node.id).length > 0

      function statusLabel(node) {
        return node.statusText === undefined || node.statusText === null || node.statusText === ''
          ? '就绪'
          : String(node.statusText)
      }

      /**
       * 「待人工」只算需要用户动手的节点：容器（project/phase）的状态是子树聚合，
       * 系统门禁在审时也不算（approving）。否则横幅会数出「墨卷图书馆借阅预约系统 等」。
       */
      const isActionableWaiting = (node) => node.hostStatus === 'awaiting-human'
        && node.approving !== true
        && node.kind !== 'project' && node.kind !== 'phase'

      function renderStats() {
        if (projNameEl !== null) {
          projNameEl.textContent = project === null || project === undefined || project.name === undefined
            ? '未选择项目'
            : String(project.name)
        }
        if (projStatsEl === null) return
        const stats = canvasProjectSummary(nodes)
        let stalled = 0
        let waiting = 0
        let reviewing = 0
        for (const node of nodes) {
          if (node.stalled === true) stalled += 1
          if (node.approving === true) reviewing += 1
          else if (isActionableWaiting(node)) waiting += 1
        }
        // 受阻是用户要动手的地方，和「待人工」一样单独显红；不要混进「运行中」。
        projStatsEl.innerHTML = `<span><b>${String(stats.done)}</b>/${String(stats.leaves)} 完成</span>`
          + '<span>·</span>'
          + `<span><b>${String(stats.running)}</b> 运行中</span>`
          + (stats.blocked > 0 ? `<span>·</span><span style="color:var(--red)"><b>${String(stats.blocked)}</b> 受阻</span>` : '')
          + (stalled > 0 ? `<span>·</span><span style="color:var(--amber)"><b>${String(stalled)}</b> 停滞</span>` : '')
          + (reviewing > 0 ? `<span>·</span><span style="color:var(--amber)"><b>${String(reviewing)}</b> 审批中</span>` : '')
          + `<span>·</span><span style="color:var(--red)"><b>${String(waiting)}</b> 待人工</span>`
          + '<span>·</span>'
          + `<span><b>${String(stats.gates)}</b> 待审批</span>`
      }

      /** v0.5：强提醒横幅点击 → 展开祖先、定位并打开第一个待人工节点的详情。 */
      function focusFirstWaiting() {
        const waiting = nodes.filter(isActionableWaiting)
        if (waiting.length === 0) return
        const id = waiting[0].id
        expandAncestors(id)
        render()
        select(id, 'detail')
      }

      /** v0.5：awaiting-human 强提醒——画布顶部横幅（折叠子树也计入；审批中的门禁不算）。 */
      function renderHumanReminder() {
        if (humanBannerEl === null) return
        const waiting = nodes.filter(isActionableWaiting)
        if (waiting.length === 0) {
          humanBannerEl.hidden = true
          humanBannerEl.removeAttribute('data-first')
          return
        }
        humanBannerEl.hidden = false
        humanBannerEl.setAttribute('data-first', waiting[0].id)
        humanBannerEl.setAttribute('data-count', String(waiting.length))
        if (humanBannerTextEl !== null) {
          humanBannerTextEl.textContent = `${String(waiting.length)} 个节点等待人工处理：${waiting[0].title}${waiting.length > 1 ? ' 等' : ''}`
        }
      }

      // ── 布局（原型 computeLayout：列 = 树深，横向步长 NW+GAPX = 520，叶子纵向 gap 52）──
      function visibleChildren(id) {
        return collapsed.has(id) ? [] : childrenOf(id)
      }

      function expandAncestors(id) {
        let parent = byId[id] === undefined ? null : byId[id].parent
        while (parent !== null && parent !== undefined) {
          collapsed.delete(parent)
          parent = byId[parent] === undefined ? null : byId[parent].parent
        }
      }

      function isDesc(ancestorId, id) {
        let current = byId[id]
        while (current !== undefined && current.parent !== null && current.parent !== undefined) {
          if (current.parent === ancestorId) return true
          current = byId[current.parent]
        }
        return false
      }

      function countDesc(id) {
        let count = 0
        for (const child of childrenOf(id)) count += 1 + countDesc(child.id)
        return count
      }

      function leafProgress(id) {
        let done = 0
        let total = 0
        const walk = (node) => {
          const kids = childrenOf(node.id)
          if (kids.length === 0) {
            total += 1
            if (node.status === 'done') done += 1
          } else {
            for (const child of kids) walk(child)
          }
        }
        walk(byId[id])
        return [done, total]
      }

      const upCount = (id) => (byId[id] === undefined || byId[id].deps === undefined ? 0 : byId[id].deps.length)

      function downCount(id) {
        let count = 0
        for (const node of nodes) {
          if (node.deps === undefined) continue
          for (const dep of node.deps) if (dep === id) count += 1
        }
        return count
      }

      function visibleNodes() {
        const out = []
        const walk = (id) => {
          const node = byId[id]
          if (node === undefined) return
          out.push(node)
          for (const child of visibleChildren(id)) walk(child.id)
        }
        for (const node of roots) walk(node.id)
        return out
      }

      // ── AX（Task 7）：可视树顺序 / 依赖替代文本 / roving tabindex / aria-live ──
      /** 可视树顺序的 id 序列（折叠隐藏的子树已跳过；方向键与 roving 用）。 */
      function visibleOrder() {
        return visibleNodes().map(node => node.id)
      }

      /** 适配节点上的 `deps`（上游 id 列表）→ depends 边（`annotationFor` 的输入）。 */
      function dependencyEdges() {
        const list = []
        for (const node of nodes) {
          const deps = Array.isArray(node.deps) ? node.deps : []
          for (const dep of deps) {
            if (typeof dep === 'string' && dep !== '') list.push({ from: dep, to: node.id, type: 'depends' })
          }
        }
        return list
      }

      /** 节点替代文本：标题 · 类型 · 状态 · 依赖（边只用颜色/线型不可读）。 */
      function nodeAriaLabel(node, edges) {
        const kind = KIND[node.kind] || KIND_FALLBACK
        return [
          node.title,
          kind.label,
          statusLabel(node),
          annotationFor(node, edges, translate),
        ].join(' · ')
      }

      /** 节点内的 `.rel-text` sr-only 摘要（上游/下游计数，读屏可定位关系）。 */
      function nodeRelText(node, edges) {
        return `${annotationFor(node, edges, translate)} · ${translate('ax.relSummary', {
          up: String(upCount(node.id)),
          down: String(downCount(node.id)),
        })}`
      }

      /** 结点是否在可视树里（pos 只在 computeLayout 后存在）。 */
      function isVisibleNode(id) {
        return id !== null && id !== undefined && pos.get(id) !== undefined
      }

      /** 当前唯一 tabindex=0 的节点：roving 焦点 > 选中 > 可视树首个。 */
      function rovingTargetId() {
        if (rovingId !== null && byId[rovingId] !== undefined && isVisibleNode(rovingId)) return rovingId
        if (selected !== null && isVisibleNode(selected)) return selected
        const order = visibleOrder()
        return order.length === 0 ? null : order[0]
      }

      /**
       * 把 roving tabindex 刷到画布卡片上（render/renderSelection 收尾调用）。
       * 卡片内的动作按钮/折叠胶囊跟随同一 roving 目标：只有焦点卡片上的控件是 0，
       * 其余 -1（Tab 只在整棵树/焦点卡片控件之间走，不产生 200 份按钮的 Tab 停点）。
       */
      function applyRovingTabindex() {
        const target = rovingTargetId()
        for (const element of nodesEl.children) {
          const isTarget = element.dataset.id === target
          element.setAttribute('tabindex', isTarget ? '0' : '-1')
          for (const control of element.querySelectorAll('.actions button, [data-collapse]')) {
            control.setAttribute('tabindex', isTarget ? '0' : '-1')
          }
        }
      }

      /** aria-live 播报（清空再写，保证同一句重复播报也能触发）。 */
      function announce(text) {
        if (announcerEl === null) return
        const message = String(text === null || text === undefined ? '' : text)
        if (message === '') return
        try {
          announcerEl.textContent = ''
          announcerEl.textContent = message
        } catch {
          /* 播报失败不影响画布 */
        }
      }

      /** 焦点移到某个 treeitem（方向键移动；元素先有 tabindex=0 再 focus）。 */
      function focusNodeById(id) {
        if (id === null || id === undefined) return false
        const element = nodeElement(id)
        if (element === null) return false
        rovingId = id
        applyRovingTabindex()
        try {
          element.focus({ preventScroll: true })
        } catch {
          try { element.focus() } catch { return false }
        }
        return true
      }

      /** 选中变化播报：`已选中 <标题>（<状态>）`。 */
      function announceSelection(id) {
        const node = byId[id]
        if (node === undefined) return
        announce(translate('ax.selected', { title: node.title, status: statusLabel(node) }))
      }

      /**
       * 事件路径上离目标最近的「卡片内交互控件」（按钮/输入/可编辑/data-act/data-collapse）。
       * 命中时卡片 keydown 必须让位给原生控件（Task 7 修复轮：Enter/Space 激活按钮）。
       */
      function interactiveKeyOrigin(event) {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : []
        for (const entry of path) {
          if (!(entry instanceof Element)) continue
          if (entry === nodesEl) break
          const info = {
            tagName: entry.tagName,
            contentEditable: entry.isContentEditable === true,
            hasAct: typeof entry.hasAttribute === 'function' && entry.hasAttribute('data-act'),
            hasCollapse: typeof entry.hasAttribute === 'function' && entry.hasAttribute('data-collapse'),
          }
          if (isInteractiveKeyTarget(info)) return entry
        }
        return null
      }

      /** Shift+F10 / 右键菜单键 / M（无修饰）在焦点卡片上打开节点菜单。 */
      function isMenuShortcut(event) {
        if (event.key === 'ContextMenu') return true
        if (event.key === 'F10' && event.shiftKey === true) return true
        return (event.key === 'm' || event.key === 'M')
          && event.metaKey !== true && event.ctrlKey !== true
          && event.altKey !== true && event.shiftKey !== true
      }

      /** 在焦点卡片位置打开右键菜单（键盘路径；菜单 role=menu，焦点进第一项）。 */
      function openCardMenu(id) {
        const element = nodeElement(id)
        if (element === null) return false
        const rect = element.getBoundingClientRect()
        openMenu(rect.left + 10, rect.top + Math.min(Math.max(rect.height - 6, 10), 52), nodeMenu(id))
        return true
      }


      function computeLayout() {
        pos.clear()
        ownH.clear()
        subH.clear()
        const measure = (node) => {
          const kids = visibleChildren(node.id)
          const height = cardH.get(node.id) || (isContainer(node) ? CONT_H : LEAF_H)
          ownH.set(node.id, height)
          if (kids.length === 0) {
            subH.set(node.id, height)
            return height
          }
          let total = 0
          kids.forEach((child, index) => {
            total += measure(child)
            if (index < kids.length - 1) total += GAPY
          })
          subH.set(node.id, total)
          return total
        }
        const place = (node, x, top) => {
          const kids = visibleChildren(node.id)
          if (kids.length === 0) {
            pos.set(node.id, { x, y: top })
            return
          }
          let cursor = top
          for (const child of kids) {
            place(child, x + NW + GAPX, cursor)
            cursor += subH.get(child.id) + GAPY
          }
          const first = pos.get(kids[0].id)
          const last = pos.get(kids[kids.length - 1].id)
          const firstCenter = first.y + ownH.get(kids[0].id) / 2
          const lastCenter = last.y + ownH.get(kids[kids.length - 1].id) / 2
          pos.set(node.id, { x, y: (firstCenter + lastCenter) / 2 - ownH.get(node.id) / 2 })
        }
        let cursor = OY
        for (const node of roots) {
          measure(node)
          place(node, OX, cursor)
          cursor += (subH.get(node.id) || 0) + GAPY
        }
        for (const [id, offset] of offsets) {
          const point = pos.get(id)
          if (point !== undefined) pos.set(id, { x: point.x + offset.dx, y: point.y + offset.dy })
        }
      }

      // ── 节点渲染（原型 nodeHTML / metrics / badges）──
      function leafMetrics(node) {
        const items = canvasLeafMetricItems(node, upCount(node.id))
        // v0.5：按 item.tone 渲染（尝试=warn、停滞=warn、上次失败=err）；空 tone 不带多余空格。
        // 「上次驳回」的 value 可能是整段理由：长值加 `.long`（最多两行、省略号）并挂 title 显示全文，
        // 否则 nowrap 的 chip 会横向溢出 268px 卡片、被 .body 的 overflow:hidden 硬切。
        return items.map((item) => {
          const value = String(item.value)
          const long = value.length > 24
          const cls = `metric${item.tone === '' ? '' : ` ${item.tone}`}${long ? ' long' : ''}`
          const title = long ? ` title="${escapeCanvasHtml(value)}"` : ''
          return `<span class="${cls}"${title}>${escapeCanvasHtml(item.label)} <b>${escapeCanvasHtml(item.value)}</b></span>`
        }).join('')
      }

      function containerMetrics(node) {
        const [done, total] = leafProgress(node.id)
        let running = 0
        for (const entry of nodes) {
          if (entry.status !== 'running') continue
          if (isDesc(node.id, entry.id)) running += 1
        }
        const metrics = [
          `<span class="metric">子节点 <b>${String(countDesc(node.id))}</b></span>`,
          `<span class="metric ok">完成 <b>${String(done)}/${String(total)}</b></span>`,
        ]
        if (running > 0) metrics.push(`<span class="metric warn">运行 <b>${String(running)}</b></span>`)
        let stalled = 0
        let waiting = 0
        let reviewing = 0
        for (const entry of nodes) {
          if (!isDesc(node.id, entry.id)) continue
          if (entry.stalled === true) stalled += 1
          if (entry.hostStatus === 'awaiting-human' && entry.kind !== 'project' && entry.kind !== 'phase') waiting += 1
          if (entry.approving === true) reviewing += 1
        }
        if (stalled > 0) metrics.push(`<span class="metric warn">停滞 <b>${String(stalled)}</b></span>`)
        if (reviewing > 0) metrics.push(`<span class="metric warn">审批中 <b>${String(reviewing)}</b></span>`)
        if (waiting > 0) metrics.push(`<span class="metric err">待人工 <b>${String(waiting)}</b></span>`)
        const down = downCount(node.id)
        if (down > 0) metrics.push(`<span class="metric">下游 <b>${String(down)}</b></span>`)
        return metrics.join('')
      }

      function badgesHTML(node) {
        const badges = node.badges === undefined || node.badges === null ? [] : node.badges
        // 审批进行中（审批员子代理在审）≠ 待人工：前者出结论后自动继续，后者才需要用户动手。
        const waiting = node.approving === true
          ? '<span class="badge approving" title="审批员正在审这份计划；出结论后自动继续">自动审批中</span>'
          : node.hostStatus === 'awaiting-human'
            ? '<span class="badge gate" style="background:var(--red-soft);color:var(--red)" title="等待人工处理">待人工处理</span>'
            : ''
        return waiting + badges.map((badge) => {
          if (badge === 'frozen') return '<span class="badge lock" title="契约已冻结">契约冻结</span>'
          if (badge === 'gate') return '<span class="badge gate" title="需要人工门禁">门禁</span>'
          if (badge === 'human') return '<span class="badge human" title="只能由人推进">人工</span>'
          if (badge === 'wait') return '<span class="badge muted" title="等待依赖就绪">依赖未就绪</span>'
          if (badge === 'accepting') return '<span class="badge approving" title="第三层验收进行中">验收中</span>'
          if (badge === 'accept-rejected') return '<span class="badge gate" style="background:var(--red-soft);color:var(--red)" title="验收未通过，任务已打回">验收未通过</span>'
          return ''
        }).join('')
      }

      const KIND_FALLBACK = { label: '节点', icon: 'file', tone: 'slate' }
      const KIND = KIND_META
      const TONE = {
        slate: { bg: 'var(--slate-soft)', fg: 'var(--slate)' },
        violet: { bg: 'var(--violet-soft)', fg: 'var(--violet)' },
        blue: { bg: 'var(--blue-soft)', fg: 'var(--accent)' },
        green: { bg: 'var(--green-soft)', fg: 'var(--green)' },
        amber: { bg: 'var(--amber-soft)', fg: 'var(--amber)' },
        red: { bg: 'var(--red-soft)', fg: 'var(--red)' },
        accent: { bg: 'var(--blue-soft)', fg: 'var(--accent)' },
      }

      function nodeHTML(node, edges) {
        const kind = KIND[node.kind] || KIND_FALLBACK
        const tone = TONE[kind.tone] || TONE.slate
        const kids = childrenOf(node.id)
        const container = kids.length > 0
        const height = ownH.get(node.id) || (container ? CONT_H : LEAF_H)
        const [done, total] = container ? leafProgress(node.id) : [0, 0]
        const progress = container
          ? `<div class="progress"><div class="bar"><i style="width:${total ? String(Math.round(done / total * 100)) : '0'}%"></i></div><span class="num">${String(done)}/${String(total)}</span></div>`
          : ''
        // 原型 disabled/loading 两个演示态的 class / data-* / 动作行映射（与 shared 同款纯函数）。
        const presentation = canvasCardPresentation(node)
        // Task 7 修复轮：选中/焦点卡片的动作按钮进 Tab 顺序（其余卡片 -1），
        // 键盘用户 Tab 可从卡片进入「对话/详情」，Esc/← 回卡片（onNodesKeyDown 只处理卡片本身）。
        const isRoving = node.id === rovingTargetId()
        const actions = presentation.showActions
          ? `<div class="actions">
        <button class="act" data-act="chat" data-action="chat" data-id="${escapeCanvasHtml(node.id)}" tabindex="${isRoving ? '0' : '-1'}">${iconHtml('file')}对话</button>
        <button class="act" data-act="detail" data-action="detail" data-id="${escapeCanvasHtml(node.id)}" tabindex="${isRoving ? '0' : '-1'}">${iconHtml('eye')}详情</button>
      </div>`
          : ''
        const title = escapeCanvasHtml(node.title)
        const intent = escapeCanvasHtml(node.intent)
        const exec = node.exec === undefined || node.exec === null || node.exec === '' ? '未指定' : String(node.exec)
        const label = statusLabel(node)
        // Task 7：treeitem 语义。aria-level 用适配后的树深（根=1）；容器才有 aria-expanded；
        // roving tabindex 由 rovingTargetId() 决定（选中/焦点节点唯一 0，其余 -1）。
        const level = Number.isFinite(node.level) && node.level > 0 ? node.level : 1
        const aria = ariaForNode({
          id: node.id,
          children: kids.map(child => child.id),
          collapsed: collapsed.has(node.id),
        }, node.id === selected, level)
        const expandedAttr = aria['aria-expanded'] === undefined
          ? ''
          : ` aria-expanded="${aria['aria-expanded'] ? 'true' : 'false'}"`
        const siblings = node.parent === null || node.parent === undefined ? roots : childrenOf(node.parent)
        const posinset = Math.max(1, siblings.findIndex(entry => entry.id === node.id) + 1)
        const tabindex = isRoving ? '0' : '-1'
        const ariaLabel = escapeCanvasHtml(nodeAriaLabel(node, edges))
        const relText = escapeCanvasHtml(nodeRelText(node, edges))
        const collapsedNow = collapsed.has(node.id)
        const collapseLabel = collapsedNow
          ? translate('ax.expand', { title: node.title, count: String(countDesc(node.id)) })
          : translate('ax.collapse', { title: node.title, count: String(countDesc(node.id)) })
        const collapseTitle = collapsedNow ? '展开 ' + String(countDesc(node.id)) + ' 个节点' : '折叠'
        // v0.5：awaiting-human 用专属红点/红边框；stalled 是 running 的健康标志，不是独立终态。
        const visualStatus = node.approving === true
          ? 'approving'
          : node.hostStatus === 'awaiting-human' ? 'awaiting-human' : presentation.statusClass
        const stalledClass = node.stalled === true ? ' is-stalled' : ''
        return `<div class="node s-${escapeCanvasHtml(visualStatus)}${stalledClass}${presentation.isDisabled ? ' is-disabled' : ''}${presentation.isLoading ? ' is-loading' : ''}"
    data-id="${escapeCanvasHtml(node.id)}" data-node-id="${escapeCanvasHtml(node.id)}" data-kind="${escapeCanvasHtml(node.kind)}" data-cat="${escapeCanvasHtml(node.cat === undefined ? '' : node.cat)}" data-host-status="${escapeCanvasHtml(node.hostStatus === undefined ? '' : node.hostStatus)}" data-status="${escapeCanvasHtml(presentation.dataStatus)}" data-state="${escapeCanvasHtml(presentation.dataState)}" data-selected="false" data-rel=""
    role="${aria.role}" aria-level="${String(aria['aria-level'])}" aria-selected="false"${expandedAttr}
    aria-setsize="${String(siblings.length)}" aria-posinset="${String(posinset)}"
    aria-label="${ariaLabel}" tabindex="${tabindex}"${presentation.isDisabled ? ' aria-disabled="true"' : ''} style="height:${String(height)}px">
    <div class="body">
    <div class="row1">
      <span class="kindicon" style="background:${tone.bg};color:${tone.fg}">${iconHtml(kind.icon)}</span>
      <div class="tt">
        <div class="title">${title}</div>
        <div class="intent">${intent}</div>
      </div>
      <span class="dot"></span>
    </div>
    <div class="meta"><span>${escapeCanvasHtml(node.cat !== null && node.cat !== undefined && CAT_LABELS[node.cat] !== undefined ? kind.label + ' · ' + CAT_LABELS[node.cat] : kind.label)}</span><span class="sp">·</span><span>${escapeCanvasHtml(exec)}</span><span class="sp">·</span><span>${escapeCanvasHtml(label)}</span></div>
    ${progress}
    <div class="metrics">${container ? containerMetrics(node) : leafMetrics(node)}</div>
    <div class="foot"><div class="badges">${badgesHTML(node)}</div>${actions}</div>
    <span class="rel-text">${relText}</span>
    </div>
    ${container ? `<button class="collapse" data-collapse="${escapeCanvasHtml(node.id)}" tabindex="${isRoving ? '0' : '-1'}" aria-expanded="${collapsedNow ? 'false' : 'true'}" aria-label="${escapeCanvasHtml(collapseLabel)}" title="${escapeCanvasHtml(collapseTitle)}">${collapsedNow ? '+' + String(countDesc(node.id)) : '−'}</button>` : ''}
  </div>`
      }

      // ── 渲染（原型 render：布局 → 卡片 → 参考线 → 边 → 选中 → 小地图 → 过滤 → 量高）──
      /**
       * 重渲染前的画布焦点快照：卡片本身（`node`）、动作按钮（`act:chat|detail`）或
       * 折叠胶囊（`collapse`）。焦点不在画布内（面板输入框/菜单等）→ null。
       */
      function captureCanvasFocus() {
        const active = root.activeElement
        if (active === null || !(active instanceof Element)) return null
        const node = active.closest('.node')
        if (node === null) return null
        const nodeId = node.dataset.id
        if (typeof nodeId !== 'string' || nodeId === '') return null
        if (typeof active.hasAttribute === 'function' && active.hasAttribute('data-act')) {
          const act = typeof active.dataset === 'object' ? active.dataset.act : undefined
          return { nodeId, control: typeof act === 'string' && act !== '' ? `act:${act}` : 'node' }
        }
        if (typeof active.hasAttribute === 'function' && active.hasAttribute('data-collapse')) {
          return { nodeId, control: 'collapse' }
        }
        return { nodeId, control: 'node' }
      }

      /**
       * 重渲染后恢复焦点（zoom tier 切换 / locale refresh / setData 都会重建卡片 DOM）：
       * 节点还在 → 原卡片/原控件；节点被折叠或删除 → 可视树首个节点（`focusRestorePlan`）。
       */
      function restoreCanvasFocus(snapshot) {
        const plan = focusRestorePlan(snapshot, visibleOrder())
        if (plan === null) return
        rovingId = plan.nodeId
        applyRovingTabindex()
        if (plan.fallback === true || plan.control === 'node') {
          focusNodeById(plan.nodeId)
          return
        }
        const node = nodeElement(plan.nodeId)
        if (node === null) {
          focusNodeById(plan.nodeId)
          return
        }
        let target = null
        if (plan.control === 'collapse') target = node.querySelector('[data-collapse]')
        else if (plan.control.startsWith('act:')) target = node.querySelector(`[data-act="${plan.control.slice(4)}"]`)
        if (target === null || typeof target.focus !== 'function') {
          focusNodeById(plan.nodeId)
          return
        }
        try {
          target.focus({ preventScroll: true })
        } catch {
          try { target.focus() } catch { focusNodeById(plan.nodeId) }
        }
      }

      /** 对外 `render()`：捕获→重建→恢复焦点（内部递归收敛走 `renderOnce`，避免重复捕获）。 */
      function render() {
        if (destroyed) return
        const focusSnapshot = captureCanvasFocus()
        renderOnce()
        renderHumanReminder()
        restoreCanvasFocus(focusSnapshot)
      }

      function renderOnce() {
        if (destroyed) return
        renderPass = renderPass === undefined ? 1 : renderPass
        computeLayout()
        const visible = visibleNodes()
        const visibleSet = new Set(visible.map(node => node.id))
        const axEdges = dependencyEdges()
        nodesEl.innerHTML = visible.map(node => nodeHTML(node, axEdges)).join('')
        for (const element of nodesEl.children) {
          const point = pos.get(element.dataset.id)
          if (point === undefined) continue
          element.style.left = `${String(point.x)}px`
          element.style.top = `${String(point.y)}px`
        }
        // v0.5：不再画层级参考线/列标签；深度只决定树布局缩进，不再是语义
        // 边（父子实线 + depends 虚线 + echo 平行副本）
        const anchors = {}
        for (const node of visible) {
          const point = pos.get(node.id)
          if (point === undefined) continue
          const height = ownH.get(node.id) || LEAF_H
          anchors[node.id] = {
            l: { x: point.x, y: point.y + height / 2 },
            r: { x: point.x + NW, y: point.y + height / 2 },
          }
        }
        let paths = ''
        const edgePair = (id, cls, attrs, d) => `<path class="edge${cls}" data-edge="${id}" ${attrs} d="${d}"/><path class="edge echo" data-echo="${id}" d="${d}" transform="translate(0,3.2)"/>`
        for (const node of visible) {
          if (node.parent === null || node.parent === undefined || !visibleSet.has(node.parent)) continue
          const a = anchors[node.parent]
          const b = anchors[node.id]
          if (a === undefined || b === undefined) continue
          const mx = (a.r.x + b.l.x) / 2
          paths += edgePair('h:' + node.id, '', `data-child="${escapeCanvasHtml(node.id)}" data-parent="${escapeCanvasHtml(node.parent)}"`,
            `M${a.r.x} ${a.r.y} C${mx} ${a.r.y} ${mx} ${b.l.y} ${b.l.x} ${b.l.y}`)
        }
        if (showDeps) {
          for (const node of visible) {
            for (const dep of (node.deps || [])) {
              if (!visibleSet.has(dep)) continue
              if (anchors[dep] === undefined || anchors[node.id] === undefined) continue
              if (node.parent === dep) continue
              const a = anchors[dep].r
              const b = anchors[node.id].l
              const mx = (a.x + b.x) / 2
              paths += edgePair('d:' + dep + '>' + node.id, ' dep', `data-from="${escapeCanvasHtml(dep)}" data-to="${escapeCanvasHtml(node.id)}" marker-end="url(#arrow)"`,
                `M${a.x} ${a.y} C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`)
            }
          }
        }
        edgesEl.innerHTML = `<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 8 4 0 8Z" fill="var(--border-strong)"/></marker></defs>${paths}`
        renderSelection()
        renderMinimap()
        applyFilter()
        // 量高：`#nodes.measuring` 期间把动作行也算进去，测量后按内容撑高（原型同款，最多 4 轮）
        nodesEl.classList.add('measuring')
        let grew = false
        for (const element of nodesEl.children) {
          const id = element.dataset.id
          const body = element.querySelector('.body')
          if (body === null) continue
          const need = Math.ceil(body.scrollHeight) + 2
          if (need > (ownH.get(id) || 0) + 0.5) {
            cardH.set(id, need)
            grew = true
          }
        }
        nodesEl.classList.remove('measuring')
        if (grew && renderPass < 4) {
          renderPass += 1
          renderOnce()
          return
        }
        renderPass = 1
        measuredCards = { tier: 'normal', heights: Object.fromEntries(cardH) }
        if (typeof opts.onDiag === 'function') {
          let dependsEdges = 0
          for (const node of nodes) dependsEdges += (node.deps === undefined ? 0 : node.deps.length)
          opts.onDiag({
            nodes: visible.length,
            dependsEdges,
            // 用户 2026-12-06：最小缩放 45%，不再有低缩放精简档（节点内容始终可见）。
            tier: 'normal',
            cards: nodesEl.children.length,
            runState,
            lastNotice,
          })
        }
      }

      // ── 选择 / 关系高亮（原型 relationsOf + renderSelection）──
      function relationsOf(id) {
        const up = new Set()
        const down = new Set()
        const sib = new Set()
        const self = byId[id]
        if (self === undefined) return { up, down, sib }
        let current = self.parent
        while (current !== null && current !== undefined) {
          up.add(current)
          current = byId[current] === undefined ? null : byId[current].parent
        }
        for (const dep of (self.deps || [])) up.add(dep)
        for (const node of nodes) {
          for (const dep of (node.deps || [])) if (dep === id) down.add(node.id)
        }
        const walk = (parentId) => childrenOf(parentId).forEach((child) => {
          down.add(child.id)
          walk(child.id)
        })
        walk(id)
        const parent = self.parent
        if (parent !== null && parent !== undefined) {
          for (const child of childrenOf(parent)) if (child.id !== id) sib.add(child.id)
        }
        up.delete(id)
        down.delete(id)
        sib.delete(id)
        return { up, down, sib }
      }

      function paintEdge(main, up, down, dim) {
        main.classList.toggle('up', up)
        main.classList.toggle('down', down)
        main.classList.toggle('dim', dim)
        main.dataset.rel = up ? 'up' : down ? 'down' : dim ? 'dim' : ''
        // 不用属性选择器拼 id（host 的节点 id 是自由字符串，可能含引号/反斜杠）。
        let echo = null
        if (main.dataset.edge !== undefined) {
          for (const candidate of edgesEl.querySelectorAll('.edge.echo')) {
            if (candidate.dataset.echo === main.dataset.edge) {
              echo = candidate
              break
            }
          }
        }
        if (echo !== null) {
          echo.classList.toggle('on', down)
          echo.classList.toggle('down', down)
          echo.dataset.rel = down ? 'down' : ''
        }
      }

      function nodeElement(id) {
        for (const element of nodesEl.children) {
          if (element.dataset.id === id) return element
        }
        return null
      }

      function renderSelection() {
        const allNodes = [...nodesEl.children]
        if (selected === null) {
          for (const element of allNodes) {
            element.classList.remove('sel', 'rel-up', 'rel-down', 'rel-sib', 'rel-dim')
            element.dataset.selected = 'false'
            element.dataset.rel = ''
            element.setAttribute('aria-selected', 'false')
            element.setAttribute('data-state', element.classList.contains('is-disabled')
              ? 'disabled'
              : element.classList.contains('is-loading') ? 'loading' : 'default')
          }
          for (const edge of edgesEl.querySelectorAll('.edge[data-edge]')) paintEdge(edge, false, false, false)
          applyRovingTabindex()
          return
        }
        const relation = relationsOf(selected)
        for (const element of allNodes) {
          const id = element.dataset.id
          const isSel = id === selected
          const isUp = relation.up.has(id)
          const isDown = relation.down.has(id)
          const isSib = relation.sib.has(id)
          element.classList.toggle('sel', isSel)
          element.classList.toggle('rel-up', isUp && !isSel)
          element.classList.toggle('rel-down', isDown && !isSel && !isUp)
          element.classList.toggle('rel-sib', isSib && !isSel && !isUp && !isDown)
          element.classList.toggle('rel-dim', !isSel && !isUp && !isDown && !isSib)
          element.dataset.selected = isSel ? 'true' : 'false'
          element.dataset.rel = isSel ? 'self' : isUp ? 'up' : isDown ? 'down' : isSib ? 'sib' : 'dim'
          element.setAttribute('aria-selected', isSel ? 'true' : 'false')
          element.setAttribute('data-state', element.classList.contains('is-disabled')
            ? 'disabled'
            : element.classList.contains('is-loading')
              ? 'loading'
              : isSel ? 'focused' : 'default')
        }
        for (const edge of edgesEl.querySelectorAll('.edge[data-child]')) {
          const child = edge.dataset.child
          const parent = edge.dataset.parent
          const isUp = relation.up.has(child) || (child === selected && relation.up.has(parent))
          const isDown = relation.down.has(child)
          paintEdge(edge, isUp, isDown && !isUp, !isUp && !isDown)
        }
        for (const edge of edgesEl.querySelectorAll('.edge[data-from]')) {
          const from = edge.dataset.from
          const to = edge.dataset.to
          const hit = (from === selected) || (to === selected)
            || relation.up.has(from) || relation.up.has(to)
            || relation.down.has(from) || relation.down.has(to)
          paintEdge(edge, to === selected || relation.up.has(to), from === selected || relation.down.has(from), !hit)
        }
        applyFilter()
        applyRovingTabindex()
      }

      function applyFilter() {
        const active = filterMode !== 'all' || query !== ''
        for (const element of nodesEl.children) {
          const node = byId[element.dataset.id]
          if (node === undefined) continue
          let ok = true
          if (filterMode === 'running') ok = node.status === 'running'
          if (filterMode === 'ready') ok = node.status === 'ready'
          if (filterMode === 'blocked') ok = node.approving !== true && (node.status === 'blocked' || node.status === 'stale' || node.hostStatus === 'awaiting-human' || node.stalled === true)
          if (filterMode === 'done') ok = node.status === 'done'
          if (query !== '') {
            ok = ok && ((node.title || '').toLowerCase().includes(query)
              || node.id.includes(query)
              || (node.intent || '').toLowerCase().includes(query))
          }
          // Task 6e：选中节点自身与 up/down/sib 关系节点不参与淡化——关系高亮优先于
          // 搜索/筛选的「未命中」淡化（用户：淡化加强但不能影响选中与关系节点）。
          const related = element.classList.contains('sel')
            || element.classList.contains('rel-up')
            || element.classList.contains('rel-down')
            || element.classList.contains('rel-sib')
          element.classList.toggle('dim', active && !ok && !related)
        }
      }

      // ── 视图变换 / 小地图（原型 applyView / fitAll / renderMinimap）──
      function applyView() {
        if (destroyed) return
        world.style.transform = `translate(${String(view.x)}px,${String(view.y)}px) scale(${String(view.k)})`
        if (zoomLabelEl !== null) zoomLabelEl.textContent = `${String(Math.round(view.k * 100))}%`
        renderMinimapView()
      }

      function treeBounds() {
        const visible = visibleNodes()
        let minX = 1e9
        let minY = 1e9
        let maxX = -1e9
        let maxY = -1e9
        for (const node of visible) {
          const point = pos.get(node.id)
          if (point === undefined) continue
          const height = ownH.get(node.id) || LEAF_H
          minX = Math.min(minX, point.x)
          minY = Math.min(minY, point.y)
          maxX = Math.max(maxX, point.x + NW)
          maxY = Math.max(maxY, point.y + height)
        }
        return { minX, minY, maxX, maxY }
      }

      function viewportRect() {
        return viewport.getBoundingClientRect()
      }

      function fitAll() {
        const perfStarted = canvasPerfNow()
        const bounds = treeBounds()
        if (bounds.minX === 1e9) return false
        const rect = viewportRect()
        if (rect.width < 80 || rect.height < 80) return false
        const padL = 30
        const padT = 100
        const padB = 150
        const padR = panelVisible ? 430 : 30
        const availW = Math.max(240, rect.width - padL - padR)
        const availH = Math.max(240, rect.height - padT - padB)
        const k = Math.min(1.05, Math.max(ZOOM_MIN, Math.min(availW / (bounds.maxX - bounds.minX), availH / (bounds.maxY - bounds.minY))))
        view.k = k
        view.x = padL + (availW - (bounds.maxX - bounds.minX) * k) / 2 - bounds.minX * k
        view.y = padT + (availH - (bounds.maxY - bounds.minY) * k) / 2 - bounds.minY * k
        reportCanvasPerf('fit', perfStarted, { width: Math.round(rect.width), height: Math.round(rect.height) })
        applyView()
        hasFit = true
        return true
      }

      /**
       * 原型 `initialView`（首屏视图，与 `fitAll` 不同）：进入画布固定缩到最小缩放 45%
       * （用户 2026-12-06），再把整棵可见树在画布可用区内**水平 + 垂直居中**。
       * 右侧面板打开时可用区 = 视口减去面板宽度，内容不会被面板压住。
       */
      function initialView() {
        const bounds = treeBounds()
        if (bounds.minX === 1e9) return false
        const rect = viewportRect()
        if (rect.width < 80 || rect.height < 80) return false
        const perfStarted = canvasPerfNow()
        const areaW = Math.max(240, rect.width - (panelVisible ? 430 : 0))
        const contentW = Math.max(1, bounds.maxX - bounds.minX)
        const contentH = Math.max(1, bounds.maxY - bounds.minY)
        // 用户 2026-12-06：进入画布先缩小到 45%（= ZOOM_MIN），再按整树居中。
        const k = ZOOM_MIN
        view.k = k
        view.x = areaW / 2 - (bounds.minX + contentW / 2) * k
        view.y = rect.height / 2 - (bounds.minY + contentH / 2) * k
        applyView()
        reportCanvasPerf('initial-view', perfStarted, { width: Math.round(rect.width), height: Math.round(rect.height) })
        hasFit = true
        return true
      }

      /**
       * 把指定节点移到画布中心并短暂高亮——**不改变选中**、不触发面板切换。
       * 详情「关联需求」tag 用它定位承载节点（用户 2026-12-03：是聚焦，不是选中）。
       *
       * @param {string} id 节点 id
       * @returns {boolean} false = 节点不存在
       */
      function centerOn(id) {
        if (id === null || id === undefined) return false
        const point = pos.get(id)
        if (point === undefined) return false
        const rect = viewportRect()
        const k = Math.max(view.k, 0.85)
        const availW = rect.width - 24 - (panelVisible ? 430 : 24)
        view.k = k
        view.x = 24 + (availW - NW * k) / 2 - point.x * k
        view.y = rect.height / 2 - (point.y + (ownH.get(id) || LEAF_H) / 2) * k
        applyView()
        // 用户 2026-12-03 修正：选中的卡片也播放聚焦效果（统一柔光晕）。
        const element = nodeElement(id)
        if (element !== null) {
          element.classList.remove('locate')
          // 重新触发动画（连续定位同一节点时也能看到脉冲）。
          void element.offsetWidth
          element.classList.add('locate')
          if (locateTimer !== null) clearTimeout(locateTimer)
          locateTimer = setTimeout(() => {
            locateTimer = null
            const current = nodeElement(id)
            if (current !== null) current.classList.remove('locate')
          }, 1700)
        }
        return true
      }

      function focusSelected() {
        if (selected === null) return
        centerOn(selected)
      }

      function zoomAt(factor, cx, cy) {
        const nextK = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, view.k * factor))
        if (nextK === view.k) return
        let centerX = cx
        let centerY = cy
        if (centerX === undefined || centerY === undefined) {
          const rect = viewportRect()
          centerX = rect.width / 2
          centerY = rect.height / 2
        }
        view.x = centerX - (centerX - view.x) * (nextK / view.k)
        view.y = centerY - (centerY - view.y) * (nextK / view.k)
        view.k = nextK
        applyView()
      }

      function renderMinimap() {
        const bounds = treeBounds()
        if (bounds.minX === 1e9) {
          if (mmNodesEl !== null) mmNodesEl.innerHTML = ''
          mmBounds = null
          return
        }
        const width = (minimapEl === null ? 0 : minimapEl.clientWidth) || 184
        const height = (minimapEl === null ? 0 : minimapEl.clientHeight) || 118
        const pad = 10
        mmScale = Math.min((width - pad * 2) / (bounds.maxX - bounds.minX), (height - pad * 2) / (bounds.maxY - bounds.minY))
        mmBounds = bounds
        if (mmNodesEl === null) return
        const visible = visibleNodes()
        mmNodesEl.innerHTML = visible.map((node) => {
          const point = pos.get(node.id)
          if (point === undefined) return ''
          const nodeHeight = ownH.get(node.id) || LEAF_H
          const color = node.approving === true ? 'var(--amber)'
            : node.hostStatus === 'awaiting-human' ? 'var(--red)'
            : node.stalled === true ? 'var(--amber)'
              : node.status === 'running' ? 'var(--accent)'
                : node.status === 'done' ? 'var(--green)'
                  : node.status === 'blocked' ? 'var(--red)'
                    : node.status === 'stale' ? 'var(--amber)'
                      : 'var(--text-3)'
          return `<i class="mm-node" data-node-id="${escapeCanvasHtml(node.id)}" role="button" aria-label="${escapeCanvasHtml(node.title)}" style="left:${String(pad + (point.x - bounds.minX) * mmScale)}px;top:${String(pad + (point.y - bounds.minY) * mmScale)}px;width:${String(Math.max(2, NW * mmScale))}px;height:${String(Math.max(2, nodeHeight * mmScale))}px;background:${color}"></i>`
        }).join('')
        renderMinimapView()
      }

      function renderMinimapView() {
        if (mmBounds === null || mmViewEl === null) return
        const width = (minimapEl === null ? 0 : minimapEl.clientWidth) || 184
        const height = (minimapEl === null ? 0 : minimapEl.clientHeight) || 118
        const pad = 10
        const rect = viewportRect()
        const wx = -view.x / view.k
        const wy = -view.y / view.k
        const ww = rect.width / view.k
        const wh = rect.height / view.k
        const innerW = width - pad * 2
        const innerH = height - pad * 2
        const x = pad + (wx - mmBounds.minX) * mmScale
        const y = pad + (wy - mmBounds.minY) * mmScale
        let vw = Math.max(8, ww * mmScale)
        let vh = Math.max(8, wh * mmScale)
        const left = Math.min(Math.max(x, pad), pad + innerW - 8)
        const top = Math.min(Math.max(y, pad), pad + innerH - 8)
        vw = Math.min(vw, pad + innerW - left)
        vh = Math.min(vh, pad + innerH - top)
        mmViewEl.style.left = `${String(left)}px`
        mmViewEl.style.top = `${String(top)}px`
        mmViewEl.style.width = `${String(vw)}px`
        mmViewEl.style.height = `${String(vh)}px`
      }

      function jumpToMinimap(event) {
        if (mmBounds === null || minimapEl === null) return
        const rect = minimapEl.getBoundingClientRect()
        const pad = 10
        const viewportSize = viewportRect()
        const wx = mmBounds.minX + (event.clientX - rect.left - pad) / mmScale
        const wy = mmBounds.minY + (event.clientY - rect.top - pad) / mmScale
        view.x = viewportSize.width / 2 - wx * view.k
        view.y = viewportSize.height / 2 - wy * view.k
        applyView()
      }

      // ── 选中 / 对话 / 详情（桥接给父层；不在 shadow 里维护面板）──
      /**
       * 选中节点。
       *
       * @param {string} id 节点 id
       * @param {'chat'|'detail'} [tab] 面板目标 tab
       * @param {{focus?: boolean}} [options] `focus:false` = 只改选中/roving，不抢焦点
       *   （spec §11.16 `select(id, tab, opts)` 的焦点语义；面板内跳转/自动化用）
       * @returns {{ok: boolean, nodeId?: string, code?: string}}
       */
      function select(id, tab, options) {
        if (id === null || id === undefined || byId[id] === undefined) return { ok: false, code: 'not-found' }
        const focus = !(options !== null && options !== undefined
          && typeof options === 'object' && options.focus === false)
        const changed = selected !== id
        selected = id
        // Task 7：roving tabindex 目标跟随选中；renderSelection 会把它刷成唯一 tabindex=0。
        rovingId = id
        renderSelection()
        const element = nodeElement(id)
        if (focus && element !== null) {
          try {
            element.focus({ preventScroll: true })
          } catch {
            try { element.focus() } catch { /* 忽略焦点异常 */ }
          }
        }
        if (changed) announceSelection(id)
        if (tab === 'chat') {
          if (typeof opts.onOpenChat === 'function') opts.onOpenChat(id)
        } else if (tab === 'detail') {
          if (typeof opts.onDetail === 'function') opts.onDetail(id)
        } else if (typeof opts.onSelect === 'function') {
          opts.onSelect(id)
        }
        return { ok: true, nodeId: id }
      }

      function clearSelection() {
        if (selected === null && rovingId === null) return { ok: true }
        selected = null
        // 清选中后 roving 焦点回到可视树首个节点（spec：清选中 blur，Tab 再从树首进入）。
        rovingId = null
        for (const element of nodesEl.children) {
          if (element.classList.contains('node') && root.activeElement === element) {
            try {
              element.blur()
            } catch {
              /* 忽略 */
            }
          }
        }
        renderSelection()
        announce(translate('ax.cleared'))
        if (typeof opts.onDeselect === 'function') opts.onDeselect()
        return { ok: true }
      }

      function toggleCollapse(id) {
        const wasCollapsed = collapsed.has(id)
        const focusedBefore = rovingId
        if (wasCollapsed) collapsed.delete(id)
        else collapsed.add(id)
        if (!wasCollapsed && selected !== null && isDesc(id, selected)) select(id)
        const node = byId[id]
        const title = node === undefined ? id : node.title
        render()
        // 折叠/展开会重建卡片 DOM：把焦点放回该节点（被折叠隐藏则回到它自己）。
        const target = focusedBefore !== null && focusedBefore !== id && isVisibleNode(focusedBefore)
          ? focusedBefore
          : id
        rovingId = target
        applyRovingTabindex()
        focusNodeById(target)
        announce(wasCollapsed
          ? translate('ax.expanded', { title })
          : translate('ax.collapsed', { title }))
      }

      // ── 覆盖层提示 / 右键菜单 / 快捷键浮层 / 工具栏动作（原型 v0.4 行为）──
      /**
       * 统一提示入口（Task 6d）：优先走 `opts.onNotice` → 主面板 React 的 light DOM toast
       * （`data-orch-toast`，2.6s，z-index 高于面板，一定可见）；没有宿主回调时（harness /
       * 无 React 层）才退回 shadow 内的原型 `.overlay-notice`，避免任何动作静默。
       *
       * @param {string} text 用户可读提示
       */
      /** P6-04：上报画布人工操作（opts.onUiAction → 主面板 → 宿主日志）。 */
      function reportUiAction(action, detail) {
        if (typeof opts.onUiAction !== 'function') return
        try { opts.onUiAction(action, detail === undefined ? null : detail) } catch { /* 日志失败不影响 UI */ }
      }

      // P5-04：画布真实数据的耗时埋点（只写宿主审计日志 ui.log，失败静默）。
      const canvasPerfNow = () => (typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now())
      function reportCanvasPerf(kind, startedAt, extra) {
        try {
          const ms = Math.round((canvasPerfNow() - startedAt) * 10) / 10
          const nodeCount = Array.isArray(nodes) ? nodes.length : 0
          reportUiAction('canvas:perf', { detail: { kind, ms, nodes: nodeCount, k: Math.round(view.k * 100) / 100, ...(extra ?? {}) } })
        } catch { /* 计时失败不影响 UI */ }
      }

      function showOverlayNotice(text) {
        const message = String(text === null || text === undefined ? '' : text)
        if (message === '') return
        lastNotice = message
        // Task 7：同一句提示也写进画布 shadow 内的 aria-live 播报器（与 React toast 同源）。
        announce(message)
        if (typeof opts.onNotice === 'function') {
          try {
            opts.onNotice(message)
          } catch (error) {
            pushDiagError('notice', error)
          }
          return
        }
        if (overlayNoticeEl === null) return
        overlayNoticeEl.textContent = message
        overlayNoticeEl.classList.add('show')
        if (noticeTimer !== null) clearTimeout(noticeTimer)
        noticeTimer = setTimeout(() => {
          noticeTimer = null
          if (overlayNoticeEl !== null) overlayNoticeEl.classList.remove('show')
        }, 2600)
      }

      /** 把运行态同步到项目卡 modechip（文案 / 状态色 / tooltip）。 */
      function renderModeChip() {
        if (modeChipEl === null) return
        const chip = nextCanvasRunState(runState, 'noop').modechip
        modeChipEl.textContent = ''
        const dot = document.createElement('span')
        dot.className = 'live'
        modeChipEl.appendChild(dot)
        modeChipEl.appendChild(document.createTextNode(chip.label))
        modeChipEl.classList.toggle('ok', chip.tone === 'ok')
        modeChipEl.classList.toggle('warn', chip.tone === 'warn')
        modeChipEl.classList.toggle('danger', chip.tone === 'danger')
        modeChipEl.classList.toggle('done', chip.tone === 'done')
        // 受阻时把「几个节点」写进 tooltip：用户点开卡片就知道该重试谁。
        // 口径与卡片统计一致（交付叶子级），避免 tooltip 说 3、统计说 2。
        const blockedCount = runState === 'blocked' ? canvasProjectSummary(nodes).blocked : 0
        modeChipEl.title = blockedCount > 0
          ? `${String(blockedCount)} 个节点受阻：引擎在运行但没有可派发的活。修复后点「重试」，或停止项目收口`
          : chip.title
        modeChipEl.dataset.runState = runState
      }

      /** 同步引擎（或宿主快照）给出的运行态；只改 chip，不写状态机。 */
      function setRunState(state) {
        const nextState = state === 'paused' || state === 'stopped' || state === 'idle' || state === 'done' || state === 'blocked'
          ? state
          : 'live'
        if (nextState === runState) return
        runState = nextState
        renderModeChip()
        renderEngineRunButton()
      }

      /**
       * 项目终态（done）不再接受启停：暂停/停止按钮置灰，
       * 避免把「已完成」项目点成 paused（引擎仍会写库）。
       */
      function renderEngineStopButtons() {
        const terminal = runState === 'done'
        for (const action of ['pause', 'stop']) {
          const button = q(`.line3 .tbtn[data-action="${action}"]`)
          if (button === null) continue
          button.disabled = terminal
          if (terminal) button.title = '项目已完成：无需暂停/停止'
          else button.removeAttribute('title')
        }
      }

      /** 引擎运行态 → 「启动引擎 / 继续 / 引擎运行中 / 已完成」按钮（P3-14 补漏的启动入口）。 */
      function renderEngineRunButton() {
        renderEngineStopButtons()
        const button = q('#engineRunBtn')
        if (button === null) return
        if (runState === 'done') {
          button.textContent = '已完成'
          button.dataset.action = 'none'
          button.disabled = true
          button.title = '项目已完成（质量门禁通过）：无需启动引擎'
          return
        }
        if (engineRunning === true && (runState === 'live' || runState === 'blocked')) {
          button.textContent = '引擎运行中'
          button.dataset.action = 'none'
          button.disabled = true
          // 受阻时引擎确实还在跑（只是没活可派），别把按钮文案写回「启动引擎」。
          button.title = runState === 'blocked'
            ? '引擎在运行，但没有可派发的节点：修复受阻节点后点「重试」'
            : '引擎正在运行'
          return
        }
        button.disabled = false
        if (runState === 'paused' || runState === 'stopped') {
          button.textContent = '继续'
          button.dataset.action = 'resume'
          button.title = '继续派发（恢复引擎）'
          return
        }
        button.textContent = '启动引擎'
        button.dataset.action = 'start'
        button.title = '启动执行引擎'
      }

      /** 宿主快照 → 引擎运行态（决定启动/继续按钮文案）。 */
      function setEngineRunning(flag) {
        const next = flag === true
        if (next === engineRunning) return
        engineRunning = next
        renderEngineRunButton()
      }

      /**
       * 项目卡暂停/停止：P3-14 起优先交给宿主引擎动作（`POST /engine`），
       * 失败/未装配时退回本地状态机（至少可见，不静默）。
       */
      async function applyRunAction(action) {
        // 终态兜底：按钮已禁用；万一手动触发，也不要把「已完成」项目打回 paused/live。
        if (runState === 'done') {
          showOverlayNotice('项目已完成（质量门禁通过），无需再启动、暂停或停止引擎')
          return
        }
        if (typeof opts.onEngineAction === 'function') {
          showOverlayNotice(action === 'pause'
            ? '正在暂停引擎…'
            : action === 'stop'
              ? '正在停止引擎…'
              : action === 'start'
                ? '正在启动引擎…'
                : '正在恢复引擎…')
          let result
          try {
            result = await opts.onEngineAction({ action, current: runState })
          } catch {
            result = { ok: false, message: '引擎动作失败' }
          }
          if (result === null || result === undefined || result.ok !== true) {
            showOverlayNotice((result !== null && typeof result === 'object' && typeof result.message === 'string')
              ? result.message
              : '引擎动作失败')
            return
          }
          if (typeof result.runState === 'string') setRunState(result.runState)
          showOverlayNotice(typeof result.notice === 'string' && result.notice !== '' ? result.notice : '已提交')
          return
        }
        const next = nextCanvasRunState(runState, action)
        if (!next.changed) {
          showOverlayNotice(next.notice || '当前状态没有变化')
          return
        }
        runState = next.state
        renderModeChip()
        showOverlayNotice(next.notice)
      }

      function hideMenu() {
        if (ctxMenuEl !== null) ctxMenuEl.style.display = 'none'
        menuItems = []
        const returnTo = menuReturnFocus
        menuReturnFocus = null
        if (returnTo !== null && typeof returnTo.focus === 'function') {
          try { returnTo.focus() } catch { /* 忽略焦点异常 */ }
        }
      }

      /** 原型 `openMenu`：菜单 DOM 每次重建；点击委托在 shadowRoot 上（回调查 `menuItems`）。 */
      function openMenu(x, y, items) {
        if (ctxMenuEl === null) return
        menuItems = items
        menuReturnFocus = root.activeElement instanceof Element ? root.activeElement : null
        ctxMenuEl.innerHTML = items.map((item) => item.sep
          ? '<div class="sep"></div>'
          : `<button type="button" role="menuitem" data-key="${escapeCanvasHtml(item.key)}">${item.icon || ''}<span>${escapeCanvasHtml(item.label)}</span></button>`).join('')
        ctxMenuEl.style.display = 'block'
        ctxMenuEl.style.left = `${String(Math.min(x, window.innerWidth - 210))}px`
        ctxMenuEl.style.top = `${String(Math.min(y, window.innerHeight - ctxMenuEl.offsetHeight - 12))}px`
        // 菜单是 role=menu：打开后焦点进第一项，Esc/点空白关闭时还原到打开前元素。
        const firstItem = ctxMenuEl.querySelector('button[role="menuitem"]')
        if (firstItem !== null) {
          try { firstItem.focus() } catch { /* 忽略焦点异常 */ }
        }
      }

      /**
       * 右键菜单键盘（Task 7 修复轮）：↑↓/Home/End 在菜单项间移动（首尾循环），
       * Enter/Space 走按钮原生 click（点击委托触发对应动作），Esc 关闭并把焦点还给打开前的卡片。
       */
      const onMenuKeyDown = (event) => {
        if (ctxMenuEl === null || ctxMenuEl.style.display === 'none') return
        if (event.isComposing === true) return
        const items = [...ctxMenuEl.querySelectorAll('button[role="menuitem"]')]
        if (items.length === 0) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          hideMenu()
          return
        }
        if (event.key === 'Tab') {
          hideMenu()
          return
        }
        const current = items.indexOf(root.activeElement)
        const next = nextMenuIndex(current, event.key, items.length)
        if (next === -1) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          event.stopPropagation()
          items[next].focus()
        }
      }

      function nodeMenu(id) {
        const node = byId[id]
        const container = node !== undefined && isContainer(node)
        return [
          { key: 'chat', label: '对话', icon: iconHtml('file'), run: () => select(id, 'chat') },
          { key: 'detail', label: '详情', icon: iconHtml('eye'), run: () => select(id, 'detail') },
          { key: 'focus', label: '居中此节点', icon: iconHtml('layout'), run: () => { select(id); focusSelectedWithNotice() } },
          { sep: true },
          { key: 'collapse', label: container ? (collapsed.has(id) ? '展开子树' : '折叠子树') : '没有子节点', icon: iconHtml('layers'), run: () => { if (container) toggleCollapse(id); else showOverlayNotice('该节点没有子节点，无法折叠/展开') } },
          { key: 'reset', label: '重置位置', icon: iconHtml('grid'), run: () => { offsets.delete(id); render(); showOverlayNotice('已重置该节点位置') } },
        ]
      }

      function canvasMenu() {
        return [
          { key: 'fit', label: '适应画面', icon: iconHtml('layout'), run: fitAllWithNotice },
          { key: 'focus', label: '居中选中节点', icon: iconHtml('eye'), run: focusSelectedWithNotice },
          { key: 'tidy', label: '整理布局', icon: iconHtml('grid'), run: tidyLayout },
          { sep: true },
          { key: 'deps', label: showDeps ? '隐藏关联线' : '显示关联线', icon: iconHtml('link'), run: toggleDeps },
          { key: 'grid', label: showGrid ? '隐藏网格' : '显示网格', icon: iconHtml('grid'), run: toggleGrid },
        ]
      }

      function showShortcuts() {
        if (shortcutsEl === null) return
        shortcutsReturnFocus = root.activeElement instanceof Element ? root.activeElement : null
        shortcutsEl.classList.add('show')
        // 原型 `.shortcuts{z-index:95}` 盖在面板（40）之上；shadow 内容受宿主层叠上下文限制，
        // 打开时把画布宿主抬到面板之上，关闭后恢复（Open 期间画布即模态背景）。
        if (hostElement !== null && hostElement !== undefined) hostElement.style.zIndex = '60'
      }

      function hideShortcuts() {
        if (shortcutsEl === null) return
        shortcutsEl.classList.remove('show')
        if (hostElement !== null && hostElement !== undefined) hostElement.style.zIndex = ''
        const returnTo = shortcutsReturnFocus
        shortcutsReturnFocus = null
        if (returnTo !== null && typeof returnTo.focus === 'function') {
          try { returnTo.focus() } catch { /* 忽略焦点异常 */ }
        }
      }

      /** 原型 Esc 级联的前两级：先收快捷键浮层、再收右键菜单；返回「是否消费了 Esc」。 */
      function hideTransient() {
        if (shortcutsEl !== null && shortcutsEl.classList.contains('show')) {
          hideShortcuts()
          return true
        }
        if (ctxMenuEl !== null && ctxMenuEl.style.display !== 'none') {
          hideMenu()
          return true
        }
        return false
      }

      /** 「适应画面」：真实重算视图 + toast（缩放到 180% 时视图变化容易被忽略）。 */
      function fitAllWithNotice() {
        if (fitAll() === false) {
          showOverlayNotice('画布还没有可适应的节点')
          return
        }
        showOverlayNotice(`已适应画面（${String(Math.round(view.k * 100))}%）`)
      }

      /** 「居中选中节点」：没有选中（或位置未知）时给出可见提示，而不是静默 no-op。 */
      function focusSelectedWithNotice() {
        if (selected === null) {
          showOverlayNotice('先选中一个节点再居中')
          return
        }
        if (pos.get(selected) === undefined) {
          showOverlayNotice('选中节点不在当前视图，无法居中')
          return
        }
        focusSelected()
        showOverlayNotice('已居中选中节点')
      }

      /** 「整理布局」：清掉手拖偏移并重新适应画面（原型 tidyBtn 同款 = offsets.clear + fit）。 */
      function tidyLayout() {
        const moved = offsets.size
        offsets.clear()
        render()
        fitAll()
        showOverlayNotice(moved === 0
          ? '已整理布局（没有手动拖动的节点）'
          : `已整理布局（复位 ${String(moved)} 个手动拖动的节点）`)
      }

      function toggleGrid() {
        showGrid = !showGrid
        const button = q('#gridBtn')
        if (button !== null) button.classList.toggle('on', showGrid)
        world.classList.toggle('no-grid', !showGrid)
        showOverlayNotice(showGrid ? '已显示网格' : '已隐藏网格')
      }

      function toggleDeps() {
        showDeps = !showDeps
        const button = q('#depBtn')
        if (button !== null) button.classList.toggle('on', showDeps)
        render()
        showOverlayNotice(showDeps ? '已显示关联线' : '已隐藏关联线')
      }

      function collapseAllNodes() {
        let count = 0
        for (const node of nodes) {
          if (!isContainer(node)) continue
          count += 1
          collapsed.add(node.id)
        }
        render()
        showOverlayNotice(count === 0 ? '没有可折叠的容器节点' : `已折叠全部 ${String(count)} 个容器`)
      }

      function expandAllNodes() {
        collapsed.clear()
        render()
        showOverlayNotice('已展开全部节点')
      }

      function toggleTheme() {
        const result = toggleHostTheme()
        // 主题服务写入后立即同步 shadow 的 data-theme（视觉变化不等 async 主题广播）。
        if (hostElement !== null && hostElement !== undefined) hostElement.setAttribute('data-theme', result.theme)
        if (result.source === 'host') {
          showOverlayNotice(`已切换为${result.theme === 'dark' ? '深色' : '浅色'}主题`)
        } else {
          showOverlayNotice(`宿主主题服务未就绪：画布已切换为${result.theme === 'dark' ? '深色' : '浅色'}（仅本画布）`)
        }
        render()
      }

      function refreshAll() {
        hideMenu()
        hideShortcuts()
        clearSelection()
        showOverlayNotice('正在重新读取项目与节点…')
        if (typeof opts.onRefresh === 'function') opts.onRefresh()
      }

      // ── 交互：平移 / 缩放 / 节点拖拽 / 点击（原型同款）──
      let dragging = false
      let dragStart = null
      let panMoved = false

      const onViewportPointerDown = (event) => {
        if (event.target.closest('.node') !== null) return
        if (event.button !== 0) return
        dragging = true
        panMoved = false
        viewport.classList.add('dragging')
        dragStart = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y }
        try {
          viewport.setPointerCapture(event.pointerId)
        } catch {
          /* 忽略 */
        }
      }
      const onViewportPointerMove = (event) => {
        if (!dragging || dragStart === null) return
        if (Math.abs(event.clientX - dragStart.x) + Math.abs(event.clientY - dragStart.y) > 3) panMoved = true
        view.x = dragStart.vx + (event.clientX - dragStart.x)
        view.y = dragStart.vy + (event.clientY - dragStart.y)
        applyView()
      }
      const onViewportPointerUp = () => {
        const clickedBlank = dragging && !panMoved
        dragging = false
        viewport.classList.remove('dragging')
        if (clickedBlank) clearSelection()
      }
      const onViewportWheel = (event) => {
        event.preventDefault()
        if (event.ctrlKey || event.metaKey) {
          const rect = viewportRect()
          zoomAt(Math.exp(-event.deltaY * 0.0022), event.clientX - rect.left, event.clientY - rect.top)
          return
        }
        view.x -= event.deltaX
        view.y -= event.deltaY
        applyView()
      }

      let nodeDrag = null
      const onNodesPointerDown = (event) => {
        if (event.target.closest('[data-act],[data-collapse]') !== null) return
        if (event.button !== 0) return
        const element = event.target.closest('.node')
        if (element === null) return
        if (element.classList.contains('is-disabled') || element.classList.contains('is-loading')) return
        const base = offsets.get(element.dataset.id) || { dx: 0, dy: 0 }
        nodeDrag = { id: element.dataset.id, sx: event.clientX, sy: event.clientY, base, moved: false }
        event.preventDefault()
      }
      const onWindowPointerMove = (event) => {
        if (nodeDrag === null) return
        if (event.buttons === 0) {
          nodeDrag = null
          return
        }
        const dx = (event.clientX - nodeDrag.sx) / view.k
        const dy = (event.clientY - nodeDrag.sy) / view.k
        if (!nodeDrag.moved && Math.abs(dx * view.k) + Math.abs(dy * view.k) <= 3) return
        nodeDrag.moved = true
        offsets.set(nodeDrag.id, { dx: nodeDrag.base.dx + dx, dy: nodeDrag.base.dy + dy })
        render()
      }
      const onWindowPointerUp = () => { nodeDrag = null }

      /**
       * 树内键盘（spec §11.17 / 计划 Task 7）：
       *   ArrowDown/Up 按可视树顺序移动（折叠子树跳过、首尾循环），Home/End 首/末；
       *   ArrowLeft 折叠容器（已折叠 → 去父节点），ArrowRight 展开容器（已展开 → 进首个子节点）；
       *   Enter/Space 选中节点（打开面板由选中驱动）。Tab 只进出整棵树（每节点内部控件
       *   tabindex=-1，靠方向键/鼠标操作）。
       */
      /**
       * 树内键盘（spec §11.17 / 计划 Task 7，含修复轮）：
       *   - 卡片本身：Enter/Space 选中；ArrowDown/Up/Home/End 按可视树移动；Left/Right 折叠/父·子；
       *     Shift+F10 / 菜单键 / M 打开卡片菜单（菜单↑↓移动、Enter 触发、Esc 关闭回卡片）；
       *   - 卡片内交互控件（动作按钮/折叠胶囊/输入框）：Enter/Space 等**交还原生**，不 preventDefault；
       *     只有 Esc/← 回卡片（`treeKeyIntent` 统一裁决，交互控件未被抢事件）。
       */
      const onNodesKeyDown = (event) => {
        if (event.isComposing === true) return
        const element = event.target.closest('.node')
        if (element === null) return
        const id = element.dataset.id
        const node = byId[id]
        if (node === undefined) return
        const origin = interactiveKeyOrigin(event)
        const intent = treeKeyIntent(event.key, origin !== null)
        if (intent.preventDefault) event.preventDefault()
        if (intent.stopPropagation) event.stopPropagation()
        if (intent.action === 'native') return
        if (intent.action === 'focus-card') {
          focusNodeById(id)
          return
        }
        if (intent.action === 'none') return
        if (intent.action === 'menu') {
          if (!isMenuShortcut(event)) return
          event.preventDefault()
          event.stopPropagation()
          openCardMenu(id)
          return
        }
        if (intent.action === 'select') {
          select(id)
          return
        }
        // navigate
        const container = isContainer(node)
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          const next = nextFocusId(id, event.key, visibleOrder())
          if (next !== undefined) focusNodeById(next)
          return
        }
        if (event.key === 'ArrowLeft') {
          if (container && !collapsed.has(id)) {
            toggleCollapse(id)
          } else if (node.parent !== null && node.parent !== undefined) {
            focusNodeById(node.parent)
          }
          return
        }
        if (event.key === 'ArrowRight') {
          if (container && collapsed.has(id)) {
            toggleCollapse(id)
          } else if (container) {
            const child = childrenOf(id)[0]
            if (child !== undefined) focusNodeById(child.id)
          }
        }
      }
      const onNodesDblClick = (event) => {
        const element = event.target.closest('.node')
        if (element !== null) select(element.dataset.id, 'chat')
      }
      const onViewportContextMenu = (event) => {
        event.preventDefault()
        const target = event.target instanceof Element ? event.target : null
        const element = target === null ? null : target.closest('.node')
        if (element !== null) openMenu(event.clientX, event.clientY, nodeMenu(element.dataset.id))
        else openMenu(event.clientX, event.clientY, canvasMenu())
      }

      // ── 工具栏 / 搜索 / 筛选（原型同款，数据换成真实节点）──
      const onSearchInput = () => {
        query = (searchEl === null ? '' : searchEl.value).trim().toLowerCase()
        applyFilter()
      }
      const onSearchKeyDown = (event) => {
        if (event.key !== 'Enter') return
        const value = (event.target.value || '').trim().toLowerCase()
        if (value === '') return
        const hits = nodes.filter((node) => (node.title || '').toLowerCase().includes(value)
          || node.id.includes(value)
          || (node.intent || '').toLowerCase().includes(value))
        if (hits.length === 0) {
          showOverlayNotice(`没有匹配「${value}」的节点`)
          return
        }
        const current = hits.findIndex((node) => node.id === selected)
        const hit = hits[(current + 1) % hits.length]
        expandAncestors(hit.id)
        render()
        select(hit.id)
        focusSelected()
      }

      /**
       * 点击委托（原型关键：`render()` 会重建卡片，监听必须挂在 shadowRoot 上才能覆盖新增元素）：
       * 菜单项 → 节点动作 → data-action → id 控件 → 小地图 → 筛选 → 卡片。
       */
      const onRootClick = (event) => {
        const target = event.target instanceof Element ? event.target : null
        if (target === null) return
        // 右键菜单项（菜单 DOM 每次重建，回调按 key 从 menuItems 里查）
        const menuButton = target.closest('#ctxMenu button[data-key]')
        if (menuButton !== null) {
          const key = menuButton.dataset.key
          const item = menuItems.find((entry) => entry.key === key)
          hideMenu()
          if (item !== undefined && typeof item.run === 'function') item.run()
          return
        }
        if (ctxMenuEl !== null && ctxMenuEl.style.display !== 'none') hideMenu()
        // v0.5：待人工强提醒横幅 → 定位第一个待人工节点
        if (target.closest('#orchHumanBanner') !== null) {
          focusFirstWaiting()
          return
        }
        // 快捷键浮层：点「知道了」/点背景关闭，浮层内其它点击不穿透
        if (shortcutsEl !== null && shortcutsEl.classList.contains('show')) {
          if (target.closest('#scClose') !== null || target === shortcutsEl) {
            hideShortcuts()
            return
          }
          if (target.closest('#shortcuts') !== null) return
        }
        if (target.closest('#shortcutBtn') !== null) {
          showShortcuts()
          return
        }
        const collapse = target.closest('[data-collapse]')
        if (collapse !== null) {
          toggleCollapse(collapse.dataset.collapse)
          return
        }
        const act = target.closest('[data-act]')
        if (act !== null) {
          reportUiAction('canvas:node-action', { target: { kind: 'node', nodeId: act.dataset.id }, detail: { act: act.dataset.act } })
          select(act.dataset.id, act.dataset.act === 'chat' ? 'chat' : 'detail')
          return
        }
        const actionElement = target.closest('[data-action]')
        if (actionElement !== null) {
          const action = actionElement.dataset.action
          reportUiAction(`canvas:${action}`, null)
          if (action === 'close-overlay') {
            if (typeof opts.onCloseOverlay === 'function') opts.onCloseOverlay()
            return
          }
          if (action === 'pause' || action === 'stop' || action === 'start' || action === 'resume') {
            applyRunAction(action)
            return
          }
          if (action === 'fit') {
            fitAllWithNotice()
            return
          }
          if (action === 'tidy') {
            tidyLayout()
            return
          }
        }
        const button = target.closest('button')
        if (button !== null) {
          if (button.id !== undefined && button.id !== '') reportUiAction(`canvas:${button.id}`, null)
          switch (button.id) {
            case 'gridBtn': toggleGrid(); return
            case 'depBtn': toggleDeps(); return
            case 'collapseAllBtn': collapseAllNodes(); return
            case 'expandAllBtn': expandAllNodes(); return
            case 'themeBtn': toggleTheme(); return
            case 'refreshBtn': refreshAll(); return
            case 'zoomIn': zoomAt(1.15); return
            case 'zoomOut': zoomAt(1 / 1.15); return
            case 'focusBtn': focusSelectedWithNotice(); return
            case 'fitBtn':
            case 'fitBtn2': fitAllWithNotice(); return
            case 'tidyBtn': tidyLayout(); return
            case 'shortcutBtn': showShortcuts(); return
            case 'scClose': hideShortcuts(); return
            default: break
          }
        }
        const minimapHit = target.closest('#minimap [data-node-id]')
        if (minimapHit !== null) {
          reportUiAction('canvas:minimap-node', { target: { kind: 'node', nodeId: minimapHit.dataset.nodeId } })
          select(minimapHit.dataset.nodeId)
          return
        }
        const chip = target.closest('#filters [data-f]')
        if (chip !== null) {
          reportUiAction('canvas:filter', { detail: { filter: chip.dataset.f } })
          filterMode = chip.dataset.f
          for (const entry of filterEls) entry.classList.toggle('on', entry === chip)
          applyFilter()
          return
        }
        const element = target.closest('.node')
        if (element !== null) {
          reportUiAction('canvas:select-node', { target: { kind: 'node', nodeId: element.dataset.id } })
          select(element.dataset.id)
        }
      }

      // 小地图：pointerdown/拖动导航（点选节点在 onRootClick 委托里）。
      if (minimapEl !== null) {
        minimapEl.addEventListener('pointerdown', (event) => {
          jumpToMinimap(event)
          const move = (next) => jumpToMinimap(next)
          const up = () => {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', up)
          }
          window.addEventListener('pointermove', move)
          window.addEventListener('pointerup', up)
        })
      }

      // 键盘：只在焦点位于画布 shadow 内时生效，避免抢面板输入框 / React 的 O、Esc。
      // Esc 前两级（快捷键浮层、右键菜单）在画布内消费，其余级联交给 React（Task 5 行为）。
      const onRootKeyDown = (event) => {
        if (event.isComposing === true) return
        const path = typeof event.composedPath === 'function' ? event.composedPath() : []
        const origin = path[0] instanceof Element ? path[0] : event.target
        const typing = origin instanceof Element && (
          origin.tagName === 'INPUT' || origin.tagName === 'TEXTAREA'
          || origin.tagName === 'SELECT' || origin.isContentEditable === true)
        if (typing) return
        if (event.key === 'Escape') {
          if (hideTransient()) {
            event.preventDefault()
            event.stopPropagation()
          }
          return
        }
        if (event.key === '?') {
          event.preventDefault()
          event.stopPropagation()
          showShortcuts()
          return
        }
        if (event.key === '0') { fitAllWithNotice(); return }
        if (event.key === 'f' || event.key === 'F') { focusSelectedWithNotice(); return }
        if (event.key === '+' || event.key === '=') { zoomAt(1.15); return }
        if (event.key === '-') { zoomAt(1 / 1.15); return }
        if (event.key === '/') {
          event.preventDefault()
          if (searchEl !== null) searchEl.focus()
          showOverlayNotice('搜索：输入关键词后按 ⏎ 定位节点')
          return
        }
        if (event.key === 'e' || event.key === 'E') {
          if (selected === null || byId[selected] === undefined) {
            showOverlayNotice('先选中一个容器节点再折叠/展开')
            return
          }
          if (!isContainer(byId[selected])) {
            showOverlayNotice('选中节点没有子节点，无法折叠/展开')
            return
          }
          toggleCollapse(selected)
        }
      }

      // 事件挂载
      viewport.addEventListener('pointerdown', onViewportPointerDown)
      viewport.addEventListener('pointermove', onViewportPointerMove)
      viewport.addEventListener('pointerup', onViewportPointerUp)
      viewport.addEventListener('wheel', onViewportWheel, { passive: false })
      viewport.addEventListener('contextmenu', onViewportContextMenu)
      nodesEl.addEventListener('pointerdown', onNodesPointerDown)
      nodesEl.addEventListener('keydown', onNodesKeyDown)
      nodesEl.addEventListener('dblclick', onNodesDblClick)
      window.addEventListener('pointermove', onWindowPointerMove)
      window.addEventListener('pointerup', onWindowPointerUp)
      window.addEventListener('pointercancel', onWindowPointerUp)
      window.addEventListener('blur', onWindowPointerUp)
      root.addEventListener('click', onRootClick)
      root.addEventListener('keydown', onRootKeyDown)
      if (ctxMenuEl !== null) ctxMenuEl.addEventListener('keydown', onMenuKeyDown)
      if (searchEl !== null) {
        searchEl.addEventListener('input', onSearchInput)
        searchEl.addEventListener('keydown', onSearchKeyDown)
      }

      let resizeObserver = null
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => {
          renderMinimapView()
          if (!hasFit) initialView()
        })
        resizeObserver.observe(viewport)
      } else {
        window.addEventListener('resize', renderMinimapView)
      }

      // ── 对外 API ──
      function setData(next) {
        if (next === lastData) return
        const perfStarted = canvasPerfNow()
        lastData = next
        const graph = next === null || typeof next !== 'object' ? {} : next
        project = graph.project === undefined ? null : graph.project
        nodes = Array.isArray(graph.nodes) ? graph.nodes : []
        byId = Object.create(null)
        for (const node of nodes) byId[node.id] = node
        roots = nodes.filter((node) => node.parent === null || node.parent === undefined)
        // 原型 mock 用 `collapsed: Set([...])` 表达初始折叠；host `node.collapsed` → 首次渲染播种。
        if (!collapsedSeeded) {
          collapsedSeeded = true
          for (const node of nodes) {
            if (node.collapsed === true) collapsed.add(node.id)
          }
        }
        if (selected !== null && byId[selected] === undefined) selected = null
        if (rovingId !== null && byId[rovingId] === undefined) rovingId = null
        renderStats()
        // modechip 的 tooltip 带「几个节点受阻」：数据变了即使运行态没变也要刷新。
        renderModeChip()
        render()
        if (!hasFit && !initialView() && frameId === null) {
          // 宿主还没布局出尺寸（隐藏/首帧）：下一帧或 ResizeObserver 再 initialView。
          frameId = requestAnimationFrame(() => {
            frameId = null
            if (!destroyed) initialView()
          })
        }
        reportCanvasPerf('set-data', perfStarted)
      }

      function setSelected(id) {
        const next = id === null || id === undefined || byId[id] === undefined ? null : id
        if (next === selected) return
        selected = next
        // roving tabindex 跟随外部选中（画布点击/面板/DX select）；不强行抢焦点，只改 tabindex。
        rovingId = next
        renderSelection()
      }

      function setPanelVisible(visible) {
        panelVisible = visible === true
      }

      /**
       * 卡片几何快照（`window.orchestratorUI.measure()` 用）：世界坐标 + 卡片宽高。
       * `x/y` 是 `#world` 内坐标（缩放前），`zoom` 是当前视图缩放；`bounds` 是整树包围盒。
       */
      function getCardGeometry() {
        const cards = []
        for (const element of nodesEl.children) {
          const id = element.dataset.id
          const point = pos.get(id)
          if (point === undefined) continue
          cards.push({
            id,
            x: point.x,
            y: point.y,
            w: NW,
            h: ownH.get(id) || element.offsetHeight || LEAF_H,
          })
        }
        let bounds = null
        if (cards.length > 0) {
          let minX = Infinity
          let minY = Infinity
          let maxX = -Infinity
          let maxY = -Infinity
          for (const card of cards) {
            minX = Math.min(minX, card.x)
            minY = Math.min(minY, card.y)
            maxX = Math.max(maxX, card.x + card.w)
            maxY = Math.max(maxY, card.y + card.h)
          }
          bounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
        }
        return { counted: cards.length, zoom: view.k, cards, bounds }
      }

      /**
       * 树快照（DX `getNodes()`）：适配节点的稳定字段浅拷贝，不含会话 id。
       */
      function getNodesSnapshot() {
        return nodes.map(node => ({
          id: node.id,
          parent: node.parent,
          kind: node.kind,
          title: node.title,
          status: node.status,
          statusText: node.statusText,
          exec: node.exec,
          level: node.level,
          system: node.system === true,
          collapsed: collapsed.has(node.id) || node.collapsed === true,
          deps: Array.isArray(node.deps) ? [...node.deps] : [],
          badges: Array.isArray(node.badges) ? [...node.badges] : [],
        }))
      }

      /**
       * 单节点三轴快照（DX `getNodeState(id)`）：state/selected/rel 读当前 DOM（与视觉同源），
       * 再补层级/折叠/是否有子节点；未知 id → null。
       */
      function getNodeStateSnapshot(id) {
        if (typeof id !== 'string' || id === '') return null
        const node = byId[id]
        if (node === undefined) return null
        const element = nodeElement(id)
        return {
          id,
          state: element === null ? null : element.getAttribute('data-state'),
          selected: element !== null && element.getAttribute('data-selected') === 'true',
          rel: element === null ? null : element.getAttribute('data-rel'),
          level: Number.isFinite(node.level) ? node.level : null,
          collapsed: collapsed.has(id) || node.collapsed === true,
          hasChildren: isContainer(node),
        }
      }

      function getPerfSnapshot() {
        const cards = [...nodesEl.children].map((element) => {
          const attrs = {}
          for (const name of ['data-node-id', 'data-kind', 'data-status', 'data-state', 'data-selected', 'data-rel']) {
            attrs[name] = element.getAttribute(name)
          }
          const body = element.querySelector('.body')
          return {
            id: element.dataset.id,
            isContainer: element.querySelector('[data-act="collapse"]') !== null,
            height: element.offsetHeight,
            bodyScrollHeight: body === null ? 0 : Math.ceil(body.scrollHeight),
            styleHeight: element.style.height,
            attrs,
          }
        })
        return {
          cards,
          tier: 'normal',
          transform: world.style.transform,
          measuring: nodesEl.classList.contains('measuring'),
          measuredCards,
        }
      }

      function destroy() {
        destroyed = true
        if (locateTimer !== null) clearTimeout(locateTimer)
        locateTimer = null
        if (frameId !== null) cancelAnimationFrame(frameId)
        frameId = null
        if (resizeObserver !== null) resizeObserver.disconnect()
        resizeObserver = null
        viewport.removeEventListener('pointerdown', onViewportPointerDown)
        viewport.removeEventListener('pointermove', onViewportPointerMove)
        viewport.removeEventListener('pointerup', onViewportPointerUp)
        viewport.removeEventListener('wheel', onViewportWheel)
        viewport.removeEventListener('contextmenu', onViewportContextMenu)
        nodesEl.removeEventListener('pointerdown', onNodesPointerDown)
        nodesEl.removeEventListener('keydown', onNodesKeyDown)
        nodesEl.removeEventListener('dblclick', onNodesDblClick)
        window.removeEventListener('pointermove', onWindowPointerMove)
        window.removeEventListener('pointerup', onWindowPointerUp)
        window.removeEventListener('pointercancel', onWindowPointerUp)
        window.removeEventListener('blur', onWindowPointerUp)
        window.removeEventListener('resize', renderMinimapView)
        root.removeEventListener('click', onRootClick)
        root.removeEventListener('keydown', onRootKeyDown)
        if (ctxMenuEl !== null) ctxMenuEl.removeEventListener('keydown', onMenuKeyDown)
        if (noticeTimer !== null) clearTimeout(noticeTimer)
        noticeTimer = null
        if (searchEl !== null) {
          searchEl.removeEventListener('input', onSearchInput)
          searchEl.removeEventListener('keydown', onSearchKeyDown)
        }
        root.innerHTML = ''
      }

      // 先同步面板可见性，再 setData：首屏 initialView 要按「面板是否占用右侧」算居中区。
      if (opts.panelVisible !== undefined) setPanelVisible(opts.panelVisible)
      setData(opts.data)
      renderModeChip()
      if (opts.selected !== undefined) setSelected(opts.selected)

      return {
        setData,
        setSelected,
        setPanelVisible,
        select,
        clearSelection,
        toggleCollapse,
        fit: fitAll,
        focus: focusSelected,
        center: centerOn,
        initialView,
        zoomBy: (factor) => zoomAt(factor),
        getView: () => ({ ...view }),
        getSelected: () => selected,
        /** 运行态：live / idle / paused / stopped / done（引擎与项目终态真实写入）。 */
        getRunState: () => runState,
        /** 宿主快照 → modechip（引擎 start/pause/stop 后由 React 层调用）。 */
        setRunState,
        /** 宿主快照 → 启动/继续按钮（P3-14 补漏的引擎启动入口）。 */
        setEngineRunning,
        getEngineRunning: () => engineRunning,
        /** 最近一次 toast 文案（空字符串 = 还没有提示过）。 */
        getLastNotice: () => lastNotice,
        /** 当前 roving tabindex 焦点节点 id（AX 复测用）。 */
        getFocusId: () => rovingId,
        /** 卡片几何（`window.orchestratorUI.measure()` 的数据源）。 */
        getCardGeometry,
        /** 树快照（`window.orchestratorUI.getNodes()` 的数据源）。 */
        getNodes: getNodesSnapshot,
        /** 单节点三轴（`window.orchestratorUI.getNodeState(id)` 的数据源）。 */
        getNodeState: getNodeStateSnapshot,
        /**
         * locale 变化后重渲染：重写 shadow 内静态 AX 标签（tree/menu/dialog）并重建卡片
         * （节点 aria-label / 折叠按钮文案来自字典）。
         */
        refresh() {
          applyStaticAriaLabels()
          render()
        },
        /** 原型 `?` 快捷键浮层（light DOM 的 React 全局键盘也调这个）。 */
        showShortcuts,
        /** 原型 Esc 级联前两级（浮层/菜单）；React 的全局 Esc 先问画布是否消费。 */
        hideTransient,
        getPerfSnapshot,
        destroy,
      }
    }

