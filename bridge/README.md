# JianYingBridge

EnhancedChatCut 桌面版使用的本地 Bridge。这里包含 Python 包源码、运行时资源、依赖约束、自动化测试和一套合成的明文样例。桌面端透过本地命令与 stdio MCP 访问工作副本。

## 构建

在仓库根目录运行 `npm ci`，再运行 `npm run desktop:dist:bridge`。当前集成构建支持 Apple Silicon Mac，使用 arm64 Python 3.12 或 3.13。仅构建和验证组件可运行 `npm run bridge:build`。安装包用户无需单独安装 Python。

## 目录

- `src/jianying_bridge/` 包含文件接口、时间线数据、事务与命令行入口。
- `tests/` 包含 Python 单元测试。
- `artifacts/golden/landscape/` 是集成测试使用的合成时间线，不含实际媒体。
- `../desktop/jianying-service.ts` 管理工作副本与本地工程绑定。

原工程只读。申请写回时，桌面端核对工作副本的版本、待修改字段和用户确认结果。导入、写回范围和验证方法见[使用说明](../docs/jianying.md)。
