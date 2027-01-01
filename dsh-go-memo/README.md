# 记忆本 · DSH Go 原生版

本地长期记忆插件。使用 DSH Go 原生控件，提供记忆浏览、搜索、回顾和管理。

当前改写版：**0.13.0-native.1**。代码来自 Theicecold/dsh-go-memo，此版本在
AsukaYaka/dsh-go-memo 的 codex/native-memo-rewrite 分支维护，未发布到 npm。

## 界面

- **记忆**：最近记录、快捷搜索、记一条。首次打开直接进入内容。
- **搜索**：关键词搜索，展开后按标签、来源、时间筛选；语义搜索结果可点开全文。
- **回顾**：按事件月份翻阅、随机重温、年度回顾。
- **管理**：待确认、标签、常驻记忆、重复与矛盾、回收站、备份、模型和设置。

顶部使用原生分段导航，颜色跟随 App 主题。详情中的修改会保留旧版本；
删除与覆盖导入需要确认。各会话独立保留页面、筛选和返回位置。
输入区「记忆本」快捷入口和长按回复保存支持 DSH 与外部 Agent 会话；
自动检索注入仍由 DSH 引擎的插件钩子负责。

## 安装改写版

需要 DSH Go **2.3.3+**、支持本插件的 DSH 引擎、Node **22.13+**。
从 fork 的 GitHub Actions 下载 dsh-go-memo-native 产物，解压外层 ZIP 后，
安装里面的 .tgz 文件：

~~~sh
dsh plugin --profile web add /storage/emulated/0/Download/DSH-Go/dsh-go-memo-0.13.0-native.1.tgz
~~~

安装后在 App 的「引擎」页重启引擎。升级不会重置现有记忆与配置。
也可以从源码安装：

~~~sh
git clone --branch codex/native-memo-rewrite https://github.com/AsukaYaka/dsh-go-memo.git
cd dsh-go-memo
dsh plugin --profile web add "$(pwd)/dsh-go-memo"
~~~

## 本地语义检索与 arm64 修复

打开 **管理 → 本地语义模型 → 安装并验证**。安装在后台继续，页面自动更新阶段、
进度和错误信息；失败后可直接重试。

旧版本直接使用设备默认的 PyPI 镜像，在部分 arm64 环境返回
“No matching distribution found for onnxruntime”，因而连模型下载都没有开始。
新安装器：

1. 检查当前 Python 和 64 位架构，复用可正常导入的运行时。
2. 使用明确的官方 PyPI 索引，失败再切换镜像；只安装匹配本机 ABI 的预编译包，不在手机编译。
3. 依赖装到插件数据目录的 runtime/python，安装和日常推理使用同一 Python 路径。
4. 流式下载固定版本的模型，逐文件校验大小和 SHA-256，通过后原子替换；完整文件可复用。
5. 实际执行一次 512 维向量推理，通过后才显示已就绪。

模型本身不分 arm64/x64；需要匹配架构的是 onnxruntime 等 Python 依赖。
默认模型为 bge-small-zh-v1.5 int8，模型和分词配置合计约 24.5 MB，运行时另占空间。
首次安装联网，检索在本机执行；不安装也可以使用关键词检索。

命令行安装（仓库根目录）：

~~~sh
node scripts/install-model.mjs
~~~

npm 包安装后，在 profile 目录执行：

~~~sh
node node_modules/dsh-go-memo/scripts/install-model.mjs
~~~

只下载模型、不安装 Python 依赖：node scripts/fetch-model.mjs；强制重下加 --force。
自定义环境变量：DSH_MEMO_PYTHON、DSH_MEMO_MODEL_DIR、DSH_MEMO_EXPORT_DIR。
安装记录位于 $DSH_HOME/memo/model-install.json 和 model-install.log。

## 数据与备份

$DSH_HOME/memo/notes.jsonl 是记忆真源；config.json 保存设置。
旧版本、关系、候选、向量缓存和安全快照继续使用原有格式，升级不迁移、不覆盖数据。
索引可重建；先导出完整 JSON 备份，再换设备或重装环境。
导出默认放在 Android 的 Download/DSH-Go/，其他环境为 ~/Downloads/DSH-Go/。

管理页提供完整 JSON 备份、Markdown 文本导出和完整备份导入。
自动提取默认关闭；外部 API 模式需单独启用并配置服务，会发送相关对话并产生调用费用。
密钥保存后不回显，也不进入导出备份。

保留原有 15 个工具：记忆写入/搜索/修改、主题目录、图谱关系、批量治理、
合并、矛盾检查、体检、候选审核和备份导出。工具实现与注入逻辑沿用原有存储层。

## 验证

~~~sh
npm test
DSH_GO_PLUGIN_KIT="$DSH_HOME/skills/dsh-go-plugin/kit" node test/native.mjs
~~~

完整测试包含原有检索、数据完整性和工具测试，以及原生页面预算、绑定、动作、
会话隔离、分页返回、下载失败切源、截断与损坏、取消、超时及 arm64 安装策略回归。
设置 DSH_GO_PLUGIN_KIT 后，原生页面还会通过 App 随附解析器检查。
Actions 在 x64 和 arm64 上测试，另在全新 arm64 环境安装运行时、下载模型、执行真实推理，
全部通过后才打包 .tgz。手机本地不构建安装包。

MIT，原作者与许可见 LICENSE。历史变更见 CHANGELOG.md。
