---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-29-native-media-preferences

[English](2026-11-29-native-media-preferences.md) | 中文

## 概述

增加完整的原生静态偏好及版本 2 逐请求快照，保留版本 1 标量选择。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-native-media-preferences
baseline: false
changes:
  - root: "event:media/request-selection"
    previous: "2026-11-01-chat-media-preferences"
    after: "4d821b09a29cb8d8d51c271afeac6a04a0520651a15bb5847d887a10f53e20ac"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

当前请求选择投影接受旧版本 1 快照，以及保留原生模型版本、意图和有界静态 JSON 的版本 2 快照。现有事件名、真实用户请求标识及原已受理任务的恢复方式不变。仅接受快照版本 1 的旧投影不接受版本 2 原生选择；这不代表已验证所有旧会话解码器。新的私有偏好保存使用完整版本 2 后继文件，已发布版本 1 文件保持。读取器仅在后继文件不存在时使用版本 1，不合并两代数据，也不在后继文件损坏时回退。旧应用不读取后继文件，其后续标量保存不会同步到后继文件。不改写已提交的会话代次或历史确认记录。

<a id="verification"></a>
## 验证

精确的已发布旧投影 stateSchema 与当前 stateSchema 均接受版本 1 快照；旧 stateSchema 拒绝原生版本 2 快照，当前 stateSchema 接受它，原 JSON 字节和旧源码字节保持不变。该检查针对投影校验器，不代表已验证所有旧会话解码器或已安装客户端的降级。请求选择套件通过 49 项测试，三个偏好单元套件通过 28 项测试，两个原生偏好集成套件通过 62 项测试；这些运行有重叠，不合并计数。本地检查覆盖原生快照保留、旧版执行拒绝、之后编辑不改原快照、后继文件处理及偏好渲染。旧投影兼容检查未发生 HTTP、登录、任务或付费生成；其余引用结果属于聚焦本地测试，不代表真实供应商资格。本确认记录不宣称正常构建已通过。

<a id="dev-note"></a>
## 开发备注

无。
