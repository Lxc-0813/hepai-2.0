# 实验 F · 音乐嵌入的两种报告

本分支的首轮本机推理使用 MERT-v1-95M。模型只作为检索表示，不把余弦相似度解释成喜爱概率。

## F1 · 个人乐句报告

F1 使用 A 分支的完整乐句作为单位。每个乐句提取一个向量，再按向量距离聚成若干组。报告中列出每组来自不同作品的代表句，点开即可回听原曲对应区间。

## F2 · 双人匹配报告

F2 同时保留全曲、C 乐段和 A 乐句三种粒度。全曲用于观察一首歌是否落在对方歌曲分布的附近，乐段和乐句用于定位更具体的共同片段。

本机功能测试把同一份 64 首歌单按固定随机种子拆成两个 32 首的模拟歌单。报告用 PCA 把原始向量压到二维点云，最近邻排序仍在原始向量上完成。相同作品的不同版本不会参与跨组最近邻，以免翻唱或重制造成虚高相似度。

## 本机运行

下面的命令只读已有本地音频、A 的分句结果和 C 的乐段结果。音频、模型、向量缓存和 HTML 报告留在本机。

```powershell
python scripts/embeddings/stems.py --source ..\hepai-2.0 --output ..\hepai-2.0\private\phrase-f
python scripts/embeddings/extract.py --source ..\hepai-2.0 --output ..\hepai-2.0\private\phrase-f --stems ..\hepai-2.0\private\phrase-f\staging-htdemucs-24k-v1 --granularity all --model local\mert-95m
python scripts/embeddings/report.py --output ..\hepai-2.0\private\phrase-f
```

正式双方歌单的导入入口保持原有实现不变。后续接入时，只需把双方各自的歌曲集合送入同一套全曲、乐段和乐句检索器。
