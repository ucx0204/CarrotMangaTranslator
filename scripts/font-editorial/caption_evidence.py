"""Run the trained caption verifier using NumPy only and preserve the chapter's editorial choices."""
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
import re

import cv2
import numpy as np

from imprint import cells
from series_style import file_digest


DIGEST = "68970fe3cf709bf1a08ad2b1d9b24dc10cf86dc420cb8a7f129620f921fd4a76"

def planes(rgb):
    gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
    channels=rgb.reshape(-1,3)
    small=channels[::max(1,len(channels)//2500)].astype(np.int32)
    chroma=np.ptp(small,axis=1)
    if np.percentile(chroma,85)<20:return [gray]
    keys=((small[:,0]>>4)<<8)|((small[:,1]>>4)<<4)|(small[:,2]>>4)
    hist=np.bincount(keys,minlength=4096);centers=[]
    for k in hist.argsort()[::-1][:45]:
        if hist[k]<max(3,len(small)*.004):break
        tint=small[keys==k].mean(0)
        if all(np.linalg.norm(tint-u)>47 for u in centers):
            centers.append(tint)
        if len(centers)>=4:break
    if len(centers)<2:return [gray]
    a=centers[0];opponents=centers[1:]
    chrom=lambda b:np.linalg.norm((b-a)-np.mean(b-a))
    b=max(opponents,key=chrom)
    delta=(b-a).astype(np.float32)
    if chrom(b)<32:return [gray]
    # Isolate tint even when the artwork and the text have similar luminance.
    axis=delta-delta.mean();axis/=max(1.,float(np.linalg.norm(axis)))
    projected=np.einsum('hwc,c->hw',rgb.astype('f')-a.astype('f'),axis)
    second=np.clip(255-255*projected/max(24,chrom(b)),0,255).astype('B')
    return [gray,second]


def descriptor(ink):
    ys,xs=np.nonzero(ink>62)
    if len(ys)<11:return
    a=ink[ys.min():ys.max()+1,xs.min():xs.max()+1];h,w=a.shape
    if min(w,h)<3 or max(w,h)/min(w,h)>3:return
    z=31/max(w,h);u=max(2,round(w*z));v=max(2,round(h*z));tile=np.zeros((35,35),'B')
    x=(35-u)//2;y=(35-v)//2;tile[y:y+v,x:x+u]=cv2.resize(a,(u,v),interpolation=cv2.INTER_AREA if z<1 else cv2.INTER_LINEAR)
    tile=cv2.GaussianBlur(tile,(3,3),.52)
    fg=(tile>89).astype('B')
    if not fg.any():return
    dist=(cv2.distanceTransform(fg,cv2.DIST_L2,3)-cv2.distanceTransform(1-fg,cv2.DIST_L2,3)).clip(-3,3)/3
    parts=[tile.astype('f')/255,dist]
    vectors=[]
    for v0 in parts:
        vec=v0.ravel().copy();vec-=vec.mean();vec/=max(np.linalg.norm(vec),.0001);vectors.append(vec)
    return np.concatenate(vectors)*np.sqrt(.5)


def evidence_one(rgb,text,ref):
    best=defaultdict(dict)
    for gray in planes(rgb):
        for c,t in cells(gray,text,'horizontal',native=True):
            if c not in ref or len(ref[c][0])<2:continue
            e=descriptor(t)
            if e is None:continue
            faces,vectors=ref[c];scores=vectors@e.astype('f')
            for f,s in zip(faces,scores,strict=True):
                best[c][f]=max(float(s),best[c].get(f,-1))
    return {str(c):{f:round(s,5) for f,s in fs.items()} for c,fs in best.items()}


@lru_cache(96)
def family(face):
    return re.sub(r'(Pr6N|Pro|StdN?|Pr[0-9]N?).*$','',face.rsplit('-',1)[0])


def features(obs,names,removed=None):
    arr=[];indices=[]
    for i,pair in enumerate(names):
        if removed is not None and removed in pair:continue
        samples=[];keys=[]
        for c,fs in obs.items():
            script=int(int(c)>=0x3400);face=pair[script];val=fs.get(face)
            if val is None or val<.55:continue
            rivals=[(r,v) for r,v in fs.items() if r!=face and r!=removed]
            if not rivals:continue
            best=max(v for _,v in rivals)
            same=[v for r,v in rivals if family(r)==family(face)];other=[v for r,v in rivals if family(r)!=family(face)]
            samples.append([val,val-best,val-max(same) if same else 0.,val-max(other) if other else 0.,int(val>best),int(val>.85),int(val>.85 and val>best)])
            keys.append(script)
        if len(samples)<2:continue
        keys=np.array(keys);ss=np.array(samples);feat=[]
        for subset in (ss,ss[keys==0],ss[keys==1]):
            if len(subset):
                feat.extend([np.log1p(len(subset)),*np.mean(subset,axis=0),*np.quantile(subset[:,:4],.8,axis=0)])
            else:feat.extend([0.]*12)
        arr.append(feat);indices.append(i)
    return indices,np.array(arr)


@lru_cache(maxsize=1)
def load_caption_verifier(directory):
    path = directory / "caption-outlines.npz"
    if not path.is_file() or file_digest(path) != DIGEST:
        return None
    with np.load(path, allow_pickle=False) as data:
        codes = data["codes"]
        face = data["faces"].tolist()
        vectors = data["vectors"]
        reference = {}
        order = np.argsort(codes, kind="stable")
        ordered_codes = codes[order]
        starts = np.r_[0, np.flatnonzero(np.diff(ordered_codes)) + 1, len(order)]
        for lo, hi in zip(starts[:-1], starts[1:], strict=True):
            if hi - lo >= 2:
                rows = order[lo:hi]
                reference[int(ordered_codes[lo])] = ([face[j] for j in rows], vectors[rows])
        return {
            "reference": reference, "names": data["names"].tolist(),
            "linear": data["linear"], "intercept": float(data["intercept"][0]),
            "base": float(data["base"][0]), "nodes": data["nodes"],
            "starts": data["starts"], "policy": {
                int(i): (float(s), float(g), (str(f), int(w)))
                for i, s, g, f, w in zip(data["eligible"], data["min_score"], data["min_gap"],
                                         data["korean"], data["weight"], strict=True)
            }
        }

def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-np.clip(x, -45, 45)))

