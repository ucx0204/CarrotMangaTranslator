"""Read short dialogue using whole printed lines whose type was confirmed elsewhere in the same chapter."""
from collections import defaultdict
from functools import lru_cache
from itertools import product
from pathlib import Path
import unicodedata
import math
import cv2
import numpy as np
from PIL import Image
from series_style import file_digest

DIGEST = '4d1a1fbe87da5d131d7da890f3bdebf1a93b7c3f970761298fdd607fe3d7f2cc'
def normalized(im):
    ys,xs=np.where(im>62)
    if len(ys)<4:return None
    t,b,l,r=ys.min(),ys.max()+1,xs.min(),xs.max()+1
    tile=im[t:b,l:r];s=tile.shape
    vec=cv2.resize(tile,(144,32),interpolation=cv2.INTER_AREA if s[1]>144 else cv2.INTER_LINEAR)
    return vec.astype('f')/255, s[1]/s[0]

def split_lines(gray):
    if min(gray.shape)<3:return []
    if np.median(gray)<110:gray=255-gray
    lo,hi=np.percentile(gray,[2,90]);lo=min(float(lo),float(gray.min())+12)
    if hi-lo<45:return []
    ink=((hi-gray.astype('f'))*255/max(55.,hi-lo)).clip(0,255).astype('B')
    h,w=ink.shape;mask=(ink>77).astype('B')
    n,labs,stats,_=cv2.connectedComponentsWithStats(mask);keep=np.ones(n,'B');keep[0]=0
    for j,(x,y,ww,hh,area) in enumerate(stats[1:],1):
        edge=x==0 or y==0 or x+ww==w or y+hh==h
        if area<2 or edge and ((ww>.82*w and hh<.16*h) or (hh>.86*h and ww<.09*w) or area>.25*w*h):keep[j]=0
    ink=ink*cv2.dilate(keep[labs],np.ones((3,3),'B'))
    visible=(ink>68).any(1)
    # Close tiny horizontal gaps between a detached dakuten or an exclamation dot and the same line.
    joined=cv2.morphologyEx(visible.astype('B')[:,None],cv2.MORPH_CLOSE,np.ones((3,1),'B')).ravel().astype(bool)
    d=np.diff(np.r_[False,joined,False].astype('i'));result=[]
    for y,v in zip(np.flatnonzero(d==1),np.flatnonzero(d==-1),strict=True):
        rep=normalized(ink[y:v])
        if rep is not None and rep[1]<32:result.append(rep)
    return result

def composer(bank,rivals):
    @lru_cache(96)
    def templates(word):
        result=[]
        for k,(kana,kanji) in enumerate(rivals):
            runs=[]
            for c in word:
                face=kanji if '㐀'<=c<='鿿' else kana
                v=bank.get((face,c))
                if v is None:v=bank.get((face,unicodedata.normalize('NFKC',c)))
                if v is None:break
                runs.append(v)
            if len(runs)!=len(word):continue
            canvas=np.zeros((136,132+sum(adv for _,adv in runs)),'B');x=0
            for glyph,adv in runs:
                np.maximum(canvas[:,x:x+132],glyph,out=canvas[:,x:x+132]);x+=adv
            sample=normalized(canvas)
            if sample is not None:result.append((k,*sample))
        return result
    return templates

