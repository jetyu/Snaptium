## Context
渲染层并发提交笔记，主进程管理 LanceDB。
## Goals / Non-Goals
保证全量失败保留原索引，下次重建恢复。无需后台定时请求。
## Decisions
知识助手目录仅保存 .service.ts 文件。LangChain 适配器作为索引服务内部类，数据库持久化由 knowledge-copilot-vector-store.service.ts 负责。
签名仅取决于来源、模型、分块设置和笔记摘要。清空索引必须显式发送 clear 操作。
工作区内双表，原子替换活动表标记。按签名清单校验断点，按会话令牌隔离请求。增量失败保留旧计数并标记待重试。通过源文本匹配获取分块偏移。
## Risks / Trade-offs
重建需要临时磁盘空间。清单变化时重新构建以避免混用。