def score_faces(matrix, verifier):
    linear = sigmoid(matrix @ verifier["linear"] + verifier["intercept"])
    tree = np.full(len(matrix), verifier["base"])
    starts = verifier["starts"]
    nd = verifier["nodes"]
    rid = np.arange(len(matrix))
    for offset in starts:
        pos = np.full(len(matrix), int(offset))
        while True:
            nodes = nd[pos]
            mask = ~nodes["is_leaf"].astype(bool)
            if not mask.any():
                break
            branches = nodes[mask]
            left = matrix[rid[mask], branches["feature_idx"]] <= branches["num_threshold"]
            pos[mask] = offset + np.where(left, branches["left"], branches["right"])
        tree += nd[pos]["value"]
    return .6 * linear + .4 * sigmoid(tree)

def caption_setting(rgb, text, verifier):
    if verifier is None or min(rgb.shape[:2]) < 6:
        return None
    seen = evidence_one(rgb, text, verifier["reference"])
    # If no editorially confirmed class can meet the model's minimum input, skip feature extraction.
    eligible = verifier["policy"]
    supported = any(sum(known.get(verifier["names"][i][int(int(c) >= 0x3400)], 0) >= .55
                        for c, known in seen.items()) >= 2 for i in eligible)
    if not supported:
        return None
    ix, matrix = features(seen, verifier["names"])
    if not any(i in eligible for i in ix):
        return None
    values = score_faces(matrix, verifier)
    order = np.argsort(-values, kind="stable")
    winner = ix[order[0]]
    if winner not in eligible:
        return None
    minimum, gap, typ = eligible[winner]
    score = values[order[0]]
    runner = values[order[1]] if len(order) > 1 else 0.0
    return typ if score >= minimum and score - runner >= gap else None
