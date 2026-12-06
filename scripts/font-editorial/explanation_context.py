"""Detect likely explanatory text from its page and classify its type before higher-confidence chapter evidence."""
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
import math
import re
import unicodedata
import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image,ImageDraw,ImageFont
from inference_options import session_options
from series_style import file_digest

FILES = {'explanation-strokes.onnx': 'ef5c32970136a1d9952337623ead54290c6072b470eefa93924ceb8a49a592e3', 'explanation-layout.npz': 'a9a303a782552443965f15bfb5366c7a3c1e2c96c677d9859e5aec4d3228f321', 'ZenKakuGothicNew-Regular.ttf': 'b840cd07a67d89cacca44249ae49aa99ee7640eb5ce623be8d8983d6aabac801', 'ZenKakuGothicNew-OFL.txt': '0fac78a235c98d640cb06332eb5362c211d86fa03c011df438c35005d22ad2c7'}
IDENTITY = '6d6114f7676e25199039f3b7f608d062eb924e902341f66892c44efa0056ff93'
def opened_rule_area(mask, direction, length):
    """Count the white pixels in OpenCV's constant-zero, one-dimensional binary opening."""
    lines = mask.T if direction else mask
    span = lines.shape[1]
    if length > span:
        return 0
    if length <= span // 2:
        raise ValueError("The tested printing rule must cover more than half the line")
    middle = span // 2
    through = lines[:, middle] != 0
    if not through.any():
        return 0
    # At most one run on each scanline can contain the structuring element.
    left = lines[through, :middle + 1][:, ::-1] == 0
    right = lines[through, middle + 1:] == 0
    prefix = np.where(left.any(1), left.argmax(1), left.shape[1])
    if right.shape[1]:
        suffix = np.where(right.any(1), right.argmax(1), right.shape[1])
    else:
        suffix = np.zeros(len(prefix), int)
    sizes = prefix + suffix
    # OpenCV's default anchor shifts the result by one for even kernels. The last pixel can leave the crop.
    clipped = (length % 2 == 0) & (suffix == right.shape[1])
    return int((sizes - clipped)[sizes >= length].sum())


def profile(gravity,pg,boxes,texts):
    h,w=gravity.shape;box=np.array(boxes,dtype=float);xs,ys,us,vs=box.T;ww=np.maximum(1,us-xs);hh=np.maximum(1,vs-ys);cy=(ys+vs)*.5
    x=[];sc=np.array([max(1,len(''.join(txt.split()))) for txt in texts]);pitch=np.sqrt(ww*hh/sc)
    for j,(bx,txt) in enumerate(zip(boxes,texts,strict=True)):
        l,t,r,b=bx;s=pitch[j];t=max(0,t);l=max(0,l);b=min(h,b);r=min(w,r);crop=gravity[t:b,l:r];smin=min(w,h)
        other=np.arange(len(boxes))!=j
        neighbors=np.abs(cy-cy[j])/s+np.maximum(0,np.maximum(l-us,xs-r))/s
        flow=[]
        for allowance in (1.3,3.5,8):
            zone=other&(np.abs(cy-cy[j])/s<allowance)
            flow.extend([np.log1p(np.sum(other&(neighbors<allowance))), np.log1p(np.sum(zone&(np.abs(xs-l)<s))),np.log1p(np.sum(other&(np.abs(xs-l)<.7*s)&(np.abs(ww/ww[j]-1)<.27)))])
        tail=''.join(unicodedata.normalize('NFKC',txt).split());n=max(1,len(tail))
        ling=[np.log1p(n),sum(c.isdigit() for c in tail)/n,sum('A'<=c<='z' for c in tail)/n,sum('㐀'<=c<='鿿' for c in tail)/n,sum(c in '。、・「」?!' for c in tail)/n,float(bool(re.search(r'[!?…ー〜]$',tail))),float(tail.endswith(('だ。','ぞ。','ね。','よ。','ます。','です。','た。','よう。','か。')))]
        basics=[np.log1p(ww[j]/smin*1000),np.log1p(hh[j]/smin*1000),np.log(ww[j]/hh[j]),np.log1p(s/smin*1000),np.log1p(len(boxes)),np.median(pitch)/s]
        stats=[]
        if not crop.size:raise ValueError(bx)
        for radius in (0,.65,1.8,4.0):
            step=round(radius*s)
            a=max(0,l-step);z=max(0,t-step);u=min(w,r+step);v=min(h,b+step)
            field=gravity[z:v,a:u].copy()
            if radius:
                ring=np.ones(field.shape,bool);ring[t-z:b-z,l-a:r-a]=False;values=field[ring] if ring.any() else field.ravel()
            else:values=field.ravel()
            stats.extend([np.mean(values<65),np.mean(values>235),np.mean((values>80)&(values<205)),np.std(values)/255])
            # Long straight rules support a diagram or text panel. Light elliptical edges generally do not run continuously across the crop.
            mask=(field<120).astype('B')
            for direction in (0,1):
                span=mask.shape[1 if not direction else 0];length=max(4,round(.6*span));shape=(1,length) if not direction else (length,1)
                if mask.size >= 8192:
                    area = opened_rule_area(mask, direction, length)
                else:
                    area = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones(shape, 'B'), borderType=cv2.BORDER_CONSTANT, borderValue=0).sum()
                stats.append(float(area)/max(1,span))
        x.append([*basics,*stats,*ling,*flow])
    return x

