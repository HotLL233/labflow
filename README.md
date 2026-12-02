# labflow

本仓库已核验的 GitHub 正式交付为 **v2.5.20**，业务源码位于 `source/LabFlow-PostgreSQL-v2.5.20/`。
用户管理支持维护和导入独立工号。人员导出附工号，人员汇总按账号区分同名人员。Windows 备份校验在后台运行。[更新说明](source/LabFlow-PostgreSQL-v2.5.20/更新说明.md)

**v2.5.23** 待正式交付，包含 v2.5.21 的工号独立编辑、个人工号申请和展示，以及 v2.5.22 的人员反馈候选刷新。人员反馈接入用户管理与主数据管理，相关统计导出补齐「高项」。[更新说明](source/LabFlow-PostgreSQL-v2.5.23/更新说明.md)

统一登录采用默认关闭的 Keycloak 试点，按账号绑定。只读工作量 API 支持限定数据读取范围。[统一登录试点](source/LabFlow-PostgreSQL-v2.5.20/docs/统一登录试点.md) · [工作量 API 接入](source/LabFlow-PostgreSQL-v2.5.20/docs/工作量API接入.md)

## 开始开发

先读 [PROJECT_MEMORY.md](PROJECT_MEMORY.md)。它是唯一现行共享记忆；
[AGENTS.md](AGENTS.md) 是开发助手入口，[历史索引](docs/history/README.md) 保留开发历程，
[版本与发布索引](docs/releases/版本与发布索引.csv) 标明历史状态。

项目目录由新电脑实际情况决定。以下 Windows PowerShell 7 示例只拉当前版本，避免下载历代二进制：

```powershell
$projectRoot = Read-Host '输入实际项目目录'
git clone --branch main --filter=blob:none --sparse https://github.com/HotLL233/labflow.git $projectRoot
Set-Location -LiteralPath $projectRoot
git sparse-checkout set .github scripts skills docs source/LabFlow-PostgreSQL-v2.5.20
```

根 README、PROJECT_MEMORY、AGENTS 自动保留。版本目录以当时根 README 为准，不能把目录最大值当正式版。
需要准备本机构建依赖时再取共享运行库：

```powershell
git sparse-checkout add build-resources
pwsh -NoProfile -File scripts/prepare-local-build.ps1 -SourceDir source/LabFlow-PostgreSQL-v2.5.20 -InstallDependencies
```

开发环境：Git、PowerShell 7、Node.js 24、Rust stable MSVC/C++ Build Tools；Windows本地出包需要 Inno Setup 6。
项目放在可写的本机 NTFS 目录，旧 junction 不跨机器复制；PostgreSQL 测试数据目录另用 ASCII 路径。
依赖按锁文件重新准备，身份/代理按本机实际配置。详细流程见 [开发验证与交付自动化](docs/开发验证与交付自动化.md)。

## 下载正式软件

- [v2.5.20 Release 及校验文件](https://github.com/HotLL233/labflow/releases/tag/v2.5.20)
- [已有完整服务器安装的热更新包](https://github.com/HotLL233/labflow/releases/download/v2.5.20/labflow-v2.5.20-hotupdate.exe)
- [首次安装完整包](https://github.com/HotLL233/labflow/releases/download/v2.5.20/labflow-v2.5.20.exe)
- Docker 镜像为 `ghcr.io/hotll233/labflow:2.5.20`（`linux/amd64`）。

升级前备份数据库、附件和配置。启动后由系统管理员在「用户管理」补录工号。[安装包说明](source/LabFlow-PostgreSQL-v2.5.20/安装包说明.md)

正式源码为 `2713d57fb557c643fbf0914b810deb84e6610aff`。已取回并核验 Windows 两包及三份交付文件。两包内嵌版本为 `2.5.20.0`。GHCR `2.5.20` 与 `latest` 的摘要均为 `sha256:1f4138107837e476d589cd69241a7d1df8eb74f1c402032c5d0a697ec0933c4d`。前端 330 项、隔离 PostgreSQL 后端 440 项通过（4 项既有忽略）。从 v2.5.19 升级的合成库通过重启、导入导出、工作量和金额核对、维护备份和恢复验收。

## 仓库与发布约定

- main 保存开发源码、文档、自动化和一份公共 build-resources；新版本不复制运行库。
- 历代源码和前端生产文件继续保留；旧版本复现以原 tag 为准。历史内嵌PG/PDF运行库已从main移除，原始Git历史仍在。
- 正式安装包、manifest.json、SHA256SUMS、DELIVERY-CHECKLIST.md只存对应Release；本地installers仅留下载文件并忽略入库。
- 正式版本和注释标签采用X.Y.Z/vX.Y.Z，Windows数字版本X.Y.Z.0；发布后不覆盖已有Release或镜像。
- Windows和Docker标签发布有版本、不可变资产、来源及latest门禁；手动workflow_dispatch只验证，不发布。
- Gitee发布已停用；GitHub/GHCR为唯一有效发布目标。
- 版本内旧说明代表当时流程；现行规则以根PROJECT_MEMORY和当前共享工具为准。
- 历史异常及清理去向见 [仓库治理记录](docs/仓库治理记录.md) 和 [安装包归档索引](docs/releases/安装包归档索引.json)。

删除main文件不会自动回收Git历史对象。新机用部分克隆按需取文件；本轮不强推、不删正式标签、不重写历史。

## 记忆与数据边界

项目规则和开发结论随Git同步。原始Codex/WorkBuddy会话、本地未提交设计、stash等需另行私有保留；
可放新工作区的.developer-archive/并让助手按需检索，不覆盖新机登录数据库。
治理前离线交付包只作历史备份；新机优先拉当前主线再补私有记忆，不照搬旧包的发布规则。
仓库不含生产数据库、实际配置、云盘授权或用户备份；本版不回填或重算历史业务记录。
