# 算法 F · 音乐向量匹配

## 看看你的哪两首歌最像

从首页导入歌单后点「F · 音乐向量匹配」。全曲、乐段和乐句分别投影为二维点云，点击圆点即可试听对应片段并查看曲名与时间。三种视图的匹配列表都支持单独试听和「两首连听」。带试听版保存所有点云和匹配片段。选「在图中查看」会连线标出一对作品。

每个粒度比较全部可用作品，用原始 MERT 向量的余弦相似度排序。每对不同作品只保留最接近的一处，展示至多 12 对，先列出前三对。全曲排名按整首歌计算，有可用乐句时连听两首歌中最相似的一对乐句。乐段排除短于 3 秒的区间，时间和向量使用同一组索引。乐句采用 A 的边界，还可以查看 K-Means 聚类的代表句。PCA 投影会损失信息，图上距离仅供浏览。相似分不能解释成喜爱概率。

## 双人匹配

从本机版的向量结果进入「双人匹配」导入朋友的匿名摘要，或在首页直接比较两份摘要。摘要仅含统计分布和数量，无法从中还原朋友的向量或录音。个人歌单始终完整参与检索。

## 模型与环境

按[本机模型配置](USAGE.md#本机模型配置)安装 Python 依赖。从 [MERT-v1-95M 官方仓库](https://huggingface.co/m-a-p/MERT-v1-95M/tree/main)核对使用条款并准备模型。将同一版本的 `config.json`、`preprocessor_config.json`、`configuration_MERT.py`、`modeling_MERT.py` 和 `pytorch_model.bin` 放到项目 `local/mert-95m/`。加载器只读取本地文件，模型包含 Python 代码，请使用可信来源并核对版本。网页会自动调用本机模型，无需手工生成中间报告。

## 独立生成报告

命令行使用同一份清单生成 A 的分句和 C 的乐段，按录音内容摘要关联。将下例中的路径换为实际清单。缺少分句特征时先按[评测说明](EVALUATION.md)准备。Windows 虚拟环境需先激活，使用 CPU 时可将 cuda 换成 cpu。

```powershell
$list = 'private/playlist.json'
node scripts/extract-features.mjs private/netease/audio 1 msedge $list
node scripts/evaluate-phrases.mjs private/netease/audio $list
node scripts/evaluate-patterns.mjs private/netease/audio 99 $list
python -B scripts/structure/run.py --manifest $list
python -B scripts/embeddings/stems.py --device cuda
python -B scripts/embeddings/extract.py --granularity all
python -B scripts/embeddings/report.py --manifest $list
```

已有匹配的 `embeddings-v1.json` 和 `embeddings-v1.npz` 时，只需运行最后一条。结果在 `private/phrase-f/` 下的「最相似的两首歌.html」「个人乐句聚类.html」和 `song-matches.json`。独立页面按相对路径回听，保留原录音目录。私人试听与向量缓存请勿提交。
