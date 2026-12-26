"""Validate indexed ship bundles without exporting game assets."""
import json, re, gc, math
from pathlib import Path
from collections import defaultdict
from asset_manager import ROOT, DB, UnityPy, signature
import sqlite3
db=sqlite3.connect(DB.as_uri()+'?mode=ro',uri=True)
project=DB.parent
ships=[json.loads(s.strip().rstrip(',')) for s in (project/'src/combatlog/util/shipCatalog.ts').read_text(encoding='utf8').splitlines() if s.strip().startswith('{')]
ids={s['art'] for s in ships}
lookup={(cab.lower(),pid):(kind,name) for cab,pid,kind,name in db.execute("select cab,pid,kind,name from assets where kind in ('Texture2D','Material','Mesh')")}
def key(p):
    f=p.assetsfile
    return ((f.externals[p.file_id-1].path.split('/')[-1] if p.file_id else f.name).lower(),p.path_id)
def check(ok,reason):
    if not ok: raise ValueError(reason)
def geometry(m):
    n=m.m_VertexData.m_VertexCount
    if not n and m.m_CompressedMesh.m_Vertices.m_NumItems:
        vertices=m.m_CompressedMesh.m_Vertices
        packed=m.m_CompressedMesh.m_Triangles
        n=vertices.m_NumItems//3
        check(n and vertices.m_NumItems%3==0 and len(vertices.m_Data)*8>=vertices.m_NumItems*vertices.m_BitSize,'packed vertices')
        check(m.m_SubMeshes and sum(sub.indexCount for sub in m.m_SubMeshes)==packed.m_NumItems and all(sub.topology==0 and sub.indexCount%3==0 and sub.baseVertex==0 for sub in m.m_SubMeshes),'packed layout')
        bits=packed.m_BitSize
        raw=bytes(packed.m_Data)
        check(bits>0 and packed.m_NumItems and len(raw)*8>=packed.m_NumItems*bits,'packed indices')
        mask=(1<<bits)-1
        for offset in range(0,packed.m_NumItems*bits,bits):
            value=int.from_bytes(raw[offset//8:offset//8+5],'little')
            check(((value>>(offset%8))&mask)<n,'packed range')
        return packed.m_NumItems//3
    width=4 if m.m_IndexFormat else 2
    check(n>0 and m.m_SubMeshes,'empty vertex data')
    count=0
    for sub in m.m_SubMeshes:
        start=sub.firstByte
        end=start+width*sub.indexCount
        check(sub.topology==0 and sub.indexCount>0 and sub.indexCount%3==0 and end<=len(m.m_IndexBuffer),'index layout')
        indices=memoryview(bytes(m.m_IndexBuffer))[start:end].cast('I' if width==4 else 'H')
        check(max(indices)+sub.baseVertex<n,'index range')
        count+=len(indices)//3
    check(m.m_VertexData.m_DataSize or m.m_StreamData.size,'missing vertex buffer')
    return count
def validate(path,texture):
    env=UnityPy.load(str(path))
    meshes={}; filters={}; renders={}; nodes={}; materials=set(); textures=set(); refs=set()
    for o in env.objects:
        kind=o.type.name
        if kind not in ('Mesh','MeshRenderer','MeshFilter','Transform','Material','Texture2D'):continue
        a=o.read()
        ident=(o.assets_file.name.lower(),o.path_id)
        if kind=='Mesh': meshes[ident]=geometry(a)
        if kind=='MeshFilter': filters[key(a.m_GameObject)]=key(a.m_Mesh)
        if kind=='MeshRenderer': renders[key(a.m_GameObject)]=[key(p) for p in a.m_Materials]
        if kind=='Transform':
            check(all(math.isfinite(getattr(v,c)) for v in (a.m_LocalPosition,a.m_LocalScale,a.m_LocalRotation) for c in 'xyz'),'transform')
            nodes[key(a.m_GameObject)]=a.m_Father.path_id
        if kind=='Texture2D':
            check(a.m_Width>0 and a.m_Height>0 and len(a.get_image_data())>=max(1,a.m_StreamData.size),'empty texture')
            textures.add(ident)
        if kind=='Material':
            materials.add(ident)
            refs.update(key(t.m_Texture) for _,t in a.m_SavedProperties.m_TexEnvs if t.m_Texture.path_id)
    if texture:
        return dict(mats=materials,tex=len(textures),local=len(refs&textures),missing=sum(lookup.get(k,('',))[0]!='Texture2D' for k in refs),refs=len(refs))
    check(meshes and set(filters.values())==set(meshes) and filters.keys()<=renders.keys() and filters.keys()<=nodes.keys(),'mesh/component links')
    return dict(tris=sum(meshes.values()),slots=[k for g in filters for k in renders[g]])
results=defaultdict(dict)
files=list(db.execute("select file,stamp from bundles where state!='removed' order by file"))
for i,(file,stamp) in enumerate(files):
    match=re.fullmatch(r'ship_(\d+)_(models?_.+|textures)',file.split(chr(92))[0])
    if not match or int(match[1]) not in ids:continue
    tag=match[2].split('_')[-1]
    try:
        check(signature(ROOT/file)==stamp,'cache changed')
        result=validate(ROOT/file,tag=='textures')
    except Exception as exc:result={'error':str(exc)[:80]}
    results[int(match[1])][tag]=result
    if i%15==0:gc.collect()
    

from collections import Counter
summary=Counter()
issues=Counter()
rows=[]
for ship in sorted(ships,key=lambda s:s['name']):
    data=results[ship['art']]
    t=data.get('textures',{})
    models=[(q,v) for q,v in data.items() if q!='textures' and 'error' not in v]
    errors=[q+' '+v['error'] for q,v in data.items() if 'error' in v]
    issues.update(v['error'] for v in data.values() if 'error' in v)
    slots=[k for _,v in models for k in v['slots']]
    resolved=sum(lookup.get(k,('',))[0]=='Material' for k in slots)
    direct=sum(k in t.get('mats',()) for k in slots)
    if models:summary['geometry']+=1
    if t.get('tex'):summary['textures']+=1
    if t.get('local'):summary['local maps']+=1
    if t.get('refs') and not t.get('missing'):summary['all texture refs']+=1
    if resolved:summary['some material links']+=1
    if slots and resolved==len(slots):summary['all material links']+=1
    if models and t.get('local'):summary['paired candidates']+=1
    if direct:summary['direct']+=1
    levels=', '.join(q+' '+str(v['tris']) for q,v in models) or '-'
    maps=str(t.get('local',0))+'/'+str(t.get('refs',0))
    notes=', '.join(errors) or ('No indexed model' if not models else '')
    rows.append(f"| {ship['name']} | {ship['art']} | {levels} | {len(t.get('mats',()))} | {t.get('tex',0)} | {maps} | {resolved}/{len(slots)} | {direct} | {notes} |")
print(summary,issues.most_common(6))
header=['# Player ship validation','',f"Across {len(ships)} player ships, {summary['geometry']} have a model passing geometry and component checks, {summary['textures']} have readable texture data, and {summary['paired candidates']} have both a passing model and a locally linked texture. {summary['all material links']} have every listed renderer material slot resolved in the index.",'','Each quality lists total triangles across parts. Checks cover vertex buffer presence, triangle index ranges, transform coordinates, mesh filters and renderers. Texture checks read inline and streamed bytes and verify dimensions. Local maps count unique texture references inside the matching texture bundle. Slots count renderer references found in the material index across passing qualities. Direct counts those pointing into the matching texture bundle. A zero denominator means no references were tested.','','These structural checks do not verify final prefab overrides, shader appearance, UV alignment or visual fidelity. No meshes or textures were exported.','','| Ship | Art | Quality and triangles | Materials | Textures | Local maps | Slots | Direct | Exceptions |','|---|---|---|---|---|---|---|---|---|']
(project/'docs/ship-validation.md').write_text('\n'.join(header+rows)+'\n',encoding='utf8')
