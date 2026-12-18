# DSH 0.3.0-rc.1 升级跟进调研 —— dsh-connect-qoder

> 调研日期：2026-12-12
> 宿主：DSH Desktop **`0.3.0-rc.1`**（`DeepSeek Harness.exe` FileVersion `0.3.0-rc.1`）
> 插件：`@bokutake/dsh-connect-qoder` **1.29.0**（初查时基于 1.27.1；2026-12-18 合并后修订）
> 上一轮：[`docs/DSH-0.2.2-RC5-FOLLOWUP.md`](DSH-0.2.2-RC5-FOLLOWUP.md)

---

## 零、结论摘要

**结论：需要改运行时代码，但只改一处常量。**

`0.2.2-rc.5 → 0.3.0-rc.1` 是**跨 minor**，与之前几轮「同 line 内的 rc」性质不同。
本插件 import 的 11 个宿主包里，**1 个被整个删除**、`dsh-llm-pi-ai` 的
`ResolvedPiAiProviderProfile` **换掉了一个必填字段**，其余类型面全部兼容。

| 层 | 结论 | 所需动作 |
|---|---|---|
| `@deepseek-ai/dsh-client-ui-settings-plugins` | 🔴 0.3.0 **删除该包**及 `settings.plugins.tab` 槽（升级指南 `v0.2.2-rc.3/settings-section-plugins-page`） | **删除导入与 peer 声明**（已做） |
| `ResolvedPiAiProviderProfile.requestImageMaxBytes` | 🔴 0.3.0 的 resolved 类型不再要求它，但 **0.2.1 / 0.2.2 仍只读它** | **两个字段并存**（已做；见 1.1） |
| `ResolvedPiAiProviderProfile.requestImageBudgetCount` | 🔴 0.3.0 **新增必填字段**（默认 20） | 显式取 **15**，保住 1 MiB（已做） |
| `@earendil-works/pi-ai` 版本线 | 🔴 `dsh-llm-pi-ai` 依赖 `^1.9.0`；旧声明 `1.3.0` 会装出**第二份** pi-ai，两份 `Provider` 类型互不兼容 | **peer 收窄到 `>=1.1.0 <2.0.0`**、dev 钉 `^1.10.0`（已做） |
| `dsh-client-ui-slots` 的 `SlotCore` | 🟡 包仍在，但变成 `immediately` 客户端包：**包根只剩空 `apply`**，`SlotCore` 只在 `lib/client.js`（`window.__ModuleLoader__` 包裹） | **只影响测试夹具**，生产代码从未使用（已做） |
| `dsh-client-ui-slots` 的 `SlotKind` 契约 | 🟢 未变，`declaredSlotKind()` 仍按宿主声明读 | 无 |
| `dsh-llm` 的 `resolveRetryPolicy` / `ReasoningEffortId` | 🟢 仍在，签名未变 | 无 |
| `dsh-attachment` / `dsh-atomic-write` / `dsh-home-paths` / `dsh-host-webserver` / `dsh-settings` | 🟢 类型面兼容（逐一 typecheck 通过） | 无 |
| peer 范围覆盖 `0.3.0-rc.1` | 🔴 全部封顶 `<0.3.0-0`，宿主直接拒绝整个 bundle | **加第五支**（已做） |
| 版本基线测试 `tests/dsh-line.spec.ts` | 🟡 断言「上界必须是 `<0.3.0-0`」，跨 minor 必然红 | **改成 0.4.0 上界并补 0.3.0 条目**（已做） |

---

## 一、两处运行时代码断点

### 1.1 图片请求预算：字段换了，数值要自己守住

0.2.x 里 `ResolvedPiAiProviderProfile` 有 `requestImageMaxBytes`，插件钉死 `1_048_576`（1 MiB）。

0.3.0 删掉该字段，改为**派生**（见 `dsh-llm-pi-ai/src/image-policy.ts`）：

```ts
const allocatedBytes = Math.floor(profile.maxRequestImageBytes / profile.requestImageBudgetCount / 4) * 3
const maxImageBytes = Math.min(allocatedBytes, profile.maxImageBytes ?? catalogBytes ?? DEFAULT)
```

也就是 `requestImageBudgetCount` 是**除数**，默认 20。

**初版判断在这里错过了一步 base64 折算，2026-12-18 已修正。** 宿主实际先除以
`count`，再执行 `/4*3`；默认除数 20 得到的是 `floor(20_971_520 / 20 / 4) * 3 =
786432`，即 **768 KiB**，不是 1 MiB。显式写 20 与默认值完全相同，并不能守住上限。

