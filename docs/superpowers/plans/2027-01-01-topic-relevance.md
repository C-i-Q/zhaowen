# 主题相关性与海外来源 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 主题页过滤顺带提及的 AI，并能找到、订阅和阅读有出处的外文报道。

**Architecture:** 复用 evaluate、ModelClient、Services、来源调度和已有 Electron 业务桥接。离线判断、模型辅助和联网搜索维持独立授权。

**Tech Stack:** Electron、TypeScript、React、SQLite、Node Test Runner、Playwright Electron。

**Spec:** [主题相关性与海外来源](../specs/2027-01-01-topic-relevance-design.md)

## Global Constraints

- 不开启计费服务，不发布，不改日常用户库。收费引擎不增发请求。
- 旧限制不静默更改；刷新才抓取。原文、收藏、历史和全库检索照常可用。

## Review Focus

- 旧规则含 AI 及多条子领域词；产品配置会被误收。
- 英文标题缺少字面 AI，主题仍需识别主要实体；窄主题须保持范围。
- 模型猜测语言、输出过期的低相关判断，或添加不属于输入的主题 ID。
- 搜索时暂停、限流、第二次查询失败或重复链接。
- 用户已选来源白名单、只允许中文、未启用搜索时保持原限制。

---

### Task 1: 本地主题判断

**Files:** `src/shared/interest.ts`、`src/shared/ai-topic.ts`、`src/main/library.ts`、`tests/interest.test.ts`、`tests/library.test.ts`。

**Interfaces:** `parseRule(prompt: string): Rule`、`evaluate(item, topics, signals, now)`；提供 `isBroadAI(rule: Rule): boolean`。

- [x] 用截图中的商品配置和 AI 服务器、英文产品、明确的产品订阅构造正反例，运行 `npm.cmd test -- interest library` 观察错误收录。
- [x] 对宽泛主题提取中英文主旨证据，规避弱提及和模型改写造成的自我命中；保留细分规则及其他主题。
- [x] 重跑上述测试，验证主题结果和全库检索互不影响。

### Task 2: 高强度解析、初筛与双语检索

**Files:** `src/main/{providers,services,search,library}.ts`、`tests/{providers,services,curate,search}.test.ts`。

**Interfaces:** `ModelClient.parse/query/screen`、`Services.searchFor(source, signal)`、`Library.saveScreen`，复用任务 1 的宽泛主题判断。

- [x] 先检查 ChatECNU 出站请求、无语言指令、主题否决和搜索次数。运行 `npm.cmd test -- providers curate` 观察缺失行为。
- [x] 仅在已知支持的查询任务上开启 high；验证模型输出、保留现有回退。限制 Bing 双语查询为两次并合并，复核授权和限流；明确原稿语言限制优先。
- [x] 重跑模型和搜索测试，检查失败路径、旧规则变更、授权中断和公开链接去重。

### Task 3: 公开内容使用本机系统代理

**Files:** `src/main/{network,index,services}.ts`、`src/main/public-network.ts`、`src/shared/{types,contract}.ts`、`src/renderer/Preferences.tsx`、`tests/network.test.ts`、`tests/desktop/preferences.mjs`。

**Interfaces:** `createPublicRequest(mode, resolveProxy, send)` 仅接入公开订阅、配图和 Bing；预加载沿用 `preferences`。

- [x] 执行 `npm.cmd test -- network` 验证连接失败时代理重试、拒绝非本机代理、公开地址固定和取消，观察缺失行为。
- [x] 接入 Windows 系统回环 HTTP 代理与直连、失败重试和优先代理策略。逐跳校验，阻止转发凭据。
- [x] 检查离线协议、系统代理与实际公开 RSS，验证开关持久化。

### Task 4: 现有入口与桌面交付

**Files:** `src/renderer/{Subscriptions,ServicesPanel}.tsx`、`tests/desktop/`、`package*.json`、`README.md`、`docs/`。

**Interfaces:** 沿用 `putTopic`、`addSearch` 和 `refresh`，不新增海外来源入口。

- [x] 在隔离库和真实窗口验证旧规则、清除语言限制后英文出现、误收的产品消失，先观察失败。
- [x] 更新现有表单说明和本机构建版本，保留当前运行的旧包。
- [x] 验证 `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build`、`npm.cmd run test:desktop`、公开英文源与免密检索、隔离打包及 `npm.cmd run test:packaged`，如实记录限制。
