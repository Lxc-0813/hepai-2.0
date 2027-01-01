# 合拍 2.0

**歌单零交集，旋律也合拍。**

![Node.js >= 22](https://img.shields.io/badge/Node.js-%E2%89%A522-4a6b5d?style=flat-square)
![Offline HTML](https://img.shields.io/badge/Browser-Offline%20HTML-5c7669?style=flat-square)
![Local-First](https://img.shields.io/badge/Data-Local--First-6e7f76?style=flat-square)

一款本地运行的音频旋律分析与双人音乐审美匹配工具。它直接从真实音频中分离人声、提取音高与和声特征，找出个人收藏里反复出现的旋律走向，并在不上传音频、不公开歌单的前提下比较两个人的共同偏好；每一条发现都可以点开原曲对应时间段回听验证。

## 核心功能

- **单曲分离与同步简谱**：在浏览器内离线分离人声与伴奏，输出音高轨迹、可移调同步简谱与局部估速，支持原曲、人声、伴奏同时间点对照回听及本地参考谱复测。
- **个人听歌偏好报告**：支持本地音频、CSV / JSON 曲目表与公开网易云歌单批量分析，按完整乐句聚类跨曲旋律走向并附随机对照筛选，可导出纯数据版或带试听片段的离线 HTML。
- **匿名双人审美匹配**：只交换不含曲名、原曲与身份信息的统计摘要 JSON，在本机对比旋律、节奏与和声异同，并从同风格候选中生成盲听推荐。
- **一份歌单，四种算法**　首页导入链接后，同名不同歌手的版本合并为一首，可切换保留版本。A 对比完整乐句，C 筛选高潮并标出乐段，D 对全部可用作品逐对匹配连续旋律，F 用 MERT 展示全曲、乐段和乐句点云与最相似的歌曲对。

## 项目架构

```mermaid
flowchart LR
    Input["音频 / 歌单 / 朋友摘要"]
    subgraph Local["本机服务 · Node.js"]
        Serve["scripts/serve.mjs (127.0.0.1)"]
        Netease["scripts/netease (公开清单与缓存)"]
        Storage["scripts/storage.mjs (本地文件清理)"]
    end
    subgraph Browser["离线浏览器应用 · dist/合拍2.0.html"]
        UI["index.html + src/ (简谱 / 偏好报告 / 匹配)"]
        Worker["Web Worker (Spleeter + ONNX Runtime)"]
    end
    subgraph Pipelines["歌单分析"]
        Contour["Node.js (连续旋律曲线)"]
        PyTools["Python (歌曲结构 / 音乐嵌入)"]
    end
    Store[("private/ (缓存、报告与摘要)")]

    Input --> UI
    Input --> Serve
    Serve --> Netease
    Serve --> Storage
    Serve <-->|同源 API| UI
    UI <--> Worker
    Netease --> Store
    UI -->|导出报告与摘要| Store
    Serve <--> Contour
    Serve <--> PyTools
    PyTools --> Store
```

音频解码、模型推理与摘要对比在本机完成。构建、安装依赖和准备权重需要联网。导入链接时会向平台请求公开清单，音频默认仅读取本机缓存。补选的录音只交给本机服务处理。

### 目录结构

```text
.
├── 启动合拍.cmd          # Windows 一键启动（安装依赖、按需打包、打开浏览器）
├── index.html            # 应用页面模板与样式
├── src/                  # 浏览器端分离、音高/简谱/节拍/和声、分句聚类、连续曲线与双人匹配
├── scripts/
│   ├── pack.mjs          # 内嵌模型与脚本，构建单文件离线 HTML
│   ├── prepare.mjs       # 下载并校验 Spleeter 与 ONNX Runtime Web
│   ├── serve.mjs         # 127.0.0.1 本机同源服务
│   ├── storage.mjs       # 下载缓存与报告的预览及清理
│   ├── playlist.mjs      # 公开网易云歌单元数据导出工具
│   ├── netease/          # 网易云歌单解析与授权曲目获取适配
│   ├── contour*.mjs      # 连续旋律曲线局部 DTW 匹配与连听脚本
│   ├── structure/        # 歌曲结构与高潮定位（All-In-One + HTDemucs，Python）
│   └── embeddings/       # 多粒度音乐嵌入与点云报告（MERT-v1-95M，Python）
├── test/                 # Node.js 单元测试与 Python 结构测试
└── docs/                 # 使用指南、分析设计、评测说明与第三方许可
```

运行期生成的 `local/`（构建缓存与本地模型）、`dist/`（打包产物）与 `private/`（个人缓存与报告）均已加入 `.gitignore`。

### 技术栈

| 层级 | 技术与组件 |
| --- | --- |
| 浏览器界面与分析 | 原生 HTML / JavaScript、Web Audio API、Web Worker |
| 离线人声分离 | Deezer Spleeter 双轨模型（sherpa-onnx FP16）、ONNX Runtime Web 1.22.0 |
| 本机服务与歌单工具 | Node.js 22+、`yun-playlist-downloader` 3.7.0、`NeteaseCloudMusicApi` 4.34.1 |
| 结构与向量模型 | Python、PyTorch、HTDemucs（`demucs` 4.0.1）、All-In-One、MERT-v1-95M |

## 启动方式

**环境要求**：Node.js 22 或更高版本、桌面版 Chrome 或 Edge；首次从源码构建离线包需要系统可用的 `curl` 与 `tar`（首次自动下载并校验约 64 MiB 的离线模型与推理引擎，后续复用 `local/` 缓存）。

### Windows 一键启动

需要四项结果时，先按[本机模型配置](docs/USAGE.md#本机模型配置)准备 Python、FFmpeg 和 C、F 的模型。启动脚本负责网页和歌单依赖。缺少模型时，页面会显示受影响的算法和重试入口，其他结果可以照常查看。

双击项目根目录的 **[启动合拍.cmd](启动合拍.cmd)**。脚本会自动安装 `scripts/netease` 锁定依赖、按需构建离线包并打开浏览器。使用期间保留启动窗口，按 `Ctrl+C` 或关闭窗口即可停止服务。

### 命令行启动本机版（跨平台）

```bash
npm ci --prefix scripts/netease --ignore-scripts --no-audit --no-fund
node scripts/serve.mjs --open
```

服务仅监听 `127.0.0.1` 临时端口，缺少产物或源码更新时会自动打包。非 Windows 系统将终端输出的地址复制到 Chrome 或 Edge 打开。

### 纯离线单页版（仅本地音频与 CSV / JSON）

```bash
node scripts/pack.mjs
```

用桌面 Chrome 或 Edge 直接打开生成的 `dist/合拍2.0.html`，无需常驻服务、联网或 API Key。未打包直接打开 `index.html` 时仅「清唱或独奏」可用。

### 独立运行各算法

- 连续旋律曲线匹配与连听：`node scripts/contour.mjs private/netease`，默认输出 `private/d-all/index.html`（详见 [docs/BRANCH-D.md](docs/BRANCH-D.md)）
- 歌曲结构与高潮候选定位：`python -B scripts/structure/run.py`（需本地 Python + PyTorch，详见 [docs/BRANCH-C.md](docs/BRANCH-C.md)）
- 多粒度音乐向量与个人歌单点云：运行 `scripts/embeddings/` 下的脚本（详见 [docs/F-EMBEDDINGS.md](docs/F-EMBEDDINGS.md)）

## 验证与测试

```bash
node --test
node scripts/evaluate-phrases.mjs --synthetic
```

可选的浏览器验收（需 Playwright 与 Chrome / Edge）和 Python 结构测试命令见[本地验收与提交规范](docs/USAGE.md#本地验收与提交规范)。请勿提交真实歌单、音频、个人报告或密钥。

## 文档索引

| 分类 | 文档 | 说明 |
| --- | --- | --- |
| 使用指南 | [使用指南与识别边界](docs/USAGE.md) | 网易云歌单分析、本机文件清理、单人偏好报告解读、双人匿名匹配、单曲简谱与音频识别边界 |
| 使用指南 | [网易云歌单与本机服务](docs/NETEASE.md) | 公开歌单解析与下载边界、CSV / JSON 表头格式、离线清单工具与安全范围 |
| 分析方法 | [旋律偏好分析设计](docs/MELODY.md) | 完整乐句提取、多维度相似度、跨曲聚类与双人对照方法框架 |
| 分析方法 | [本机自动评测说明](docs/EVALUATION.md) | 规则分句与跨曲聚类的评测脚本、指标口径与对照基准 |
| 进阶工具 | [歌曲结构与高潮定位](docs/BRANCH-C.md) | All-In-One + HTDemucs 环境配置、乐段识别与高潮候选试听 |
| 进阶工具 | [连续旋律曲线匹配](docs/BRANCH-D.md) | 连续人声基频多尺度 DTW 对齐、多曲共同起伏叠图与连听流程 |
| 进阶工具 | [多粒度音乐嵌入](docs/F-EMBEDDINGS.md) | MERT-v1-95M 向量、个人点云与歌曲对回听 |
| 背景规划 | [开发计划与复测基线](docs/PLAN.md) | 功能进展、单曲参考谱复测格式、统计规则细节与历史工程记录 |
| 背景规划 | [合拍 2.0 项目书](docs/合拍2.0-项目书.docx) | 两页版项目背景与产品设想 |

## 第三方依赖与许可

- [Deezer Spleeter](https://github.com/deezer/spleeter) 双轨模型（[sherpa-onnx FP16 转换版](https://github.com/k2-fsa/sherpa-onnx/releases/tag/source-separation-models)）· [许可文本](docs/licenses/spleeter.txt)
- [ONNX Runtime Web 1.22.0](https://github.com/microsoft/onnxruntime/tree/v1.22.0/js/web) · [许可文本](docs/licenses/onnxruntime.txt)
- [All-In-One](https://github.com/mir-aidj/all-in-one) · [许可文本](docs/licenses/allinone.txt)

HTDemucs、All-In-One 与 MERT-v1-95M 权重需在本机另行准备。MERT 的使用条件见[模型说明](https://huggingface.co/m-a-p/MERT-v1-95M)。
