import os, sqlite3, sys, gc
from pathlib import Path
from contextlib import closing
import UnityPy

ROOT = Path(os.environ['USERPROFILE']) / r'AppData\LocalLow\Unity\Digit Game Studios Ltd__Star Trek Fleet Command'
DB = Path(__file__).resolve().parents[1] / 'asset-cache.sqlite'
def connect():
    db = sqlite3.connect(DB, timeout=30)
    db.row_factory = sqlite3.Row
    return db

def signature(file):
    s = file.stat()
    return f'{s.st_size}-{s.st_mtime_ns}'

def catalog(file):
    env = UnityPy.load(str(file))
    paths = {}
    for path, ptr in env.container.items():
        if ptr.file_id == 0:
            paths.setdefault((ptr.assetsfile.name, ptr.path_id), []).append(path)
    rows = []
    for obj in env.objects:
        key = obj.assets_file.name, obj.path_id
        try:
            name = obj.peek_name() or ''
        except Exception:
            name = ''
        rows.append((*key, obj.type.name, name, '\n'.join(paths.get(key, []))))
    if not rows:
        raise ValueError('No Unity objects')
    return rows

def scan():
    if not ROOT.is_dir():
        raise FileNotFoundError(ROOT)
    with closing(connect()) as db:
        db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS bundles(file TEXT PRIMARY KEY,stamp TEXT,state TEXT,error TEXT);
        CREATE TABLE IF NOT EXISTS assets(id INTEGER PRIMARY KEY AUTOINCREMENT,file TEXT,cab TEXT,pid INTEGER,kind TEXT,name TEXT,path TEXT);
        CREATE INDEX IF NOT EXISTS by_file ON assets(file);
        CREATE INDEX IF NOT EXISTS by_kind ON assets(kind);
        """)
        old = {r['file']: r for r in db.execute('SELECT * FROM bundles')}
        files = sorted(ROOT.rglob('__data'))
        print(len(files), 'bundles', flush=True)
        with db:
            db.execute("UPDATE bundles SET state='unchanged' WHERE state!='removed' AND error IS NULL")
        for i, file in enumerate(files):
            rel = str(file.relative_to(ROOT))
            prev = old.pop(rel, None)
            stamp = ''
            try:
                stamp = signature(file)
                if prev and prev['stamp']==stamp and not prev['error'] and prev['state']!='removed':
                    continue
                rows = catalog(file)
                if signature(file)!=stamp:
                    raise ValueError('Changed during scan')
                state = 'changed' if prev and prev['state']!='removed' else 'new'
                error = None
            except Exception as exc:
                rows, state, error = [], 'failed', repr(exc)
                if i<5: print(error, flush=True)
            with db:
                db.execute('DELETE FROM assets WHERE file=?',(rel,))
                db.executemany('INSERT INTO assets(file,cab,pid,kind,name,path) VALUES(?,?,?,?,?,?)', ((rel,*row) for row in rows))
                db.execute('INSERT OR REPLACE INTO bundles VALUES(?,?,?,?)',(rel,stamp,state,error))
            if i%20==0: gc.collect()
            if i%500==0: print(i, len(rows),flush=True)
        with db:
            for rel in old:
                db.execute('DELETE FROM assets WHERE file=?',(rel,))
                db.execute("UPDATE bundles SET state='removed',error=NULL WHERE file=?",(rel,))
        print(dict(db.execute('SELECT state,count(*) FROM bundles GROUP BY state')),flush=True)

if __name__=='__main__' and '--scan' in sys.argv:
    scan()

from flask import Flask, request, render_template, abort, Response, redirect
import subprocess
from io import BytesIO
from functools import lru_cache
import webbrowser

app = Flask(__name__)
job = None

@app.post('/scan')
def rescan():
    global job
    if request.headers.get('Origin') != 'http://127.0.0.1:5178' or request.host != '127.0.0.1:5178':
        abort(403)
    if job is None or job.poll() is not None:
        job = subprocess.Popen([sys.executable, __file__, '--scan'])
    return redirect('/',303)

@app.get('/')
def home():
    page = max(1,request.args.get('page',1,type=int))
    q = request.args.get('q','').strip()
    kind = request.args.get('kind','images')
    state = request.args.get('state','')
    tests, args = [], []
    if kind=='images':
        tests.append("kind IN ('Sprite','Texture2D')")
    elif kind:
        tests.append('kind=?')
        args.append(kind)
    if q:
        tests.append("instr(lower(name||' '||path||' '||file),lower(?))>0")
        args.append(q)
    if state:
        tests.append('state=?')
        args.append(state)
    query = ' FROM assets JOIN bundles USING(file) WHERE '+(' AND '.join(tests) or '1')
    with closing(connect()) as db:
        stats = dict(db.execute('SELECT state,count(*) FROM bundles GROUP BY state'))
        kinds = dict(db.execute('SELECT kind,count(*) FROM assets GROUP BY kind'))
        issues = db.execute("SELECT * FROM bundles WHERE state IN ('failed','removed')").fetchall()
        count = db.execute('SELECT count(*)'+query,args).fetchone()[0]
        rows = db.execute('SELECT *'+query+' ORDER BY id LIMIT 24 OFFSET ?',[*args,(page-1)*24]).fetchall()
    return render_template('assets.html',page=page,q=q,kind=kind,state=state,stats=stats,
                           kinds=kinds,issues=issues,count=count,rows=rows,
                           status=job.poll() if job else 0)

@lru_cache(maxsize=2)
def load_bundle(file,stamp):
    return UnityPy.load(str(file))

@app.get('/preview/<int:asset>')
def preview(asset):
    with closing(connect()) as db:
        row = db.execute('SELECT * FROM assets JOIN bundles USING(file) WHERE id=?',(asset,)).fetchone()
    if not row or row['kind'] not in ('Sprite','Texture2D'):
        abort(404)
    file = (ROOT/row['file']).resolve()
    if not file.is_relative_to(ROOT.resolve()) or not file.exists() or signature(file)!=row['stamp']:
        abort(409)
    try:
        env = load_bundle(file,row['stamp'])
        obj = next(o for o in env.objects if o.path_id==row['pid'] and o.assets_file.name==row['cab'])
        img = obj.read().image.convert('RGBA')
        img.thumbnail((480,480))
        buf = BytesIO()
        img.save(buf,'PNG')
    except Exception:
        abort(422)
    return Response(buf.getvalue(),mimetype='image/png',headers={'Cache-Control':'private,max-age=3600'})

if __name__=='__main__' and '--scan' not in sys.argv:
    if not DB.exists():
        scan()
    webbrowser.open('http://127.0.0.1:5178/')
    app.run(host='127.0.0.1',port=5178,threaded=False)
