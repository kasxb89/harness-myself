---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-text-pre-dispatch-retry-proof

[English](2026-12-03-text-pre-dispatch-retry-proof.md) | 中文

## 概述

为尚未调度或预留费用的 Host 拒绝新增可选、绑定本次请求的 textRetry 证明。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-text-pre-dispatch-retry-proof
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-11-29-local-model-preparation-proof"
    after: "c36fa3f232a622723893672773932ccddc30b0e53930ae88c61ef1bf15b75acc"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-11-29-local-model-preparation-proof"
    after: "ff5d5d017bf7a88ed523da10c3bb4697ad2a7930001b212d12252c6541af9fe2"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-11-29-local-model-preparation-proof"
    after: "92053c7c23cfbd1477327f2e39f6e196fa23ab14273d8a9dc889b91df20a0808"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-11-29-local-model-preparation-proof"
    after: "b5e6d7e297a24d40b3bc986e8598a9071462d9fbd9adfb5e6d7e3956efd9c5b8"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

没有 textRetry 的旧失败记录仍有效且不授予重试权限。旧托管客户端忽略可选证明，并在不认识的 REQUEST_NOT_SUBMITTED 错误码处停止。新读取器仅保留适配器归一化、状态与请求身份一致的完整证明；恢复历史记录不发送请求。只有实时账号 owner 能在尚无输出时使用每条人类消息共享的一次恢复额度。不改变格式版本、原任务、工具结果或财务历史。

<a id="verification"></a>
## 验证

LLM 与传输聚焦29例通过。实际 Go 中间件快照及相关正负控168例通过，包含新旧失败记录恢复时零网络发送。Loader 所有的实时 Agent 用例已通过工具后拒绝、一次恢复、再次拒绝、部分输出／EOF／超时、账号／选择／容量变更与取消／卸载检查。

<a id="dev-note"></a>
## 开发备注

无。
