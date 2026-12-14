    // ───────────────────────── P2.5：全局项目总览（不依赖 on-screen 会话）─────────────────────────
    // 编排台是公共功能：进入项目只依赖项目自己的 cwd，不要求先打开某个工作区会话。
    // 项目列表由 host 的 `/projects` 返回（跨工作区），新建项目显式选择工作区目录。

    const PROJECT_STATUS_META = Object.freeze({
      planning: { key: 'hub.status.planning', tone: 'slate' },
      'awaiting-approval': { key: 'hub.status.awaitingApproval', tone: 'amber' },
      'awaiting-final-review': { key: 'hub.status.awaitingFinalReview', tone: 'amber' },
      running: { key: 'hub.status.running', tone: 'green' },
      idle: { key: 'hub.status.idle', tone: 'amber' },
      paused: { key: 'hub.status.paused', tone: 'amber' },
      stopped: { key: 'hub.status.stopped', tone: 'red' },
      done: { key: 'hub.status.done', tone: 'accent' },
      // 引擎在跑，但已经派不出任何活（全部剩余节点受阻）：不能沿用绿色的「运行中」。
      blocked: { key: 'hub.status.blocked', tone: 'red' },
    })

    /**
     * P5-07：总览卡与画布共用运行态 —— 项目 running 但引擎没跑时显示「待启动」，
     * 避免同一个项目在总览「运行中」、在画布「待启动」。
     */
    function projectStatusMeta(status, runtime) {
      if (status === 'running' && (runtime === null || runtime === undefined || runtime.engineRunning !== true)) {
        return PROJECT_STATUS_META.idle
      }
      if (status === 'paused' && runtime !== null && runtime !== undefined && runtime.stopped === true) {
        return PROJECT_STATUS_META.stopped
      }
      // 总览与画布同口径（宿主侧用同一个 shared 判据算 runtime.stalled）：
      // 引擎在跑却已经派不出任何活、且有受阻节点 → 受阻，不能沿用绿色「运行中」。
      if (status === 'running' && runtime !== null && runtime !== undefined && runtime.stalled === true) {
        return PROJECT_STATUS_META.blocked
      }
      return PROJECT_STATUS_META[status] ?? { key: 'hub.status.planning', tone: 'slate' }
    }

    function formatProjectTime(timestamp) {
      if (!Number.isFinite(timestamp)) return ''
      try {
        return new Date(timestamp).toLocaleString(undefined, {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
        })
      } catch {
        return ''
      }
    }

    function projectCounts(project) {
      const counts = project !== null && typeof project === 'object' && project.counts !== null && typeof project.counts === 'object'
        ? project.counts
        : {}
      const number = (value) => (Number.isFinite(value) ? value : 0)
      return {
        nodes: number(counts.nodes),
        done: number(counts.done),
        running: number(counts.running),
        ready: number(counts.ready),
        awaitingHuman: number(counts.awaitingHuman),
        blocked: number(counts.blocked),
      }
    }

    function countsOfNodes(nodes) {
      const counts = { nodes: 0, done: 0, running: 0, ready: 0, awaitingHuman: 0, blocked: 0 }
      for (const node of Array.isArray(nodes) ? nodes : []) {
        if (node === null || typeof node !== 'object') continue
        counts.nodes += 1
        if (node.status === 'done') counts.done += 1
        else if (node.status === 'running') counts.running += 1
        else if (node.status === 'ready') counts.ready += 1
        else if (node.status === 'awaiting-human') counts.awaitingHuman += 1
        else if (node.status === 'blocked' || node.status === 'failed' || node.status === 'stale') counts.blocked += 1
      }
      return counts
    }

    function groupProjects(projects, workspaces) {
      const groups = new Map()
      const order = []
      for (const workspace of workspaces) {
        if (workspace === null || typeof workspace !== 'object' || typeof workspace.path !== 'string') continue
        if (!groups.has(workspace.path)) {
          groups.set(workspace.path, { workspace, projects: [] })
          order.push(workspace.path)
        }
      }
      for (const project of projects) {
        if (project === null || typeof project !== 'object' || typeof project.cwd !== 'string') continue
        if (!groups.has(project.cwd)) {
          groups.set(project.cwd, { workspace: null, projects: [] })
          order.push(project.cwd)
        }
        groups.get(project.cwd).projects.push(project)
      }
      return order.map(path => groups.get(path)).filter(group => group.projects.length > 0)
    }

    // ── 执行配置（P7）：新建与编辑项目共用一套字段，避免只能走 agent 工具 ──
    // 默认推荐值：隔离工作区 + 合并队列 + 质量门禁；用户可在新建项目时直接改。
    const DEFAULT_EXECUTION_SETTINGS = Object.freeze({
      isolateWorktrees: true,
      mergeQueue: true,
      qualityGate: true,
      maxWorkers: 10,
      integrationChecks: [],
      qualityThresholds: {},
    })
    const THRESHOLD_FIELDS = Object.freeze([
      ['minEvidenceCoverage', 'hub.thresholdEvidence', '0.90'],
      ['maxStaleEvidenceRate', 'hub.thresholdStale', '0.20'],
      ['maxAuditRejectRate', 'hub.thresholdAudit', '0.10'],
      ['maxIntegrationFailureRate', 'hub.thresholdIntegration', '0.20'],
      ['minAutoAcceptanceConfidence', 'hub.thresholdConfidence', '0.90'],
    ])

    /** 把项目记录里的 settings 归一成表单状态（缺省值 = 关闭，避免篡改旧项目行为）。 */
    function settingsFromProject(project) {
      const stored = project !== null && typeof project === 'object'
        && project.settings !== null && typeof project.settings === 'object' && !Array.isArray(project.settings)
        ? project.settings
        : {}
      const thresholds = stored.qualityThresholds !== null && typeof stored.qualityThresholds === 'object'
        && !Array.isArray(stored.qualityThresholds) ? stored.qualityThresholds : {}
      return {
        isolateWorktrees: stored.isolateWorktrees === true,
        mergeQueue: stored.mergeQueue === true,
        qualityGate: stored.qualityGate === true,
        // 旧项目的 1–3 也按新最小值展示（保存时会被规范成 5–100）。
        maxWorkers: Number.isInteger(stored.maxWorkers)
          ? Math.min(100, Math.max(5, stored.maxWorkers)) : 10,
        integrationChecks: Array.isArray(stored.integrationChecks)
          ? stored.integrationChecks.filter((item) => typeof item === 'string' && item.trim() !== '')
          : [],
        qualityThresholds: { ...thresholds },
      }
    }

    /** 表单状态 → 提交给 host 的 settings（空值不提交，交给默认阈值）。 */
    function settingsPayload(settings) {
      const source = settings !== null && typeof settings === 'object' ? settings : DEFAULT_EXECUTION_SETTINGS
      const integrationChecks = (Array.isArray(source.integrationChecks) ? source.integrationChecks : [])
        .map((item) => String(item).trim()).filter((item) => item !== '')
      const qualityThresholds = {}
      for (const [key] of THRESHOLD_FIELDS) {
        const value = source.qualityThresholds === null || typeof source.qualityThresholds !== 'object'
          ? undefined : source.qualityThresholds[key]
        if (Number.isFinite(value)) qualityThresholds[key] = value
      }
      // 总是提交受管键（空数组/空对象也要提交）：编辑时用户清空集成检查或阈值，
      // patch 必须能覆盖旧值，而不是因为「没带这个键」被合并逻辑保留。
      return {
        isolateWorktrees: source.isolateWorktrees === true,
        mergeQueue: source.mergeQueue === true,
        qualityGate: source.qualityGate === true,
        maxWorkers: Number.isInteger(source.maxWorkers) ? Math.min(100, Math.max(5, source.maxWorkers)) : 10,
        integrationChecks,
        qualityThresholds,
      }
    }

    /** 联动：合并队列依赖隔离工作区；关隔离则关合并。 */
    function updateExecutionSetting(settings, patch) {
      const next = { ...settings, ...patch }
      if (next.mergeQueue === true && next.isolateWorktrees !== true) next.isolateWorktrees = true
      if (next.isolateWorktrees !== true) next.mergeQueue = false
      return next
    }

    /** 执行配置字段（新建/编辑共用）。 */
    function ExecutionSettingsFields({ settings, disabled, onChange }) {
      const set = (patch) => { onChange(updateExecutionSetting(settings, patch)) }
      const checksText = Array.isArray(settings.integrationChecks) ? settings.integrationChecks.join('\n') : ''
      const thresholds = settings.qualityThresholds !== null && typeof settings.qualityThresholds === 'object'
        ? settings.qualityThresholds : {}
      const checkbox = (key, labelKey, hintKey) => h('label', { className: 'orch-check' },
        h('input', {
          type: 'checkbox',
          checked: settings[key] === true,
          disabled,
          onChange: (event) => { set({ [key]: event.target.checked }) },
        }),
        h('span', null,
          h('strong', null, t(labelKey)),
          h('small', null, t(hintKey))))
      return h('div', { className: 'orch-settings', 'data-orch-settings': 'fields' },
        h('div', { className: 'orch-settings-title' }, t('hub.execSettings')),
        h('div', { className: 'orch-note' }, t('hub.execHint')),
        checkbox('isolateWorktrees', 'hub.isolate', 'hub.isolateHint'),
        checkbox('mergeQueue', 'hub.mergeQueue', 'hub.mergeQueueHint'),
        checkbox('qualityGate', 'hub.qualityGate', 'hub.qualityGateHint'),
        h('div', { className: 'orch-field' },
          h('label', null, t('hub.workers')),
          h('input', {
            type: 'number',
            min: 5,
            max: 100,
            step: 1,
            required: true,
            value: settings.maxWorkers === '' ? '' : String(settings.maxWorkers),
            disabled,
            onChange: (event) => {
              const raw = event.target.value
              if (raw === '') { set({ maxWorkers: '' }); return }
              const value = Number(raw)
              if (Number.isInteger(value)) set({ maxWorkers: value })
            },
          }),
          h('small', { className: 'orch-field-hint' }, t('hub.workersHint'))),
        h('details', { className: 'orch-advanced' },
          h('summary', null, t('hub.advanced')),
          h('div', { className: 'orch-field' },
            h('label', null, t('hub.integrationChecks')),
            h('textarea', {
              rows: 3,
              value: checksText,
              disabled,
              placeholder: 'node scripts/verify-project.mjs',
              onChange: (event) => { set({ integrationChecks: event.target.value.split('\n') }) },
            })),
          h('div', { className: 'orch-field' },
            h('label', null, t('hub.thresholds')),
            h('div', { className: 'orch-threshold-grid' }, THRESHOLD_FIELDS.map(([key, labelKey, placeholder]) => h('label', {
              key,
              className: 'orch-threshold',
            },
            h('span', null, t(labelKey)),
            h('input', {
              type: 'number',
              min: 0,
              max: 1,
              step: 0.05,
              value: Number.isFinite(thresholds[key]) ? String(thresholds[key]) : '',
              placeholder,
              disabled,
              onChange: (event) => {
                const raw = event.target.value
                const next = { ...thresholds }
                if (raw === '') delete next[key]
                else {
                  const value = Number(raw)
                  if (Number.isFinite(value)) next[key] = value
                }
                set({ qualityThresholds: next })
              },
            })))))))
    }

    /** 新建项目表单：项目属于某个已注册工作区；节点会话会在该目录执行。 */
    function NewProjectForm({ workspaces, busy, error, onSubmit, onCancel }) {
      const firstPath = workspaces.length > 0 ? workspaces[0].path : ''
      const [name, setName] = React.useState('')
      const [cwd, setCwd] = React.useState(firstPath)
      React.useEffect(() => {
        if (cwd === '' && firstPath !== '') setCwd(firstPath)
      }, [cwd, firstPath])
      const [exec, setExec] = React.useState(() => ({ ...DEFAULT_EXECUTION_SETTINGS }))
      const submit = (event) => {
        event.preventDefault()
        if (busy || cwd === '') return
        onSubmit({ name: name.trim() === '' ? t('hub.untitled') : name.trim(), cwd, settings: settingsPayload(exec) })
      }
      return h('form', {
        className: 'orch-create',
        'data-orch-create': 'form',
        onSubmit: submit,
      },
      h('div', { className: 'orch-create-title' }, t('hub.createTitle')),
      h('div', { className: 'orch-field' },
        h('label', null, t('hub.workspace')),
        h('select', {
          value: cwd,
          disabled: busy || workspaces.length === 0,
          onChange: (event) => { setCwd(event.target.value) },
        }, workspaces.length === 0
          ? h('option', { value: '' }, t('hub.noWorkspace'))
          : workspaces.map(workspace => h('option', { key: workspace.id ?? workspace.path, value: workspace.path },
            `${workspace.title === '' ? workspace.path : workspace.title} — ${workspace.path}`)))),
      h('div', { className: 'orch-field' },
        h('label', null, t('hub.name')),
        h('input', {
          type: 'text',
          value: name,
          placeholder: t('hub.namePlaceholder'),
          disabled: busy || workspaces.length === 0,
          onChange: (event) => { setName(event.target.value) },
          autoFocus: true,
        })),
      h(ExecutionSettingsFields, {
        settings: exec,
        disabled: busy || workspaces.length === 0,
        onChange: setExec,
      }),
      h('div', { className: 'orch-note' }, t('hub.createHint')),
      error === null || error === undefined
        ? null
        : h('div', { className: 'orch-form-error', role: 'alert' }, error),
      h('div', { className: 'orch-create-actions' },
        h('button', { type: 'submit', className: 'orch-btn orch-btn-primary', disabled: busy || cwd === '' },
          svgIcon('plus', 12), busy ? t('hub.creating') : t('hub.create')),
        h('button', { type: 'button', className: 'orch-btn', disabled: busy, onClick: onCancel }, t('hub.cancel'))))
    }

    /** 既有项目的执行配置弹窗（从画布顶栏打开；不经过 agent）。 */
    function ProjectSettingsForm({ project, busy, error, onSubmit, onCancel }) {
      const [exec, setExec] = React.useState(() => settingsFromProject(project))
      const submit = (event) => {
        event.preventDefault()
        if (busy) return
        onSubmit(settingsPayload(exec))
      }
      return h('form', {
        className: 'orch-create',
        'data-orch-settings': 'project',
        onSubmit: submit,
      },
      h('div', { className: 'orch-create-title' }, t('hub.settingsTitle')),
      h('div', { className: 'orch-note' }, `${project?.name ?? ''} — ${project?.cwd ?? ''}`),
      h('div', { className: 'orch-note' }, t('hub.settingsHint')),
      h(ExecutionSettingsFields, { settings: exec, disabled: busy, onChange: setExec }),
      error === null || error === undefined
        ? null
        : h('div', { className: 'orch-form-error', role: 'alert' }, error),
      h('div', { className: 'orch-create-actions' },
        h('button', { type: 'submit', className: 'orch-btn orch-btn-primary', disabled: busy },
          busy ? t('hub.saving') : t('hub.save')),
        h('button', { type: 'button', className: 'orch-btn', disabled: busy, onClick: onCancel }, t('hub.cancel'))))
    }

    /** 项目总览：按工作区分组；卡片显示节点/完成/待人工统计与更新时间。 */
    function ProjectHub({ data, creating, createBusy, createError, onStartCreate, onCancelCreate, onCreate, onOpenProject, onDeleteProject, onRefresh }) {
      const groups = groupProjects(data.projects, data.workspaces)
      // 注册表暂时为空时，至少用已有项目 cwd 作为可选工作区，避免表单直接不可用。
      const workspaceOptions = React.useMemo(() => {
        if (Array.isArray(data.workspaces) && data.workspaces.length > 0) return data.workspaces
        const seen = new Set()
        const options = []
        for (const project of Array.isArray(data.projects) ? data.projects : []) {
          if (project === null || typeof project !== 'object' || typeof project.cwd !== 'string' || project.cwd === '') continue
          if (seen.has(project.cwd)) continue
          seen.add(project.cwd)
          options.push({ id: project.cwd, path: project.cwd, title: project.cwd.split('/').filter(Boolean).pop() ?? project.cwd })
        }
        return options
      }, [data.projects, data.workspaces])
      const loading = data.phase === 'loading'
      const error = data.phase === 'error' ? data.error : null
      return h('div', { className: 'orch-hub', 'data-orch-surface': 'hub' },
        creating
          ? h('div', {
            className: 'orch-modal-backdrop',
            'data-orch-modal': 'create-project',
            // 点遮罩空白处关闭（点表单内部不关闭）；Esc 由面板级快捷键处理。
            onClick: (event) => { if (event.target === event.currentTarget) onCancelCreate() },
          },
          h('div', {
            className: 'orch-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('hub.createTitle'),
          }, h(NewProjectForm, {
            workspaces: workspaceOptions,
            busy: createBusy,
            error: createError,
            onSubmit: onCreate,
            onCancel: onCancelCreate,
          })))
          : null,
        data.summary !== null && data.summary !== undefined && data.phase !== 'loading' && data.phase !== 'error'
          ? h('div', { className: 'orch-hub-summary', 'data-orch-hub-summary': '1' },
            h('span', null, `${String(data.summary.total ?? 0)} 项目`),
            h('span', null, `${t('hub.summary.running')} ${String(data.summary.running ?? 0)}`),
            h('span', null, `${t('hub.summary.done')} ${String(data.summary.done ?? 0)}`),
            h('span', null, `${t('hub.summary.paused')} ${String(data.summary.paused ?? 0)}`),
            data.summary.qualityFailed > 0
              ? h('span', { className: 'is-alert' }, `${t('hub.summary.qualityFailed')} ${String(data.summary.qualityFailed)}`)
              : null,
            data.summary.awaitingHuman > 0
              ? h('span', { className: 'is-alert' }, `${t('hub.summary.awaitingHuman')} ${String(data.summary.awaitingHuman)}`)
              : null)
          : null,
        loading
          ? h('div', { className: 'orch-hub-state', 'data-orch-hub-state': 'loading' },
            h('strong', null, t('hub.loading')),
            h('span', null, t('hub.loadingHint')))
          : error !== null
            ? h('div', { className: 'orch-hub-state', 'data-orch-hub-state': 'error' },
              h('strong', null, t('hub.errorTitle')),
              h('span', null, error))
            : groups.length === 0
              ? h('div', { className: 'orch-hub-state', 'data-orch-hub-state': 'empty' },
                h('strong', null, t('hub.emptyTitle')),
                h('span', null, t('hub.emptyText')),
                h('button', { type: 'button', className: 'orch-btn', onClick: onStartCreate }, svgIcon('plus', 12), t('hub.newProject')))
              : groups.map(group => h('section', {
                key: group.workspace === null ? group.projects[0].cwd : group.workspace.path,
                className: 'orch-workspace-group',
                'data-orch-workspace': group.workspace === null ? group.projects[0].cwd : group.workspace.id,
              },
              h('div', { className: 'orch-workspace-head' },
                h('strong', null, group.workspace === null ? t('hub.otherDirectory') : group.workspace.title),
                h('code', null, group.workspace === null ? group.projects[0].cwd : group.workspace.path)),
              h('div', { className: 'orch-project-grid' }, group.projects.map(project => {
                const counts = projectCounts(project)
                const status = projectStatusMeta(project.status, project.runtime)
                return h('div', {
                  key: project.id,
                  className: 'orch-project-card',
                  'data-orch-project': project.id,
                },
                // 整卡可点：透明按钮铺满卡片；内容层 pointer-events:none 让点击穿到按钮，
                // 删除按钮单独恢复 pointer-events。这样「名称/状态/删除」可以在同一行里
                // 用 flex 真正垂直居中，又不会形成按钮嵌套。
                h('button', {
                  type: 'button',
                  className: 'orch-project-open',
                  'aria-label': `打开项目 ${project.name}`,
                  onClick: () => { onOpenProject(project.id, project.status) },
                }),
                h('div', { className: 'orch-project-content' },
                  h('div', { className: 'orch-project-top' },
                    h('strong', null, project.name),
                    h('span', { className: `orch-chip orch-chip-${status.tone}` }, t(status.key)),
                    typeof onDeleteProject === 'function'
                      ? h('button', {
                        type: 'button',
                        className: 'orch-btn orch-btn-danger orch-project-delete',
                        'data-orch-act': 'delete-project-card',
                        'data-orch-delete-project': project.id,
                        title: `删除项目「${project.name}」`,
                        'aria-label': `删除项目 ${project.name}`,
                        onClick: (event) => {
                          event.stopPropagation()
                          onDeleteProject(project)
                        },
                      }, svgIcon('trash', 12))
                      : null),
                  project.status === 'paused' && project.statusReason?.code === 'quality-gate-failed'
                    ? h('div', { className: 'orch-note', 'data-orch-quality': 'failed', style: { color: 'var(--orch-red, #c0392b)' } }, '质量门禁未通过')
                    : project.status === 'done' && project.statusReason?.code === 'quality-gate-passed'
                      ? h('div', { className: 'orch-note', 'data-orch-quality': 'passed' }, '质量门禁通过')
                      : null,
                  h('div', { className: 'orch-project-stats' },
                    h('span', null, h('b', null, String(counts.nodes)), t('hub.nodes')),
                    h('span', null, h('b', null, String(counts.done)), t('hub.done')),
                    counts.awaitingHuman > 0
                      ? h('span', { className: 'is-alert' }, h('b', null, String(counts.awaitingHuman)), t('hub.awaiting'))
                      : h('span', null, h('b', null, '0'), t('hub.awaiting'))),
                  project.progress !== null && project.progress !== undefined && Number.isFinite(project.progress.ratio)
                    ? h('div', {
                      className: 'orch-project-progress',
                      'data-orch-progress': String(Math.round(project.progress.ratio * 100)),
                      'data-orch-progress-legacy': project.progress.legacy === true ? '1' : '0',
                    },
                    h('div', { className: 'bar' }, h('i', { style: { width: `${Math.round(project.progress.ratio * 100)}%` } })),
                    h('span', { className: 'pct' }, t('hub.progress', { pct: String(Math.round(project.progress.ratio * 100)) })),
                    project.progress.legacy === true
                      ? h('span', { className: 'hint' }, '按状态')
                      : (project.progress.statusFallback > 0 ? h('span', { className: 'hint' }, `按状态 ${String(project.progress.statusFallback)}`) : null),
                    counts.blocked > 0 ? h('span', { className: 'is-alert' }, `${t('hub.stale')} ${String(counts.blocked)}`) : null)
                    : null,
                  h('div', { className: 'orch-project-foot' },
                    h('span', null, project.planVersion > 0
                      ? t('hub.planVersion', { version: project.planVersion })
                      : t('hub.noPlan')),
                    h('span', null, formatProjectTime(project.updatedAt)))
                ))
              }))))
      )
    }

    /** 插件图标（`icon.svg` 内联）：新项目落地页的品牌标记。 */
    function LatticeMark({ size }) {
      const dimension = Number.isFinite(size) ? size : 46
      return h('svg', {
        className: 'orch-brand-mark',
        viewBox: '0 0 24 24',
        width: dimension,
        height: dimension,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('circle', { cx: 12, cy: 12, r: 8.5, strokeOpacity: 0.8 }),
      h('rect', { x: 9.5, y: 9.5, width: 5, height: 5, rx: 1.5, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 6, cy: 6, r: 1.75, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 18, cy: 18, r: 1.75, fill: 'currentColor', stroke: 'none' }))
    }

    /** 发送箭头（DSH 新会话 composer 同款，16×16 基准）。 */
    function SendArrow({ size }) {
      const dimension = Number.isFinite(size) ? size : 16
      return h('svg', {
        viewBox: '0 0 16 16',
        width: dimension,
        height: dimension,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', { d: 'M8 13V3.4' }),
      h('path', { d: 'M3.7 7.6 8 3.3l4.3 4.3' }))
    }

    // ── 新项目 composer 的附件（粘贴 / 选择 / 拖入）────────────────────────────
    // 数量/大小与 src/host/routes.js 的 MAX_PLAN_ATTACHMENTS / ... 保持一致。
    const LANDING_MAX_ATTACHMENTS = 8
    const LANDING_MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
    const LANDING_MAX_ATTACHMENT_TOTAL_BYTES = 12 * 1024 * 1024
    const LANDING_IMAGE_EXTENSIONS = Object.freeze({
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
    })

    /** 受支持的四类图片走原生 ImageBlock；其余文件走只读 FileBlock（附件服务只认这四种图片）。 */
    function landingAttachmentKindOf(file) {
      const type = file !== null && file !== undefined && typeof file.type === 'string' ? file.type.toLowerCase() : ''
      const extension = LANDING_IMAGE_EXTENSIONS[type]
      if (extension !== undefined) return { kind: 'image', mediaType: type, extension }
      return { kind: 'file', mediaType: type === '' ? 'application/octet-stream' : type, extension: '' }
    }

    function newAttachmentId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      } catch {
        /* fall through */
      }
      return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    }

    function formatAttachmentBytes(bytes) {
      const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0
      if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
      if (value >= 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
      return `${value} B`
    }

    function readAttachmentAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('read-failed'))
        reader.onload = () => { resolve(typeof reader.result === 'string' ? reader.result : '') }
        reader.readAsDataURL(file)
      })
    }

    /**
     * 新项目落地页（用户 2026-12-06）：沿用 DSH 新会话页的构图——品牌图标 + 标题 + 版本徽标 +
     * 一句话 composer。按需求去掉了 workspace/preset 选择、工作树、权限与模型选择；
     * 输入框内容就是规划会话的 requirement，回车 / 发送 = 原来的「生成计划」。
     */
    function ProjectLanding({ phase, project, busy, attachmentsSupported, error, onSubmit, onRefresh }) {
      const [requirement, setRequirement] = React.useState('')
      const [attachments, setAttachments] = React.useState([])
      const [readingAttachments, setReadingAttachments] = React.useState(false)
      const [attachmentError, setAttachmentError] = React.useState(null)
      const [dragActive, setDragActive] = React.useState(false)
      const fileInputRef = React.useRef(null)
      const attachmentsRef = React.useRef(attachments)
      const readingRef = React.useRef(false)
      React.useEffect(() => { attachmentsRef.current = attachments }, [attachments])
      const ready = phase === 'no-nodes' || phase === 'ready'
      const failed = phase === 'error' || phase === 'project-error'
      const canSubmit = ready && !busy && !readingAttachments && (requirement.trim() !== '' || attachments.length > 0)

      const removeAttachment = (id) => {
        setAttachments(previous => previous.filter(item => item.id !== id))
        setAttachmentError(null)
      }

      /** 校验数量/大小后读入 base64；图片同时保留 data URL 供缩略图。 */
      const addFiles = async (fileList) => {
        if (!ready || readingRef.current || busy) return
        if (attachmentsSupported !== true) {
          setAttachmentError(t('landing.attachHostStale'))
          return
        }
        const files = []
        for (const file of Array.from(fileList ?? [])) {
          if (file === null || typeof file !== 'object') continue
          if (typeof file.size !== 'number' || typeof file.type !== 'string') continue
          files.push(file)
        }
        if (files.length === 0) return
        const current = attachmentsRef.current
        let count = current.length
        let total = current.reduce((sum, item) => sum + (Number.isFinite(item.size) ? item.size : 0), 0)
        let nextError = null
        const accepted = []
        for (const file of files) {
          if (count >= LANDING_MAX_ATTACHMENTS) {
            nextError = t('landing.attachTooMany', { max: String(LANDING_MAX_ATTACHMENTS) })
            break
          }
          if (file.size > LANDING_MAX_ATTACHMENT_BYTES) {
            nextError = t('landing.attachTooLarge', { name: file.name || t('landing.attachFallbackName'), max: '8' })
            continue
          }
          if (total + file.size > LANDING_MAX_ATTACHMENT_TOTAL_BYTES) {
            nextError = t('landing.attachTotalTooLarge', { max: '12' })
            break
          }
          accepted.push(file)
          count += 1
          total += file.size
        }
        if (accepted.length === 0) {
          setAttachmentError(nextError)
          return
        }
        readingRef.current = true
        setReadingAttachments(true)
        setAttachmentError(null)
        try {
          const loaded = []
          for (let index = 0; index < accepted.length; index += 1) {
            const file = accepted[index]
            const dataUrl = await readAttachmentAsDataUrl(file)
            const comma = dataUrl.indexOf(',')
            const data = comma >= 0 ? dataUrl.slice(comma + 1) : ''
            if (data === '') continue
            const kind = landingAttachmentKindOf(file)
            const fallbackName = kind.kind === 'image'
              ? `pasted-image-${Date.now().toString(36)}-${String(index + 1)}.${kind.extension}`
              : `attachment-${Date.now().toString(36)}-${String(index + 1)}`
            const rawName = typeof file.name === 'string' && file.name.trim() !== '' ? file.name.trim() : fallbackName
            loaded.push({
              id: newAttachmentId(),
              kind: kind.kind,
              mediaType: kind.mediaType,
              name: rawName.slice(0, 255),
              size: file.size,
              data,
              previewUrl: kind.kind === 'image' ? dataUrl : null,
            })
          }
          if (loaded.length > 0) setAttachments(previous => [...previous, ...loaded])
          if (nextError !== null) setAttachmentError(nextError)
        } catch {
          setAttachmentError(t('landing.attachReadFailed'))
        } finally {
          readingRef.current = false
          setReadingAttachments(false)
        }
      }

      /** 粘贴：只接管文件/图片，纯文本粘贴保持浏览器默认行为。 */
      const onPaste = (event) => {
        const clipboard = event.clipboardData
        if (clipboard === null || clipboard === undefined) return
        let files = []
        try { files = Array.from(clipboard.files ?? []) } catch { files = [] }
        if (files.length === 0) {
          try {
            for (const item of Array.from(clipboard.items ?? [])) {
              if (item?.kind !== 'file' || typeof item.getAsFile !== 'function') continue
              const file = item.getAsFile()
              if (file !== null && file !== undefined) files.push(file)
            }
          } catch {
            /* ignore unusual clipboard shapes */
          }
        }
        if (files.length === 0) return
        event.preventDefault()
        void addFiles(files)
      }

      const onDrop = (event) => {
        event.preventDefault()
        setDragActive(false)
        let files = []
        try { files = Array.from(event.dataTransfer?.files ?? []) } catch { files = [] }
        if (files.length > 0) void addFiles(files)
      }

      const submitDraft = () => {
        if (!canSubmit) return
        setAttachmentError(null)
        onSubmit({
          requirement: requirement.trim(),
          attachments: attachments.map(item => ({
            kind: item.kind,
            ...(item.kind === 'image' ? { mediaType: item.mediaType } : {}),
            name: item.name,
            data: item.data,
          })),
        })
      }
      const submit = (event) => {
        event.preventDefault()
        submitDraft()
      }
      // Enter 发送、Shift+Enter 换行（中文输入法组词中不抢 Enter）。
      const onKeyDown = (event) => {
        if (event.key !== 'Enter' || event.shiftKey) return
        const native = event.nativeEvent
        if (native !== null && native !== undefined && (native.isComposing === true || native.keyCode === 229)) return
        event.preventDefault()
        submitDraft()
      }
      if (!ready) {
        return h('div', {
          className: 'orch-canvas-empty',
          'data-orch-surface': 'canvas',
          'data-orch-stage': 'canvas',
          'data-orch-state': phase,
        },
        h('div', { className: 'orch-landing' },
          h('div', { className: 'orch-landing-state' },
            failed
              ? h('strong', null, t('landing.error'))
              : h('span', { className: 'orch-spinner', 'aria-hidden': 'true' }),
            failed
              ? h('span', null, error ?? '未知错误')
              : h('span', null, phase === 'idle' ? t('landing.preparing') : t('landing.loading')),
            failed
              ? h('div', { className: 'orch-empty-actions' },
                h('button', {
                  type: 'button',
                  className: 'orch-btn',
                  'data-orch-act': 'refresh',
                  onClick: onRefresh,
                }, svgIcon('refresh', 12), t('landing.retry')))
              : null)))
      }
      const attachmentRail = attachments.length > 0 || readingAttachments
      return h('div', {
        className: 'orch-canvas-empty',
        'data-orch-surface': 'canvas',
        'data-orch-stage': 'canvas',
        'data-orch-state': 'no-nodes',
      },
      h('div', { className: 'orch-landing' },
        h('div', { className: 'orch-landing-inner' },
          h('div', { className: 'orch-brand' },
            h(LatticeMark, { size: 34 }),
            h('div', { className: 'orch-brand-title-group' },
              h('h1', { className: 'orch-brand-name' }, 'Lattice'),
              h('span', { className: 'orch-brand-version' }, `v${ORCHESTRATOR_VERSION}`))),
          h('form', {
            className: `orch-composer${dragActive ? ' is-dropping' : ''}`,
            'data-orch-landing': 'composer',
            'aria-label': t('plan.title'),
            onSubmit: submit,
            onPaste,
            onDragOver: (event) => {
              event.preventDefault()
              if (!dragActive) setDragActive(true)
            },
            onDragLeave: (event) => {
              if (event.currentTarget.contains(event.relatedTarget)) return
              setDragActive(false)
            },
            onDrop,
          },
          attachmentRail
            ? h('div', { className: 'orch-attachments', 'data-orch-attachments': String(attachments.length) },
              attachments.map(item => h('div', {
                key: item.id,
                className: `orch-attachment orch-attachment-${item.kind}`,
                'data-orch-attachment': item.kind,
              },
              item.kind === 'image'
                ? h('img', { className: 'orch-attachment-thumb', src: item.previewUrl, alt: item.name })
                : h('span', { className: 'orch-attachment-fileicon', 'aria-hidden': 'true' }, svgIcon('file', 18)),
              item.kind === 'image'
                ? null
                : h('span', { className: 'orch-attachment-meta' },
                  h('span', { className: 'orch-attachment-name', title: item.name }, item.name),
                  h('span', { className: 'orch-attachment-size' }, formatAttachmentBytes(item.size))),
              h('button', {
                type: 'button',
                className: 'orch-attachment-remove',
                'data-orch-act': 'remove-attachment',
                'aria-label': t('landing.attachRemove', { name: item.name }),
                title: t('landing.attachRemove', { name: item.name }),
                disabled: busy || readingAttachments,
                onClick: () => { removeAttachment(item.id) },
              }, svgIcon('close', 12)))),
              readingAttachments
                ? h('span', { className: 'orch-attachment-reading' },
                  h('span', { className: 'orch-spinner orch-spinner-sm', 'aria-hidden': 'true' }),
                  t('landing.attachReading'))
                : null)
            : null,
          h('textarea', {
            value: requirement,
            placeholder: t('landing.placeholder'),
            'aria-label': t('landing.placeholder'),
            rows: 3,
            autoFocus: true,
            disabled: busy,
            onChange: (event) => { setRequirement(event.target.value) },
            onKeyDown,
          }),
          h('div', { className: 'orch-composer-foot' },
            h('div', { className: 'orch-composer-tools' },
              h('button', {
                type: 'button',
                className: 'orch-attach',
                'data-orch-act': 'attach',
                'aria-label': attachmentsSupported === true ? t('landing.attach') : t('landing.attachHostStale'),
                title: attachmentsSupported === true ? t('landing.attach') : t('landing.attachHostStale'),
                disabled: busy || readingAttachments || attachments.length >= LANDING_MAX_ATTACHMENTS,
                onClick: () => {
                  if (attachmentsSupported !== true) {
                    setAttachmentError(t('landing.attachHostStale'))
                    return
                  }
                  fileInputRef.current?.click?.()
                },
              }, svgIcon('plus', 16)),
              h('span', { className: 'orch-composer-hint' },
                t('landing.hint', { project: project === null || project === undefined ? '' : project.name }))),
            h('button', {
              type: 'submit',
              className: 'orch-send',
              'data-orch-act': 'start-plan',
              disabled: !canSubmit,
              'aria-label': busy ? t('plan.starting') : t('landing.send'),
              title: busy ? t('plan.starting') : t('landing.send'),
            }, busy
              ? h('span', { className: 'orch-send-spin', 'aria-hidden': 'true' })
              : h(SendArrow, { size: 16 }))),
          h('input', {
            ref: fileInputRef,
            className: 'orch-file-input',
            type: 'file',
            multiple: true,
            tabIndex: -1,
            'aria-hidden': 'true',
            onChange: (event) => {
              // FileList 是 input 的 live 视图：先把 File 拷成静态数组，再清空 input，
              // 否则 value='' 会让 picked 立刻变空，用户通过 + 选的文件就“消失”了。
              const picked = event.currentTarget.files
              const files = picked === null || picked === undefined ? [] : Array.from(picked)
              event.currentTarget.value = ''
              if (files.length > 0) void addFiles(files)
            },
          }),
          attachmentError !== null
            ? h('div', { className: 'orch-form-error', role: 'alert' }, attachmentError)
            : null,
          error === null || error === undefined
            ? null
            : h('div', { className: 'orch-form-error', role: 'alert' }, error)))))
    }

    /**
     * 顶栏「子智能体」运行监控（用户 2026-12-03）：
     *
     * - 一个节点会话 = 一个子智能体；chip 显示总数，运行中时圆点脉冲；
     * - hover 打开列表（运行中 + 历史）；点 chip 钉住，点外部 / Esc 关闭；
     * - 点任意一行 = 画布居中 + 选中节点 + 打开对话（由父层 `onOpen` 处理）。
     *
     * 纯展示组件：数据由 `buildSubagentMonitor` 派生，不在组件里维护第二份明细。
     */
    function SubagentMonitor({ model, onOpen }) {
      const [open, setOpen] = React.useState(false)
      const [pinned, setPinned] = React.useState(false)
      const [now, setNow] = React.useState(() => Date.now())
      const wrapRef = React.useRef(null)
      const chipRef = React.useRef(null)
      const closeTimer = React.useRef(null)
      const openRef = React.useRef(false)
      const runningRows = model === null || model === undefined || !Array.isArray(model.running) ? [] : model.running
      const historyRows = model === null || model === undefined || !Array.isArray(model.history) ? [] : model.history
      const total = model === null || model === undefined || !Number.isFinite(model.total)
        ? runningRows.length + historyRows.length
        : model.total
      const runningCount = runningRows.length
      const historyCount = historyRows.length
      const liveCount = runningRows.filter(row => row.live === true).length
      const applyOpen = (value) => {
        openRef.current = value
        setOpen(value)
      }
      const clearCloseTimer = () => {
        if (closeTimer.current !== null) {
          clearTimeout(closeTimer.current)
          closeTimer.current = null
        }
      }
      const show = () => {
        clearCloseTimer()
        applyOpen(true)
      }
      const hide = () => {
        clearCloseTimer()
        setPinned(false)
        applyOpen(false)
      }
      const scheduleHide = () => {
        if (pinned) return
        clearCloseTimer()
        closeTimer.current = setTimeout(() => {
          closeTimer.current = null
          if (!openRef.current) return
          if (pinned) return
          applyOpen(false)
        }, 220)
      }
      // 运行中的行每秒走表；历史行用 build 时的固定时长。
      React.useEffect(() => {
        if (!open || liveCount === 0) return undefined
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [open, liveCount])
      // 钉住时点外部关闭（hover 打开不需要 document 监听）。
      React.useEffect(() => {
        if (!open || !pinned) return undefined
        const onPointerDown = (event) => {
          const wrap = wrapRef.current
          if (wrap !== null && event.target instanceof Node && wrap.contains(event.target)) return
          hide()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => document.removeEventListener('pointerdown', onPointerDown, true)
      }, [open, pinned])
      React.useEffect(() => () => clearCloseTimer(), [])
      if (total === 0) return null

      const durationOf = (row) => {
        const liveMs = row.live === true && row.startedAt !== null
          ? Math.max(0, now - row.startedAt)
          : row.durationMs
        const text = formatSubagentDuration(liveMs)
        return text === '' ? '—' : text
      }
      const rowView = (row) => {
        const meta = kindMeta(row.kind)
        const state = statusMeta(row.status)
        const stateKey = row.running ? 'running' : row.status
        const durationText = durationOf(row)
        const statusText = state.label
        const attemptText = row.attempts > 1 ? ` · 第 ${String(row.attempts)} 次` : ''
        return h('button', {
          key: row.id,
          type: 'button',
          className: 'orch-sub-row',
          'data-orch-act': 'open-subagent',
          'data-orch-node': row.id,
          'data-state': stateKey,
          'aria-label': `${row.name}，${meta.label}，${statusText}，${durationText}${attemptText}`,
          title: `${row.id}${row.sessionId === null ? '' : ` · ${row.sessionId}`}${attemptText}`,
          onClick: () => {
            hide()
            onOpen(row.id)
          },
        },
        h('span', { className: 'orch-sub-state', 'aria-hidden': 'true' }),
        h('span', { className: 'orch-sub-main' },
          h('span', { className: 'orch-sub-name' }, row.name),
          h('span', { className: 'orch-sub-meta' },
            h('span', { className: 'orch-sub-kind' }, meta.label),
            h('code', { className: 'orch-sub-id' }, row.id))),
        h('span', { className: 'orch-sub-side' },
          h('span', { className: 'orch-sub-time' }, durationText),
          h('span', { className: 'orch-sub-status' }, statusText)),
        h('span', { className: 'orch-sub-go', 'aria-hidden': 'true' }, '›'))
      }
      const section = (label, count, rows, emptyText) => h('div', { className: 'orch-sub-section' },
        h('div', { className: 'orch-sub-section-h' },
          h('span', null, label),
          h('span', { className: 'orch-sub-count' }, String(count))),
        rows.length > 0
          ? h('div', { className: 'orch-sub-rows' }, rows.map(rowView))
          : h('div', { className: 'orch-sub-none' }, emptyText))

      return h('div', {
        className: 'orch-sub-wrap',
        ref: wrapRef,
        onMouseEnter: show,
        onMouseLeave: scheduleHide,
        onBlur: (event) => {
          if (event.currentTarget.contains(event.relatedTarget)) return
          hide()
        },
        onKeyDown: (event) => {
          if (event.key !== 'Escape' || !openRef.current) return
          event.stopPropagation()
          hide()
          if (chipRef.current !== null) chipRef.current.focus()
        },
      },
      h('button', {
        type: 'button',
        ref: chipRef,
        className: `orch-sub-chip${runningCount > 0 ? ' is-live' : ''}${open ? ' is-open' : ''}`,
        'data-orch-act': 'subagents',
        'aria-haspopup': 'true',
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': 'orch-subagents-popover',
        'aria-label': `子智能体运行监控：${String(runningCount)} 个运行中，${String(historyCount)} 个历史`,
        title: `子智能体运行监控（${String(runningCount)} 个运行中）`,
        onClick: () => {
          if (openRef.current && pinned) {
            hide()
            return
          }
          clearCloseTimer()
          setPinned(true)
          applyOpen(true)
        },
      },
      h('span', { className: 'orch-sub-dot', 'aria-hidden': 'true' }),
      h('span', { className: 'orch-sub-label' }, `${String(total)} 个子智能体`)),
      open
        ? h('div', {
          id: 'orch-subagents-popover',
          className: 'orch-sub-pop',
          role: 'group',
          'aria-label': '子智能体运行监控',
        },
        h('div', { className: 'orch-sub-pinned' },
          section('运行中', runningCount, runningRows, '暂无运行中的子智能体')),
        historyCount > 0
          ? h('div', { className: 'orch-sub-body' },
            section('历史', historyCount, historyRows, ''))
          : null,
        h('div', { className: 'orch-sub-foot' }, '点击子智能体：选中节点并打开对话'))
        : null)
    }

    /** 主面板顶栏：总览 ↔ 项目；项目视图提供「全部项目」返回。 */
    function OrchestratorBar({ view, project, counts, subagents, onOpenSubagent, onBack, onRefresh, onNewProject, onOpenSettings, onDeleteProject, creating }) {
      const inProject = view === 'project' && project !== null && project !== undefined
      const nodeCounts = counts ?? { nodes: 0, done: 0, awaitingHuman: 0 }
      return h('header', { className: 'orch-head', 'data-orch-head': view },
        inProject
          ? h('button', {
            type: 'button',
            className: 'orch-head-back',
            'data-orch-act': 'back-to-projects',
            onClick: onBack,
          }, svgIcon('back', 13), t('hub.back'))
          : null,
        h('div', { className: 'orch-head-title' },
          h('strong', null, inProject ? project.name : t('hub.title')),
          h('span', null, inProject ? project.cwd : t('hub.subtitle'))),
        h('div', { className: 'orch-head-actions' },
          inProject
            ? h(SubagentMonitor, { model: subagents, onOpen: onOpenSubagent })
            : null,
          inProject
            ? h('span', { className: 'orch-head-counts' },
              `${nodeCounts.nodes} ${t('hub.nodes')} · ${nodeCounts.done} ${t('hub.done')}${nodeCounts.mergeQueue > 0 ? ` · ${t('detail.mergeQueue')} ${String(nodeCounts.mergeQueue)}` : ''}`)
            : h('button', {
              type: 'button',
              className: 'orch-btn orch-btn-primary',
              'data-orch-act': 'new-project',
              disabled: creating === true,
              onClick: onNewProject,
            }, svgIcon('plus', 12), t('hub.newProject')),
          inProject
            ? h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'project-settings',
              title: '执行配置：隔离工作区 / 合并队列 / 质量门禁 / 并发数',
              onClick: onOpenSettings,
            }, t('hub.settingsAct'))
            : null,
          inProject
            ? h('button', {
              type: 'button',
              className: 'orch-btn orch-btn-danger',
              'data-orch-act': 'delete-project',
              title: '删除项目（含节点与执行记录，不可恢复）',
              onClick: onDeleteProject,
            }, '删除')
            : null,
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-act': 'refresh-view',
            onClick: onRefresh,
          }, svgIcon('refresh', 12), t('hub.refresh'))))
    }

    /**
     * 编排台主面板（`main` keyed，key = `orchestrator`）：数据层（project list / state）+
     * 顶栏 + 舞台 + 悬浮面板 + FAB + 快捷键。
     *
     * 挂载 = 侧栏行选中了编排台（shell 把 main 槽切到本 key）；卸载 = 切回 conversation /
     * 其它面板。`return null` 的 gate 仍保留给「状态机认为 surface 已关」的一帧（退出动画前
     * 的同步收尾）：整棵树 unmount → 对话体 cleanup release 会话，选中与面板状态在模块级
     * store / 本组件 state 里保留，重进主面板恢复。
     */
    function MainPanelRoot(props) {
      const slotProps = props === null || typeof props !== 'object' ? {} : props
      const renderFactorySlot = slotProps.renderFactorySlot
      const SessionProvider = slotProps.SessionProvider
      const panel = usePanelState()
      // Task 7 i18n：语言切换时重渲染面板/详情（t() 在渲染期读当前语言；值不直接使用）。
      useLocaleRevision()

      // Task 6g：main 面板挂载/卸载 = 编排台打开/关闭。挂载同步打开状态机（保留上次选中，
      // 重进恢复面板）；卸载同步关闭（下一帧会 unmount 整棵树 → PanelChatBody cleanup release）。
      // 用 layout effect：首帧 `overlayOpen` 还是 false（gate 返回 null），这里派发后在同一帧
      // 重渲染，用户看不到空帧。
      React.useLayoutEffect(() => {
        dispatchPanel({ type: 'open-overlay' })
        return () => { dispatchPanel({ type: 'close-overlay' }) }
      }, [])
      // Task 6e：面板隐藏 / 可见 / FAB 可见统一由 `derivePanelVisibility` 派生——
      // 无选中看空态 `emptyHidden`（空态 × 关闭），有选中看 open/collapsed；
      // FAB 只在「有选中 + 面板隐藏」出现（空态关闭不出现，没有可重开的会话）。
      const derived = derivePanelVisibility(panel)
      const noSelection = derived.noSelection
      const panelHidden = derived.panelHidden
      const panelVisible = derived.panelVisible

      const [data, setData] = React.useState({
        phase: 'loading',
        /** 'overview' = 全局项目总览；'project' = 单个项目的画布。 */
        view: 'overview',
        driverId: null,
        project: null,
        projects: [],
        workspaces: [],
        summary: null,
        nodes: [],
        edges: [],
        plan: null,
        /** host 依据 on-screen 会话算出的嵌入资格；全局模式下 inlineChat=false。 */
        context: { driverSessionId: null, driverCwd: null, inlineChat: false },
        /** P3-14 执行面：engine 运行态 + attempt 摘要 + 预算（state 路由的 execution）。 */
        execution: null,
        /** P4-05：待确认提议（state 路由的 proposals）。 */
        proposals: null,
        /** v2/S1：版本/变更集/决策/需求（state 路由的 versions）。 */
        versions: null,
        /** 宿主能力（新 host 返回 `{attachments:boolean}`；旧 host 为 null → 附件入口禁用）。 */
        capabilities: null,
        error: null,
      })
      /** 当前打开的项目 id；null = 项目总览。 */
      const [selectedProjectId, setSelectedProjectId] = React.useState(null)
      const selectedProjectRef = React.useRef(null)
      /** 新建项目表单状态。 */
      const [creatingProject, setCreatingProject] = React.useState(false)
      const [createBusy, setCreateBusy] = React.useState(false)
      const [createError, setCreateError] = React.useState(null)
      /** 新项目落地页 composer 的提交状态与错误（发起到项目规划会话）。 */
      const [planDraftBusy, setPlanDraftBusy] = React.useState(false)
      const [planDraftError, setPlanDraftError] = React.useState(null)
      /** 删除项目确认弹窗：{ id, name, running }（总览卡片与项目顶栏共用）。 */
      const [deleteTarget, setDeleteTarget] = React.useState(null)
      const [deleteBusy, setDeleteBusy] = React.useState(false)
      /** 执行配置弹窗（隔离/合并/质量门禁/并发/集成检查/阈值）。 */
      const [settingsOpen, setSettingsOpen] = React.useState(false)
      const [settingsBusy, setSettingsBusy] = React.useState(false)
      const [settingsError, setSettingsError] = React.useState(null)
      /** 空项目是否在画布上合成/选中项目节点（生成计划后为 true；已有 plan 的项目也会在 planner 存在时显示）。 */
      const [showProjectNode, setShowProjectNode] = React.useState(false)
      /** nodeId → { parentSessionId, childSessionId }（本页打开过的节点会话绑定）。 */
      const [targets, setTargets] = React.useState({})
      /** 正在等 session/open 的节点 id（同时只允许一个）。 */
      const [openingNodeId, setOpeningNodeId] = React.useState(null)
      /** nodeId → 打开会话的静态错误文本。 */
      const [chatErrors, setChatErrors] = React.useState({})
      const [reloadToken, setReloadToken] = React.useState(0)
      /** 计划审批请求进行中（禁用重复点击；成功后 refresh 重读 state）。 */
      const [approvalBusy, setApprovalBusy] = React.useState(false)
      /** light DOM toast（`data-orch-toast`）：画布 `onNotice` 推来的可见反馈，2.6s 自动消失。 */
      const [toast, setToast] = React.useState(null)
      const toastNonceRef = React.useRef(0)
      /**
       * 面板内文件预览请求（`{ path, line, sessionId, cwd }`）：聊天里点文件链接时由
       * `installFilePreviewBridge`（100-panel.js）接住宿主抛的「没有在屏会话」错误后填进来；
       * null = 没有打开的预览。
       */
      const [filePreview, setFilePreview] = React.useState(null)
      // 宿主右侧栏在面板模式下没有「在屏会话」，聊天里的文件链接改由面板内预览（见
      // 100-panel.js 的 installFilePreviewBridge）。只在主面板挂载期间接管，卸载即撤；
      // 相对路径的根用当前项目工作区（节点会话都跑在项目工作区/它的隔离副本里）。
      const previewCwd = data.project !== null && data.project !== undefined && typeof data.project.cwd === 'string'
        ? data.project.cwd
        : (data.context !== null && data.context !== undefined && typeof data.context.driverCwd === 'string' ? data.context.driverCwd : null)
      const previewCwdRef = React.useRef(previewCwd)
      React.useEffect(() => { previewCwdRef.current = previewCwd }, [previewCwd])
      React.useLayoutEffect(() => filePreviewBridge.arm((request) => {
        setFilePreview({ ...request, cwd: previewCwdRef.current })
      }), [])
      /**
       * 画布可见反馈入口（Task 6d）：主面板 light DOM toast。重复文案用 nonce 重置计时，
       * 保证连点同一个按钮也每次都能看到提示。
       */
      const showToast = React.useCallback((text) => {
        const message = text === null || text === undefined ? '' : String(text).trim()
        if (message === '') return
        toastNonceRef.current += 1
        diag.lastNotice = message
        setToast({ text: message, nonce: toastNonceRef.current })
      }, [])
      /** 宿主题（toast 用原型色板的浅/深两套，和画布一致）。 */
      const hostTheme = useHostTheme()
      /** 画布调试 fixture（`window.orchestratorDebug.perf(count)`；null = 真实数据）。 */
      const [fixture, setFixture] = React.useState(null)
      /** 画布引擎（shadow root 内）暴露的 API：perf 采样 / 调试读快照用。 */
      const canvasApiRef = React.useRef(null)
      const loadedDriverRef = React.useRef(null)
      const openingRef = React.useRef(null)
      /** 面板 section 与 FAB 的 DOM ref（inert/focus 迁移用）。 */
      const panelRef = React.useRef(null)
      const fabRef = React.useRef(null)
      /** 上一次「面板可见」快照：null = 尚未观察过（首次挂载不抢焦点）。 */
      const wasPanelVisibleRef = React.useRef(null)

      // 收起/关闭时把焦点交给 FAB；展开时把焦点放回面板容器（tabIndex=-1），
      // 避免 Tab 顺序停在 opacity:0 / inert 的隐藏面板里。
      React.useEffect(() => {
        const previous = wasPanelVisibleRef.current
        wasPanelVisibleRef.current = panelVisible
        if (previous === null) return
        if (panelVisible && previous === false) {
          panelRef.current?.focus?.()
        } else if (!panelVisible && previous === true) {
          fabRef.current?.focus?.()
        }
      }, [panelVisible])

      // P6-04：画布按钮日志带上当前项目 id。
      React.useEffect(() => { setAuditProjectId(selectedProjectId) }, [selectedProjectId])

      // 数据层（P6-01）：读写全部走订阅发布。
      //
      // - 读：一条 SSE 连接（EventSource）；连接即收到 `projects`（总览）与（选中项目时）
      //   `state`（画布快照），之后宿主写操作触发的事件由服务端合并重建后推送。
      // - 写：`postJson` 拦截 POST 路由 → 命令通道，结果经同一连接回传（见 psSendCommand）。
      // - 降级：订阅 3s 未就绪（如宿主通道不可用）时用一次 GET 拉快照，且仅在断线时兜底。
      React.useEffect(() => {
        if (!panel.overlayOpen) {
          psClose()
          return undefined
        }
        let cancelled = false
        const projectId = selectedProjectId
        const applyProjects = (projects, workspaces, summary) => {
          if (cancelled || !Array.isArray(projects) || !Array.isArray(workspaces)) return
          const current = selectedProjectRef.current
          let next = current !== null && projects.some(project => project.id === current) ? current : null
          if (next === null && resumeProjectId !== null && projects.some(project => project.id === resumeProjectId)) {
            next = resumeProjectId
          }
          diag.dataPhase = next === null ? 'overview' : 'project'
          setData(previous => ({
            ...previous,
            projects,
            workspaces,
            summary: summary !== null && summary !== undefined ? summary : (previous.summary ?? null),
            phase: next === null ? 'overview' : (previous.view === 'overview' ? 'project-loading' : previous.phase),
            view: next === null ? 'overview' : 'project',
            error: next === null ? null : previous.error,
          }))
          if (next === null) resumeProjectId = null
          if (next !== current) {
            selectedProjectRef.current = next
            setSelectedProjectId(next)
          }
        }
        const applyState = (event) => {
          if (cancelled || event?.project?.id === undefined || event.project.id !== projectId) return
          const context = event.context !== null && typeof event.context === 'object'
            ? event.context
            : { driverSessionId: null, driverCwd: null, inlineChat: false }
          const nextDriver = typeof context.driverSessionId === 'string' ? context.driverSessionId : null
          // driver 变了（用户在原生会话间切换后再进主面板）：清掉上一 driver 的节点会话绑定。
          if (loadedDriverRef.current !== nextDriver) {
            setTargets({})
            setChatErrors({})
            setOpeningNodeId(null)
            openingRef.current = null
            // driver 变了：清选中但保留空态面板（不是用户点空白，别把面板收掉）。
            // 用户 2026-12-06：进入非规划项目时面板已主动收起（无选中 + emptyHidden），
            // 这里不能再 clear-selection 把它重新展开。
            const panelSnapshot = getPanelSnapshot()
            if (panelSnapshot.selectedNodeId !== null || panelSnapshot.emptyHidden !== true) {
              dispatchPanel({ type: 'clear-selection' })
            }
          }
          loadedDriverRef.current = nextDriver
          diag.dataPhase = 'ready'
          setData(previous => ({
            ...previous,
            phase: 'ready',
            view: 'project',
            driverId: nextDriver,
            project: event.project ?? previous.project,
            nodes: Array.isArray(event.nodes) ? event.nodes : [],
            edges: Array.isArray(event.edges) ? event.edges : [],
            plan: event.plan ?? null,
            context,
            execution: event.execution ?? null,
            proposals: event.proposals ?? null,
            versions: event.versions ?? previous.versions ?? null,
            capabilities: event.capabilities ?? previous.capabilities ?? null,
            error: null,
          }))
        }
        diag.dataPhase = 'loading'
        setData(previous => ({
          ...previous,
          phase: projectId === null ? 'loading' : 'project-loading',
          view: projectId === null ? 'overview' : 'project',
          error: null,
        }))
        const source = psConnect({
          projectId,
          sessionId: currentDriverSessionId(),
          onEvent: (event) => {
            if (event.type === 'projects') applyProjects(event.projects, event.workspaces, event.summary)
            else if (event.type === 'state') applyState(event)
          },
          onStatus: (status) => { diag.pubsub = status },
        })
        // 仅订阅不可用（无 EventSource / 3s 未 hello）时降级读一次；正常路径不轮询。
        const fallback = setTimeout(async () => {
          if (cancelled || pubsubClient.connected || source === null) return
          const body = projectId === null
            ? await requestJson(API.projects, { method: 'GET', headers: { accept: 'application/json' } })
            : await requestJson(`${API.state}?projectId=${encodeURIComponent(projectId)}${currentDriverSessionId() === null ? '' : `&sessionId=${encodeURIComponent(currentDriverSessionId())}`}`, { method: 'GET', headers: { accept: 'application/json' } })
          if (cancelled || pubsubClient.connected) return
          if (body.ok !== true) {
            diag.dataPhase = 'error'
            setData(previous => ({ ...previous, phase: projectId === null ? 'error' : 'project-error', view: projectId === null ? 'overview' : 'project', error: errorText(body) }))
            return
          }
          if (projectId === null) applyProjects(body.data?.projects, body.data?.workspaces, body.data?.summary)
          else applyState({ type: 'state', projectId, ...body.data })
        }, 3000)
        return () => {
          cancelled = true
          clearTimeout(fallback)
          psClose()
        }
      }, [panel.overlayOpen, selectedProjectId, reloadToken])

      /** 打开一个项目（总览卡片点击 / 新建成功）。 */
      const openProject = React.useCallback((projectId, projectStatus) => {
        if (typeof projectId !== 'string' || projectId === '') return
        selectedProjectRef.current = projectId
        resumeProjectId = projectId
        setSelectedProjectId(projectId)
        setCreatingProject(false)
        setCreateError(null)
        setPlanDraftError(null)
        // 换项目时重置「合成项目节点」显式开关（已有 planner 的项目会自动重新显示）。
        setShowProjectNode(false)
        dispatchPanel({ type: 'clear-selection' })
        // 用户 2026-12-06：进入项目默认收起右侧悬浮栏（只留右下角 FAB，点卡片再展开）；
        // 项目规划阶段（status=planning）例外，保留空态面板/规划入口。
        if (projectStatus !== 'planning') dispatchPanel({ type: 'collapse' })
        setData(previous => ({ ...previous, view: 'project', phase: 'project-loading', error: null }))
      }, [])

      /** 回到全局项目总览。 */
      const backToProjects = React.useCallback(() => {
        selectedProjectRef.current = null
        resumeProjectId = null
        setSelectedProjectId(null)
        setCreatingProject(false)
        setCreateError(null)
        setPlanDraftError(null)
        setDeleteTarget(null)
        setShowProjectNode(false)
        dispatchPanel({ type: 'clear-selection' })
        setData(previous => ({
          ...previous,
          view: 'overview',
          phase: 'overview',
          project: null,
          nodes: [],
          edges: [],
          plan: null,
          execution: null,
          proposals: null,
          versions: null,
          error: null,
        }))
      }, [])

      /** 删除项目（总览卡片或项目顶栏）：二次确认 → 先停引擎再删存储行。 */
      const runDeleteProject = React.useCallback(async () => {
        const target = deleteTarget
        if (target === null || deleteBusy) return
        setDeleteBusy(true)
        try {
          const body = await postJson(API.project, { action: 'delete', projectId: target.id })
          if (body.ok !== true) {
            showToast(errorText(body))
            return
          }
          setDeleteTarget(null)
          // 删的是当前打开的项目 → 回总览；总览里删卡片 → 留在总览刷新列表。
          if (data.project !== null && data.project.id === target.id) backToProjects()
          else setReloadToken(value => value + 1)
          showToast('项目已删除')
        } finally {
          setDeleteBusy(false)
        }
      }, [deleteTarget, deleteBusy, data.project, backToProjects, showToast])

      const openProjectSettings = React.useCallback(() => {
        setSettingsError(null)
        setSettingsOpen(true)
      }, [])

      /** 保存既有项目的执行配置（host 走 project action=update-settings）。 */
      const runSaveProjectSettings = React.useCallback(async (settings) => {
        if (data.project === null || settingsBusy) return
        setSettingsBusy(true)
        setSettingsError(null)
        try {
          const body = await postJson(API.project, {
            action: 'update-settings',
            projectId: data.project.id,
            settings,
          })
          if (body.ok !== true) {
            // 老宿主没有 update-settings 路由：明确提示需要重启，而不是只报「未知 action」。
            setSettingsError(body.code === 'invalid-action'
              ? '当前 DSH 宿主还没加载执行配置路由，请重启 DSH 后再保存。'
              : errorText(body))
            return
          }
          setSettingsOpen(false)
          setReloadToken(value => value + 1)
          showToast('执行配置已保存')
        } finally {
          setSettingsBusy(false)
        }
      }, [data.project, settingsBusy, showToast])

      /** 新建项目：显式选择工作区目录，创建成功后直接进入项目。 */
      const createProject = React.useCallback(async (input) => {
        if (createBusy) return
        setCreateBusy(true)
        setCreateError(null)
        try {
          const body = await postJson(API.project, {
            action: 'create',
            name: input?.name,
            cwd: input?.cwd,
            ...(input?.settings !== null && typeof input?.settings === 'object' ? { settings: input.settings } : {}),
          })
          if (body.ok !== true) {
            setCreateError(errorText(body))
            return
          }
          const created = body.data?.project
          if (created === null || created === undefined || typeof created.id !== 'string') {
            setCreateError('创建失败：响应缺少项目 id')
            return
          }
          // 老宿主会忽略 create 的 settings：创建成功但配置没落库时给出明确提示。
          const requested = input?.settings
          if (requested !== null && typeof requested === 'object') {
            const stored = created.settings !== null && typeof created.settings === 'object' ? created.settings : {}
            const notApplied = ['isolateWorktrees', 'mergeQueue', 'qualityGate', 'maxWorkers'].some(
              (key) => requested[key] !== undefined && stored[key] !== requested[key],
            )
            if (notApplied) showToast('项目已创建，但执行配置未写入：请重启 DSH 后重试')
          }
          setCreatingProject(false)
          // 新项目处于规划阶段：按 planning 处理，保留右侧面板（规划入口）。
          openProject(created.id, created.status ?? 'planning')
          setReloadToken(value => value + 1)
        } finally {
          setCreateBusy(false)
        }
      }, [createBusy, openProject, showToast])

      const startCreateProject = React.useCallback(() => {
        setCreatingProject(true)
        setCreateError(null)
        // 工作区注册表可能晚到/暂时为空，打开表单时重读一次。
        setReloadToken(value => value + 1)
      }, [])

      const cancelCreateProject = React.useCallback(() => {
        if (createBusy) return
        setCreatingProject(false)
        setCreateError(null)
      }, [createBusy])

      /** 空项目 → 打开「生成计划」表单。 */
      /** 打开项目主控会话（cwd-only，可能不在 workspace 会话列表里）。 */
      const openPlannerSession = React.useCallback(() => {
        const project = data.project
        if (project === null || typeof project.plannerSessionId !== 'string' || project.plannerSessionId === '') {
          showToast(t('hub.plannerUnavailable'))
          return
        }
        const workspace = uiWorkspaceService
        if (workspace === null || workspace === undefined || typeof workspace.openSession !== 'function') {
          showToast(t('hub.plannerUnavailable'))
          return
        }
        try {
          workspace.openSession(project.plannerSessionId)
          showToast(t('hub.plannerOpened'))
        } catch {
          showToast(t('hub.plannerUnavailable'))
        }
      }, [data.project, showToast])

      /** 在项目 workspace 发起规划会话；agent 只拆计划，审批仍回编排台。 */
      const createPlanDraft = React.useCallback(async (input) => {
        const project = data.project
        if (project === null || planDraftBusy) return
        const requirement = typeof input === 'string'
          ? input
          : (input !== null && typeof input === 'object' && typeof input.requirement === 'string' ? input.requirement : '')
        const attachments = input !== null && typeof input === 'object' && Array.isArray(input.attachments)
          ? input.attachments
          : []
        const text = requirement.trim()
        if (text === '' && attachments.length === 0) return
        setPlanDraftBusy(true)
        setPlanDraftError(null)
        try {
          const payload = {
            projectId: project.id,
            requirement: text,
            ...(attachments.length === 0 ? {} : { attachments }),
          }
          // 带附件要绕过命令通道：它的 JSON body 上限是 64 KiB；plan/draft 路由单独放宽。
          const body = attachments.length === 0
            ? await postJson(API.planDraft, payload)
            : await postJsonDirect(API.planDraft, payload)
          if (body.ok !== true) {
            setPlanDraftError(errorText(body))
            return
          }
          const driverSessionId = typeof body.data?.driverSessionId === 'string' ? body.data.driverSessionId : ''
          if (driverSessionId === '') {
            setPlanDraftError('规划已发起，但响应缺少 driverSessionId')
            return
          }
          // 不再跳转到会话：留在画布，立即绘制并选中项目节点；悬浮窗「对话」= 项目主控会话。
          setData(previous => previous.project === null
            ? previous
            : { ...previous, project: { ...previous.project, plannerSessionId: driverSessionId } })
          setShowProjectNode(true)
          dispatchPanel({ type: 'expand' })
          dispatchPanel({ type: 'select', nodeId: PROJECT_NODE_ID })
          dispatchPanel({ type: 'set-tab', tab: 'chat' })
          showToast(t('plan.started'))
        } finally {
          setPlanDraftBusy(false)
        }
      }, [data.project, planDraftBusy, showToast])

      // 诊断镜像（只读调试快照；不写 console、不落盘）。
      React.useEffect(() => {
        diag.dataPhase = data.phase
        diag.nodeCount = data.nodes.length
        diag.projectName = data.project === null ? null : data.project.name
      }, [data])

      const realNodes = Array.isArray(data.nodes) ? data.nodes : []
      const plannerSessionId = data.project !== null && typeof data.project.plannerSessionId === 'string' && data.project.plannerSessionId !== ''
        ? data.project.plannerSessionId
        : null
      // 空项目（0 节点）在以下情况绘制一个合成项目节点，让画布能显示并选中「项目」：
      // 用户刚点过「开始规划」，或项目已有主控会话（planning 进行中/重启后回来）。
      const syntheticProjectNode = fixture === null && data.view === 'project' && data.phase === 'ready'
        && data.project !== null && realNodes.length === 0 && (showProjectNode === true || plannerSessionId !== null)
        ? {
          id: PROJECT_NODE_ID,
          projectId: data.project.id,
          parentId: null,
          kind: 'project',
          name: data.project.name,
          status: 'ready',
          cat: null,
          intent: '',
          acceptance: [],
          scope: [],
          readOnly: false,
          executor: '',
          system: false,
        }
        : null
      const displayNodes = fixture !== null
        ? fixture.nodes
        : (syntheticProjectNode === null ? realNodes : [syntheticProjectNode])

      // 顶栏子智能体监控：每个节点会话 = 一个子智能体；运行中/历史分组在 shared 模型里做，
      // 这里只把 state 的 nodes + execution 喂进去（不维护第二份会话明细）。
      const subagents = React.useMemo(
        () => buildSubagentMonitor(data.nodes, data.execution),
        [data.nodes, data.execution],
      )

      const selectedNode = panel.selectedNodeId === null
        ? null
        : displayNodes.find(node => node.id === panel.selectedNodeId) ?? null
      const selectedTarget = panel.selectedNodeId === null ? null : targets[panel.selectedNodeId] ?? null
      const selectedNativeTarget = panel.selectedNodeId === null
        ? null
        : nativeChatTargets.get(`${data.project === null ? '' : data.project.id}/${panel.selectedNodeId}`) ?? null
      // 空项目：项目已有主控会话（planning 中）时自动显示合成项目节点。
      React.useEffect(() => {
        if (data.view !== 'project' || data.project === null) return
        if (realNodes.length > 0) return
        const planner = typeof data.project.plannerSessionId === 'string' && data.project.plannerSessionId !== ''
        if (planner) setShowProjectNode(true)
      }, [data.project, data.view, realNodes.length])

      // 真实节点到达后：合成项目节点消失 → 自动改选真实根节点（kind === 'project'）。
      React.useEffect(() => {
        if (panel.selectedNodeId !== PROJECT_NODE_ID) return
        if (realNodes.length === 0) return
        const root = realNodes.find(node => node.kind === 'project') ?? null
        dispatchPanel(root === null ? { type: 'clear-selection' } : { type: 'select', nodeId: root.id })
      }, [panel.selectedNodeId, realNodes])

      const selectedError = panel.selectedNodeId === null ? null : chatErrors[panel.selectedNodeId] ?? null
      const selectedOpening = panel.selectedNodeId !== null && openingNodeId === panel.selectedNodeId

      React.useEffect(() => {
        diag.chatPhase = selectedOpening
          ? 'opening'
          : selectedError !== null
            ? 'error'
            : selectedTarget !== null
              ? 'ready'
              : 'idle'
      }, [selectedOpening, selectedError, selectedTarget])

      /**
       * 画布回调桥接：选中节点（可选显式指定 tab），不在这里维护第二份 selected。
       * 不传 tab 时由 reducer 决定：面板没在显示节点 → 详情；正开着 → 保持当前 tab。
       */
      const selectNodeById = React.useCallback((nodeId, tab) => {
        if (typeof nodeId !== 'string' || nodeId === '') return
        dispatchPanel(tab === 'chat' || tab === 'detail'
          ? { type: 'select', nodeId, tab }
          : { type: 'select', nodeId })
      }, [])

      /**
       * 详情「关联需求」tag：只聚焦（居中 + 短暂高亮）目标节点，**不选中**、不切面板。
       * 用户 2026-12-03 明确：点击 tag 是为了看画布位置，不是切换当前节点。
       */
      const locateNodeOnCanvas = React.useCallback((nodeId) => {
        if (typeof nodeId !== 'string' || nodeId === '') return
        const canvas = canvasApiRef.current
        if (canvas === null || canvas === undefined) {
          showToast('画布未就绪，无法定位节点')
          return
        }
        try {
          if (typeof canvas.center !== 'function') {
            showToast('画布不支持定位节点')
            return
          }
          canvas.center(nodeId)
        } catch {
          showToast('定位节点失败')
        }
      }, [showToast])

      /**
       * 卡片/面板「对话」。
       *
       * - 有 on-screen 且属于项目工作区的 driver：走 session/open 后在悬浮面板内嵌原生 Chat；
       * - 没有（全局总览/跨工作区）：先 `session/ensure` 准备项目工作区的驱动会话，再
       *   创建节点子会话，并用宿主 `uiWorkspace.openSession(child)` 作为普通对话打开。
       *
       * 两种路径都复用节点已绑定的 child；只有 parent === driver 时才复用（spec 同款）。
       */
      const openNodeChat = React.useCallback((node) => {
        if (node === null || node === undefined || typeof node.id !== 'string') return
        const nodeId = node.id
        // 显式「对话」动作立刻落在对话 tab（面板原本关着时不要先闪一下详情）。
        dispatchPanel({ type: 'select', nodeId, tab: 'chat' })
        // 项目节点 = 项目主控会话：不创建子会话，直接在悬浮窗内嵌 planner。
        if (node.kind === 'project' || nodeId === PROJECT_NODE_ID) {
          dispatchPanel({ type: 'expand' })
          dispatchPanel({ type: 'set-tab', tab: 'chat' })
          return
        }
        // 已经开着这个节点：只有当节点又跑了一次（activeSessionId 变了）才重开——
        // 否则重复点击会重建会话，看不到最新那次执行。
        const cachedTarget = targets[nodeId]
        const executionSessionId = typeof node.activeSessionId === 'string' ? node.activeSessionId : ''
        if (cachedTarget !== undefined && (executionSessionId === '' || cachedTarget.childSessionId === executionSessionId)) return
        if (openingRef.current !== null) return
        const project = data.project
        if (project === null) return
        const driverId = data.driverId
        openingRef.current = nodeId
        setOpeningNodeId(nodeId)
        setChatErrors(previous => {
          if (previous[nodeId] === undefined) return previous
          const next = { ...previous }
          delete next[nodeId]
          return next
        })
        const fail = (message) => {
          pushDiagError('session-open', message)
          setChatErrors(previous => ({ ...previous, [nodeId]: message }))
        }
        const applyChild = (parentSessionId, childSessionId) => {
          setData(previous => ({
            ...previous,
            nodes: previous.nodes.map(entry => entry.id === nodeId
              ? { ...entry, chatSessionId: childSessionId, chatParentSessionId: parentSessionId }
              : entry),
          }))
        }

        /**
         * 统一在悬浮窗内嵌节点子代理会话（不再把用户带到普通对话）：
         * 1) 有同工作区 on-screen driver → 直接用它；否则 session/ensure 准备一个；
         * 2) session/open 创建/复用 continuable 子会话；
         * 3) setTargets(parent/child) → 面板「对话」tab 内嵌渲染。
         */
        const openEmbedded = async () => {
          let driverSessionId = typeof driverId === 'string' && driverId !== '' ? driverId : null
          if (driverSessionId === null) {
            const ensured = await postJson(API.sessionEnsure, { projectId: project.id })
            if (ensured.ok !== true) {
              fail(errorText(ensured))
              return
            }
            driverSessionId = typeof ensured.data?.driverSessionId === 'string' ? ensured.data.driverSessionId : ''
            if (driverSessionId === '') {
              fail('session/ensure: 响应缺少 data.driverSessionId')
              return
            }
          }
          const body = await postJson(API.sessionOpen, {
            sessionId: driverSessionId,
            projectId: project.id,
            nodeId,
          }, OPEN_TIMEOUT_MS)
          if (body.ok !== true) {
            fail(errorText(body))
            return
          }
          const parentSessionId = typeof body.data?.parentSessionId === 'string' && body.data.parentSessionId !== ''
            ? body.data.parentSessionId
            : driverSessionId
          const childSessionId = typeof body.data?.childSessionId === 'string' ? body.data.childSessionId : ''
          if (childSessionId === '') {
            fail('session/open: 响应缺少 data.childSessionId')
            return
          }
          setTargets(previous => ({ ...previous, [nodeId]: { parentSessionId, childSessionId } }))
          applyChild(parentSessionId, childSessionId)
          dispatchPanel({ type: 'expand' })
          dispatchPanel({ type: 'set-tab', tab: 'chat' })
        }

        void openEmbedded().finally(() => {
          openingRef.current = null
          setOpeningNodeId(null)
        })
      }, [data.driverId, data.project, targets])

      /**
       * 顶栏子智能体列表：点一行 = 画布居中 + 选中节点 + 打开对话。
       * 节点已经有 chatSessionId/chatParentSessionId 时直接嵌回原会话（历史 subagent 也能回看）；
       * 没有会话绑定时回退 `openNodeChat`（懒创建/复用节点会话）。
       */
      const openSubagent = React.useCallback((nodeId) => {
        if (typeof nodeId !== 'string' || nodeId === '') return
        const node = displayNodes.find(entry => entry.id === nodeId) ?? null
        if (node === null) return
        const canvas = canvasApiRef.current
        if (canvas !== null && canvas !== undefined && typeof canvas.center === 'function') {
          try {
            canvas.center(nodeId)
          } catch {
            // 定位失败不阻断打开对话（面板仍会打开）
          }
        }
        // 不再按 chatSessionId 直接嵌回：那个绑定可能被覆盖成空会话/旧 driver 的会话。
        // 统一走 session/open，由宿主决定开哪个（执行会话 → 审批员会话 → 绑定会话），
        // 保证点谁就是谁真正跑过的那个子智能体。
        openNodeChat(node)
      }, [displayNodes, openNodeChat])

      const refresh = React.useCallback(() => {
        openingRef.current = null
        setOpeningNodeId(null)
        setReloadToken(value => value + 1)
      }, [])

      /**
       * 静默刷新（P6-01）：等订阅推来下一次 `state` 快照（不切 loading 相位）。
       * 订阅已断线时才用一次 GET /state 兜底（正常路径没有轮询）。
       */
      const silentRefresh = React.useCallback(async () => {
        const projectId = selectedProjectRef.current
        if (projectId === null) return
        const pushed = await psWaitState(4000)
        if (pushed !== null) return
        const driverId = currentDriverSessionId()
        const query = `projectId=${encodeURIComponent(projectId)}`
          + (driverId === null ? '' : `&sessionId=${encodeURIComponent(driverId)}`)
        const body = await requestJson(`${API.state}?${query}`, { method: 'GET', headers: { accept: 'application/json' } })
        if (body.ok !== true) return
        setData(previous => previous.view === 'project' && previous.phase === 'ready'
          ? {
            ...previous,
            project: body.data?.project ?? previous.project,
            nodes: Array.isArray(body.data?.nodes) ? body.data.nodes : previous.nodes,
            edges: Array.isArray(body.data?.edges) ? body.data.edges : previous.edges,
            plan: body.data?.plan ?? previous.plan,
            execution: body.data?.execution ?? null,
            proposals: body.data?.proposals ?? previous.proposals,
            versions: body.data?.versions ?? previous.versions,
          }
          : previous)
      }, [])

      /** P3-14：项目卡暂停/停止/继续 → 真实引擎动作（失败退回可见 toast）。 */
      const runEngineAction = React.useCallback(async ({ action, current }) => {
        const project = data.project
        if (project === null) return { ok: false, message: '没有打开的项目' }
        const engineAction = action === 'start'
          ? 'start'
          : action === 'pause' && current === 'paused'
            ? 'resume'
            : action === 'stop' && current === 'stopped'
              ? 'resume'
              : action
        const sessionId = currentDriverSessionId()
        const body = await postJson(API.engine, {
          action: engineAction,
          projectId: project.id,
          ...(sessionId === null ? {} : { sessionId }),
        })
        if (body.ok !== true) return { ok: false, message: errorText(body) }
        await silentRefresh()
        const runState = engineAction === 'stop'
          ? 'stopped'
          : engineAction === 'pause'
            ? 'paused'
            : 'live'
        const notice = engineAction === 'stop'
          ? '已停止：在途 turn 已中止'
          : engineAction === 'pause'
            ? '已暂停：不再派发新 attempt'
            : engineAction === 'start'
              ? '已启动：开始派发'
              : '已恢复：继续派发'
        return { ok: true, runState, notice }
      }, [data.project, silentRefresh])

      /** P4-05：提议决策（批准 → 宿主执行传播；驳回/稍后）。 */
      const runProposalAction = React.useCallback(async (proposalId, action) => {
        const project = data.project
        if (project === null) return
        const item = (data.proposals !== null && Array.isArray(data.proposals.pending)
          ? data.proposals.pending.find((entry) => entry.proposalId === proposalId)
          : undefined)
        const body = await postJson(API.proposal, {
          action,
          proposalId,
          expectedVersion: action === 'approve' && item !== undefined && Number.isInteger(item.baseNodeVersion)
            ? item.baseNodeVersion
            : undefined,
          ...(action === 'reject' ? { reason: 'UI 驳回' } : {}),
        })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        const propagation = body.data?.propagation
        showToast(action === 'approve'
          ? (propagation?.mode === 'human' ? '已批准：需人工确认影响门禁' : '已批准：影响传播已执行')
          : action === 'reject' ? '已驳回提议' : '已稍后处理（2h）')
      }, [data.project, data.proposals, silentRefresh, showToast])

      /** P5-06：受阻节点人工重试（blocked → ready）。 */
      const runRetryNode = React.useCallback(async (nodeId) => {
        const project = data.project
        if (project === null) return
        const body = await postJson(API.retry, { projectId: project.id, nodeId })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        showToast('已重试：等待引擎派发（引擎未运行请先点启动引擎）')
      }, [data.project, silentRefresh, showToast])

      /** S3：变更集人工审批（approve = decide + apply；reject = 关闭变更集）。 */
      const runChangesetAction = React.useCallback(async (changesetId, decision) => {
        const project = data.project
        if (project === null || typeof changesetId !== 'string') return
        const body = await postJson(API.changeset, {
          action: 'decide',
          projectId: project.id,
          changesetId,
          decision,
          ...(decision === 'reject' ? { reason: 'UI 驳回' } : { reason: 'UI 批准' }),
        })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        if (body.data?.needsSecondApproval === true) {
          const approved = Array.isArray(body.data.approvals) ? body.data.approvals.length : 1
          const required = body.data.requiredApprovals ?? 2
          showToast(`已记录第 ${String(approved)}/${String(required)} 名审批人：critical 风险需另一名独立审批者再批准一次`)
          return
        }
        showToast(decision === 'approve' ? '变更集已批准并应用（树版本 +1，受影响节点标 stale）' : '变更集已驳回')
      }, [data.project, silentRefresh, showToast])

      /** S5：抽样复核（approve=复核通过，reject=误放）。 */
      const runAuditAction = React.useCallback(async (decisionId, verdict) => {
        const project = data.project
        if (project === null || typeof decisionId !== 'string') return
        const body = await postJson(API.audit, {
          action: 'review',
          projectId: project.id,
          decisionId,
          verdict,
          ...(verdict === 'reject' ? { reason: 'UI 标记误放' } : { reason: 'UI 复核通过' }),
        })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        showToast(verdict === 'reject' ? '已记录抽样误放（reject）' : '抽样复核通过')
      }, [data.project, silentRefresh, showToast])

      /** S6：证据重放（只读校验记录哈希/命令哈希/验收项/依赖锁）。 */
      const runEvidenceReplay = React.useCallback(async (evidenceId) => {
        const project = data.project
        if (project === null || typeof evidenceId !== 'string') return
        const body = await postJson(API.evidence, { action: 'replay', projectId: project.id, evidenceId })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        const replay = body.data?.replay
        showToast(replay?.ok === true ? `证据重放一致（${evidenceId}）` : `证据重放不一致：${String((replay?.mismatches ?? []).join(', ') || '未知')}`)
      }, [data.project, showToast])

      /** P4-05：影响门禁决策（批准 → 分支解阻并 stale 重排）。 */
      const runGateAction = React.useCallback(async (gateId, action) => {
        const project = data.project
        if (project === null) return
        const body = await postJson(API.gate, { action, projectId: project.id, gateId })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        showToast(action === 'approve' ? '门禁已批准：受影响分支重排' : '门禁已驳回')
      }, [data.project, silentRefresh, showToast])

      // P6-01：画布不再轮询；状态由订阅连接的 `state` 事件推送（见数据层 effect）。

      /** 计划审批（human-only）：批准 / 驳回当前 planVersion，成功后重读 state。 */
      const runPlanAction = React.useCallback(async (action, extra) => {
        const project = data.project
        if (project === null || approvalBusy) return
        setApprovalBusy(true)
        try {
          const body = await postJson(API.action, {
            projectId: project.id,
            action,
            expectedVersion: Number.isInteger(project.planVersion) ? project.planVersion : undefined,
            ...(extra !== null && typeof extra === 'object' ? extra : {}),
          })
          if (body.ok !== true) {
            showToast(errorText(body))
            return
          }
          const planVersion = body.data?.plan?.planVersion ?? project.planVersion
          showToast(action === 'approve-plan'
            ? `已批准计划 v${String(planVersion)}，叶子已置 ready`
            : action === 'reject-plan'
              ? '已驳回计划，项目回到 planning'
              : action === 'approve-final-review'
                ? `终审通过，计划 v${String(planVersion)} 已生效`
                : action === 'reject-final-review'
                  ? '终审驳回，项目回到 planning'
                  : action === 'retry-approval'
                    ? '已重新发起自动审批，进度见审批节点'
                    : action === 'retry-final-review'
                      ? '已重新发起终审，进度见终审节点'
                      : '计划动作已完成')
          refresh()
        } finally {
          setApprovalBusy(false)
        }
      }, [data.project, approvalBusy, refresh, showToast])

      // toast 自动消失（原型 `.overlay-notice` 类似；这里 2.6s，避免停留过久挡画布）。
      React.useEffect(() => {
        if (toast === null) return undefined
        const timer = setTimeout(() => { setToast(null) }, 2600)
        return () => clearTimeout(timer)
      }, [toast])

      // ── 画布（Task 6b）：数据派生（host nodes/edges → 原型节点形状）/ 回调桥接 / 性能 fixture ──
      // fixture 只由显式调试开关下的 `window.orchestratorDebug.perf(count)` 设置（不入库、不落盘）。
      const canvasProject = fixture === null ? data.project : fixture.project
      const canvasNodes = displayNodes
      const canvasEdges = fixture === null ? data.edges : fixture.edges
      const canvasResetKey = `${data.project === null ? '' : data.project.id}:${String(reloadToken)}:${fixture === null ? 'live' : `perf-${String(fixture.count)}-${String(fixture.nonce)}`}`

      // P5-04：adapt 耗时埋点（真实数据路径，只写 ui.log）。React.useMemo 内不能有副作用，
      // 计时结果先落 ref，再由 effect 上报一次。
      const adaptPerfRef = React.useRef(null)
      // 适配是纯函数（shared `canvas-data.js`，构建时内联）：换数据才重算，画布以 key 重挂载。
      const canvasGraph = React.useMemo(() => {
        const t0 = typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now()
        const graph = adaptCanvasGraph({ project: canvasProject, nodes: canvasNodes, edges: canvasEdges, execution: data.execution, approval: data.approval })
        const t1 = typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now()
        adaptPerfRef.current = {
          ms: Math.round((t1 - t0) * 10) / 10,
          nodes: graph.nodes.length,
          edges: Array.isArray(canvasEdges) ? canvasEdges.length : 0,
        }
        return graph
      }, [canvasProject, canvasNodes, canvasEdges, data.execution, data.approval])
      React.useEffect(() => {
        const entry = adaptPerfRef.current
        if (entry === null) return
        adaptPerfRef.current = null
        reportUiAction('canvas:perf', { detail: { kind: 'adapt', ...entry } })
      }, [canvasGraph])

      /** 画布「对话」/双击：按 id 找到 host 节点，走 Task 5 的 openNodeChat（会话复用/打开）。 */
      const openNodeChatById = React.useCallback((nodeId) => {
        if (typeof nodeId !== 'string') return
        const node = data.nodes.find((entry) => entry.id === nodeId) ?? null
        if (node !== null) openNodeChat(node)
      }, [data.nodes, openNodeChat])

      // `window.orchestratorDebug.perf(count)`：合成 fixture 挂到画布上，等「实测高 + 首次 fit」收敛后
      // 再采 renderMs / tier / 卡片高；传 0 清除 fixture。只用于人工/自动化性能验收。
      // 采样口径：startedAt → 首屏 2×rAF → `#nodes` 连续 2 帧签名不变（且不在 measuring）
      // → 额外 1 帧确认 → 采样；`renderMs` 是「到收敛」的总时长，`firstPaintMs` 是 2×rAF 上界。
      // 只有显式调试开关打开时才挂 perfRunner（默认不装配这条验收专用链路）。
      React.useEffect(() => {
        if (!DEBUG_ENABLED || typeof window === 'undefined') return undefined
        const scheduleFrame = (callback) => {
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(callback)
          else setTimeout(callback, 16)
        }
        const nextFrame = () => new Promise((resolve) => {
          scheduleFrame(() => { resolve() })
        })
        const round1 = value => Math.round(value * 10) / 10
        const now = () => (typeof performance === 'object' ? performance.now() : Date.now())
        /** 画布引擎快照：`#nodes` 在 shadow root 里，`document.getElementById` 拿不到。 */
        const canvasSnapshot = () => {
          const api = canvasApiRef.current
          if (api === null || api === undefined || typeof api.getPerfSnapshot !== 'function') return null
          try {
            return api.getPerfSnapshot()
          } catch {
            return null
          }
        }
        /** `#nodes` 的稳定签名：卡高 + .body.scrollHeight + tier + world transform + measuring。 */
        const settleSignature = () => {
          const snapshot = canvasSnapshot()
          if (snapshot === null) return null
          const cards = snapshot.cards.map((card) => `${String(card.styleHeight)}:${String(card.bodyScrollHeight)}`)
          return `${cards.join('|')}::${String(snapshot.tier)}:${String(snapshot.transform ?? '')}::${snapshot.measuring ? 'measuring' : 'idle'}`
        }
        /** 等 `#nodes` 连续 2 帧签名不变（且不在 measuring）+ 额外 1 帧确认。 */
        const waitSettled = async (maxFrames = 180) => {
          let previous = null
          let stableFrames = 0
          for (let frame = 0; frame < maxFrames; frame += 1) {
            await nextFrame()
            const signature = settleSignature()
            if (signature === null) {
              previous = null
              stableFrames = 0
              continue
            }
            if (signature === previous) stableFrames += 1
            else {
              previous = signature
              stableFrames = 0
            }
            if (stableFrames >= 2 && !signature.endsWith('measuring')) {
              await nextFrame()
              return { settled: true, frames: frame + 3 }
            }
          }
          return { settled: false, frames: maxFrames }
        }
        const summarize = (list) => (list.length === 0
          ? { count: 0, min: 0, max: 0 }
          : { count: list.length, min: Math.round(Math.min(...list)), max: Math.round(Math.max(...list)) })
        const run = async (requested) => {
          const count = Number.isFinite(requested) ? Math.floor(requested) : 200
          if (count <= 0) {
            setFixture(null)
            diag.measuredCards = null
            return { ok: true, cleared: true, settled: true }
          }
          // 调试便利：主面板没挂载时先打开，否则没有 #nodes 可测。
          if (getPanelSnapshot().overlayOpen !== true) dispatchPanel({ type: 'open-overlay' })
          const built = buildPerfFixture(count)
          diag.measuredCards = null
          const startedAt = now()
          // nonce：重复 perf(count) 也要重挂载画布（重置实测高/视图/折叠）。
          const nonce = `${String(Date.now())}-${String(Math.random()).slice(2, 7)}`
          setFixture({ count: built.nodes.length, nonce, nodes: built.nodes, edges: built.edges, project: built.project })
          // 首屏上界：两帧 = 至少跨过一个渲染帧（与 P0 基准页同口径）。
          await nextFrame()
          await nextFrame()
          const firstPaintMs = now() - startedAt
          const settle = await waitSettled()
          const settledAt = now()
          const snapshot = canvasSnapshot()
          const cards = snapshot === null ? [] : snapshot.cards
          // `height` = offsetHeight：布局高，不受 #world 的 scale 影响。
          const cardHeight = card => card.height
          const leafHeights = cards.filter(card => card.isContainer === false).map(cardHeight)
          const containerHeights = cards.filter(card => card.isContainer === true).map(cardHeight)
          const settledHeight = { leaf: summarize(leafHeights), container: summarize(containerHeights) }
          // P0-7 卡片实测高口径：首次收敛（fit 前，通常 normal tier）的内容高；small tier 会
          // 隐藏正文/指标，收敛后高度回落到 136/124 兜底，因此两组都返回、别混用。
          let cardHeightMeasured = null
          let contentTier = null
          const measured = snapshot === null ? null : snapshot.measuredCards
          diag.measuredCards = measured
          if (measured !== null) {
            const parentIds = new Set(built.nodes.map(node => node.parentId).filter(id => id !== null && id !== undefined))
            const contentLeaf = []
            const contentContainer = []
            for (const [id, height] of Object.entries(measured.heights)) {
              if (parentIds.has(id)) contentContainer.push(height)
              else contentLeaf.push(height)
            }
            cardHeightMeasured = { leaf: summarize(contentLeaf), container: summarize(contentContainer) }
            contentTier = measured.tier
          }
          const nodeAttrs = ['data-node-id', 'data-kind', 'data-status', 'data-state', 'data-selected', 'data-rel']
          const missing = cards.length === 0
            ? nodeAttrs.slice()
            : nodeAttrs.filter(attr => cards[0].attrs[attr] === null || cards[0].attrs[attr] === undefined)
          return {
            ok: true,
            settled: settle.settled,
            settleFrames: settle.frames,
            renderMs: round1(settledAt - startedAt),
            firstPaintMs: round1(firstPaintMs),
            count: cards.length,
            leaves: leafHeights.length,
            containers: containerHeights.length,
            dependsEdges: built.edges.length,
            tier: snapshot === null ? null : snapshot.tier,
            /** 卡片内容实测高（首次收敛 / fit 前，P0-7 契约：leaf ≥136、container ≥124）。 */
            cardHeight: cardHeightMeasured ?? settledHeight,
            contentTier,
            /** 收敛后当前 tier 的 DOM 高度（small tier 内容隐藏 → 回落 136/124 兜底，不固定高）。 */
            cardHeightSettled: settledHeight,
            dataAttrsMissing: missing,
          }
        }
        perfRunner = run
        return () => { perfRunner = null }
      }, [])

      // 文件预览的打开状态（Esc 级联用布尔值做依赖，避免每次请求都重装监听）。
      const filePreviewOpen = filePreview !== null

      // 全局快捷键（只在编排台主面板挂载且焦点不在输入框时生效）：
      //   Esc  原型级联：先收画布浮层/右键菜单 → 再收起面板 → 最后离开主面板；
      //   O    切换面板（收起 ↔ 展开）；? 打开原型快捷键浮层。
      React.useEffect(() => {
        if (!panel.overlayOpen) return undefined
        const onKeyDown = (event) => {
          if (event.isComposing === true) return
          // 画布搜索框在 shadow root 里：`event.target` 会被 retarget 成宿主 div，
          // 必须走 composedPath 才认得出「焦点在输入框」，否则 O / Esc 会被画布抢走。
          const path = typeof event.composedPath === 'function' ? event.composedPath() : []
          const origin = path.length > 0 && path[0] instanceof Element ? path[0] : event.target
          const typing = origin instanceof Element && (
            origin.tagName === 'INPUT'
            || origin.tagName === 'TEXTAREA'
            || origin.tagName === 'SELECT'
            || origin.isContentEditable === true
          )
          if (typing) return
          const state = getPanelSnapshot()
          // 画布内的 Esc 前两级（快捷键浮层 / 右键菜单）在画布 shadowRoot 里就消费并 stopPropagation；
          // 焦点在 light DOM（面板）时这里补问一次，保证「? 浮层 → 菜单 → 面板 → 返回对话」的级联一致。
          if (event.key === 'Escape') {
            // 文件预览在最上层：Esc 先关预览，不级联到「收起面板 / 离开主面板」。
            if (filePreviewOpen) {
              event.preventDefault()
              setFilePreview(null)
              return
            }
            const canvas = canvasApiRef.current
            if (canvas !== null && typeof canvas.hideTransient === 'function' && canvas.hideTransient()) {
              event.preventDefault()
              return
            }
            event.preventDefault()
            // Esc 级联：面板可见（有选中或空态）→ 先收起面板（FAB 出现，不 release）；
            // 面板已收起 → 再离开主面板（此时才 unmount 面板并 release 会话）。
            if (derivePanelVisibility(state).panelVisible) {
              dispatchPanel({ type: 'collapse' })
              return
            }
            // Task 6g：Esc 级联到顶层 = 离开编排台主面板、回 conversation。
            if (state.overlayOpen) exitToConversation()
            return
          }
          if (event.key === '?') {
            const canvas = canvasApiRef.current
            if (canvas !== null && typeof canvas.showShortcuts === 'function') {
              event.preventDefault()
              canvas.showShortcuts()
            } else {
              showToast('画布还没有就绪，快捷键浮层暂不可用')
            }
            return
          }
          if (event.metaKey === true || event.ctrlKey === true || event.altKey === true) return
          if (event.key === 'o' || event.key === 'O') {
            event.preventDefault()
            // 头部唯一按钮 = 缩小；O 对「有选中 / 空态」都做面板收起↔恢复切换。
            if (derivePanelVisibility(state).panelHidden) dispatchPanel({ type: 'expand' })
            else dispatchPanel({ type: 'collapse' })
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => { window.removeEventListener('keydown', onKeyDown) }
      }, [panel.overlayOpen, showToast, filePreviewOpen])

      if (!panel.overlayOpen) return null

      // 头部「关闭」= 缩小到 FAB：面板隐藏就显示 FAB（空态面板也一视同仁）。
      // 对话体保持 mounted（不 release），点 FAB `expand` 直接恢复，不重新 retain。
      const fabVisible = derived.fabVisible
      const nodes = data.nodes
      const inOverview = data.view === 'overview'
      const counts = data.project === null ? null : countsOfNodes(data.nodes)
      if (counts !== null) {
        const merges = data.versions !== null && data.versions !== undefined && Array.isArray(data.versions.merges) ? data.versions.merges : []
        counts.mergeQueue = merges.filter((item) => item.status === 'queued' || item.status === 'merging').length
      }
      // 有节点才挂载 shadow 画布；项目加载中 / 无节点显示空态（画布骨架不挂载）。
      // fixture（显式调试开关下的 `orchestratorDebug.perf`）不依赖真实项目数据；有画布数据就挂载。
      const canvasReady = !inOverview && (data.phase === 'ready' || fixture !== null) && canvasNodes.length > 0
      // 项目还没有计划（0 节点且无主控会话/未点生成计划）：不显示右侧悬浮窗与右下角 FAB。
      const emptyNoPlan = !inOverview && fixture === null && data.phase === 'ready'
        && data.project !== null && realNodes.length === 0 && syntheticProjectNode === null
      const emptyPhase = data.phase === 'ready' ? 'no-nodes' : data.phase

      return h('div', {
        className: 'orch-main',
        'data-orch-surface': PANEL_SURFACE,
        'data-surface': PANEL_SURFACE,
        'data-orch-view': data.view,
        // Task 6e/6g：macOS Desktop 的窗口拖动区（Electron `-webkit-app-region:drag`）来自页头
        // `[data-window-drag]` 行；本主面板在 `#root` 内、盖住了这些行，但**窗口区域不是按
        // 绘制层级裁剪的**，所以页头矩形会继续吞掉画布顶部（项目卡四个按钮中心）的鼠标事件，
        // 只剩按钮边缘可点。DSH 0.2.2-rc.1 起要求自定义浮层显式排除自己的可见矩形：
        // `data-window-drag-exclude`（ui-web base.css → no-drag）。这里在整块主面板上排除。
        'data-window-drag-exclude': '',
        role: 'region',
        'aria-label': 'Lattice',
      },
      h('style', null, OVERLAY_CSS),
      h(OrchestratorBar, {
        view: data.view,
        project: data.project,
        counts,
        subagents,
        onOpenSubagent: openSubagent,
        creating: creatingProject,
        onBack: backToProjects,
        onRefresh: refresh,
        onNewProject: startCreateProject,
        onOpenSettings: openProjectSettings,
        onDeleteProject: () => { setDeleteTarget({ id: data.project.id, name: data.project.name, running: data.project.status === 'running' }) },
      }),
      inOverview
        ? h(ProjectHub, {
          data,
          creating: creatingProject,
          createBusy,
          createError,
          onStartCreate: startCreateProject,
          onCancelCreate: cancelCreateProject,
          onCreate: createProject,
          onOpenProject: openProject,
          onDeleteProject: (project) => {
            setDeleteTarget({ id: project.id, name: project.name, running: project.status === 'running' })
          },
          onRefresh: refresh,
        })
        : h('div', { className: 'orch-body', 'data-orch-view': 'project' },
          canvasReady
            ? h(PrototypeCanvasSurface, {
              key: canvasResetKey,
              data: canvasGraph,
              selectedNodeId: fixture === null ? panel.selectedNodeId : null,
              panelVisible,
              apiRef: canvasApiRef,
              onSelect: (nodeId) => { selectNodeById(nodeId) },
              onOpenChat: openNodeChatById,
              onOpenDetail: (nodeId) => { selectNodeById(nodeId, 'detail') },
              // 画布点空白 → reducer `deselect`（清空选中并关闭面板；Task 5 已有逻辑）。
              onDeselect: () => { dispatchPanel({ type: 'deselect' }) },
              onCloseOverlay: () => { exitToConversation() },
              onRefresh: refresh,
              onNotice: showToast,
              onUiAction: (action, detail) => reportUiAction(action, detail ?? null),
              onEngineAction: runEngineAction,
            })
            : h(ProjectLanding, {
              phase: emptyPhase,
              project: data.project,
              busy: planDraftBusy,
              // 旧 host 的 state 没有 capabilities 字段：禁用附件入口，避免静默丢附件。
              attachmentsSupported: data.capabilities !== null && data.capabilities !== undefined
                && data.capabilities.attachments === true,
              // ready 时显示 composer 的提交错误；加载/失败相位显示 state 读取错误。
              error: data.phase === 'ready' ? planDraftError : (data.error ?? null),
              onSubmit: createPlanDraft,
              onRefresh: refresh,
            }),
          emptyNoPlan
            ? null
            : h(ChatFab, {
            visible: fabVisible,
            expanded: !panelHidden,
            buttonRef: fabRef,
            // 审批中的计划门禁不算「等人」：它由审批员子代理推进，用户不需要动手。
            // 容器（project/phase）的 awaiting-human 是子树聚合，不是「等人点」；审批中的门禁也不算。
            alert: Array.isArray(data.nodes) && data.nodes.some((node) => node !== null && typeof node === 'object'
              && node.status === 'awaiting-human'
              && node.kind !== 'project' && node.kind !== 'phase'
              && node.id !== approvingGateIdOf(data.approval)),
            onExpand: () => dispatchPanel({ type: 'expand' }),
          }),
          emptyNoPlan
            ? null
            : h(ChatPanel, {
            panel,
            panelHidden,
            selectedNode,
            projectChatSessionId: plannerSessionId,
            nodes: data.nodes,
            edges: data.edges,
            versions: data.versions,
            driverId: data.driverId,
            project: data.project,
            plan: data.plan,
            approval: data.approval,
            execution: data.execution,
            proposals: data.proposals,
            approvalBusy,
            inlineChat: data.context?.inlineChat === true,
            onApprovePlan: (stage) => { void runPlanAction(stage === 'final' ? 'approve-final-review' : 'approve-plan') },
            onRejectPlan: (reason, stage) => { void runPlanAction(stage === 'final' ? 'reject-final-review' : 'reject-plan', { reason }) },
            onRetryPlan: (stage) => { void runPlanAction(stage === 'final' ? 'retry-final-review' : 'retry-approval') },
            onProposalAction: (proposalId, action) => { void runProposalAction(proposalId, action) },
            onGateAction: (gateId, action) => { void runGateAction(gateId, action) },
            onRetryNode: (nodeId) => { void runRetryNode(nodeId) },
            onChangesetAction: (changesetId, decision) => { void runChangesetAction(changesetId, decision) },
            onAuditAction: (decisionId, verdict) => { void runAuditAction(decisionId, verdict) },
            onEvidenceReplay: (evidenceId) => { void runEvidenceReplay(evidenceId) },
            onLocateNode: locateNodeOnCanvas,
            target: selectedTarget,
            nativeTarget: selectedNativeTarget,
            opening: selectedOpening ? panel.selectedNodeId : null,
            error: selectedError,
            sessions,
            SessionProvider,
            renderFactorySlot,
            panelRef,
            onSetTab: (tab) => dispatchPanel({ type: 'set-tab', tab }),
            // 头部唯一按钮 = 缩小（`collapse`）：面板隐藏 + FAB，不 release；只有离开主面板才 release。
            onCollapse: () => dispatchPanel({ type: 'collapse' }),
            onOpenChat: () => { if (selectedNode !== null) openNodeChat(selectedNode) },
          })),
        deleteTarget !== null
          ? h('div', {
            className: 'orch-modal-backdrop',
            'data-orch-modal': 'delete-project',
            onClick: (event) => { if (event.target === event.currentTarget && !deleteBusy) setDeleteTarget(null) },
          },
          h('div', { className: 'orch-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '删除项目' },
            h('div', { className: 'orch-modal-title' }, '删除项目？'),
            h('div', { className: 'orch-note' }, `将删除项目「${deleteTarget.name}」及其全部节点、边、执行记录与提议，不可恢复。`),
            deleteTarget.running === true
              ? h('div', {
                className: 'orch-note',
                'data-orch-delete-running': '1',
                style: { color: 'var(--orch-amber, #a3630a)' },
              }, '项目正在运行：删除会先停止引擎，再级联删除。')
              : null,
            h('div', { className: 'orch-create-actions orch-delete-actions' },
              h('button', {
                type: 'button',
                className: 'orch-btn orch-btn-danger',
                'data-orch-act': 'confirm-delete-project',
                disabled: deleteBusy,
                onClick: () => { void runDeleteProject() },
              }, deleteBusy ? '删除中…' : '删除'),
              h('button', {
                type: 'button',
                className: 'orch-btn',
                disabled: deleteBusy,
                onClick: () => { setDeleteTarget(null) },
              }, '取消'))))
          : null,
      settingsOpen && data.project !== null
        ? h('div', {
          className: 'orch-modal-backdrop',
          'data-orch-modal': 'project-settings',
          onClick: (event) => { if (event.target === event.currentTarget && !settingsBusy) setSettingsOpen(false) },
        },
        h('div', {
          className: 'orch-modal orch-settings-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('hub.settingsTitle'),
        }, h(ProjectSettingsForm, {
          project: data.project,
          busy: settingsBusy,
          error: settingsError,
          onSubmit: (settings) => { void runSaveProjectSettings(settings) },
          onCancel: () => { if (!settingsBusy) setSettingsOpen(false) },
        })))
        : null,
      // 面板内文件预览：聊天里点文件链接时（面板模式下宿主的右侧栏不可用）走这里。
      filePreview === null
        ? null
        : h(FilePreviewModal, { request: filePreview, onClose: () => { setFilePreview(null) } }),
      // 画布反馈 toast：light DOM + 固定底部居中 + z-index 高于面板（原型 `.overlay-notice` 同款
      // 位置，但不再受 shadow 层叠/面板遮挡）。`role=status` 让读屏也能读到。
      toast === null
        ? null
        : h('div', {
          className: 'orch-toast',
          'data-orch-toast': 'true',
          'data-orch-toast-text': toast.text,
          'data-theme': hostTheme,
          // Task 6g：主面板只占中间列，toast 改成相对主面板居中（CSS 的 left/bottom/
          // transform 不变，只把 fixed 换成 absolute——否则会按整个窗口居中、偏向侧栏）。
          style: { position: 'absolute' },
          role: 'status',
          'aria-live': 'polite',
        }, toast.text))

    }

