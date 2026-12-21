"""Independently recompute the synthetic recovery expectations from source exports."""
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
                check(row['readback']['payload'] == dict(
                    customer=customer, orderIds=sorted(ids), exposureCents=cents, tenant='demo',
                    owner='commerce-case-analyst', kind='internal_review',
                    incident='PilotCurrent' if name == 'current' else 'PilotRefresh'), f'{key} payload')
            else:
                check(all(row[k] is None for k in ('action','receipt','readback','evidence','digest',
                      'proposer','reviewer','sender','verifier')), f'{key} held operation')
            if line['qty'] - line['coveredQty'] + line['reversedQty'] > 0:
                if eligible:
                    linked.append(row['receipt'])
                else:
                    held += 1
    check(sum(r['cents'] for r in actual.values()) == 7535375, 'exposure total')
    check((len(receipts), len(linked), len(set(linked)), held) == (21, 40, 18, 9), 'reversal partition')


def verify(report):
    check('PostgreSQL) 17.' in report['version'] and report['externalWrites'] == 0, 'server or external writes')
    stages = report['commerce']
    check(set(stages) == PHASES, 'incomplete recovery')
    for stage, snapshots in stages.items():
        check(set(snapshots) == {'current','later'}, stage)
        check(snapshots['current']['version'] != snapshots['later']['version'], 'revision collision')
        for name, facts in snapshots.items():
            verify_snapshot(name, facts)
        check(snapshots == stages['baseline'], f'{stage} differs from baseline')


if __name__ == '__main__':
    verify(json.loads(Path(sys.argv[1]).read_text()))
    print('PostgreSQL 17 verified 250 orders x 2 snapshots x 4 stages. Diagnostic only.')
