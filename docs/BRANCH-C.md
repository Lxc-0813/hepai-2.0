# 算法 C · 高潮筛选与歌曲结构

## 先听哪些地方

用桌面浏览器打开本机的 `private/structure-c/index.html`。先点「首选在副歌外」听主歌、桥段等位置，再点「配器改变首选」，在「再加响度」和「再加配器」之间切换，听同一首歌的首选为何改变。

- 点彩条或波形跳到对应乐段，亮黄表示当前所选。波形展示原曲半秒能量包络。选「含前后 3 秒」检查边界是否提前或滞后。选「连听高潮候选」按本次排序连播原曲。
- 「安静高点」筛出有候选的相对响度不超过 0.35、高音区超过全曲中位音约 3.85 个半音的歌曲。「热闹间奏」筛出配器丰富度至少 0.68 的间奏或独奏，允许回听被排除的片段。这两个筛选是检查线索。
- 打开「全部乐段」可逐段回听。相邻两段即使标签相同也保留边界。每段模型最高类别的平均概率小于 0.5 时标为存疑。该数值未经校准。
- 本轮研究单位是乐段。一段可能包含多句，无法用这份报告判断歌词句界、精细旋律骨架或跨歌匹配质量。

## 本地运行

本次环境为 Windows、Python 3.11、Node.js 24、PyTorch 与 torchaudio 2.6.0+cu126，显卡为 RTX 4060 Laptop。采用 PyTorch 邻域索引在 Windows 上运行 All-In-One，不要求编译 NATTEN。若使用其他 CUDA 或 CPU 环境，请从 [PyTorch 安装说明](https://pytorch.org/get-started/locally/)选择相互匹配的 torch 和 torchaudio。

在项目根目录中可按以下 PowerShell 命令配置独立环境。已有相应依赖时可直接使用本机 Python。脚本优先从项目的 `local/c-deps` 查找本地依赖。

```powershell
python -m venv local/c-venv
$python = '.\local\c-venv\Scripts\python.exe'
& $python -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu126
& $python -m pip install -r scripts/structure/requirements.txt
& $python -B scripts/structure/run.py --prepare --device cuda
```

首次加 `--prepare` 下载并校验 HTDemucs 和八个 Harmonix 权重，仅写入 `local/c-models`。不加该选项时，常规歌单流程完全离线。默认读取 `private/netease/audio`，也可用 `--audio` 指定已有使用权限的音频目录。接受 MP3、WAV、FLAC 和 OGG，单首 5–600 秒。文件名为歌曲 ID 时，可选用 `--manifest` 指定项目导出的歌单 JSON，在本机显示曲名和歌手。

```powershell
python -B scripts/structure/run.py --device cuda
python -B scripts/structure/report.py
python -B test/structure_test.py
node --test
node scripts/verify-structure.mjs
```

第二条适合只改了排序或页面时使用，同样接受 `--audio` 和 `--manifest`。最后一条依赖可供 Node.js 加载的 Playwright 与 Chrome，末尾可加 `msedge`。手动分批可依次运行 `scripts/structure/features.py` 和 `scripts/structure/infer.py`，两个脚本默认处理所有作品，也可用 `--limit` 指定上限。全部处理完再生成报告。

按文件内容和标准化歌名去重。可传入合拍导出的 JSON 清单，或在音频目录的上级放置以文件名主干为键的 `titles.json`。缓存键为文件内容摘要和阶段版本。特征、预测和私人报告在 `private/structure-c`。修改特征定义或模型后应同时提升相应的缓存版本或移走旧缓存。已有规则分句的 `private/phrase-features` 时复用相符的音高轨迹，核对时长。新歌由项目原有的 `src/pitch.js` 在 Demucs 人声上计算基频。更换分离器可能影响结果。不会把分离音轨单独写盘。报告按路径引用原曲，仅移动 HTML 会导致无法播放。再次运行会更新本地 `index.html`、`analysis.json`、`summary.json`，保留逐首测量缓存。

## 算法

1. 将录音转换至 44.1 kHz，HTDemucs 分离四轨。关闭随机位移以便复现，使用 25% 分块重叠。按贝斯、鼓、其他、人声的顺序计算每 10 毫秒一帧的 81 个对数频带。半精度保存频谱，单精度推理。
2. 按 [All-In-One](https://github.com/mir-aidj/all-in-one) 的 11 层时序和乐器邻域注意力结构实现推理。对八组 [Harmonix 权重](https://huggingface.co/taejunkim/allinone/tree/379e5fd010b3fdd0ee8381ff8cbcfa51d70b5c19) 的输出取平均，再在 ±12 秒内取边界峰值。短于 1 秒的首尾碎片并入相邻段。逐段平均功能概率，起止类别显示为未定。当前权重没有独立的预副歌标签。这是兼容实现，前处理、峰值处理与上游程序可能有细微差异。
3. 每半秒结合人声音量及有效基频，得到主唱相对音区。用有效帧第 80 百分位与全曲中位音之差衡量高音区。前段主唱证据不足时取消前后音高变化加分。比较非相邻、长度相近的段落，用 32 个进度位置上同时有音高的样本估计重复程度。平音和仅有循环伴奏均不能单独形成重复证据。
4. 从混音和伴奏分别计算频带能量。结合每带噪声底、相对能量门槛、频谱熵与低中高频活跃度估算丰富度，按曲归一化。2.5 秒中位滤波减弱孤立镲击。丰富度不能解释为乐器数量。
5. 共用同一套乐段和主唱门槛，每首最多保留三段。跳过短于 6 秒、主唱覆盖不足 32%、有效半秒窗口不足六个或人声相对伴奏过弱的段落。抑制时间很近的邻段和高度重复段，允许不足三段或没有结果。此门槛会漏掉纯器乐高潮。

| 排序 | 作用 |
| --- | --- |
| 独立找高点 | 默认。主唱特征 82%、相对响度 7%、频谱丰富度 7%、丰富度增加 4%。只使用模型的段落边界。 |
| 结构与人声 | 主唱特征 69%，按标签可信程度调整后的乐段先验 31%。 |
| 再加响度 | 上一项 90%，相对响度 10%。 |
| 再加配器 | 上一项 87%，频谱丰富度 9%，丰富度增加 4%。 |

上述权重用于候选排序。主唱特征综合音区、相对上一段的变化、持续高音、有效覆盖和重复。所有分数只用于曲内排序。

## 首轮自动评测

**本机歌单**　64 首不同录音全部复用 A 音高。共约 4 小时 11 分钟，逐首测得分离、特征和结构推理时间合计约 546 秒，不含下载、加载与报告生成。共 844 个乐段，100 个低于标签存疑门槛，63 首识别到副歌。默认得到 190 个候选，其中 63 首有三个，一首只有一个。

| 排序 | 首选为模型预测副歌的歌曲数 |
| --- | ---: |
| 独立找高点 | 54 / 64 |
| 结构与人声 | 61 / 64 |
| 再加响度 | 63 / 64 |
| 再加配器 | 63 / 64 |

加入配器后，有 9 首歌的首选时间段发生变化。默认候选中有 10 个安静高点。在 32 个频谱丰富的间奏或独奏段里，27 个未通过主唱门槛或时长筛选。首选变化和检出数量都不是命中率。

**独立乐段标注**　使用 Hao 等发布的 [SongFormBench](https://huggingface.co/datasets/ASLP-lab/SongFormBench/tree/acd574ecbf666be535b0d051b71936f6ec9956ec) 中文子集，按 ID 排序取前 10 首。数据集标注为 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，研究复测只保留本机副本，未提交音频。运行 `python -B scripts/structure/run.py --benchmark --device cuda` 会联网获取公开索引和该子集，验证文件摘要并单独评测，不更新私人报告。已有副本可离线运行 `python -B scripts/structure/evaluate.py local/c-bench`。

| 指标 | 实测 |
| --- | ---: |
| 乐段边界 F1，±0.5 秒 | 0.5397 |
| 乐段边界 F1，±1 秒 | 0.6190 |
| 乐段边界 F1，±3 秒 | 0.8492 |
| 按时长统计的标签准确率 | 89.69% |
| 副歌标签 F1，按时长统计 | 0.9167 |

边界按时间一对一匹配，去除曲首尾，只评估标注覆盖的区间。预副歌并入主歌，独奏和过渡并入器乐，未定计错。四种排序在 10 首上均有 10 首首选至少一半时长覆盖了标注副歌。样本有限，无法据此区分排序优劣。副歌与高潮分别统计。这批参考没有独立高潮标签，高潮命中率留空。

**可选高潮标注**　在自己的音频目录准备 `references.json`，每条使用 `audio_path` 文件名，`highlights` 中的区间以原曲秒数表示。先运行该目录的两阶段推理，再执行 `python -B scripts/structure/evaluate.py 目录`。若有可信标注，按歌曲报告首选和前三项命中数。候选时段至少一半落在标注区间并集才算命中，多个重叠标注不会重复计时。未标注歌曲不计入分母。

```json
[{"audio_path":"example.mp3","highlights":[[38,61],[149,175]]}]
```

## 参考与许可

- [Kim 与 Nam，All-In-One 论文](https://arxiv.org/abs/2307.16425)与[代码许可](licenses/allinone.txt)。
- [HTDemucs 分离器及许可](https://github.com/facebookresearch/demucs)。模型与依赖按各发布方条件使用，仓库不分发权重。
- [SongFormer 与 SongFormBench 论文](https://arxiv.org/abs/2510.02797)。本轮使用其公开标注，未运行 SongFormer 推理。
