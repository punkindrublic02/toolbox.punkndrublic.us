"""Read-only ship coverage audit. Run from the project root after a cache scan."""
import collections, json, re, sqlite3
from pathlib import Path

root = Path(__file__).resolve().parents[1]
db = sqlite3.connect((root/'asset-cache.sqlite').as_uri()+'?mode=ro',uri=True)
def catalog(name):
    return [json.loads(line.strip().rstrip(',')) for line in (root/'src/combatlog/util'/name).read_text(encoding='utf8').splitlines() if line.strip().startswith('{')]

bundles=collections.defaultdict(list)
for file,state in db.execute("select file,state from bundles where state!='removed'"):
    match=re.fullmatch(r'ship_(skin_)?(\d+)_models?_(.+)',Path(file).parts[0])
    if not match: continue
    skin,art,quality=match.groups()
    rows=db.execute("select kind,name,path from assets where file=? and kind in ('Mesh','GameObject','Texture2D')",(file,)).fetchall()
    meshes=sorted({name for kind,name,_ in rows if kind=='Mesh'})
    paths=sorted({p for _,_,path in rows for p in path.splitlines() if p.lower().endswith('.fbx')})
    bundles[bool(skin),int(art)].append((quality,meshes,paths))
def clean(value):
    return str(value).replace('|','/').replace('\n',' ')
def details(entries):
    mesh=sorted({m for _,ms,_ in entries for m in ms})
    q=sorted({q for q,ms,_ in entries if ms})
    return ', '.join(q) or '—', ', '.join(map(clean,mesh)) or '—'
ships=catalog('shipCatalog.ts')
players={s['art'] for s in ships}
counts=collections.Counter()
table=[]
for s in sorted(ships,key=lambda s:s['name']):
    art=s['art']
    entries=bundles.get((False,art),[])
    q,m=details(entries)
    linked=any(ms and any(f'/ship_{art:03}/' in p.lower() for p in paths) for _,ms,paths in entries)
    status='Folder + FBX path' if linked else 'Folder only' if m!='—' else 'No mesh'
    counts[status]+=1
    table.append(f"| {clean(s['name'])} | {s['hullId']} | {art} | {status} | {q} | {m} |")
lines=['# Replay ship coverage','',f"{len(ships)} player ships. {counts['Folder + FBX path']} have a mesh and matching FBX directory in the same bundle. {counts['Folder only']} have only a folder match. {counts['No mesh']} lack a matching mesh.",'','These are candidates. A mesh can be a component, and a matching path does not establish the correct materials or assembly. Quality labels come directly from the cache.','','| Player ship | Hull ID | Art | Evidence | Quality | Mesh names |','|---|---|---|---|---|---|',*table,'','## Other numbered bundles','','Skin IDs are kept separate. No cosmetic assignment is inferred from a similar name.','','| Category | Art | Quality | Mesh names |','|---|---|---|---|']
for (skin,art),entries in sorted(bundles.items()):
    if not skin and art in players:continue
    q,m=details(entries)
    lines.append(f"| {'Skin' if skin else 'Unassigned'} | {art} | {q} | {m} |")
lines+=['','## Hostile groups','','The hostile catalog provides localization IDs. These are not art IDs. Only the two sample journals below supply explicit hostile art links for this audit.','','| Group | Localization ID | Logged art | Mesh candidates |','|---|---|---|---|']
refs={}
for file in (root/'combatlog-data').glob('example_raw_combat_log*.json'):
    journal=json.loads(file.read_text(encoding='utf8'))['journal']
    for side in ['target','initiator']:
        ref=journal[side+'_fleet_data'].get('ref_ids')
        if ref:refs[ref['loca_id']]=ref['art_id']
for h in catalog('hostileCatalog.ts'):
    art=refs.get(h['hostileId'])
    lines.append(f"| {clean(h['name'])} | {h['hostileId']} | {art or '—'} | {details(bundles.get((False,art),[]))[1]} |")
(root/'docs/ship-coverage.md').write_text('\n'.join(lines)+'\n',encoding='utf8')
print(counts, 'skin groups',sum(s for s,a in bundles),'total groups',len(bundles))
