"""Reject plausible but false handoff evidence even with matching run digests."""
import base64, hashlib, zlib
import copy, contextlib, sys
import json
import runpy
from pathlib import Path

root = Path(__file__).resolve().parents[1]
audit = runpy.run_path(str(root/'rehearsal/audit-rows.py'))
verify = audit['verify']


def reject(row, mutate):
    bad = copy.deepcopy(row)
    mutate(bad)
    try:
        verify(bad)
    except ValueError:
        return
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


def controls(rows):
    count = 0
    for r in rows:
        verify(r)
        for field in ('tree','revision','input'):
            try:
                audit['identity']({**r,field:'tampered'},r['revision'],r['tree'],r['input'])
            except ValueError:
                count += 1
            else:
                raise AssertionError('accepted wrong '+field)
        reject(r,lambda x:x['siteChecks'].pop())
        reject(r,lambda x:x['rowEvidence']['dictionary'][0].__setitem__(1,'WRONG'))
        reject(r,lambda x:x['shift'].update(receipts=-1))
        reject(r,lambda x:x['rowEvidence'].update(sha256='0'*64))
        reject(r,lambda x:x['rowEvidence']['dictionary'][-1].__setitem__(2,-1))
        reject(r,lambda x:x['siteChecks'][0].__setitem__(1,'S0R999999'))
        reject(r,lambda x:x.update(observed='0'*64,expected='0'*64))
        reject(r,lambda x:x['shift'].update(observed='0'*64))
        reject(r,lambda x:x['business']['dictionary'][0].__setitem__(0,'FORGED'))
        reject(r,lambda x:x['business']['dictionary'][-1].__setitem__(1,-999999))
        reject(r,lambda x:x['business']['dictionary'][0].__setitem__(2,3))
        reject(r,lambda x:x['business'].update(sha256='0'*64))
        count += 12
        if len(r['business']['dictionary'])>1:
            reject(r,lambda x:exchange(x['business']))
            count += 1
        if len(r['rowEvidence']['dictionary'])>1:
            reject(r,swap)
            count += 1
        if r['shift']['exceptions']:
            reject(r,lambda x:next(t for t in x['rowEvidence']['dictionary'] if len(t)>4).__setitem__(4,'other-site'))
            reject(r,lambda x:next(t for t in x['rowEvidence']['dictionary'] if len(t)>4).__setitem__(5,'FORGED'))
            count += 2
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