def score(gray,text,templates,rivals):
    text=''.join(c for c in text if not c.isspace())
    if not text or len(text)>30:return []
    lines=split_lines(gray)
    if not lines or len(lines)>4 or len(lines)>len(text):return []
    # Try neighbouring line break positions with the same boundaries offered to all competing fonts.
    ext=np.array([r for _,r in lines]);bound=np.r_[0,np.rint(np.cumsum(ext)/ext.sum()*len(text)).astype(int)]
    valid=[]
    for j in range(1,len(lines)):valid.append(range(max(j,bound[j]-1),min(len(text)-(len(lines)-j),bound[j]+1)+1))
    options=[]
    for mid in product(*valid):
        cut=(0,*mid,len(text))
        if any(a>=b for a,b in zip(cut,cut[1:])):continue
        spl=[text[a:b] for a,b in zip(cut,cut[1:])]
        values=[]
        for (obs,ratio),phrase in zip(lines,spl,strict=True):
            scores={}
            for idx,spec,aspect in templates(phrase):
                if abs(np.log(ratio/aspect))>.45:continue
                a=cv2.GaussianBlur(obs,(3,3),.60);b=cv2.GaussianBlur(spec,(3,3),.60)
                val=float(cv2.matchTemplate(np.pad(a,((1,1),(2,2))),b,cv2.TM_CCOEFF_NORMED).max())
                val-=.24*abs(float(obs.mean()-spec.mean()))+.14*abs(np.log(ratio/aspect))
                scores[idx]=val
            values.append(scores)
        common=set.intersection(*(set(x) for x in values))
        if len(common)<2:continue
        weights=np.sqrt([len(s) for s in spl]);options.extend((float(np.average([v[i] for v in values],weights=weights)),i) for i in common)
    ranks={}
    for value,i in options:ranks[i]=max(ranks.get(i,-1),value)
    return sorted(([round(v,6),rivals[i]] for i,v in ranks.items()),reverse=True)

def pick(scores,omit=None):
    scores=[(v,tuple(f)) for v,f in scores if tuple(f)!=omit]
    if len(scores)<2:return None
    best=scores[0][0];close=[f for v,f in scores if best-v<.0025]
    different=[v for v,f in scores if f not in close]
    return [best,best-max(different,default=best),close]

@lru_cache(maxsize=1)
def load_reader(directory):
    target = directory / 'short-printed-lines.npz'
    if not target.is_file() or file_digest(target) != DIGEST:
        return None
    with np.load(target, allow_pickle=False) as data:
        bank = {(str(face), str(c)): (glyph, int(advance))
                for face, c, glyph, advance in zip(data['faces'], data['characters'], data['glyph'], data['advance'], strict=True)}
        rivals = [tuple(v) for v in data['rivals'].tolist()]
        classes = [tuple(v) for v in data['classes'].tolist()]
        threshold = data['threshold'].tolist()
    return composer(bank, rivals), rivals, classes, threshold

def apply_short_lines(rows, pages, anchors, settings, catalog, directory):
    direct = {i for locations in anchors.values() for i in locations}
    witnesses = {label: {rows[i][0] for i in locations} for label, locations in anchors.items()}
    if not witnesses:
        return rows
    decoded = None
    staged = defaultdict(list)
    for i, (page, block, current) in enumerate(rows):
        if i in direct or block.get('sourceDirection') != 'horizontal' or block.get('textRole','ordinary') != 'ordinary':
            continue
        text = block['sourceText']
        if not 1 <= sum(not c.isspace() for c in text) <= 30:
            continue
        available = {label for label, support in witnesses.items() if len(support - {page}) >= 2}
        if any(settings[label][0] == current['id'] and settings[label][1] != current['weight'] for label in available):
            staged[page].append((i, block, available))
    if not staged:
        return rows
    decoded = load_reader(directory)
    if decoded is None:
        return rows
    templates, rivals, classes, (min_score, min_gap) = decoded
    result = list(rows)
    for page in pages:
        if page['id'] not in staged:
            continue
        with Image.open(page['imagePath']) as image:
            gray = np.asarray(image.convert('L'))
        h,w = gray.shape
        for i, block, available in staged[page['id']]:
            b = block['bbox']
            sx,sy = (1,1) if block.get('bboxSpace') == 'pixels' else (w/1000,h/1000)
            x,y = max(0, math.floor(b['x']*sx)), max(0, math.floor(b['y']*sy))
            u,v = min(w, math.ceil((b['x']+b['w'])*sx)), min(h, math.ceil((b['y']+b['h'])*sy))
            if u<=x or v<=y:
                continue
            best = pick(score(gray[y:v,x:u],block['sourceText'],templates,rivals))
            if not best or best[0]<min_score or best[1]<min_gap:
                continue
            possible = set(best[2])
            choices = {settings[label] for label in available if classes[label] in possible}
            if len(choices)==1:
                choice = choices.pop()
                if choice in catalog and choice[0] == rows[i][2]['id']:
                    result[i] = (*rows[i][:2], catalog[choice])
    return result
