"""Offline cross-check of every encoded queue row and receiver disposition."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import struct
import sys
import zlib

ROOT = Path(__file__).resolve().parents[1]
SITES = {
    'commerce': ('REVIEW_CONFIRMED','BREAK_EVEN_HOLD','REASSIGNED','QUARANTINED'),
    'field-service': ('SIMULATED_ONLY','OVERLAP','SIMULATED_ONLY','NO_QUALIFICATION'),
    'property': ('ESCALATED','ESCALATED','TRANSFERRED','WARNING_RECOVERED'),
    'manufacturing': ('SUFFICIENT','SHORTAGE','QUALITY','SUFFICIENT'),
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


ROLES = {'commerce':'commerce-case-analyst','field-service':'field-dispatcher',
         'property':'property-coordinator','manufacturing':'quality-planner'}


def check_review(r):
    if r['scenario']=='owner-change':
        expected = dict(state='BLOCKED_STALE', attempts=0)
    else:
        expected = dict(state='VERIFIED', attempts=1, restored=True,
                        interrupted=r['scenario']=='crash-after-send', receipt='SD-1')
    # Python equates True with 1. Require exact wire types for the readback.
    require(json.dumps(r['review'],sort_keys=True)==json.dumps(expected,sort_keys=True),
            'review readback')


def verify(r):
    domain, seed, sites, size, scenario = (r[k] for k in ('domain','seed','sites','records','scenario'))
    check_review(r)
    require(r['role']==ROLES[domain] and type(r['pages']) is int
            and r['pages']==(size+499)//500, 'role or pagination')
    require(r['type']=='independent-development-rehearsal', 'diagnostic type')
    short = scenario == 'shortage'
    free = [size // sites // (3 if short else 1)] * sites
    sample = SITES[domain][{'shortage':1,'owner-change':2,'partial-conflict':3}.get(scenario,0)]
    require(len(r['siteChecks']) == sites, 'site count')
    require({x[0] for x in r['siteChecks']} == {f'S{i}' for i in range(sites)}, 'site coverage')
    for site, item, result in r['siteChecks']:
        ordinal = int(item.split('R')[1])
        require(0 <= ordinal < size and item == f'S{(ordinal+seed)%sites}R{ordinal}'
                and item.startswith(site+'R') and result == sample, 'site fixture')
    require(r['handoff']==sample, 'handoff outcome')
    counts, probes, focus = {}, {}, None
    ev = r['rowEvidence']
    raw = zlib.decompress(base64.b64decode(ev['codes'], validate=True))
    require(len(raw)==2*size and hashlib.sha256(raw).hexdigest()==ev['sha256'], 'row count or digest')
    business = r['business']
    stream = zlib.decompress(base64.b64decode(business['codes'], validate=True))
    require(len(stream)==2*size, 'business coverage')
    proposals = struct.unpack('<'+str(size)+'H',stream)
    table = business['dictionary']
    encoded = [json.dumps(v,ensure_ascii=False,separators=(',',':')).encode() for v in table]
    require(len(set(encoded))==len(table) and set(proposals)==set(range(len(table))), 'business codes')
    binding = hashlib.sha256()
    last_visit = [-2]*sites
    remaining = free.copy()
    codes = struct.unpack('<'+str(size)+'H',raw)
    require(set(codes)==set(range(len(ev['dictionary']))), 'unknown or unused code')
    totals = dict(REVIEWED=0,HELD=0,REAPPROVAL=0)
    # Rebuild the original JSON arrays, including the full IDs that are
    # implicit in the compressed stream. Compare with both production digests.
    def suffix(values):
        return json.dumps(values,ensure_ascii=False,separators=(',',':')).encode()[1:]
    queue_tail = [suffix(r[:4]) for r in ev['dictionary']]
    receipt_tail = [suffix(r[4:]) for r in ev['dictionary']]
    queue, receipts = [], []
    x = seed
    for i, code in enumerate(codes):
        x = (1664525*x+1013904223) % 4294967296
        site = (i+seed) % sites
        conflict = scenario=='partial-conflict' and (i==size-1 or (i-seed)%127==0)
        owner, amount, access = None, 0, None
        if domain=='commerce':
            amount = x%3+1 if short else 0
            if conflict:
                decision,reason,owner,amount = 'REVIEW','REVERSAL_EXCEEDS_COVERAGE','account-review',0
            elif x%5==0:
                decision,reason,owner = 'ACTION','REVERSED_UNCOVERED','fulfillment'
                amount += 1
            elif amount:
                decision,reason,owner = 'ACTION','UNCOVERED','fulfillment'
            else:
                decision,reason = 'CLEAR','COVERED'
        elif domain=='field-service':
            if not x%19:
                decision,reason = 'CLOSED','DECLINED'
            elif not x%11:
                decision,reason = 'CLOSED','INELIGIBLE'
            elif conflict:
                decision,reason,owner = 'REVIEW','UNKNOWN_SLOT','dispatcher'
            elif free[site]:
                decision,reason = 'BOOKED','CAPACITY_AVAILABLE'
                free[site] -= 1
            else:
                decision,reason,owner = 'WAITLIST','SLOT_FULL','dispatcher'
        elif domain=='property':
            access = 'NOT_INFERRED'
            if conflict or x%(4 if short else 43)==0:
                decision,reason,owner = 'URGENT','CHECK_DEADLINE' if conflict else 'REPORTED_URGENT','duty'
            else:
                decision,reason = 'ROUTINE','REPORTED_ROUTINE'
        elif conflict:
            decision,reason,owner = 'REVIEW','UNKNOWN_LOT','quality'
        elif free[site]>0:
            decision,reason = 'RESERVED','ALLOCATED'
            free[site] -= 1
        elif free[site]==0:
            decision,reason,owner,amount = 'SHORT','INSUFFICIENT_INVENTORY','materials',1
            free[site] = -1
        else:
            decision,reason,owner = 'HOLD','EARLIER_SHORTAGE','materials'
        counts[decision] = counts.get(decision,0)+1
        if site not in probes:
            probes[site] = i
        if focus is None and decision in ('URGENT','ACTION','SHORT','REVIEW','WAITLIST'):
            focus = i
            probes[site] = i
        expected = [decision,reason,amount,access]
        if owner:
            change = scenario=='owner-change'
            hold = decision in ('HOLD','REVIEW') or reason=='CHECK_DEADLINE'
            state = 'HELD' if hold else 'REAPPROVAL' if change else 'REVIEWED'
            totals[state] += 1
            expected.extend([f'{owner}-S{site}'+('-next' if change else ''),state,amount])
        if ev['dictionary'][code] != expected:
            raise ValueError(f"{r['id']} row {i} decision or receipt")
        prefix = f'["S{site}R{i}",'.encode()
        value = 0
        if domain == 'commerce':
            value = amount * (9999+i%3)
            action = ('QUARANTINE' if conflict else 'RECONCILED' if not amount
                      else 'ON_TIME' if i%25==24 else 'OPEN_TICKET' if i%7==0
                      else 'INSUFFICIENT_BENEFIT' if value <= 30000 else 'REVIEW_PROPOSAL')
        elif domain == 'field-service':
            slot = i//sites
            if decision != 'BOOKED':
                action = 'NO_DISPATCH'
            elif not i%13:
                action = 'SKILL_HOLD'
            elif slot==0 or slot>=15:
                action = 'SHIFT_LIMIT'
            elif slot-last_visit[site] < 2:
                action = 'OVERLAP'
            else:
                last_visit[site] = slot
                action, value = 'SIMULATED_VISIT', 35+30*slot
        elif domain == 'property':
            value = (-1 if conflict else 60000)-30000*(1+i%3)
            action = 'REQUEST_ACCESS' if decision=='ROUTINE' and i%3==0 else 'ESCALATE_NO_ENTRY'
        elif conflict:
            action = 'LOT_REVIEW'
        elif decision!='RESERVED':
            action = 'NO_ISSUE'
        elif i%17==0 or (scenario=='partial-conflict' and site==0):
            action = 'QUALITY_HOLD'
        else:
            remaining[site] -= 1
            action, value = 'SIMULATED_PICK', remaining[site]
        k = proposals[i]
        require(table[k]==[action,value,2 if scenario=='owner-change' else 1]
                and type(table[k][1]) is int and type(table[k][2]) is int, 'business proposal')
        binding.update(prefix[2:-2]+b' '+encoded[k]+b'\n')
        queue.append(prefix+queue_tail[code])
        if owner:
            receipts.append(prefix+receipt_tail[code])
    if focus is None:
        focus = 0
    require(r['focus']==f'S{(focus+seed)%sites}R{focus}', 'wrong review focus')
    require(r['siteChecks']==[[f'S{k}',f'S{k}R{v}',sample] for k,v in probes.items()],
            'wrong site probe')
    require(r['counts']==counts and all(type(n) is int for n in r['counts'].values()),
            'decision counts')
    def digest(records):
        return hashlib.sha256(b'['+b','.join(records)+b']').hexdigest()
    require(binding.hexdigest()==business["sha256"], "business ID linkage")
    shift = r['shift']
    require(digest(queue)==r['observed']==r['expected'], 'queue ID linkage')
    require(digest(receipts)==shift['observed']==r['shiftExpected'], 'receipt ID linkage')
    require([shift[k] for k in ('receipts','holds','stale','exceptions')] ==
            [*totals.values(),sum(totals.values())], 'disposition totals')


def fingerprint(tree):
    # Recreate the producer's UTF-8 JSON array from the pinned source files.
    import ast
    main = (ROOT/'allcases.cjs').read_bytes().decode()
    names = ast.literal_eval(next(line for line in main.splitlines()
                                  if line.startswith('const fingerprintFiles=')).split('=',1)[1].rstrip(';'))
    require(isinstance(names,list) and all(isinstance(n,str) and (ROOT/n).resolve().is_relative_to(ROOT)
            for n in names), 'source list')
    data = [tree,main]+[(ROOT/name).read_bytes().decode() for name in names]
    return hashlib.sha256(json.dumps(data,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()


def identity(row, head, tree, original, generator):
    require(row['generator']==generator, 'generator')
    require(row['tree']==tree and row['revision']==head and row['status']=='BLOCKED'
            and row['diagnostic']=='PASS','scope')
    require(row['input']==original, 'input linkage')


def audit(folder):
    registry = json.loads(subprocess.check_output(['node','team/trials.cjs'],cwd=ROOT))
    head = subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    tree = subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=ROOT,text=True).strip()
    generator = fingerprint(tree)
    by_id = {t['id']:t for t in registry}
    require(len(by_id)==len(registry)==240, 'registry')
    prior = None
    inputs = json.loads(subprocess.check_output(['node','allcases.cjs','inputs'],cwd=ROOT))
    for run in ['one','two']:
        rows = {}
        for part in range(2):
            with (folder/f'allcases-{run}{part}.jsonl').open() as source:
                for line in source:
                    r = json.loads(line)
                    key = r['id']
                    require(key not in rows and all(r[k]==v for k,v in by_id[key].items()), 'case identity')
                    identity(r,head,tree,inputs[key],generator)
                    verify(r)
                    rows[key] = {k:v for k,v in r.items() if k not in ('elapsedMs','peakRssKiB')}
        require(rows.keys()==by_id.keys(), 'missing cases')
        require(prior is None or prior==rows,'nonrepeatable evidence')
        prior = rows
        print(run,len(rows),sum(r['records'] for r in rows.values()),'rows,',
              sum(len(r['siteChecks']) for r in rows.values()),'site probes. No formal credit.')


    return prior


if __name__=='__main__':
    audit(Path(sys.argv[1]) if len(sys.argv)>1 else ROOT)
