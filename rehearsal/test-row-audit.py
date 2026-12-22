"""Reject plausible but false handoff evidence even with matching run digests."""
import copy
import json
import runpy
from pathlib import Path

root = Path(__file__).resolve().parents[1]
verify = runpy.run_path(str(root/'rehearsal/audit-rows.py'))['verify']


def reject(row, mutate):
    bad = copy.deepcopy(row)
    mutate(bad)
    try:
        verify(bad)
    except ValueError:
        return
    raise AssertionError('corrupt evidence accepted')


def controls(rows):
    count = 0
    for r in rows:
        verify(r)
        reject(r,lambda x:x['siteChecks'].pop())
        reject(r,lambda x:x['rowEvidence']['dictionary'][0].__setitem__(1,'WRONG'))
        reject(r,lambda x:x['shift'].update(receipts=-1))
        reject(r,lambda x:x['rowEvidence'].update(sha256='0'*64))
        count += 4
        if r['shift']['exceptions']:
            reject(r,lambda x:next(t for t in x['rowEvidence']['dictionary'] if len(t)>4).__setitem__(4,'other-site'))
            count += 1
    return count


if __name__=='__main__':
    samples = []
    for part in range(2):
        with (root/f'allcases-one{part}.jsonl').open() as f:
            samples.extend(r for r in map(json.loads,f) if r['records']==250 and r['seed']==17)
    if len(samples)!=20:
        raise ValueError('missing controls')
    print(controls(samples),'negative controls passed')