最终实现保留 0.2 字段、并显式取除数 15：

```diff
 const REQUEST_IMAGE_BUDGETS = {
   maxRequestImageBytes: 20_971_520,
   requestImagePixelBudget: 4_194_304,
-  requestImageMaxBytes: 1_048_576,
+  requestImageMaxBytes: 1_048_576,
+  requestImageBudgetCount: 15,
   maxRequestImages: 50,
   imageOffloadCountQuantum: 10,
 } as const
```

`floor(20_971_520 / 15 / 4) * 3 = 1_048_575`，只差一个字节。**两个字段必须同时保留**：
0.2 宿主手工 profile 缺少 `requestImageMaxBytes` 时，`maxBytes: undefined` 会在
`dsh-attachment-local` 的 `checkedInteger` 处直接抛错，每条带图请求都失败；0.3 宿主
则只读新除数。测试分别断言旧字段精确值、新字段折算结果，回滚任一字段都会红。

### 1.2 被删除的包：只用了一行类型导入

`src/client/index.tsx:19` 原本是：

```ts
import type {} from '@deepseek-ai/dsh-client-ui-settings-plugins/client'
```

**空导入**，只为模块增强（ambient types）。1.18.0 起配置入口已搬到
`settings.section`，这个包实际上不再被使用。0.3.0 删除该包后，这行会让整个
客户端 bundle 解析失败 —— 于是**直接删掉**，并把 peer/dev 声明一起撤除。

> ⚠️ 这条很值得注意：一行 `import type {}` 能让整个插件在宿主上静默消失。
> 它不产生任何代码，却要求包存在。

---

## 二、pi-ai 版本线是另一个独立断点

`dsh-llm-pi-ai@0.3.0-rc.1` 的依赖是 `@earendil-works/pi-ai: ^1.9.0`。
插件原本把 peer 写死 `>=0.85.0 <0.88.0 || >=1.0.0 <2.0.0`、dev 钉 `1.3.0`。

后果不是「版本偏旧」这么温和：包管理会装出**两份** pi-ai（宿主一份 1.10.0、
插件一份 1.3.0），而插件是**手工组装** `ResolvedPiAiProviderProfile` 的
（不走宿主 `resolveProfiles`），于是 `piProvider` 字段的类型是「本插件那份
pi-ai 的 `Provider`」，与宿主期望的那份**结构上不兼容**：

```
Type 'Provider<Api>' is not assignable to type 'Provider<Api>'
  Property '[transcriptContextBrand]' is missing ...
```

修法：peer 收窄到 `>=1.1.0 <2.0.0`（0.8x 线整段放弃，它本来就与 1.x 的上下文
契约不同），dev 钉 `^1.10.0` 以对齐宿主。`tests/dsh-line.spec.ts` 里原先
「admits the whole 0.85 legacy line」那条断言已改为**必须拒绝**，并记下理由。

**宿主 peer 与 dev 范围必须逐字一致**，`tests/dsh-line.spec.ts` 直接比较字符串；
pi-ai 是另一条版本线，peer 仍宽于 dev，才用 subset 断言。

---

## 三、`SlotCore` 只影响测试

`@deepseek-ai/dsh-client-ui-slots` 在 0.3.0 变成 `immediately` 客户端包：

- 包根 `lib/index.js` 只有 `function apply() {}`（787 字节）；
- `SlotCore` 等全部符号只在 `lib/client.js`，且被
  `window.__ModuleLoader__.load({...})` 包裹。

**生产代码从不使用 `SlotCore`**（已核对：`src/` 下 0 处），它只出现在两个测试
夹具里，用来断言「宿主槽位契约」。所以：

- 生产：无需改动；
- 测试：新增 `tests/slots-client-bundle.ts`，用 `node:vm` 提供桩
  `window.__ModuleLoader__` 执行该 bundle，取回**真正的** `SlotCore`。

这样做而不是手写一个假 core，是为了保住这两份用例的原始价值：它们断言的是
宿主自己的契约，仿造实现等于自己给自己出题。

沙箱需要补 `queueMicrotask` / `setTimeout` —— bundle 的通知批处理用了它们，
裸 vm 上下文没有。

---

## 四、实测环境与验证

