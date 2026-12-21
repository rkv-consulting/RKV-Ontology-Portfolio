"""Independently recompute the synthetic recovery expectations from source exports."""
import hashlib
import json
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PHASES = {'baseline', 'wal', 'physical', 'logical'}


def check(ok, label):
    if not ok:
        raise ValueError(label)


def index(rows, key, n):
    mapped = {row[key]: row for row in rows}
    check(len(mapped) == len(rows) == n, f'duplicate or missing {key}')
    return mapped


def verify_snapshot(name, facts):
    folder = ROOT / ('input-v1' if name == 'current' else 'input-later-v1')

    def load(key):
        return json.loads((folder / (key + '.json')).read_text())

    details = load('details')
    clock = details['sourceClock']
    check(facts['clock'] == [clock['orders'], clock['accounts']], 'source clocks')
    orders = index(load('orders'), 'id', 250)
    lines = index(load('lines'), 'id', 250)
    accounts = index(load('accounts'), 'customer', 25)
    owners = index([b for b in load('bindings') if b['from'] <= details['at'] < b['to']], 'id', 250)
    actual = index(facts['rows'], 'id', 250)
    check(orders.keys() == owners.keys() == lines.keys() == actual.keys(), 'order ID coverage')

    groups = defaultdict(list)
    for key, order in orders.items():
        check(order['customer'] == owners[key]['customer'], f'{key} owner')
        groups[order['customer']].append(key)
    check(groups.keys() == accounts.keys(), 'customer coverage')

    revisions = set()
    receipts = {}
    linked, held = [], 0
    for customer, ids in groups.items():
        cents = sum(orders[key]['amount'] for key in ids)
        ticket = accounts[customer]['ticket']
        eligible = not ticket and cents * 4 > 120000
        if eligible:
            receipts[customer] = f'{name}-SD-{len(receipts)+1}'
        for key in ids:
            row, order = actual[key], orders[key]
            line, = lines[key]['lines']
            check(row['customer'] == customer and row['ticket'] is ticket, f'{key} routing')
            check(row['line'] == line and row['cents'] == order['amount'], f'{key} line or cents')
            check(row['state'] == order['state'] and row['resource'] == order['resource'], f'{key} state')
            for field in ('planned', 'due'):
                check(row[field+'Ms'] == clock['orders'] + order[field]*3600000, f'{key} {field}')
            if eligible:
                check(row['action'] == name+'-'+customer and row['receipt'] == receipts[customer], f'{key} receipt')
                check([row[k] for k in ('proposer','reviewer','sender','verifier')] ==
                      ['pilot_planner','pilot_reviewer','pilot_sender','pilot_checker'], f'{key} separation')
                check(row['evidence'] == row['readback'] and row['digest'], f'{key} readback')
                version = row['readback']['snapshotVersion']
                revisions.add(version)
                payload = dict(tenant='demo', incident='PilotCurrent' if name == 'current' else 'PilotRefresh',
                               customer=customer, kind='internal_review', owner='commerce-case-analyst',
                               orderIds=sorted(ids), exposureCents=cents)
                expected = dict(payload=payload, snapshotVersion=version)
                check(row['readback'] == expected, f'{key} payload')
                # Match the original sender field order before PostgreSQL JSONB reordered keys.
                encoded = json.dumps([facts['version'], expected], separators=(',', ':')).encode()
                check(row['digest'] == hashlib.sha256(encoded).hexdigest(), f'{key} digest')
            else:
                check(all(row[k] is None for k in ('action','receipt','readback','evidence','digest',
                      'proposer','reviewer','sender','verifier')), f'{key} held operation')
            if line['qty'] - line['coveredQty'] + line['reversedQty'] > 0:
                if eligible:
                    linked.append(row['receipt'])
                else:
                    held += 1
    check(len(revisions) == 1, 'inconsistent receipt revisions')
    check(sum(r['cents'] for r in actual.values()) == 7535375, 'exposure total')
    check((len(receipts), len(linked), len(set(linked)), held) == (21, 40, 18, 9), 'reversal partition')
    return next(iter(revisions))


def verify(report):
    check('PostgreSQL) 17.' in report['version'] and report['externalWrites'] == 0, 'server or external writes')
    stages = report['commerce']
    check(set(stages) == PHASES, 'incomplete recovery')
    for stage, snapshots in stages.items():
        check(set(snapshots) == {'current','later'}, stage)
        check(snapshots['current']['version'] != snapshots['later']['version'], 'revision collision')
        revisions = {verify_snapshot(name, facts) for name, facts in snapshots.items()}
        check(len(revisions) == 2, 'reused receipt revision')
        check(snapshots == stages['baseline'], f'{stage} differs from baseline')


if __name__ == '__main__':
    report = json.loads(Path(sys.argv[1]).read_text())
    verify(report)
    # Corrupt every stage identically so baseline equality alone cannot catch it.
    from copy import deepcopy
    for field, value, held, reason in [('digest', '0'*64, False, 'digest'),
                                       ('receipt', 'unexpected', True, 'held operation'),
                                       ('reviewer', 'pilot_sender', False, 'separation')]:
        broken = deepcopy(report)
        for snapshots in broken['commerce'].values():
            row = next(r for r in snapshots['later']['rows'] if r['ticket'] is held)
            row[field] = value
        try:
            verify(broken)
        except ValueError as error:
            check(str(error).endswith(reason), 'unexpected rejection reason')
        else:
            raise AssertionError(f'accepted corrupt {field}')
        print(f'Rejected {field} mutation across all four recovery stages.')
    print('PostgreSQL 17 verified 250 orders x 2 snapshots x 4 stages. Diagnostic only.')
