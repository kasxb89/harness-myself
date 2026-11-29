---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-29-model-config-change-proof

[English](2026-11-29-model-config-change-proof.md) | 中文

## 概述

为失败模型请求新增可选且分离的 modelConfigChange 证明。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-model-config-change-proof
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-11-09-text-reselection-proof"
    after: "b95980df4a8f54532187229a67d595bf7758e5fca47c2f080f4133d66dfeef9d"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-11-09-text-reselection-proof"
    after: "5ec25365d5f767c95e5d2a0d30ad6fa25b85be15fae2eb7e67fc38fc25574238"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-11-09-text-reselection-proof"
    after: "f3c1ac79aeaea0245e5494dcd3eeaa07b24b66eaf4a251d8983bae898d4fa5ed"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-11-09-text-reselection-proof"
    after: "0693ee4acd18c4cb3ff26ab3fa010a4cb4aaa5ffa962300aaa5c3ca907d0f4ab"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

V4 旧记录缺失该字段仍合法，缺失不授予自动请求权限。旧读取器忽略可选事实并保持终止，不重发。新读取器校验精确形状、状态、请求标识与配置来源；恢复历史记录不发送请求。仅当前实时失败钩子可在同账号、同选择下消费一次收费前安全恢复额度。不改格式版本或已接受的历史记录。

<a id="verification"></a>
## 验证

当前 V4 恢复往返 2 项通过，保留原用户输入及四处失败记录，没有 fetch 或合成重试。真实 Go 捕获拒绝配合出货 Agent 循环、超时/缺失证明/缺失确认及账号/选择修订围栏：修正测试准备后 53 项聚焦测试通过。

<a id="dev-note"></a>
## 开发备注

无。