宿主 `app.asar` 内本插件 import 的包版本：全部 `0.3.0-rc.1`
（`@deepseek-ai/cordis` 4.2.0、`schemastery` 3.20.0、`@earendil-works/pi-ai` 1.10.0）。

| 验证 | 命令 / 手段 | 结果 |
|---|---|---|
| host 类型检查 | `tsc -p tsconfig.json`（0.3.0 依赖树） | ✅ 0 错误 |
| client 类型检查 | `tsc -p tsconfig.client.json` | ✅ 0 错误 |
| 单元 / 集成测试 | `vitest run` | ✅ **1508 通过 / 18 跳过 / 0 失败**（68 文件） |
| 构建 | `tsdown` | ✅ `lib/index.js` 290.97 kB、`lib/client.js` 502.70 kB |
| 真机加载 | 隔离 profile 启动 `0.3.0-rc.1` | ✅ 零报错，`/plugins/dsh-connect-qoder/usage` 返回 401（路由已注册） |
| 真机取数 | 同上 profile 的 `usage` 端点 | ✅ `status: signed-in`，真实模型目录（Qwen4-Max / Qwen3.8-Max …） |

> 测试基线对照：改动前在 0.3.0 依赖树上，只有 1180 条通过（13 个文件连加载都失败，
> 缺 `dsh-error` / `dsh-launch-environment` 等传递 peer）；补齐后 1481；修完
> `dsh-line` 与 `SlotCore` 后 1508。

---

## 五、改动清单

| # | 文件 | 改动 |
|---|---|---|
| 1 | `src/adapter.ts` | 同时保留 `requestImageMaxBytes: 1_048_576` 与 `requestImageBudgetCount: 15`，分别守住 0.2 / 0.3 的每图上限 |
| 2 | `src/client/index.tsx` | 删除对已删除包的 `import type {}` |
| 3 | `package.json` | `dsh-*` peer/dev 与 `engines.dsh` 统一为 0.2.1 / 0.2.2 / 0.3 三支；删除 `dsh-client-ui-settings-plugins` 声明；pi-ai peer 收窄、dev 钉 1.10；react 放宽到 `^18 \|\| ^19` |
| 4 | `pnpm-workspace.yaml` | overrides 全部从 0.2.2-rc.5 移到 0.3.0-rc.3；cordis 4.2.0、schemastery 3.20.0、pi-ai 1.10.0；移除已删除包；另对 rc.4 临时验证 |
| 5 | `tests/dsh-line.spec.ts` | 上界 0.3.0 → 0.4.0；`0.3.0-rc.1` 移入 ADMITTED；新增「0.3.0-alpha.1 仍拒绝」「已删除包不得回归」「engines 与 peer 同值」；pi-ai 断言改为拒绝 0.8x、peer/dev 用 subset |
| 6 | `tests/model-label-seat.spec.tsx`、`tests/model-label-wiring.spec.tsx` | `SlotCore` 改从新增的 bundle 加载器取 |
| 7 | `tests/slots-client-bundle.ts` | **新增**：在 Node 里执行 `dsh-client-ui-slots/lib/client.js` 取真 `SlotCore` |

---

## 六、仍然开放的问题

1. **0.2.x 回归只在类型层验证**：`<0.3.0-0` 分支保留着，但本轮没有在真 0.2.2-rc.5
   宿主上重跑测试。若要保持双线承诺，建议在 0.2.2-rc.5 依赖树上也跑一次
   `tsc + vitest`。
2. **`react` 放宽到 `^19`**：0.3.0 客户端是 React 19，但本插件的 `client.js` 在
   0.2.x（React 18）宿主上也必须能跑。两者 API 面本插件只用 `createElement` /
   hooks 基础项，风险低，但未在 React 18 宿主上实测。
3. **`protobufjs` 构建脚本**：隔离 profile 安装时报
   `ERR_PNPM_IGNORED_BUILDS`，这是 pnpm 的安全审批而非版本问题，不影响加载。

---

## 七、给上游的建议

本轮修复基于作者 **2026-11-20 停更公告**（#49 / #51）之后的状态，因此：

- 本仓库若确为只读归档，这些改动应以**分叉**形式维护；
- 公告提到的继任者 `dsh-connect-workbuddy` 有同族骨架，很可能有**同样的**
  `requestImageMaxBytes` 与 `settings-plugins` 问题 —— 建议在那边一并处理，
  而 issue #52 提到的 `bokutake/dsh-connect-qoder` 分叉也值得同步。