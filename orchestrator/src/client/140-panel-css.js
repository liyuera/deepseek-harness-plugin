    // ───────────────────────── 主面板 CSS（只留宿主 + Task 5 面板 / FAB / 空态）─────────────────────────
    const OVERLAY_CSS = `/* Task 6b/6g：主面板只剩「承载 shadow 画布的宿主 + Task 5 的 React 面板/FAB + 空态」。
   画布 CSS 在 shadow root 内（原型 stage 原样复用），这里不再有第二套自绘卡片/边/小地图样式。 */
.orch-canvas-host{position:absolute;inset:0;z-index:0;display:flex;min-width:0;min-height:0;
  pointer-events:auto;-webkit-app-region:no-drag}
.orch-canvas-empty{position:absolute;inset:0;z-index:1;display:flex;align-items:center;justify-content:center}
.orch-main{
  --orch-bg:var(--dsw-alias-bg-base,#ffffff);
  --orch-surface:var(--dsw-alias-bg-layer-1,#ffffff);
  /* 弹窗/提示卡底色：沿用图层 1（浅色=白、深色=深灰），不能再写死 #fff。 */
  --orch-card:var(--dsw-alias-bg-layer-1,#ffffff);
  --orch-border:var(--dsw-alias-border-l1,#e7e7e2);
  --orch-border-strong:var(--dsw-alias-border-l2,#d5d5cf);
  --orch-text:var(--dsw-alias-label-primary,#1f1f1f);
  --orch-text-2:var(--dsw-alias-label-secondary,#5f6368);
  --orch-text-3:var(--dsw-alias-label-tertiary,color-mix(in srgb,var(--dsw-alias-label-secondary,#5f6368) 62%,transparent));
  --orch-accent:var(--dsw-alias-brand-primary,#4d6bfe);
  --orch-accent-soft:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 12%,transparent);
  --orch-green:var(--dsw-alias-state-success-primary,#1f9d55);
  --orch-green-soft:color-mix(in srgb,var(--dsw-alias-state-success-primary,#1f9d55) 13%,transparent);
  --orch-amber:var(--dsw-alias-state-warn-primary,#8a4f08);
  --orch-amber-soft:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#8a4f08) 14%,transparent);
  --orch-red:var(--dsw-alias-state-error-primary,#d64545);
  --orch-red-soft:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d64545) 12%,transparent);
  --orch-slate:var(--dsw-alias-state-idle-primary,#64748b);
  --orch-slate-soft:color-mix(in srgb,var(--dsw-alias-state-idle-primary,#64748b) 14%,transparent);
  --orch-violet:var(--dsw-alias-brand-primary,#7b61ff);
  --orch-violet-soft:color-mix(in srgb,var(--dsw-alias-brand-primary,#7b61ff) 12%,transparent);
  --orch-canvas-bg:color-mix(in srgb,var(--dsw-alias-bg-base,#ffffff) 97%,var(--dsw-alias-label-primary,#1f1f1f) 3%);
  /* Task 6g：主面板占满 main 槽（中间列），**不是**全屏覆盖层——
     .mainPanel 是 flex 列，这里用相对定位 + flex:1 填满它；absolute 子元素（画布宿主/
     面板/FAB）相对本容器定位，左上角不再压住左侧栏。 */
  position:relative;flex:1 1 auto;width:100%;height:100%;display:flex;flex-direction:column;
  min-width:0;min-height:0;overflow:hidden;background:var(--orch-bg);color:var(--orch-text);
  font-size:13px;line-height:1.5;pointer-events:auto;
  /* Task 6e/6g：主面板整块声明 no-drag（与 [data-window-drag-exclude] 双保险），
     避免 macOS 页头拖动区继续吞掉画布顶部控件的 hover/click。 */
  -webkit-app-region:no-drag;
}
.orch-main,.orch-main *{box-sizing:border-box}
.orch-main svg{display:block;flex:none}
.orch-btn{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:8px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;line-height:16px;cursor:pointer;white-space:nowrap;
  transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease,opacity .14s ease}
.orch-btn:hover{color:var(--orch-text);border-color:var(--orch-border-strong)}
.orch-btn:disabled{opacity:.5;cursor:not-allowed}
.orch-kindicon{width:22px;height:22px;flex:none;border-radius:6px;display:flex;align-items:center;justify-content:center;margin-top:1px}
.orch-kindicon svg{width:13px;height:13px}
.orch-chip{font-size:10px;line-height:16px;padding:0 6px;border-radius:20px;font-weight:600;white-space:nowrap;flex:none}
.orch-chip-slate{background:var(--orch-slate-soft);color:var(--orch-slate)}
.orch-chip-accent{background:var(--orch-accent-soft);color:var(--orch-accent)}
/* P5-07：总览卡状态色与画布 modechip 使用同一套原型字面色板（canvas 影子 DOM 不读 DSW 别名）。 */
.orch-chip-green{background:#e9f7ef;color:#1f9d55}
.orch-chip-amber{background:#fdf3e2;color:#8a4f08}
.orch-chip-red{background:#fdecec;color:#d64545}
/* DSH 实际深色标记是 body[data-ds-dark-theme]（见 110-theme 的 detectHostTheme），
   data-theme 只覆盖画布 shadow 宿主；两个都认，避免深色下状态 chip 仍是浅色底。 */
[data-theme="dark"] .orch-chip-green,
body[data-ds-dark-theme] .orch-chip-green{background:#1c2c24;color:#59c98a}
[data-theme="dark"] .orch-chip-amber,
body[data-ds-dark-theme] .orch-chip-amber{background:#2e2519;color:#f0b873}
[data-theme="dark"] .orch-chip-red,
body[data-ds-dark-theme] .orch-chip-red{background:#2f1e1e;color:#ef7d7d}
/* 新项目落地页：几何与 token 直接对齐 DSH 新会话页（HeroShell + InputBar）：
   headline 26/32 wt500 + 34px mark；卡片 max-width 952、radius 28、elevation-soft、
   padding-top 8；输入 14/24、min-height 52；底栏 + 28 / send 34（info fill，disabled 0.4）。
   按需求不含 workspace/preset 选择、工作树、权限与模型选择。 */
.orch-landing{position:absolute;inset:0;z-index:1;display:flex;align-items:center;justify-content:center;
  padding:24px;overflow:auto}
.orch-landing-inner{width:min(984px,100%);margin:auto;display:flex;flex-direction:column;gap:32px;
  padding-bottom:32px}
.orch-brand{display:flex;flex-wrap:wrap;column-gap:10px;row-gap:12px;align-items:center;justify-content:center;
  min-width:0;font-size:26px;line-height:32px;font-weight:500;
  color:var(--dsw-alias-label-primary,var(--orch-text))}
.orch-brand-mark{display:block;flex:none;overflow:visible;color:var(--dsw-alias-label-primary,var(--orch-text))}
.orch-brand-title-group{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;
  column-gap:7px;row-gap:4px;min-width:0}
.orch-brand-name{margin:0;font-size:26px;line-height:32px;font-weight:500;
  color:var(--dsw-alias-label-primary,var(--orch-text));white-space:nowrap}
.orch-brand-version{align-self:flex-start;margin-top:2px;padding:1px 7px 0;
  border:.5px solid var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));
  border-radius:999px;background:var(--dsw-alias-state-business-tertiary,#e8efff);
  color:var(--dsw-alias-label-primary-bluish,#123);
  font-family:var(--ds-font-family-code,'SF Mono',ui-monospace,Menlo,monospace);
  font-size:12px;line-height:18px;font-weight:500;white-space:nowrap}
.orch-composer{box-sizing:border-box;position:relative;display:flex;flex-direction:column;gap:12px;
  width:100%;max-width:952px;margin:0 auto;padding-top:8px;border:0;min-width:0;
  --dsw-elevation-stroke-color:var(--dsw-alias-border-l2,var(--orch-border));
  border-radius:var(--dsw-radius-panel,28px);
  background:var(--dsw-specific-input-major,var(--orch-surface));
  box-shadow:var(--dsw-elevation-soft,0 0 0 .5px var(--orch-border),0 4px 16px rgba(16,24,40,.03),0 0 24px rgba(16,24,40,.03));
  font-size:var(--dsh-content-font-size,14px);
  line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.orch-composer textarea{box-sizing:border-box;width:100%;min-height:52px;max-height:336px;resize:none;
  border:0;outline:none;background:transparent;padding:4px 8px 0 14px;
  color:var(--dsw-alias-label-primary,var(--orch-text));
  font:inherit;font-size:inherit;line-height:inherit;
  caret-color:var(--dsw-alias-state-business-primary,var(--orch-accent));
  white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere}
.orch-composer textarea::placeholder{color:var(--dsw-alias-label-caption,var(--orch-text-3));opacity:1}
.orch-composer textarea:disabled{opacity:.6}
.orch-composer-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;
  gap:12px;padding:2px 8px 6px;min-width:0}
.orch-composer-tools{display:flex;align-items:center;gap:12px;min-width:0;flex:1 1 auto}
.orch-composer-hint{min-width:0;font-size:13px;line-height:20px;font-weight:500;
  color:var(--dsw-alias-label-secondary,var(--orch-text-2));
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-attach{display:grid;place-items:center;flex:none;width:28px;height:28px;padding:0;
  border:0;border-radius:999px;background:var(--dsw-specific-selector,color-mix(in srgb,var(--orch-text) 8%,transparent));
  color:var(--dsw-alias-label-primary,var(--orch-text));cursor:pointer;transition:background-color .1s ease}
.orch-attach:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid,color-mix(in srgb,var(--orch-text) 14%,transparent))}
.orch-attach:disabled{opacity:.5;cursor:default}
.orch-attach:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--orch-accent));outline-offset:2px}
.orch-send{display:grid;place-items:center;flex:none;width:34px;height:34px;padding:0;border:0;
  border-radius:999px;background:var(--dsw-alias-button-info-fill,#3964fe);
  color:var(--dsw-alias-label-on-color,#fff);cursor:pointer;transform:translateY(-2px);
  transition:background-color .1s ease}
.orch-send:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#2f56e8)}
.orch-send:disabled{opacity:.4;cursor:default}
.orch-send:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--orch-accent));outline-offset:2px}
.orch-send-spin{width:14px;height:14px;border-radius:50%;
  border:2px solid var(--dsw-alias-label-on-color,#fff);border-top-color:transparent;
  animation:orch-spin .8s linear infinite}
.orch-composer.is-dropping{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-state-business-primary,#3964fe),
  var(--dsw-elevation-soft,0 0 0 .5px var(--orch-border))}
.orch-file-input{display:none}
.orch-attachments{display:flex;align-items:stretch;gap:10px;min-width:0;
  padding:2px 10px 0;margin-bottom:-6px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}
.orch-attachments::-webkit-scrollbar{display:none}
.orch-attachment{position:relative;flex:none}
.orch-attachment-image{width:64px;height:64px}
.orch-attachment-thumb{display:block;width:64px;height:64px;object-fit:cover;
  border:.5px solid var(--dsw-alias-border-l2-darkmode-thin,rgba(0,0,0,.1));
  border-radius:var(--dsw-radius-xl,20px);
  background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}
.orch-attachment-file{display:inline-flex;align-items:center;gap:10px;width:240px;height:64px;
  padding:0 12px;box-sizing:border-box;text-align:left;
  border:.5px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));
  border-radius:var(--dsw-radius-lg,16px);
  background:var(--dsw-specific-input-major,transparent)}
.orch-attachment-fileicon{display:inline-flex;flex:none;align-items:center;justify-content:center;
  width:28px;height:28px;color:var(--dsw-alias-label-secondary,var(--orch-text-2))}
.orch-attachment-meta{display:flex;flex:1;flex-direction:column;min-width:0;padding:8px 0}
.orch-attachment-name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;
  color:var(--dsw-alias-label-primary,var(--orch-text));font-size:14px;font-weight:500;line-height:22px}
.orch-attachment-size{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;
  color:var(--dsw-alias-label-tertiary,var(--orch-text-3));font-size:12px;line-height:15px}
.orch-attachment-remove{position:absolute;top:4px;right:4px;z-index:1;display:grid;place-items:center;
  width:18px;height:18px;padding:0;border:0;border-radius:50%;
  background:var(--dsw-alias-button-contrast-fill,var(--orch-text-2));
  color:var(--dsw-alias-label-primary-inverted,#fff);cursor:pointer;
  opacity:0;transition:opacity .2s ease-in-out}
.orch-attachment-file .orch-attachment-remove{top:6px;right:6px}
.orch-attachment:hover .orch-attachment-remove,
.orch-attachment-remove:focus-visible{opacity:1}
@media (hover:none),(pointer:coarse){.orch-attachment-remove{opacity:1}}
.orch-attachment-file:hover .orch-attachment-name{padding-right:18px}
.orch-attachment-reading{display:inline-flex;align-items:center;gap:8px;flex:none;
  font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,var(--orch-text-3))}
.orch-spinner-sm{width:16px;height:16px;border-width:2px}
@media (max-width:720px){
  .orch-landing{padding:16px}
  .orch-landing-inner{width:100%;gap:24px}
  .orch-composer-hint{white-space:normal}
}
.orch-landing-state{display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;
  font-size:12.5px;line-height:1.7;color:var(--orch-text-2)}
.orch-landing-state strong{font-size:13px;font-weight:600;color:var(--orch-text)}
.orch-spinner{width:20px;height:20px;border-radius:50%;flex:none;
  border:2px solid color-mix(in srgb,var(--orch-accent) 22%,transparent);border-top-color:var(--orch-accent);
  animation:orch-spin .8s linear infinite}
@keyframes orch-spin{to{transform:rotate(360deg)}}
@media (max-width:720px){
  .orch-landing{padding:24px 16px 48px}
  .orch-brand-name{font-size:27px}
  .orch-brand-mark{width:38px;height:38px}
  .orch-composer-hint{white-space:normal}
}
@media (prefers-reduced-motion:reduce){.orch-spinner,.orch-send-spin{animation:none}}
.orch-panel{position:absolute;right:16px;top:70px;bottom:16px;width:404px;z-index:40;
  display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;
  background:var(--orch-surface);border:1px solid var(--orch-border);border-radius:14px;
  box-shadow:0 18px 48px rgba(16,24,40,.16);transition:opacity .16s,transform .16s}
.orch-panel.orch-hidden{opacity:0;transform:translateY(8px) scale(.98);pointer-events:none}
.orch-panel.orch-no-selection .orch-cp-tabs{opacity:.35;pointer-events:none}
.orch-panel:focus{outline:none}
.orch-cp-head{display:flex;align-items:flex-start;gap:8px;padding:11px 12px 9px;border-bottom:1px solid var(--orch-border);flex:none}
.orch-cp-head .orch-kindicon{width:24px;height:24px;border-radius:7px;margin-top:0}
.orch-cp-title{flex:1;min-width:0}
.orch-cp-title h3{margin:0;font-size:13px;font-weight:650;line-height:18px;color:var(--orch-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-cp-sub{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;font-size:10.5px;color:var(--orch-text-3)}
.orch-panel[data-orch-panel='chat'] [data-orch-permission-trigger='hidden']{display:none!important}
.orch-cp-btn{width:24px;height:24px;flex:none;display:flex;align-items:center;justify-content:center;
  border:none;border-radius:6px;background:transparent;color:var(--orch-text-3);cursor:pointer;padding:0}
.orch-cp-btn:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f1f1f) 6%,transparent);color:var(--orch-text)}
.orch-cp-tabs{display:flex;align-items:center;gap:2px;padding:7px 10px 0;flex:none}
.orch-cptab{font:inherit;font-size:11.5px;line-height:18px;padding:4px 10px;border-radius:6px;border:none;
  background:transparent;color:var(--orch-text-2);cursor:pointer}
.orch-cptab.on{background:var(--orch-slate-soft);color:var(--orch-text);font-weight:600}
.orch-cptab:disabled{cursor:not-allowed}
.orch-cp-chat{flex:1;min-height:0;display:flex;overflow:hidden;background:var(--orch-surface)}
.orch-native-chat{display:flex;width:100%;height:100%;min-width:0;min-height:0}
.orch-cp-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overflow-x:clip;padding:12px}
.orch-cp-body::-webkit-scrollbar{width:8px;height:0}
.orch-cp-body::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f1f1f) 14%,transparent);border-radius:8px}
.orch-cp-placeholder{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:6px;padding:18px;text-align:center;font-size:12px;line-height:1.65;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-cp-placeholder strong{font-size:12.5px;font-weight:600;color:var(--orch-text)}
.orch-detail{display:flex;flex-direction:column;gap:14px;min-width:0;max-width:100%;overflow-wrap:anywhere}
/* 用户 2026-12-07：详情内容一律不得超出面板。长命令/路径在任意位置断行，
   并且所有后代都允许收缩（flex/grid 默认 min-width:auto 会被最长单词顶住，
   只把外层设成 overflow-x:hidden 会裁掉文字）。 */
.orch-detail *{min-width:0;max-width:100%}
.orch-detail .orch-sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}
.orch-subh{font-size:10.5px;font-weight:650;color:var(--orch-text-3);letter-spacing:.04em}
.orch-dep{display:flex;flex-direction:column;gap:6px}
/* 用户 2026-12-03：每一条依赖单独成卡——上面是节点名，下面是 from→to 走向，视觉上一眼成组；
   同时名称/走向都完整展示（可换行，不省略）。 */
.orch-dep-item{display:flex;flex-direction:column;align-items:flex-start;gap:4px;min-width:0;
  padding:7px 9px;border:1px solid var(--orch-border);border-radius:8px;
  background:color-mix(in srgb,var(--orch-text) 2.5%,var(--orch-surface))}
.orch-dep-item span{min-width:0;max-width:100%;font-size:11.5px;line-height:1.55;font-weight:600;
  color:var(--orch-text);white-space:normal;overflow-wrap:anywhere}
.orch-dep-item code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;max-width:100%;
  white-space:normal;overflow-wrap:anywhere;background:var(--orch-slate-soft);padding:2px 6px;border-radius:4px;color:var(--orch-text-3)}
.orch-kv .v code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;background:var(--orch-slate-soft);padding:1px 5px;border-radius:4px;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-check .b[data-orch-check="unverified"]{color:var(--orch-text-3)}
.orch-dsec{display:flex;flex-direction:column;gap:6px}
.orch-dsec-h{font-size:10.5px;font-weight:650;color:var(--orch-text-3);letter-spacing:.06em;text-transform:uppercase}
/* 第三层验收：任务历史 / 验收子节点核对项与文档 */
.orch-acc-list{display:flex;flex-direction:column;gap:4px}
.orch-acc-row{display:grid;grid-template-columns:64px 82px minmax(0,1fr);gap:6px;align-items:baseline;
  width:100%;font:inherit;font-size:10.5px;line-height:16px;text-align:left;padding:4px 7px;border-radius:6px;
  border:1px solid transparent;background:var(--orch-slate-soft);color:var(--orch-text-2);cursor:pointer}
.orch-acc-row:hover{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-acc-row:focus-visible{outline:2px solid color-mix(in srgb,var(--orch-accent) 45%,transparent);outline-offset:1px}
.orch-acc-row-round{font-weight:650;color:var(--orch-text);font-variant-numeric:tabular-nums;white-space:nowrap}
.orch-acc-row-status{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.orch-acc-row-doc{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px}
/* 用户 2026-12-07：核对项从三列表格改成卡片。
   404 面板里 table-layout:auto 会按「核对项全文」的最大内容宽度分配列宽：
   长命令（一次几百字符、没有空格）把整表撑到 400px 以上横向溢出，
   ID / 结果两列只剩一个字符宽，变成竖排。卡片是一列布局，宽度始终等于面板。 */
.orch-acc-checks{display:flex;flex-direction:column;gap:6px}
.orch-acc-check{display:flex;flex-direction:column;gap:4px;min-width:0;padding:7px 9px;
  border:1px solid var(--orch-border);border-radius:8px;
  background:color-mix(in srgb,var(--orch-text) 2%,var(--orch-surface))}
.orch-acc-check-head{display:flex;align-items:center;gap:6px;min-width:0}
.orch-acc-check-mark{flex:none;font-size:10.5px;font-weight:700;line-height:15px}
.orch-acc-check[data-tone="pass"] .orch-acc-check-mark{color:var(--orch-green)}
.orch-acc-check[data-tone="fail"] .orch-acc-check-mark{color:var(--orch-red)}
.orch-acc-check[data-tone="pending"] .orch-acc-check-mark{color:var(--orch-text-3)}
.orch-acc-check-id{flex:0 1 auto;min-width:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;
  line-height:15px;color:var(--orch-text-3);background:var(--orch-slate-soft);padding:1px 5px;border-radius:4px;
  overflow-wrap:anywhere}
.orch-acc-check-verdict{flex:none;margin-left:auto;font-size:10px;font-weight:600;line-height:15px;color:var(--orch-text-3)}
.orch-acc-check[data-tone="pass"] .orch-acc-check-verdict{color:var(--orch-green)}
.orch-acc-check[data-tone="fail"] .orch-acc-check-verdict{color:var(--orch-red)}
.orch-acc-check-text{min-width:0;max-width:100%;font-size:11px;line-height:1.65;color:var(--orch-text-2);overflow-wrap:anywhere;word-break:break-word}
.orch-acc-check-note{min-width:0;max-width:100%;font-size:10.5px;line-height:1.6;color:var(--orch-text-3);
  padding-left:7px;border-left:2px solid var(--orch-border);overflow-wrap:anywhere;word-break:break-word}
.orch-acc-doc-wrap{display:flex;flex-direction:column;gap:8px}
.orch-acc-doc{max-width:100%;max-height:280px;overflow:auto;margin:0;padding:8px 10px;border:1px solid var(--orch-border);border-radius:8px;
  background:var(--orch-surface);color:var(--orch-text-2);font-size:10.5px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.orch-acc-shots{display:flex;flex-direction:column;gap:6px}
.orch-acc-shots img{display:block;max-width:100%;height:auto;border:1px solid var(--orch-border);border-radius:8px;background:var(--orch-surface)}
.orch-kv{display:grid;grid-template-columns:70px minmax(0,1fr);min-width:0;max-width:100%;gap:6px;font-size:11.5px;line-height:1.6}
.orch-kv .k{color:var(--orch-text-3)}
.orch-kv .v{min-width:0;color:var(--orch-text-2);word-break:break-word}
.orch-check{display:flex;gap:6px;min-width:0;font-size:11.5px;line-height:1.6;color:var(--orch-text-2)}
.orch-check .b{flex:none;color:var(--orch-green)}
/* 验收标准里的核对命令可能是一次几百字符、没有空格的 token；
   文本必须能作为 flex item 收缩并任意断行，否则整行会撑出面板横向滚动条。 */
.orch-check-text{min-width:0;max-width:100%;overflow-wrap:anywhere;word-break:break-word}
.orch-scopelist{display:flex;flex-direction:column;gap:3px}
.orch-scopelist code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;width:fit-content;max-width:100%;
  overflow-wrap:anywhere;background:var(--orch-slate-soft);padding:2px 6px;border-radius:5px;color:var(--orch-text-2)}
/* 用户 2026-12-03：关联需求 tag 可点击（选中 + 画布居中）；意图内容也用 tag 样式。 */
.orch-req-tag{display:flex;align-items:baseline;gap:7px;width:100%;font:inherit;font-size:10.5px;line-height:16px;
  padding:3px 8px;border-radius:6px;border:1px solid transparent;background:var(--orch-slate-soft);
  color:var(--orch-text-2);cursor:pointer;text-align:left;transition:background-color .14s ease,color .14s ease}
.orch-req-id{flex:none;font-weight:650;color:var(--orch-text);font-variant-numeric:tabular-nums}
.orch-req-name{min-width:0;white-space:normal;overflow-wrap:anywhere;line-height:1.5}
.orch-req-tag:hover{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-req-tag:hover .orch-req-id{color:var(--orch-accent)}
.orch-req-tag:focus-visible{outline:2px solid color-mix(in srgb,var(--orch-accent) 45%,transparent);outline-offset:1px}
.orch-tag{display:inline-block;max-width:100%;padding:2px 8px;border-radius:6px;background:var(--orch-slate-soft);
  color:var(--orch-text-2);font-size:11.5px;line-height:1.6;overflow-wrap:anywhere}
/* 用户 2026-12-03：会话 id tag 撑满剩余宽度（grid 的 1fr 列）。 */
.orch-session-id{display:block;width:100%;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 用户 2026-12-03：最近执行按 attempt 分组卡片；失败/摘要完整展示，视觉收敛。 */
.orch-attempts{display:flex;flex-direction:column;gap:8px}
.orch-attempt{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--orch-border);
  border-radius:9px;background:var(--orch-surface)}
.orch-attempt-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.orch-attempt-no{font-size:11.5px;font-weight:650;color:var(--orch-text);font-variant-numeric:tabular-nums}
.orch-attempt-trigger{font-size:10px;line-height:16px;padding:0 6px;border-radius:20px;
  background:var(--orch-slate-soft);color:var(--orch-text-3);white-space:nowrap}
.orch-attempt-fail{font-size:11px;line-height:1.55;color:var(--orch-red);overflow-wrap:anywhere;
  background:color-mix(in srgb,var(--orch-red) 8%,transparent);
  border:1px solid color-mix(in srgb,var(--orch-red) 28%,var(--orch-border));border-radius:7px;padding:5px 7px}
.orch-attempt-meta{font-size:10.5px;line-height:1.5;color:var(--orch-text-3)}
.orch-attempt-summary{font-size:11.5px;line-height:1.62;color:var(--orch-text-2);overflow-wrap:anywhere;
  white-space:pre-wrap;background:var(--orch-slate-soft);border-radius:7px;padding:6px 8px}
.orch-attempts-count{font-size:10.5px;color:var(--orch-text-3);text-align:right}
.orch-note{min-width:0;max-width:100%;font-size:11.5px;line-height:1.6;color:var(--orch-text-2);overflow-wrap:anywhere}
/* === 语义按钮（P2.15 统一规范） ===
   删除/驳回/批准等带语义色的按钮：常态「镂空」= 透明底 + 同色描边 + 同色文字；
   hover = 填充同色 + 白字 + 轻投影；active 压深；focus-visible 同色 ring；disabled 降不透明度。
   颜色由 --tone 决定：danger=红、warn=琥珀、success=绿（审批批准用绿、驳回用警告色）。 */
.orch-btn-danger{--tone:var(--orch-red)}
.orch-btn-warn{--tone:var(--orch-amber)}
.orch-btn-success{--tone:var(--orch-green)}
.orch-btn-danger,.orch-btn-warn,.orch-btn-success{background:transparent;
  border-color:color-mix(in srgb,var(--tone) 34%,var(--orch-border));color:var(--tone);
  transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease}
.orch-btn-danger:hover,.orch-btn-warn:hover,.orch-btn-success:hover{background:var(--tone);border-color:var(--tone);color:#fff;
  box-shadow:0 2px 6px color-mix(in srgb,var(--tone) 28%,transparent)}
.orch-btn-danger:active,.orch-btn-warn:active,.orch-btn-success:active{
  background:color-mix(in srgb,var(--tone) 86%,#000);border-color:color-mix(in srgb,var(--tone) 86%,#000);color:#fff;box-shadow:none}
.orch-btn-danger:focus-visible,.orch-btn-warn:focus-visible,.orch-btn-success:focus-visible{
  outline:2px solid color-mix(in srgb,var(--tone) 45%,transparent);outline-offset:1px}
.orch-btn-danger:disabled,.orch-btn-warn:disabled,.orch-btn-success:disabled{
  opacity:.55;background:transparent;color:var(--tone);box-shadow:none}
.orch-modal-title{font-size:14px;font-weight:650;color:var(--orch-text);margin-bottom:6px}
/* 删除弹窗：说明与按钮组之间留更大间距（原约 6px → 18px，+200%）。 */
.orch-delete-actions{margin-top:18px}
/* P2.7 修复：待人工/停滞提示在 **light DOM**（悬浮面板）里，必须用 overlay 的 --orch-* tokens；
   之前样式只写在画布 shadow CSS，面板里等于没样式（浏览器默认按钮）。 */
.orch-cp-alert{display:flex;align-items:flex-start;gap:8px;margin:8px 12px 0;padding:8px 10px;border-radius:10px;
  font-size:11px;line-height:1.55;font-weight:400;color:var(--orch-text-2);
  border:1px solid color-mix(in srgb,var(--orch-red) 30%,var(--orch-border));
  background:color-mix(in srgb,var(--orch-red) 7%,var(--orch-card))}
.orch-cp-alert[data-tone="warn"]{border-color:color-mix(in srgb,var(--orch-amber) 32%,var(--orch-border));background:color-mix(in srgb,var(--orch-amber) 9%,var(--orch-card))}
.orch-cp-alert .a-ic{width:14px;height:14px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
  background:var(--orch-red);color:#fff;font-size:9px;font-weight:800;line-height:1;flex:none;margin-top:1px}
.orch-cp-alert[data-tone="warn"] .a-ic{background:var(--orch-amber)}
.orch-cp-alert .a-text{flex:1;min-width:0}
.orch-cp-alert .a-text b{color:var(--orch-text);font-weight:650}
.orch-cp-alert .a-act{flex:none;align-self:center;border:1px solid color-mix(in srgb,var(--orch-red) 34%,var(--orch-border));
  background:transparent;padding:2px 9px;border-radius:7px;font:inherit;font-size:10.5px;font-weight:650;
  color:var(--orch-red);cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease,border-color .14s ease}
.orch-cp-alert .a-act:hover{background:var(--orch-red);border-color:var(--orch-red);color:#fff}
.orch-cp-alert[data-tone="warn"] .a-act{color:var(--orch-amber);border-color:color-mix(in srgb,var(--orch-amber) 34%,var(--orch-border))}
.orch-note code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;background:var(--orch-slate-soft);padding:1px 4px;border-radius:4px}
.orch-approve{display:inline-flex;align-items:center;gap:5px;align-self:flex-start;padding:4px 12px;border-radius:7px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;cursor:not-allowed;opacity:.55}
/* P2：计划审批面（详情 tab） */
/* 审批块只保留警告色描边，不加底色（用户要求）；hover/展开时仍只变边框。 */
.orch-approval{display:flex;flex-direction:column;gap:8px;padding:9px 10px;border:1px solid color-mix(in srgb,var(--orch-amber) 48%,var(--orch-border));
  border-radius:9px;background:transparent;transition:border-color .16s ease,background-color .16s ease}
.orch-approval-h{font-size:12px;font-weight:650;color:var(--orch-text)}
.orch-plan-checks{display:flex;flex-direction:column;gap:3px;max-height:150px;overflow:auto}
.orch-plan-check{display:flex;align-items:center;gap:6px;min-width:0;font-size:10.5px;line-height:1.5;color:var(--orch-text-2)}
.orch-plan-check code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;min-width:0;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;background:var(--orch-surface);padding:1px 5px;border-radius:4px;border:1px solid var(--orch-border)}
.orch-plan-check span{flex:none;font-size:9.5px;color:var(--orch-text-3)}
.orch-plan-wave{display:flex;flex-direction:column;gap:3px}
.orch-plan-wave-item{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--orch-text-2)}
.orch-plan-wave-item code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;color:var(--orch-text-3);
  background:var(--orch-surface);padding:1px 5px;border-radius:4px;border:1px solid var(--orch-border)}
.orch-plan-risk{display:flex;flex-direction:column;gap:2px;font-size:10.5px;line-height:1.5;color:var(--orch-amber)}
/* 风险明细：标签 + 任务名（可点定位）+ 命中原文，人工据此判断 high 风险是否可接受。 */
/* 风险明细：标签语义（会出什么事）+ 每个任务的写入面/影响面/兜底 + 命中原文。 */
.orch-risk-sec{display:flex;flex-direction:column;gap:6px;padding:8px 9px;border:1px solid color-mix(in srgb,var(--orch-amber) 30%,var(--orch-border));border-radius:8px}
.orch-risk-list{display:flex;flex-direction:column;gap:9px}
.orch-risk-group{display:flex;flex-direction:column;gap:4px;padding-top:6px;border-top:1px dashed color-mix(in srgb,var(--orch-border-strong) 60%,transparent)}
.orch-risk-group:first-child{padding-top:0;border-top:0}
.orch-risk-why{display:flex;align-items:flex-start;gap:6px;font-size:11px;line-height:1.55;color:var(--orch-text)}
.orch-risk-verify{font-size:10.5px;line-height:1.55;color:var(--orch-text-3)}
.orch-risk-item[data-orch-risk-context='test'],.orch-risk-item[data-orch-risk-context='doc']{background:transparent;border:1px dashed color-mix(in srgb,var(--orch-border-strong) 55%,transparent)}
.orch-risk-item-head{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
.orch-risk-context{flex:none;font-size:9px;line-height:15px;padding:0 5px;border-radius:4px;border:1px solid var(--orch-border);color:var(--orch-text-3)}
.orch-risk-context-prod{background:var(--orch-red-soft);border-color:transparent;color:var(--orch-red)}
.orch-risk-item{display:flex;flex-direction:column;gap:2px;padding:5px 7px;border-radius:6px;background:color-mix(in srgb,var(--orch-amber) 5%,transparent)}
.orch-risk-tag{flex:none;font-size:9.5px;line-height:16px;padding:0 6px;border-radius:4px;background:var(--orch-amber-soft);color:var(--orch-amber);white-space:nowrap}
.orch-risk-node{align-self:flex-start;max-width:100%;padding:0;border:0;background:transparent;color:var(--orch-text);font:inherit;font-size:11px;font-weight:600;
  cursor:pointer;text-decoration:underline dotted;text-underline-offset:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-risk-node:hover{color:var(--orch-accent)}
.orch-risk-facts{font-size:10.5px;line-height:1.55;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-risk-gap{font-size:10.5px;line-height:1.55;color:var(--orch-red);overflow-wrap:anywhere}
.orch-risk-ok{font-size:10.5px;line-height:1.55;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-risk-cmds{display:flex;flex-direction:column;gap:2px}
.orch-risk-cmd{display:flex;align-items:baseline;gap:5px;font-size:9.5px;line-height:1.5;color:var(--orch-text-3);min-width:0}
.orch-risk-cmd span{flex:none}
.orch-risk-cmd code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;color:var(--orch-text-2);
  background:var(--orch-surface);padding:1px 5px;border-radius:4px;border:1px solid var(--orch-border);overflow-wrap:anywhere}
.orch-risk-hit{font-size:9.5px;line-height:1.5;color:var(--orch-text-3);overflow-wrap:anywhere}
.orch-risk-match{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;color:var(--orch-text-2);
  background:var(--orch-surface);padding:1px 5px;border-radius:4px;border:1px solid var(--orch-border);overflow-wrap:anywhere}
.orch-approval-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px}
.orch-approval-reason{flex:1;min-width:120px;border:1px solid var(--orch-border);border-radius:6px;background:var(--orch-surface);
  color:var(--orch-text);font:inherit;font-size:11px;padding:4px 7px;outline:none}
.orch-approval-reason:focus{border-color:var(--orch-accent)}
.orch-fab{position:absolute;right:16px;bottom:70px;width:46px;height:46px;border-radius:14px;z-index:45;
  display:none;align-items:center;justify-content:center;background:var(--orch-surface);
  border:1px solid var(--orch-border);box-shadow:0 12px 28px rgba(16,24,40,.18);color:var(--orch-accent);cursor:pointer;padding:0}
.orch-fab.show{display:flex}
.orch-fab:hover{box-shadow:0 18px 48px rgba(16,24,40,.2)}
.orch-fab-dot{position:absolute;top:8px;right:9px;width:7px;height:7px;border-radius:50%;background:var(--orch-amber)}
/* v0.5：有待人工节点时 FAB 红点脉冲，收起面板也不漏提醒 */
.orch-fab-dot[data-alert="true"]{background:var(--orch-red);animation:pulse-red 1.6s infinite}
.orch-fab svg{width:20px;height:20px}
/* Task 6d：画布反馈 toast（light DOM）。位置/圆角/阴影/配色取原型 .overlay-notice，
   z-index:120 高于面板(40)/FAB(45)/快捷键浮层抬升的宿主(60)，且用原型字面色板两套。 */
.orch-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:120;
  max-width:min(560px,calc(100% - 40px));padding:7px 13px;border-radius:9px;border:1px solid #d9d9d3;
  background:#ffffff;box-shadow:0 8px 16px rgba(16,24,40,.06),0 24px 48px rgba(16,24,40,.10);
  color:#5f6368;font-size:11.5px;line-height:1.5;text-align:center;pointer-events:none;white-space:normal;
  animation:orch-toast-in .16s ease-out}
.orch-toast[data-theme="dark"]{background:#1f2125;border-color:#3a3e45;color:#a1a7ae;
  box-shadow:0 8px 16px rgba(0,0,0,.4),0 24px 48px rgba(0,0,0,.5)}
@keyframes orch-toast-in{from{opacity:0;transform:translateX(-50%) translateY(6px)}to{opacity:1;transform:translateX(-50%) translateY(0)}}
@media (prefers-reduced-motion:reduce){.orch-panel{transition:none}.orch-toast{animation:none}.orch-modal,.orch-modal-backdrop{animation:none}}
/* ── P2.5 全局项目总览 / 顶栏 ───────────────────────────────────────── */
.orch-head{flex:none;height:46px;display:flex;align-items:center;gap:12px;padding:0 16px;
  /* 侧栏收起时 DSH 会在主面板左上角浮出展开按钮（frame .leadingSeat）。
     头部是 z-index 55 的实心底，会盖住它导致「收起后再也点不开」；
     按宿主契约让出 --dsh-frame-leading-clearance（未收起时为 0）。 */
  margin-left:var(--dsh-frame-leading-clearance,0px);
  border-bottom:1px solid var(--orch-border);background:var(--orch-surface);z-index:55}
.orch-head-back{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border-radius:7px;
  border:1px solid var(--orch-border);background:var(--orch-bg);color:var(--orch-text-2);
  font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.orch-head-back:hover{color:var(--orch-text);border-color:var(--orch-border-strong)}
.orch-head-title{min-width:0;flex:1;display:flex;flex-direction:column;gap:1px}
.orch-head-title strong{font-size:13px;font-weight:650;line-height:17px;color:var(--orch-text);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-head-title span{font-size:10.5px;line-height:14px;color:var(--orch-text-3);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-head-actions{flex:none;display:flex;align-items:center;gap:8px}
.orch-head-counts{font-size:10.5px;color:var(--orch-text-3);white-space:nowrap}
/* ── 顶栏子智能体运行监控（用户 2026-12-03）──────────────────────────────
   chip = 总数 + 运行中脉冲点；hover / 点击打开 popover，点行 = 选中节点 + 打开对话。
   .orch-head 的 z-index 抬到 55（高于悬浮面板 40、低于弹窗 60），否则下拉会被面板盖住。 */
.orch-sub-wrap{position:relative;display:flex;flex:none}
.orch-sub-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:8px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;line-height:16px;cursor:pointer;white-space:nowrap;
  transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease}
.orch-sub-chip:hover,.orch-sub-chip.is-open{color:var(--orch-text);border-color:var(--orch-border-strong);
  background:color-mix(in srgb,var(--orch-text) 3%,var(--orch-surface))}
.orch-sub-chip:focus-visible{outline:2px solid var(--orch-accent);outline-offset:2px}
.orch-sub-dot{position:relative;width:7px;height:7px;border-radius:50%;flex:none;background:var(--orch-slate)}
.orch-sub-chip.is-live .orch-sub-dot{background:var(--orch-accent)}
.orch-sub-chip.is-live .orch-sub-dot::after{content:'';position:absolute;inset:-3px;border-radius:50%;
  border:1.5px solid color-mix(in srgb,var(--orch-accent) 55%,transparent);animation:orch-sub-ping 1.6s ease-out infinite}
@keyframes orch-sub-ping{0%{transform:scale(.55);opacity:.9}70%{transform:scale(1.55);opacity:0}100%{transform:scale(1.55);opacity:0}}
.orch-sub-label{font-variant-numeric:tabular-nums}
.orch-sub-pop{position:absolute;top:calc(100% + 12px);right:0;z-index:80;width:404px;
  max-width:calc(100vw - 40px);max-height:min(440px,calc(100vh - 140px));display:flex;flex-direction:column;
  overflow:hidden;background:var(--orch-surface);border:1px solid var(--orch-border);border-radius:14px;
  box-shadow:0 18px 48px rgba(16,24,40,.18);animation:orch-sub-in .14s ease-out}
@keyframes orch-sub-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
.orch-sub-pinned{flex:none;max-height:210px;overflow:auto;padding:6px 6px 0}
.orch-sub-pinned::-webkit-scrollbar{width:8px}
.orch-sub-pinned::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--orch-text) 14%,transparent);border-radius:8px}
.orch-sub-body{flex:1;min-height:0;overflow:auto;padding:6px;border-top:1px solid var(--orch-border)}
.orch-sub-body::-webkit-scrollbar{width:8px}
.orch-sub-body::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--orch-text) 14%,transparent);border-radius:8px}
.orch-sub-section{padding:2px 2px 4px}
.orch-sub-section-h{display:flex;align-items:center;justify-content:space-between;
  padding:4px 8px 2px;font-size:10px;font-weight:650;letter-spacing:.05em;color:var(--orch-text-3)}
.orch-sub-count{font-variant-numeric:tabular-nums}
.orch-sub-rows{display:flex;flex-direction:column;gap:1px}
.orch-sub-row{display:flex;align-items:center;gap:9px;width:100%;padding:7px 8px;border:none;border-radius:9px;
  background:transparent;color:var(--orch-text);font:inherit;text-align:left;cursor:pointer;
  transition:background-color .12s ease}
.orch-sub-row:hover,.orch-sub-row:focus-visible{background:var(--orch-slate-soft);outline:none}
.orch-sub-row:focus-visible{box-shadow:inset 0 0 0 1.5px var(--orch-accent)}
.orch-sub-state{width:9px;height:9px;border-radius:50%;flex:none;background:var(--orch-slate)}
.orch-sub-row[data-state='running'] .orch-sub-state{background:var(--orch-accent);box-shadow:0 0 0 3px var(--orch-accent-soft)}
.orch-sub-row[data-state='done'] .orch-sub-state{background:var(--orch-green)}
.orch-sub-row[data-state='failed'] .orch-sub-state,.orch-sub-row[data-state='blocked'] .orch-sub-state{background:var(--orch-red)}
.orch-sub-row[data-state='awaiting-human'] .orch-sub-state{background:var(--orch-red);box-shadow:0 0 0 3px var(--orch-red-soft)}
.orch-sub-row[data-state='stale'] .orch-sub-state{background:var(--orch-amber)}
.orch-sub-main{display:flex;flex-direction:column;gap:1px;flex:1;min-width:0}
.orch-sub-name{font-size:12px;line-height:17px;font-weight:600;color:var(--orch-text);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-sub-meta{display:flex;align-items:center;gap:6px;min-width:0;font-size:10.5px;line-height:14px;color:var(--orch-text-3)}
.orch-sub-kind{flex:none}
.orch-sub-id{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;line-height:13px;
  background:var(--orch-slate-soft);color:var(--orch-text-3);padding:0 5px;border-radius:4px}
.orch-sub-side{display:flex;flex-direction:column;align-items:flex-end;gap:1px;flex:none;
  font-variant-numeric:tabular-nums;text-align:right}
.orch-sub-time{font-size:10.5px;line-height:15px;color:var(--orch-text-2);white-space:nowrap}
.orch-sub-status{font-size:9.5px;line-height:13px;color:var(--orch-text-3);white-space:nowrap}
.orch-sub-row[data-state='running'] .orch-sub-status{color:var(--orch-accent)}
.orch-sub-row[data-state='done'] .orch-sub-status{color:var(--orch-green)}
.orch-sub-row[data-state='failed'] .orch-sub-status,.orch-sub-row[data-state='blocked'] .orch-sub-status{color:var(--orch-red)}
.orch-sub-row[data-state='awaiting-human'] .orch-sub-status{color:var(--orch-red)}
.orch-sub-row[data-state='stale'] .orch-sub-status{color:var(--orch-amber)}
.orch-sub-go{flex:none;padding-left:2px;color:var(--orch-text-3);font-size:15px;line-height:1}
.orch-sub-none{padding:4px 8px 6px;font-size:11px;color:var(--orch-text-3)}
.orch-sub-foot{flex:none;padding:7px 14px;border-top:1px solid var(--orch-border);
  background:var(--orch-surface);font-size:10px;line-height:14px;color:var(--orch-text-3);border-radius:0 0 13px 13px}
@media (prefers-reduced-motion:reduce){
  .orch-sub-pop{animation:none}
  .orch-sub-chip.is-live .orch-sub-dot::after{animation:none;opacity:.35}
}
.orch-body{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
.orch-body .orch-panel{top:64px;bottom:16px}
/* FAB 保持基类 right:16px / bottom:70px（原型 .chatfab 同款）：画布右下角 zoombar 占
   16px 底距 + 36px 高，FAB 再下移到 20px 会直接压住缩放的「适应画面」按钮（用户反馈重叠）。
   这里不要再加 .orch-body .orch-fab 的 bottom 覆盖；要改位置请同时确认 zoombar 顶边（52px）。 */
.orch-hub{position:relative;flex:1 1 auto;min-height:0;overflow:auto;padding:22px 28px 48px;display:flex;flex-direction:column;gap:20px}
/* 弹窗层级最高（60）：高于右侧悬浮面板（40）与画布控件，遮罩同时压暗面板。 */
.orch-modal-backdrop{position:absolute;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,23,42,.38)}
.orch-modal{width:440px;max-width:100%;background:var(--orch-card,#fff);border:1px solid var(--orch-border,#e5e7eb);border-radius:14px;box-shadow:0 24px 60px rgba(15,23,42,.24);padding:18px 20px;
  animation:orch-modal-in .16s ease-out}
@keyframes orch-modal-in{from{opacity:0;transform:translateY(6px) scale(.985)}to{opacity:1;transform:none}}
@keyframes orch-backdrop-in{from{opacity:0}to{opacity:1}}
.orch-modal-backdrop{animation:orch-backdrop-in .14s ease-out}
.orch-modal .orch-create{background:transparent;border:0;box-shadow:none;padding:0}
.orch-modal .orch-create-title{font-size:15px}
/* 面板内文件预览：面板模式下宿主的右侧栏没有在屏会话，聊天里的文件链接落到这里。 */
.orch-file-modal{width:min(920px,100%);height:min(78vh,760px);max-height:100%;display:flex;flex-direction:column;
  padding:0;overflow:hidden}
.orch-file-head{display:flex;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid var(--orch-border);min-width:0}
.orch-file-title{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}
.orch-file-title strong{font-size:13px;font-weight:650;line-height:18px;color:var(--orch-text);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-file-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;line-height:15px;
  color:var(--orch-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-file-meta{flex:none;font-size:10.5px;color:var(--orch-text-3);white-space:nowrap;font-variant-numeric:tabular-nums}
.orch-file-body{flex:1 1 auto;min-height:0;overflow:auto;background:var(--orch-surface)}
.orch-file-placeholder{display:flex;align-items:center;justify-content:center;height:100%;padding:24px;
  color:var(--orch-text-3);font-size:12px;line-height:18px;text-align:center;white-space:pre-wrap;word-break:break-word}
.orch-file-placeholder[data-tone="danger"]{color:var(--orch-red)}
.orch-file-image{display:block;max-width:100%;margin:0 auto;padding:14px}
.orch-file-code{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:18px}
.orch-file-line{display:flex;gap:10px;padding:0 12px;min-width:0}
.orch-file-line[data-target="true"]{background:var(--orch-amber-soft)}
.orch-file-line .ln{flex:none;min-width:40px;text-align:right;color:var(--orch-text-3);user-select:none;
  font-variant-numeric:tabular-nums}
.orch-file-line .lc{flex:1 1 auto;min-width:0;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;
  color:var(--orch-text)}
.orch-file-note{padding:6px 14px;border-top:1px solid var(--orch-border);font-size:10.5px;line-height:16px;
  color:var(--orch-text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.orch-hub::-webkit-scrollbar{width:9px}
.orch-hub::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--orch-text) 16%,transparent);border-radius:9px}
.orch-hub-lead{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;flex-wrap:wrap}
.orch-hub-lead-text h2{margin:0;font-size:19px;line-height:26px;font-weight:680;letter-spacing:-.01em;color:var(--orch-text)}
.orch-hub-lead-text p{margin:3px 0 0;font-size:12px;line-height:18px;color:var(--orch-text-2)}
.orch-hub-actions{display:flex;align-items:center;gap:8px}
.orch-empty-actions{display:flex;align-items:center;gap:8px;margin-top:5px}
.orch-btn-primary{background:var(--orch-accent);border-color:var(--orch-accent);
  /* 深色主题 brand-primary 是近白色，按钮文字必须用主题的反色 token，不能写死 #fff。 */
  color:var(--dsw-alias-label-primary-foreground,#fff)}
.orch-btn-primary:hover{filter:brightness(1.04);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--orch-accent)}
/* 禁用态用主题 dimmed 底 + 次级文字，避免深色下「白底白字」/浅色下灰到看不清。 */
.orch-btn-primary:disabled{opacity:1;background:var(--dsw-alias-button-primary-dimmed,var(--orch-border));
  border-color:transparent;color:var(--orch-text-2);filter:none}
.orch-create{display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--orch-border);
  border-radius:12px;background:var(--orch-surface);box-shadow:0 6px 20px rgba(16,24,40,.05);max-width:620px}
.orch-create-title{font-size:13px;font-weight:650;color:var(--orch-text)}
.orch-field{display:flex;flex-direction:column;gap:5px}
.orch-field label{font-size:10.5px;font-weight:600;color:var(--orch-text-3)}
.orch-field input,.orch-field select{height:30px;border:1px solid var(--orch-border);border-radius:7px;
  background:var(--orch-bg);color:var(--orch-text);font:inherit;font-size:12px;padding:0 9px;outline:none;min-width:0}
.orch-field input:focus,.orch-field select:focus{border-color:var(--orch-accent)}
.orch-field-hint{font-size:10.5px;line-height:1.5;color:var(--orch-text-3)}
.orch-settings{display:flex;flex-direction:column;gap:8px;margin-top:2px;padding-top:10px;border-top:1px solid var(--orch-border)}
.orch-settings-title{font-size:11px;font-weight:650;color:var(--orch-text-3);letter-spacing:.02em}
.orch-check{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:1.45;color:var(--orch-text-2);cursor:pointer}
.orch-check input{margin:2px 0 0;accent-color:var(--orch-accent)}
.orch-check strong{display:block;font-size:12px;font-weight:600;color:var(--orch-text)}
.orch-check small{display:block;font-size:11px;line-height:1.5;color:var(--orch-text-3)}
.orch-advanced{border-top:1px dashed var(--orch-border);padding-top:8px}
.orch-advanced summary{cursor:pointer;font-size:11.5px;font-weight:600;color:var(--orch-text-3);user-select:none}
.orch-advanced summary:hover{color:var(--orch-text)}
.orch-advanced[open] summary{margin-bottom:8px}
.orch-advanced .orch-field textarea{min-height:62px;padding:7px 9px;border:1px solid var(--orch-border);border-radius:7px;background:var(--orch-bg);color:var(--orch-text);font:inherit;font-size:11.5px;line-height:1.5;resize:vertical;outline:none}
.orch-advanced .orch-field textarea:focus{border-color:var(--orch-accent)}
.orch-threshold-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.orch-threshold{display:flex;flex-direction:column;gap:4px;font-size:10.5px;color:var(--orch-text-3)}
.orch-threshold input{height:28px;border:1px solid var(--orch-border);border-radius:7px;background:var(--orch-bg);color:var(--orch-text);font:inherit;font-size:11.5px;padding:0 8px;outline:none;min-width:0}
.orch-threshold input:focus{border-color:var(--orch-accent)}
.orch-settings-modal{width:560px}
.orch-create-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.orch-form-error{font-size:11.5px;line-height:1.6;color:var(--orch-red);padding:6px 8px;border-radius:6px;
  background:var(--orch-red-soft);overflow-wrap:anywhere}
.orch-hub-state{flex:1;min-height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:8px;padding:40px 24px;text-align:center;font-size:12px;line-height:1.7;color:var(--orch-text-2);
  border:1px dashed var(--orch-border);border-radius:12px;background:color-mix(in srgb,var(--orch-surface) 55%,transparent)}
.orch-hub-state strong{font-size:13.5px;font-weight:650;color:var(--orch-text)}
.orch-workspace-group{display:flex;flex-direction:column;gap:9px}
.orch-workspace-head{display:flex;align-items:baseline;gap:9px;min-width:0}
.orch-workspace-head strong{font-size:12px;font-weight:650;color:var(--orch-text);white-space:nowrap}
.orch-workspace-head code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;
  color:var(--orch-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.orch-project-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px}
.orch-project-card{position:relative;border-radius:11px;border:1px solid var(--orch-border);background:var(--orch-surface);
  color:var(--orch-text);min-width:0;transition:border-color .14s,box-shadow .14s,transform .14s}
.orch-project-card:hover{border-color:var(--orch-border-strong);box-shadow:0 8px 22px rgba(16,24,40,.07);transform:translateY(-1px)}
.orch-project-open{position:absolute;inset:0;z-index:0;border:0;border-radius:inherit;background:transparent;cursor:pointer;padding:0}
.orch-project-open:focus-visible{outline:2px solid var(--orch-accent);outline-offset:-2px}
.orch-project-content{position:relative;z-index:1;pointer-events:none;display:flex;flex-direction:column;gap:8px;min-width:0;padding:13px 14px}
.orch-project-top{display:flex;align-items:center;gap:10px;min-width:0}
.orch-project-top strong{flex:1 1 auto;min-width:0;font-size:13px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-project-delete{pointer-events:auto;position:relative;z-index:2;display:inline-flex;flex:0 0 auto;align-items:center;justify-content:center;
  width:24px;height:24px;padding:0;border-radius:7px;opacity:.55}
.orch-project-delete:hover,.orch-project-delete:focus-visible{opacity:1}
.orch-project-stats{display:flex;align-items:center;gap:13px;font-size:10.5px;color:var(--orch-text-3);white-space:nowrap;flex-wrap:wrap}
.orch-project-stats b{font-size:13px;font-weight:650;color:var(--orch-text-2);font-variant-numeric:tabular-nums;margin-right:3px}
.orch-project-stats .is-alert b{color:var(--orch-amber)}
.orch-project-progress{display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--orch-text-3)}
.orch-project-progress .bar{flex:1;height:4px;border-radius:999px;
  background:color-mix(in srgb,var(--orch-text) 12%,transparent);overflow:hidden}
.orch-project-progress .bar i{display:block;height:100%;background:var(--orch-green,#4caf7d);border-radius:999px}
.orch-project-progress .pct{font-variant-numeric:tabular-nums;white-space:nowrap}
.orch-project-progress .hint{opacity:.7}
.orch-project-progress .is-alert{color:var(--orch-amber)}
.orch-project-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:8px;
  border-top:1px solid var(--orch-border);font-size:10px;color:var(--orch-text-3);white-space:nowrap}
`

    return {
      // 只依赖画布必需的服务；`uiSession` 可能晚就绪，用 ctx.inject 等它（官方 ui-subagent 同款）。
      inject: ['slots', 'sessions'],
      apply(ctx) {
        sessions = ctx.get('sessions')

        // 全局编排台：节点会话没有可嵌入的 on-screen driver 时，用宿主的
        // `uiWorkspace.openSession(childSessionId)` 把它作为普通对话打开。
        ctx.inject(['uiWorkspace'], (scope) => scope.effect(() => {
          uiWorkspaceService = scope.uiWorkspace
          return () => { uiWorkspaceService = undefined }
        }, 'orchestrator: uiWorkspace reference'))

        ctx.inject(['uiSession'], (scope) => scope.effect(() => {
          uiSessionService = scope.uiSession
          return () => { uiSessionService = undefined }
        }, 'orchestrator: uiSession reference'))

        // 宿主 `theme` 服务（原型「主题」按钮走它的唯一写入口 setTheme；不可用时画布兜底并给提示）。
        ctx.inject(['theme'], (scope) => scope.effect(() => {
          themeService = scope.theme === undefined ? null : scope.theme
          canvasThemeOverride = null
          const dispose = typeof scope.on === 'function' ? scope.on('theme/change', notifyHostTheme) : undefined
          notifyHostTheme()
          return () => {
            if (typeof dispose === 'function') dispose()
            themeService = null
            notifyHostTheme()
          }
        }, 'orchestrator: ui theme reference'))

        // 宿主 `layout` 服务：「返回对话」/Esc 顶层要 `layout.selectPanel(null)` 回 conversation。
        // 可能晚就绪（与 uiSession/theme 同款），用 ctx.inject 等它。
        ctx.inject(['layout'], (scope) => scope.effect(() => {
          layoutService = scope.layout
          return () => { layoutService = null }
        }, 'orchestrator: layout service'))

        // 面板模式的文件链接：宿主 `sidebarRight.openResource()` 在「主列被 main 面板占用」时
        // 没有在屏会话，写路径必抛 `sidebarRight: no session surface is mounted`。这里包一层，
        // 只把那一条错误转成面板内预览（见 100-panel.js 的 installFilePreviewBridge）。
        ctx.inject(['sidebarRight'], (scope) => scope.effect(() => filePreviewBridge.install(scope.sidebarRight),
          'orchestrator: sidebar file preview bridge'))

        // Task 7 i18n：`ctx.locale.register('orchestrator', { zh, en })`。locale 服务可能晚就绪，
        // 用 ctx.inject 等它；注册后 `t()` 走宿主 bind（fallback 链由宿主负责），未就绪时用内联
        // 字典兜底（默认中文）。字典注册/语言切换都会 notifyLocaleChanged() → React 重渲染 +
        // 画布引擎 refresh()（节点 aria-label / 折叠按钮 / 静态 AX 标签跟着切语言）。
        ctx.inject(['locale'], (scope) => scope.effect(() => {
          localeService = scope.locale === undefined ? null : scope.locale
          localeTranslate = null
          let disposeDictionaries
          if (localeService !== null && typeof localeService.register === 'function') {
            try {
              disposeDictionaries = localeService.register(ORCH_LOCALE_NS, {
                zh: ORCH_DICT_ZH,
                en: ORCH_DICT_EN,
              })
            } catch (error) {
              // 重复 apply / 热更新：命名空间已注册过，沿用现有字典（不让宿主启动失败）。
              pushDiagError('locale-register', error)
            }
            if (typeof localeService.bind === 'function') {
              try { localeTranslate = localeService.bind(ORCH_LOCALE_NS) } catch (error) { pushDiagError('locale-bind', error) }
            }
          }
          const disposeChange = typeof scope.on === 'function'
            ? scope.on('locale/change', () => { notifyLocaleChanged() })
            : undefined
          notifyLocaleChanged()
          return () => {
            if (typeof disposeChange === 'function') disposeChange()
            if (typeof disposeDictionaries === 'function') {
              try { disposeDictionaries() } catch { /* 已释放就忽略 */ }
            }
            localeService = null
            localeTranslate = null
            notifyLocaleChanged()
          }
        }, 'orchestrator: locale dictionaries'))

        // 1) `main` 主面板（keyed，key = PANEL_KEY）。面板是否挂载由 shell 的 main 槽选中
        //    决定：点侧栏「编排台」行 → `ctx.layout.selectPanel('orchestrator')`。
        //    `children` 声明是这个 entry 被注入 `SessionProvider` 的唯一前提：
        //    `scoped-slots.tsx` 的 standardKit 只在 entry.children 里出现非 root 作用域时才注入
        //    SessionProvider；声明 children 即注入 renderSlot；renderFactorySlot 对所有 entry
        //    都注入。该子槽只为注入而声明，不在 UI 里渲染（面板直接 renderFactorySlot）。
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_KEY,
          children: { [ANCHOR_SLOT]: { kind: 'single', scope: 'session' } },
        }, (mainProps) => h(MainPanelBoundary, null,
          h(MainPanelRoot, { ...mainProps, sessions })))), 'orchestrator: main panel')

        // 2) 侧栏面板行（`sidebar.panellist`，id 与 main key 同名）：shell 渲染行按钮 +
        //    调 `selectPanel(id)`；行文字取 options.label，图标取这里注册的组件
        //    （`{ size, active }`）。order 11 = 紧跟「自动化任务」（schedules，order 10）。
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ROW.id,
          order: PANEL_ROW.order,
          label: () => PANEL_ROW.label,
        }, (iconProps) => h(OrchestratorPanelIcon, iconProps))), 'orchestrator: sidebar panel row')

        // 3) 显式调试开关（验收专用）：只有 `localStorage['orch:debug'] === '1'` 时才挂
        //    `window.orchestratorDebug.perf(count)`（200 节点合成 fixture，不落库；传 0 清除）。
        //    默认不存在任何 window.__orch* 入口，生产调试面只有下面的 `window.orchestratorUI`。
        if (DEBUG_ENABLED) {
          window.orchestratorDebug = {
            perf: (count) => (perfRunner === null
              ? Promise.resolve({ ok: false, reason: 'main-panel-not-mounted' })
              : perfRunner(count)),
          }
        }

        // 4) DX 契约（spec §11.16 / 计划 Task 7，版本 0.4.0）：`window.orchestratorUI`。
        //    只读快照 + 明确动作；未知 id/服务缺席返回 {ok:false, code}；不暴露完整会话 id。
        //    这是唯一的 window 调试入口（P0/U5 的 `__orchP1`/`__orchP0`/`__orchU5` 已删除）。
        const orchestratorUI = createOrchestratorUI({
          state: () => panelDiagnosticState(),
          panel: () => panelDiagnosticSnapshot(),
          surface: () => ({
            surface: PANEL_SURFACE,
            open: panelStore.state.overlayOpen === true,
            entry: 'sidebar.panellist',
            panelKey: PANEL_KEY,
          }),
          openPanel: () => {
            if (panelStore.state.overlayOpen !== true
              && layoutService !== null && typeof layoutService.selectPanel === 'function') {
              try { layoutService.selectPanel(PANEL_KEY) } catch (error) { pushDiagError('layout', error) }
            }
            dispatchPanel({ type: 'expand' })
            return { ok: true }
          },
          minimizePanel: () => {
            dispatchPanel({ type: 'collapse' })
            return { ok: true }
          },
          closeOverlay: () => exitToConversation(),
          backToConversation: () => exitToConversation(),
          select: (nodeId, tab, options) => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.select !== 'function') {
              return { ok: false, code: 'unavailable' }
            }
            return engine.select(nodeId, tab, options)
          },
          clearSelection: () => {
            const engine = canvasEngine
            if (engine !== null && engine !== undefined && typeof engine.clearSelection === 'function') {
              return engine.clearSelection()
            }
            dispatchPanel({ type: 'deselect' })
            return { ok: true }
          },
          selected: () => panelStore.state.selectedNodeId,
          nodes: () => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.getNodes !== 'function') return []
            try {
              return engine.getNodes()
            } catch (error) {
              pushDiagError('nodes', error)
              return []
            }
          },
          nodeState: (id) => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.getNodeState !== 'function') return null
            try {
              return engine.getNodeState(id)
            } catch (error) {
              pushDiagError('node-state', error)
              return null
            }
          },
          view: () => (canvasEngine !== null && canvasEngine !== undefined && typeof canvasEngine.getView === 'function'
            ? canvasEngine.getView()
            : null),
          measure: () => measureCanvasCards(),
          theme: (mode) => setHostThemeMode(mode),
          fit: () => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.fit !== 'function') return false
            return engine.fit() !== false
          },
          focus: () => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.focus !== 'function') return false
            engine.focus()
            return true
          },
          initialView: () => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.initialView !== 'function') return false
            return engine.initialView() !== false
          },
        })
        window.orchestratorUI = orchestratorUI
      },
    }