def surroundings(boxes,shape,prob):
    h,w=shape;grid=np.array(boxes,dtype=float);l,t,r,b=grid.T;x=(l+r)*.5/w;y=(t+b)*.5/h
    # Use the nearest regions measured in sheet-height units. A neighbouring column in a table is still close.
    dx=(x[:,None]-x[None,:])*w/h;dy=y[:,None]-y[None,:]
    dist=np.hypot(dx,dy);np.fill_diagonal(dist,3);result=[]
    for j in range(len(prob)):
        kk=np.argsort(dist[j])[:3];keep=kk[dist[j,kk]<.32];support=0.
        if len(keep):
            weights=np.maximum(0,1-dist[j,keep]/.32)**2
            # Low-weight observations pull weak or absent local evidence toward zero.
            support=float((weights@prob[keep])/(.25+weights.sum()))
        result.append((float(prob[j]),support))
    return result

def print_ink(rgb):
    g=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY) if rgb.ndim==3 else rgb
    if np.median(g)<112:g=255-g
    lo,hi=np.percentile(g,[2,91]);lo=min(lo,float(np.min(g))+20)
    return ((hi-g.astype('f'))*255/max(60,hi-lo)).clip(0,255).astype('B')

def extract(ink):
    height,width=ink.shape
    if min(height,width)<4:return None
    binary=(ink>76).astype('B');count,labs,stats,centers=cv2.connectedComponentsWithStats(binary)
    if count<2:return None
    # Reject cropped panel outlines before estimating the distribution of line heights.
    good=np.ones(count,'B');good[0]=0
    for i in range(1,count):
        x,y,w,h,area=stats[i]
        if area<2 or ((x==0 or y==0 or x+w==width or y+h==height) and (area>.11*width*height or h>.88*height and w<.09*width)):good[i]=0
    mask=good[labs];visible=(mask.sum(1)>max(.7,min(3.,width*.008)))
    edges=np.diff(np.r_[False,visible,False].astype('i1'));spans=list(zip(np.flatnonzero(edges==1),np.flatnonzero(edges==-1)))
    if not spans:return None
    maxh=max(v-y for y,v in spans);parts=[]
    for y,v in spans:
        if v-y<max(4,.52*maxh):continue
        native=ink[y:v]*cv2.dilate(mask[y:v],np.ones((3,3),'B'));xx=np.flatnonzero(np.any(native>59,axis=0))
        if not len(xx):continue
        native=native[:,xx.min():xx.max()+1];w=min(1400,max(3,round(27*native.shape[1]/native.shape[0])))
        native=cv2.resize(native,(w,27),interpolation=cv2.INTER_AREA if v-y>=27 else cv2.INTER_CUBIC)
        parts.append(np.pad(native,((2,3),(2,2))))
    if not parts:return None
    strip=np.concatenate(parts,1);w=strip.shape[1]
    if w<72:strip=np.pad(strip,((0,0),((72-w)//2,(73-w)//2)))
    # Three windows retain local stroke geometry and do not require the same glyphs or an OCR-aligned grid.
    return np.stack([strip[:,a:a+72] for a in np.linspace(0,strip.shape[1]-72,3).round().astype(int)])

def asset_identity(directory):
    for name,digest in FILES.items():
        path=directory/name
        if not path.is_file() or file_digest(path)!=digest:
            return None
    return IDENTITY

@lru_cache(maxsize=1)
def table(directory):
    with np.load(directory/'explanation-layout.npz',allow_pickle=False) as data:
        settings={tuple(key):(str(f),int(w)) for key,f,w in zip(data['shape'],data['family'],data['weight'],strict=True)}
        return data['nodes'],data['starts'],data['thresholds'],settings

@lru_cache(maxsize=1)
def stroke_reader(directory):
    model=ort.InferenceSession(str(directory/'explanation-strokes.onnx'),session_options(),providers=['CPUExecutionProvider'])
    return model,ImageFont.truetype(str(directory/'ZenKakuGothicNew-Regular.ttf'),25)

def forest_probability(feats,nodes,starts):
    arr=np.asarray(feats,dtype=np.float32)
    pos=np.broadcast_to(starts[:,None],(len(starts),len(arr))).copy()
    cols=np.arange(len(arr))
    while True:
        level=nodes[pos];branch=level['split']>=0
        if not np.any(branch):break
        value=arr[cols[None,:],np.maximum(0,level['split'])]
        steps=np.where(value<=level['threshold'],level['lo'],level['hi'])
        pos=np.where(branch,steps+starts[:,None],pos)
    return nodes[pos]['proba'].mean(0)

def pixel_box(b,width,height):
    coords=b['bbox']
    sx,sy=(1,1) if b.get('bboxSpace')=='pixels' else (width/1000,height/1000)
    return (max(0,math.floor(coords['x']*sx)),max(0,math.floor(coords['y']*sy)),
            min(width,math.ceil((coords['x']+coords['w'])*sx)),min(height,math.ceil((coords['y']+coords['h'])*sy)))

def normalized_reference(text,font):
    phrase=''.join(c for c in unicodedata.normalize('NFKC',text) if not c.isspace())[:75]
    if not phrase:return None
    im=Image.new('L',(25*(len(phrase)+2),50))
    ImageDraw.Draw(im).text((12,0),phrase,font=font,fill=255)
    return extract(np.asarray(im))

def softmax(logits):
    exp=np.exp(logits-logits.max(1,keepdims=True))
    return exp/exp.sum(1,keepdims=True)

def page_votes(directory,page,indices,gray,rgb,approved):
    height,width=gray.shape
    positions={b['id']:i for i,b in indices}
    candidates=[]
    for b in page['blocks']:
        box=pixel_box(b,width,height)
        if box[2]>box[0] and box[3]>box[1]:
            candidates.append((b,box))
    if len(candidates)<2:return
    blocks,boxes=zip(*candidates,strict=True)
    nodes,starts,thresholds,settings=table(directory)
    vectors=profile(gray,page['id'],boxes,[b['sourceText'] for b in blocks])
    probs=forest_probability(vectors,nodes,starts).round(6)
    neighborhood=surroundings(boxes,(height,width),probs)
    selected=[]
    for b,box,(local,near) in zip(blocks,boxes,neighborhood,strict=True):
        if b['id'] not in positions or b.get('textRole','ordinary')!='ordinary' or local<thresholds[0] or near<thresholds[1]:continue
        x,y,u,v=box;text=b['sourceText']
        if min(v-y,u-x)<6 or not any('ぁ'<=c<='ヿ' or '㐀'<=c<='鿿' for c in text):continue
        im=rgb[y:v,x:u] if rgb is not None else gray[y:v,x:u]
        tile=extract(print_ink(im))
        if tile is None:continue
        model,font=stroke_reader(directory);ref=normalized_reference(text,font)
        if ref is not None:selected.append((positions[b['id']],np.stack([tile,ref])))
    for start in range(0,len(selected),16):
        part=selected[start:start+16]
        x=np.stack([v for _,v in part]).astype(np.float32)/255
        shape,weight=map(softmax,model.run(None,{'ink':x}))
        for (i,_),a,b in zip(part,shape,weight,strict=True):
            s,w=int(a.argmax()),int(b.argmax());chosen=settings.get((s,w))
            if chosen and a[s]>=.72 and b[w]>=.45:
                approved[chosen].append((page['id'],i))
