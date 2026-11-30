---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-29-local-model-preparation-proof

[English](2026-11-29-local-model-preparation-proof.md) | 中文

## 概述

为 HTTP 发送前被拒绝的准备配置新增可选本地 modelPreparationChange 事实。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-local-model-preparation-proof
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-11-29-model-config-change-proof"
    after: "779eb22af16b07be3671517474b7a2c9a1979834c9b6d07689852a4be9154b4e"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-11-29-model-config-change-proof"
    after: "24a41f273bd018bed722c744c1c08020eb972582fb1cc6cc64d6d491050ce17f"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-11-29-model-config-change-proof"
    after: "d7ba59de6a02d87cd9858512e56a27e4628171f243c3f65da8a4739da565cb31"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-11-29-model-config-change-proof"
    after: "0beb6839dbbb894c3ec30dd6c4a705bf82781ec8f90bcb44f0d4455cddb2724f"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

V4 旧失败记录缺失该字段仍合法且不授予恢复权限。旧读取器忽略可选事实并终止，不重发。新读取器将本地 modelPreparationChange 证据与服务器 HTTP 证明分开校验，要求无 HTTP 状态/请求标识，并检查当前账号、选择、输入、容量和共享单次恢复额度。历史记录恢复不发送请求。不改格式版本或已接受的历史记录。

<a id="verification"></a>
## 验证

LLM276 项聚焦测试通过，覆盖明确 stale、无权限及服务器证明隔离；出货 Agent 恢复和目录分类37 项通过。真实 Loader10项通过，含准备A/刷新B/旧A零POST/新B一次POST、不可用/同版本不一致/换账号和503/429原因保留；均使用自有本地合成输入。

<a id="dev-note"></a>
## 开发备注

无。
