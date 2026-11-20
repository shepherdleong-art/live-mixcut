import json
import pathlib
import sqlite3

ROOT = pathlib.Path(__file__).resolve().parents[2]
DATA = pathlib.Path('I:/LiveMixcutData')
OUT = ROOT / 'outputs/verification/gemini-material-input-comparison'
OUT.mkdir(parents=True, exist_ok=True)
db = sqlite3.connect((DATA / 'data/workbench.db').as_uri() + '?mode=ro', uri=True)
db.row_factory = sqlite3.Row
db.execute('PRAGMA query_only=ON')
projects = {r['id']: dict(r) for r in db.execute('SELECT * FROM live_mixcut_projects')}
bindings = {}
for row in db.execute('SELECT * FROM live_mixcut_formula_asset_bindings ORDER BY createdAt'):
    bindings.setdefault(row['assetId'], []).append(dict(row))
manual = {}
for row in db.execute('SELECT * FROM live_mixcut_formula_asset_ranges ORDER BY createdAt'):
    manual.setdefault(row['assetId'], []).append({**dict(row), 'content': json.loads(row['contentJson'])})
speech = {}
for row in db.execute('SELECT * FROM live_mixcut_formula_source_speech_cache ORDER BY createdAt'):
    speech[(row['projectId'], row['contentFingerprint'])] = {
        'status': row['status'], 'createdAt': row['createdAt'], **json.loads(row['transcriptJson'])}
analyses = {}
for row in db.execute('SELECT * FROM live_mixcut_formula_material_analysis'):
    analyses[(row['projectId'], row['contentFingerprint'])] = json.loads(row['analysisJson'])
items = []
for row in db.execute('SELECT * FROM live_mixcut_assets'):
    media = json.loads(row['mediaJson'])
    location = json.loads(row['locationJson'])
    file = DATA / location['relativePath'] if location.get('kind') == 'managed' else pathlib.Path(location.get('absolutePath', location.get('path', '')))
    bs = bindings.get(row['id'], [])
    item = {'assetId': row['id'], 'projectId': row['projectId'], 'product': projects[row['projectId']]['productName'],
            'fingerprint': row['contentFingerprint'], 'path': str(file), 'location': location, 'exists': file.is_file(),
            'media': media, 'codes': sorted(set(b['logicalCode'] for b in bs if b['logicalCode'])),
            'sourceNames': sorted(set(b['sourceName'] for b in bs)), 'manual': manual.get(row['id'], []),
            'speech': speech.get((row['projectId'], row['contentFingerprint'])),
            'analysis': analyses.get((row['projectId'], row['contentFingerprint']))}
    items.append(item)
(OUT / 'inventory.json').write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'assets': len(items), 'available': sum(i['exists'] for i in items), 'output': str(OUT / 'inventory.json')}, ensure_ascii=False))
for item in items:
    names = ' '.join(item['sourceNames'])
    a = item['analysis'] or {}
    txt = (item['speech'] or {}).get('text', '')
    relevant = item['manual'] or (item['product'] == 'TDY236' and any(c in item['codes'] for c in ['M1', 'M8']))
    relevant = relevant or any(w in names for w in ['痛点', '促销', '优惠', '结尾', 'G1_', 'G11_'])
    if relevant and item['exists']:
        print(json.dumps({'assetId': item['assetId'], 'product': item['product'], 'codes': item['codes'], 'name': names,
            'duration': item['media'].get('durationSec'), 'manual': [m['content'].get('ranges') for m in item['manual']],
            'summary': a.get('summary'), 'folders': a.get('folders'), 'speech': txt, 'speechStatus': (item['speech'] or {}).get('status')}, ensure_ascii=False))
db.close()
