"""Reject plausible but false handoff evidence even with matching run digests."""
import base64, hashlib, zlib
import copy, contextlib, sys
import json
import runpy
from pathlib import Path

root = Path(__file__).resolve().parents[1]
audit = runpy.run_path(str(root/'rehearsal/audit-rows.py'))
verify = audit['verify']


def reject(row, reason, mutate):
    bad = copy.deepcopy(row)
    mutate(bad)
    if reason=='decision or receipt':
        # Locate the first changed decoded tuple independently of the verifier.
        def decoded(item):
            ev = item['rowEvidence']
            raw = zlib.decompress(base64.b64decode(ev['codes']))
            for offset in range(0,len(raw),2):
                yield ev['dictionary'][int.from_bytes(raw[offset:offset+2],'little')]
        first = next((i for i,(a,b) in enumerate(zip(decoded(row),decoded(bad))) if a!=b),None)
        if first is None:
            raise AssertionError('mutation did not change a tuple')
        reason = f"{row['id']} row {first} decision or receipt"
    try:
        verify(bad)
    except ValueError as exc:
        if str(exc)==reason:
            return
        raise AssertionError(f'expected {reason}, got {exc}') from exc
    raise AssertionError('corrupt evidence accepted')


def exchange(ev):
    raw = bytearray(zlib.decompress(base64.b64decode(ev['codes'])))
    for off in range(2,len(raw),2):
        if raw[off:off+2] != raw[:2]:
            raw[:2], raw[off:off+2] = raw[off:off+2], raw[:2]
            ev['codes'] = base64.b64encode(zlib.compress(raw)).decode()
            return
    raise AssertionError('no distinct business codes')


def swap(row):
    ev = row['rowEvidence']
    raw = bytearray(zlib.decompress(base64.b64decode(ev['codes'])))
    last = raw[-2:]
    for off in range(0,len(raw),2):
        if raw[off:off+2] != last:
            raw[-2:] = raw[off:off+2]
            raw[off:off+2] = last
            ev['sha256'] = hashlib.sha256(raw).hexdigest()
            ev['codes'] = base64.b64encode(zlib.compress(raw)).decode()
            return
    raise AssertionError('no distinct codes')


def wrong_site(row):
    ordinal = int(row['siteChecks'][0][1].split('R')[1])
    row['siteChecks'][0][1] = row['siteChecks'][0][0]+'R'+str((ordinal+row['sites'])%row['records'])


def missing_middle(row):
    ev = row['business']
    stream = zlib.decompress(base64.b64decode(ev['codes']))
    mid = 2*(row['records']//2)
    ev['codes'] = base64.b64encode(zlib.compress(stream[:mid]+stream[mid+2:])).decode()


def controls(rows):
    count = 0
    for r in rows:
        verify(r)
        for field in ('tree','revision','input','generator','status','diagnostic'):
            try:
                audit['identity']({**r,field:'tampered'},r['revision'],r['tree'],r['input'],r['generator'])
            except ValueError as exc:
                if str(exc)!={'generator':'generator','input':'input linkage'}.get(field,'scope'):
                    raise
                count += 1
            else:
                raise AssertionError('accepted wrong '+field)
        reject(r,'site count',lambda x:x['siteChecks'].pop())
        reject(r,'decision or receipt',lambda x:x['rowEvidence']['dictionary'][0].__setitem__(1,'WRONG'))
        reject(r,'disposition totals',lambda x:x['shift'].update(receipts=-1))
        reject(r,'row count or digest',lambda x:x['rowEvidence'].update(sha256='0'*64))
        reject(r,'decision or receipt',lambda x:x['rowEvidence']['dictionary'][-1].__setitem__(2,-1))
        reject(r,'site fixture',lambda x:x['siteChecks'][0].__setitem__(1,'S0R999999'))
        reject(r,'queue ID linkage',lambda x:x.update(observed='0'*64,expected='0'*64))
        reject(r,'receipt ID linkage',lambda x:x['shift'].update(observed='0'*64))
        reject(r,'business proposal',lambda x:x['business']['dictionary'][0].__setitem__(0,'FORGED'))
        reject(r,'business proposal',lambda x:x['business']['dictionary'][-1].__setitem__(1,-999999))
        reject(r,'business proposal',lambda x:x['business']['dictionary'][0].__setitem__(2,3))
        reject(r,'business ID linkage',lambda x:x['business'].update(sha256='0'*64))
        reject(r,'review readback',lambda x:x['review'].update(attempts=2))
        reject(r,'review readback',lambda x:x['review'].update(receipt='FORGED'))
        reject(r,'review readback',lambda x:x['review'].update(attempts=bool(x['review']['attempts'])))
        reject(r,'role or pagination',lambda x:x.update(pages=0))
        reject(r,'role or pagination',lambda x:x.update(role='other'))
        reject(r,'handoff outcome',lambda x:x.update(handoff='UNVERIFIED'))
        reject(r,'decision counts',lambda x:x.update(counts={}))
        reject(r,'wrong review focus',lambda x:x.update(focus='S0R999999'))
        reject(r,'diagnostic type',lambda x:x.update(type='accepted'))
        reject(r,'business coverage',missing_middle)
        reject(r,'business codes',lambda x:x['business']['dictionary'].append(['UNUSED',0,1]))
        reject(r,'unknown or unused code',lambda x:x['rowEvidence']['dictionary'].append(['UNUSED']))
        reject(r,'wrong site probe',wrong_site)
        count += 25
        if len(r['business']['dictionary'])>1:
            reject(r,'business proposal',lambda x:exchange(x['business']))
            count += 1
        if len(r['rowEvidence']['dictionary'])>1:
            reject(r,'decision or receipt',swap)
            count += 1
        if r['shift']['exceptions']:
            reject(r,'decision or receipt',lambda x:next(t for t in x['rowEvidence']['dictionary'] if len(t)>4).__setitem__(4,'other-site'))
            reject(r,'decision or receipt',lambda x:next(t for t in x['rowEvidence']['dictionary'] if len(t)>4).__setitem__(5,'FORGED'))
            reject(r,'decision or receipt',lambda x:next(t for t in x['rowEvidence']['dictionary'] if len(t)>4).__setitem__(6,-1))
            count += 3
    return count


if __name__=='__main__':
    # Audit both sets before mutating their common, byte-equivalent facts.
    with contextlib.redirect_stdout(sys.stderr):
        rows = audit['audit'](root)
    exemplar = next(iter(rows.values()))
    assert len({r['generator'] for r in rows.values()}) == 1
    print(json.dumps(dict(revision=exemplar['revision'],tree=exemplar['tree'],
                          generator=exemplar['generator'],cases=len(rows),
                          rejected=controls(rows.values()))))
