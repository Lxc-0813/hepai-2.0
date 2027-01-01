"""Build local listening reports for a single, deduplicated music library."""
import argparse
import json
from pathlib import Path

import numpy as np
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA
from sklearn.preprocessing import normalize

from library import output_path, read, source_args


def clean(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')


def coords(vectors, seed=43109):
    x = normalize(np.asarray(vectors, dtype='float32'))
    if len(x) < 2:
        return np.pad(x[:, :1], ((0, 0), (0, 1))), [1.0, 0.0], x
    pca = PCA(n_components=2, random_state=seed)
    xy = pca.fit_transform(x)
    return xy, pca.explained_variance_ratio_.tolist(), x


def safe_float(x):
    return float(x) if np.isfinite(x) else 0.0


def f1_data(meta, arrays, seed):
    items = [dict(x) for x in meta['phrases']]
    vectors = arrays['phrases']
    if not len(items):
        return dict(seed=seed, items=[], points=[], groups=[], variance=[0.0, 0.0],
                    mode='phrases', clusters=0)
    xy, variance, x = coords(vectors, seed)
    n = len(items)
    k = min(n, max(4, min(12, round(n ** .5))))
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


def songs_html(meta, views):
    template = Path(__file__).with_name('songs.html').read_text(encoding='utf8')
    return template.replace('{STYLE}', STYLE).replace('/*DATA*/null', clean(
        dict(songs=meta['songs'], views=views)))


def f1_html(data):
    payload = clean(data)
    html = '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>合拍 · 个人乐句聚类</title><style>{STYLE}</style></head><body><main>
<h1>MERT · 个人乐句聚类</h1><p>每个点代表规则分句算法识别出的一个完整乐句。MERT 向量按相似性聚成若干组，每组列出来自不同歌曲的代表句。可点击播放，对照各首歌的实际听感。</p><div class="summary"><span class="pill">有效乐句 {len(data['items'])} 句</span><span class="pill">向量组 {len(data['groups'])} 组</span><span class="pill">PC1 {data['variance'][0]*100:.1f}% · PC2 {data['variance'][1]*100:.1f}%</span></div>
<section class="card"><h2>乐句向量点云</h2><canvas id="cloud" width="1180" height="500"></canvas><p id="detail">点击任意点试听乐句。颜色表示向量聚类结果。</p><audio id="audio" controls preload="metadata"></audio><button id="play">播放当前乐句</button></section><section class="card"><h2>可回听的旋律偏好候选</h2><div id="clusters"></div></section>
<script>const DATA={payload};const el=id=>document.getElementById(id),audio=el('audio'),canvas=el('cloud'),ctx=canvas.getContext('2d');let selected=0,playing=null,stopAt=0;function play(i){const p=DATA.items[i],pad=.25;audio.src=p.src;audio.currentTime=Math.max(0,p.start-pad);stopAt=p.end+pad;audio.play().catch(()=>{});playing=p;el('detail').textContent=p.title+' · '+p.start.toFixed(2)+'–'+p.end.toFixed(2)+' 秒';draw()}audio.ontimeupdate=()=>{if(playing&&audio.currentTime>=stopAt){audio.pause();playing=null}};el('play').disabled=!DATA.items.length;el('play').onclick=()=>play(selected);function draw(){const w=canvas.width,h=canvas.height,xs=DATA.points.map(p=>p.x),ys=DATA.points.map(p=>p.y),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys),sx=x=>42+(x-xmin)/(xmax-xmin||1)*(w-84),sy=y=>h-34-(y-ymin)/(ymax-ymin||1)*(h-70);ctx.clearRect(0,0,w,h);ctx.strokeStyle='#dce8df';ctx.strokeRect(42,24,w-84,h-58);for(const p of DATA.points){ctx.beginPath();ctx.fillStyle='hsl('+(p.cluster*47%360)+' 65% 48%)';ctx.arc(sx(p.x),sy(p.y),p.index===selected?7:3,0,Math.PI*2);ctx.fill()}}canvas.onclick=e=>{const r=canvas.getBoundingClientRect(),x=(e.clientX-r.left)*canvas.width/r.width,y=(e.clientY-r.top)*canvas.height/r.height,xs=DATA.points.map(p=>p.x),ys=DATA.points.map(p=>p.y),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys),sx0=z=>42+(z-xmin)/(xmax-xmin||1)*(canvas.width-84),sy0=z=>canvas.height-34-(z-ymin)/(ymax-ymin||1)*(canvas.height-70);let best=null,d=1e99;for(const p of DATA.points){const q=(sx0(p.x)-x)**2+(sy0(p.y)-y)**2;if(q<d){d=q;best=p}}if(best&&d<250){selected=best.index;play(selected)}};el('clusters').innerHTML=DATA.groups.map(g=>'<div class="card cluster"><h3>'+g.title+' · '+g.count+' 句</h3><p>优先听来自不同作品的代表句</p><div class="grid">'+g.examples.map(i=>{const p=DATA.items[i];return '<div class="example"><b>'+p.title.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'</b><small>'+p.start.toFixed(2)+'–'+p.end.toFixed(2)+' 秒</small><button data-play="'+i+'">播放乐句</button></div>'}).join('')+'</div></div>').join('');document.querySelectorAll('[data-play]').forEach(b=>b.onclick=()=>{selected=Number(b.dataset.play);play(selected)});draw();</script></main></body></html>'''
    return (html.replace('{STYLE}', STYLE).replace('{payload}', payload)
                 .replace('{len(data[\'items\'])}', str(len(data['items'])))
                 .replace('{len(data[\'groups\'])}', str(len(data['groups'])))
                 .replace('{data[\'variance\'][0]*100:.1f}', f"{data['variance'][0]*100:.1f}")
                 .replace('{data[\'variance\'][1]*100:.1f}', f"{data['variance'][1]*100 :.1f}"))


def main():
    ap = argparse.ArgumentParser()
    source_args(ap)
    ap.add_argument('--seed', type=int, default=43109)
    ap.add_argument('--manifest', type=Path, help='Prefer the first available version in playlist order')
    args = ap.parse_args()
    out = output_path(args)
    meta = json.loads((out / 'embeddings-v1.json').read_text(encoding='utf-8'))
    from neighbors import personal_data, select_works
    order = {}
    if args.manifest:
        for i, row in enumerate(read(args.manifest)['rows']):
            order.setdefault(str(row['id']), i)
    with np.load(out / 'embeddings-v1.npz') as arrays:
        meta, arrays = select_works(meta, arrays, order)
    views = personal_data(meta, arrays, args.seed)
    f1 = f1_data(meta, arrays, args.seed)
    (out / '最相似的两首歌.html').write_text(songs_html(meta, views), encoding='utf-8')
    (out / '个人乐句聚类.html').write_text(f1_html(f1), encoding='utf-8')
    (out / 'song-matches.json').write_text(clean(dict(songs=meta['songs'], views=views)), encoding='utf-8')
    print(json.dumps(dict(output=str(out), songs=len(meta['songs']), phrases=len(f1['items']),
                          clusters=len(f1['groups']), pairs=len(views['full']['pairs'])),
                     ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
