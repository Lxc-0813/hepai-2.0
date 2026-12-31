"""Build the local F1/F2 listening reports from cached embeddings."""
import argparse
import json

import numpy as np
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA
from sklearn.preprocessing import normalize

from library import output_path, source_args


def clean(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')


def coords(vectors, seed=43109):
    x = normalize(np.asarray(vectors, dtype='float32'))
    if len(x) < 2:
        return np.pad(x[:, :1], ((0, 0), (0, 1))), [1.0, 0.0], x
    pca = PCA(n_components=2, random_state=seed)
    xy = pca.fit_transform(x)
    return xy, pca.explained_variance_ratio_.tolist(), x


def split_songs(songs, seed):
    order = np.random.default_rng(seed).permutation(len(songs)).tolist()
    half = len(order) // 2
    groups = {i: ('A' if j < half else 'B') for j, i in enumerate(order)}
    return groups, order


def cosine_pairs(vectors, left, right, limit=12, works=None):
    x = normalize(np.asarray(vectors, dtype='float32'))
    scores = []
    for i in left:
        sims = x[right] @ x[i]
        for j, sim in zip(right, sims):
            if works is not None and works[i] == works[j]:
                continue
            scores.append((float(1 - sim), float(sim), i, j))
    scores.sort(key=lambda z: z[0])
    return scores[:limit]


def safe_float(x):
    return float(x) if np.isfinite(x) else 0.0


def grain_view(meta, vectors, groups, kind, seed):
    songs = meta['songs']
    raw = songs if kind == 'full' else meta[kind]
    if kind == 'sections':
        raw = [x for x in raw if x['end'] - x['start'] >= 3.0]
    items = []
    works = []
    for i, item in enumerate(raw):
        parent = item if kind == 'full' else songs[item['song']]
        value = dict(item)
        value['group'] = groups[parent['index'] if kind != 'full' else i]
        value['song'] = parent['index'] if kind != 'full' else i
        value['work'] = parent.get('work', parent['title'])
        value.setdefault('duration', parent.get('duration', 0))
        value.setdefault('start', 0)
        value.setdefault('end', value['duration'])
        items.append(value)
        works.append(value['work'])
    xy, variance, _ = coords(vectors, seed)
    points = [dict(x=safe_float(xy[i, 0]), y=safe_float(xy[i, 1]), index=i,
                   title=x['title'], group=x['group'], src=x['src'],
                   start=x.get('start', 0), end=x.get('end', x['duration']),
                   duration=x['duration']) for i, x in enumerate(items)]
    left = [i for i, x in enumerate(items) if x['group'] == 'A']
    right = [i for i, x in enumerate(items) if x['group'] == 'B']
    pairs = []
    for distance, similarity, i, j in cosine_pairs(vectors, left, right, works=works):
        pairs.append(dict(distance=distance, similarity=similarity, a=i, b=j,
                          aTitle=items[i]['title'], bTitle=items[j]['title'],
                          aStart=items[i].get('start', 0), aEnd=items[i].get('end', items[i]['duration']),
                          bStart=items[j].get('start', 0), bEnd=items[j].get('end', items[j]['duration'])))
    return dict(kind=kind, items=items, points=points, pairs=pairs, variance=variance)


def f2_data(meta, arrays, seed):
    songs = [dict(x) for x in meta['songs']]
    groups, order = split_songs(songs, seed)
    for i, song in enumerate(songs):
        song['group'] = groups[i]
    vectors = arrays['full_mix']
    xy, variance, _ = coords(vectors, seed)
    points = [dict(x=safe_float(xy[i, 0]), y=safe_float(xy[i, 1]), index=i,
                   title=s['title'], artist=s['artist'], group=s['group'],
                   duration=s['duration'], src=s['src']) for i, s in enumerate(songs)]
    left = [i for i in range(len(songs)) if groups[i] == 'A']
    right = [i for i in range(len(songs)) if groups[i] == 'B']
    pairs = []
    works = [s.get('work', s['title']) for s in songs]
    for distance, similarity, i, j in cosine_pairs(vectors, left, right, works=works):
        pairs.append(dict(distance=distance, similarity=similarity, a=i, b=j,
                          aTitle=songs[i]['title'], bTitle=songs[j]['title']))
    centroids = {}
    for group, member in (('A', left), ('B', right)):
        other = right if group == 'A' else left
        cent = normalize(vectors[other].mean(axis=0, keepdims=True))[0]
        for i in member:
            peers = [j for j in other if works[j] != works[i]]
            target = normalize(vectors[peers].mean(axis=0, keepdims=True))[0] if peers else cent
            centroids[i] = float(normalize(vectors[i:i+1])[0] @ target)
    insertion = sorted(
        (dict(index=i, title=songs[i]['title'], group=songs[i]['group'],
              similarity=centroids[i]) for i in range(len(songs))),
        key=lambda z: z['similarity'], reverse=True)
    views = dict(full=grain_view(meta, arrays['full_mix'], groups, 'full', seed),
                 sections=grain_view(meta, arrays['sections'], groups, 'sections', seed),
                 phrases=grain_view(meta, arrays['phrases'], groups, 'phrases', seed))
    return dict(seed=seed, songs=songs, points=points, pairs=pairs,
                insertion=insertion, variance=variance, order=order,
                countA=len(left), countB=len(right), mode='full_mix', views=views)


def f1_data(meta, arrays, seed):
    items = [dict(x) for x in meta['phrases']]
    vectors = arrays['phrases']
    if not len(items):
        return dict(seed=seed, items=[], points=[], groups=[], variance=[0.0, 0.0],
                    mode='phrases', clusters=0)
    xy, variance, x = coords(vectors, seed)
    n = len(items)
    k = max(4, min(12, round(n ** .5)))
    model = KMeans(n_clusters=k, random_state=seed, n_init=20).fit(x)
    labels = model.labels_
    centers = normalize(model.cluster_centers_)
    groups = []
    for c in range(k):
        members = np.flatnonzero(labels == c).tolist()
        if not members:
            continue
        order = sorted(members, key=lambda i: float(1 - x[i] @ centers[c]))
        reps = []
        works = set()
        for i in order:
            if items[i]['title'] in works:
                continue
            reps.append(i)
            works.add(items[i]['title'])
            if len(reps) == 5:
                break
        groups.append(dict(index=c, count=len(members), members=members,
                           examples=reps, title=f'旋律向量第 {len(groups)+1} 类'))
    points = [dict(x=safe_float(xy[i, 0]), y=safe_float(xy[i, 1]), index=i,
                   cluster=int(labels[i]), title=items[i]['title'],
                   start=items[i]['start'], end=items[i]['end'], src=items[i]['src'])
              for i in range(n)]
    return dict(seed=seed, items=items, points=points, groups=groups,
                variance=variance, mode='phrases', clusters=k)


STYLE = r'''
:root{font-family:system-ui,"Microsoft YaHei",sans-serif;color:#173d37;background:#f5f7f2}
*{box-sizing:border-box}body{margin:0}main{max-width:1250px;margin:auto;padding:26px 20px 60px}
h1{margin:0 0 6px;font-size:26px}h2{margin:0 0 12px;font-size:20px}p{color:#5a716c;margin:6px 0 12px}.note{font-size:13px}
.card{background:#fff;border:1px solid #d7e4dd;border-radius:16px;padding:18px;margin:14px 0;box-shadow:0 2px 12px #1a48330a}
.summary{display:flex;flex-wrap:wrap;gap:10px}.pill{background:#e9f4ec;border-radius:999px;padding:8px 13px;font-size:13px}
canvas{display:block;width:100%;height:500px;border:1px solid #dce8df;border-radius:12px;background:#fbfdfb;cursor:crosshair}
.legend{display:flex;gap:16px;flex-wrap:wrap;margin:10px 0;font-size:13px}.dot{width:11px;height:11px;border-radius:50%;display:inline-block;margin-right:5px}
button,select{font:inherit;border:1px solid #b9d4c5;border-radius:9px;background:#fff;color:#174238;padding:8px 12px;cursor:pointer}button:hover{background:#eaf6ed}
.pair{display:grid;grid-template-columns:1fr auto 1fr;gap:10px;align-items:center;border:1px solid #e1ebe4;border-radius:10px;padding:11px;margin:8px 0}.pair strong{display:block}.pair small{color:#647c74}.pair button{white-space:nowrap}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:12px}.example{border:1px solid #e1ebe4;border-radius:10px;padding:12px}.example b{display:block;margin-bottom:6px}.example small{display:block;color:#647c74;margin-bottom:8px}
#detail{min-height:40px}.selected{background:#fff7db}.cluster{border-left:5px solid #38a579}.cluster h3{margin:0 0 5px}.cluster .example{background:#fbfdfb}
audio{width:100%;margin-top:10px}@media(max-width:650px){main{padding:14px 10px}canvas{height:390px}.pair{grid-template-columns:1fr}.pair button{width:100%}}
'''


def f2_html(data):
    payload = clean(data)
    html = '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>合拍 · F2 双人匹配功能测试</title><style>{STYLE}</style></head><body><main>
<h1>实验 F2 · 双人多粒度向量匹配功能测试</h1><p>同一份 64 首歌单按固定随机种子拆成 A、B 两组各 32 首。两组只用于测试流程，不能当作真实两个人的歌单。点云先用 PCA 降到二维展示，近邻仍按原始 768 维向量余弦相似度计算。</p>
<div class="summary"><span class="pill">A 组 {data['countA']} 首</span><span class="pill">B 组 {data['countB']} 首</span><span class="pill">随机种子 {data['seed']}</span><span class="pill">PC1 {data['variance'][0]*100:.1f}% · PC2 {data['variance'][1]*100:.1f}%</span></div>
<section class="card"><h2>跨组点云与最近邻</h2><div class="legend"><span><i class="dot" style="background:#2679d8"></i>A 组</span><span><i class="dot" style="background:#db693f"></i>B 组</span><span><i class="dot" style="background:#e5aa2f"></i>当前最近跨组一对</span></div><div id="tabs"><button data-mode="full">全曲</button> <button data-mode="sections">乐段</button> <button data-mode="phrases">乐句</button></div><p id="grain"></p><canvas id="cloud" width="1180" height="500"></canvas><p id="detail">点击点云中的圆点选择片段，再点播放。黄色连线标记当前粒度的最近跨组一对。</p><audio id="audio" controls preload="metadata"></audio><div><button id="playA">播放当前 A / 最近左侧</button> <button id="playB">播放当前 B / 最近右侧</button></div></section>
<section class="card"><h2>最近的跨组片段</h2><p>在当前粒度内按向量距离排序。乐段和乐句会显示原曲时间，优先听前几对。</p><div id="pairs"></div></section>
<section class="card"><h2>插入对方喜好区域</h2><p>下面仍以全曲为单位，按每首歌与另一组歌曲中心的相似度排序。它用于找“靠近对方整体区域”的歌曲。</p><div id="insertion" class="grid"></div></section>
<section class="card"><h2>导入真实双方歌单</h2><p>这次测试没有改动真实双方歌单的导入实现。正式使用时仍从现有入口导入两份偏好摘要或歌单，再用全曲、乐段和乐句三种粒度分别匹配。</p></section>
<script>const DATA={payload};const el=id=>document.getElementById(id),audio=el('audio'),canvas=el('cloud'),ctx=canvas.getContext('2d');let mode='full',view=DATA.views.full,selectedA=view.pairs[0]?.a??0,selectedB=view.pairs[0]?.b??1,playing=null,stopAt=0;
function label(mode){return mode==='full'?'全曲':mode==='sections'?'乐段':'乐句'}function range(p){return label(mode)==='全曲'?'整首歌':p.start.toFixed(2)+'–'+p.end.toFixed(2)+' 秒'}function play(i){const p=view.items[i];if(!p)return;audio.src=p.src;audio.currentTime=p.start||0;stopAt=p.end||p.duration;audio.play().catch(()=>{});playing=p;el('detail').textContent=label(mode)+' · '+p.title+' · '+range(p)}audio.ontimeupdate=()=>{if(playing&&audio.currentTime>=stopAt){audio.pause();playing=null}};el('playA').onclick=()=>play(selectedA);el('playB').onclick=()=>play(selectedB);
function renderPairs(){el('grain').textContent=label(mode)+'向量 · '+view.items.length+' 个点 · PC1 '+(view.variance[0]*100).toFixed(1)+'% · PC2 '+(view.variance[1]*100).toFixed(1)+'%';el('pairs').innerHTML=view.pairs.slice(0,12).map((p,i)=>'<div class="pair"><div><strong>A · '+p.aTitle+'</strong><small>'+range({start:p.aStart,end:p.aEnd})+' · 余弦相似度 '+p.similarity.toFixed(4)+'</small></div><span>↔</span><div><strong>B · '+p.bTitle+'</strong><small>'+range({start:p.bStart,end:p.bEnd})+' · 向量距离 '+p.distance.toFixed(4)+'</small></div><button data-pair="'+i+'">选择并试听</button></div>').join('');document.querySelectorAll('[data-pair]').forEach(b=>b.onclick=()=>{const p=view.pairs[Number(b.dataset.pair)];selectedA=p.a;selectedB=p.b;el('detail').textContent='已选择 A · '+p.aTitle+' 与 B · '+p.bTitle+'。请分别点击播放按钮比较听感。';draw()})}
function draw(){const w=canvas.width,h=canvas.height,pts=view.points,xs=pts.map(p=>p.x),ys=pts.map(p=>p.y),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys),sx=x=>42+(x-xmin)/(xmax-xmin||1)*(w-84),sy=y=>h-34-(y-ymin)/(ymax-ymin||1)*(h-70);ctx.clearRect(0,0,w,h);ctx.strokeStyle='#dce8df';ctx.strokeRect(42,24,w-84,h-58);const a=view.pairs[0];if(a){ctx.strokeStyle='#e5aa2f';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(sx(pts[a.a].x),sy(pts[a.a].y));ctx.lineTo(sx(pts[a.b].x),sy(pts[a.b].y));ctx.stroke()}for(const p of pts){const x=sx(p.x),y=sy(p.y);ctx.beginPath();ctx.fillStyle=p.index===selectedA||p.index===selectedB?'#e5aa2f':p.group==='A'?'#2679d8':'#db693f';ctx.arc(x,y,p.index===selectedA||p.index===selectedB?7:(mode==='full'?5:3),0,Math.PI*2);ctx.fill()}ctx.fillStyle='#607970';ctx.font='12px system-ui';ctx.fillText('PC1',w-72,h-14);ctx.fillText('PC2',12,34)}
canvas.onclick=e=>{const r=canvas.getBoundingClientRect(),x=(e.clientX-r.left)*canvas.width/r.width,y=(e.clientY-r.top)*canvas.height/r.height,pts=view.points,xs=pts.map(p=>p.x),ys=pts.map(p=>p.y),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys),sx=z=>42+(z-xmin)/(xmax-xmin||1)*(canvas.width-84),sy=z=>canvas.height-34-(z-ymin)/(ymax-ymin||1)*(canvas.height-70);let best=null,d=1e99;for(const p of pts){const q=(sx(p.x)-x)**2+(sy(p.y)-y)**2;if(q<d){d=q;best=p}}if(best&&d<250){if(best.group==='A')selectedA=best.index;else selectedB=best.index;el('detail').textContent=best.group+' 组 · '+label(mode)+' · '+best.title+' · '+range(best);draw()}};
function setMode(next){mode=next;view=DATA.views[mode];selectedA=view.pairs[0]?.a??0;selectedB=view.pairs[0]?.b??1;document.querySelectorAll('[data-mode]').forEach(b=>b.classList.toggle('selected',b.dataset.mode===mode));renderPairs();draw()}document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>setMode(b.dataset.mode));
const full=DATA.views.full;el('insertion').innerHTML=DATA.insertion.slice(0,10).map((p,i)=>'<div class="example"><b>#'+(i+1)+' '+p.group+' · '+p.title+'</b><small>与另一组中心的相似度 '+p.similarity.toFixed(4)+'</small><button data-ins="'+p.index+'">播放整首</button></div>').join('');document.querySelectorAll('[data-ins]').forEach(b=>b.onclick=()=>{const p=full.items[Number(b.dataset.ins)];audio.src=p.src;audio.currentTime=0;stopAt=p.duration;audio.play().catch(()=>{});el('detail').textContent='全曲 · '+p.title});setMode('full');</script></main></body></html>'''
    return (html.replace('{STYLE}', STYLE).replace('{payload}', payload)
                 .replace('{data[\'countA\']}', str(data['countA']))
                 .replace('{data[\'countB\']}', str(data['countB']))
                 .replace('{data[\'seed\']}', str(data['seed']))
                 .replace('{data[\'variance\'][0]*100:.1f}', f"{data['variance'][0]*100:.1f}")
                 .replace('{data[\'variance\'][1]*100:.1f}', f"{data['variance'][1]*100:.1f}"))



def f1_html(data):
    payload = clean(data)
    html = '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>合拍 · F1 个人乐句偏好</title><style>{STYLE}</style></head><body><main>
<h1>实验 F1 · 个人乐句向量偏好</h1><p>每个点代表 A 分支识别出的一个完整乐句。MERT 向量按相似性聚成若干组，每组列出来自不同歌曲的代表句。聚类是探索性结果，点击播放后再判断是否真的有共同听感。</p><div class="summary"><span class="pill">有效乐句 {len(data['items'])} 句</span><span class="pill">向量组 {len(data['groups'])} 组</span><span class="pill">PC1 {data['variance'][0]*100:.1f}% · PC2 {data['variance'][1]*100:.1f}%</span></div>
<section class="card"><h2>乐句向量点云</h2><canvas id="cloud" width="1180" height="500"></canvas><p id="detail">点击任意点选择乐句。颜色表示向量聚类结果。</p><audio id="audio" controls preload="metadata"></audio><button id="play">播放当前乐句</button></section><section class="card"><h2>可回听的旋律偏好候选</h2><div id="clusters"></div></section>
<script>const DATA={payload};const el=id=>document.getElementById(id),audio=el('audio'),canvas=el('cloud'),ctx=canvas.getContext('2d');let selected=0,playing=null,stopAt=0;function play(i){const p=DATA.items[i],pad=.25;audio.src=p.src;audio.currentTime=Math.max(0,p.start-pad);stopAt=p.end+pad;audio.play().catch(()=>{});playing=p;el('detail').textContent=p.title+' · '+p.start.toFixed(2)+'–'+p.end.toFixed(2)+' 秒';draw()}audio.ontimeupdate=()=>{if(playing&&audio.currentTime>=stopAt){audio.pause();playing=null}};el('play').onclick=()=>play(selected);function draw(){const w=canvas.width,h=canvas.height,xs=DATA.points.map(p=>p.x),ys=DATA.points.map(p=>p.y),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys),sx=x=>42+(x-xmin)/(xmax-xmin||1)*(w-84),sy=y=>h-34-(y-ymin)/(ymax-ymin||1)*(h-70);ctx.clearRect(0,0,w,h);ctx.strokeStyle='#dce8df';ctx.strokeRect(42,24,w-84,h-58);for(const p of DATA.points){ctx.beginPath();ctx.fillStyle='hsl('+(p.cluster*47%360)+' 65% 48%)';ctx.arc(sx(p.x),sy(p.y),p.index===selected?7:3,0,Math.PI*2);ctx.fill()}}canvas.onclick=e=>{const r=canvas.getBoundingClientRect(),x=(e.clientX-r.left)*canvas.width/r.width,y=(e.clientY-r.top)*canvas.height/r.height,xs=DATA.points.map(p=>p.x),ys=DATA.points.map(p=>p.y),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys),sx0=z=>42+(z-xmin)/(xmax-xmin||1)*(canvas.width-84),sy0=z=>canvas.height-34-(z-ymin)/(ymax-ymin||1)*(canvas.height-70);let best=null,d=1e99;for(const p of DATA.points){const q=(sx0(p.x)-x)**2+(sy0(p.y)-y)**2;if(q<d){d=q;best=p}}if(best&&d<250){selected=best.index;el('detail').textContent=best.title+' · '+best.start.toFixed(2)+'–'+best.end.toFixed(2)+' 秒';draw()}};el('clusters').innerHTML=DATA.groups.map(g=>'<div class="card cluster"><h3>'+g.title+' · '+g.count+' 句</h3><p>优先听来自不同作品的代表句</p><div class="grid">'+g.examples.map(i=>{const p=DATA.items[i];return '<div class="example"><b>'+p.title+'</b><small>'+p.start.toFixed(2)+'–'+p.end.toFixed(2)+' 秒</small><button data-play="'+i+'">播放乐句</button></div>'}).join('')+'</div></div>').join('');document.querySelectorAll('[data-play]').forEach(b=>b.onclick=()=>{selected=Number(b.dataset.play);play(selected)});draw();</script></main></body></html>'''
    return (html.replace('{STYLE}', STYLE).replace('{payload}', payload)
                 .replace('{len(data[\'items\'])}', str(len(data['items'])))
                 .replace('{len(data[\'groups\'])}', str(len(data['groups'])))
                 .replace('{data[\'variance\'][0]*100:.1f}', f"{data['variance'][0]*100:.1f}")
                 .replace('{data[\'variance\'][1]*100:.1f}', f"{data['variance'][1]*100 :.1f}"))


def main():
    ap = argparse.ArgumentParser()
    source_args(ap)
    ap.add_argument('--seed', type=int, default=43109)
    args = ap.parse_args()
    out = output_path(args)
    meta = json.loads((out / 'embeddings-v1.json').read_text(encoding='utf-8'))
    arrays = np.load(out / 'embeddings-v1.npz')
    f2 = f2_data(meta, arrays, args.seed)
    f1 = f1_data(meta, arrays, args.seed)
    (out / 'F2-双人匹配功能测试.html').write_text(f2_html(f2), encoding='utf-8')
    (out / 'F1-个人乐句偏好报告.html').write_text(f1_html(f1), encoding='utf-8')
    (out / 'f2-test.json').write_text(clean(f2), encoding='utf-8')
    print(json.dumps(dict(output=str(out), f1Phrases=len(f1['items']), f1Clusters=len(f1['groups']),
                          nearest=f2['pairs'][:1]), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()



