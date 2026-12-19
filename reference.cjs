'use strict'

module.exports = function reference(t, pages) {
  const result = []
  function emit(id, decision, reason, amount = 0, access = null) {
    result.push([id, decision, reason, amount, access])
  }
  const rows = (section, collection) => pages.flatMap(page => page[section][collection] || [])
  switch (t.domain) {
    case 'commerce':
      for (const order of rows('commerce', 'orders')) {
        const {qty, coveredQty, reversedQty} = order.lines[0]
        const remaining = qty - (coveredQty - reversedQty)
        if (reversedQty > coveredQty) emit(order.id, 'REVIEW', 'REVERSAL_EXCEEDS_COVERAGE')
        else if (remaining <= 0) emit(order.id, 'CLEAR', 'COVERED')
        else emit(order.id, 'ACTION', reversedQty ? 'REVERSED_UNCOVERED' : 'UNCOVERED', remaining)
      }
      break
    case 'field-service': {
      const free = new Map(rows('fieldService', 'slots').map(s => [s.id, s.capacity]))
      for (const {id, slotId, declined, eligible} of rows('fieldService', 'requests')) {
        if (declined) emit(id, 'CLOSED', 'DECLINED')
        else if (!eligible) emit(id, 'CLOSED', 'INELIGIBLE')
        else if (!free.has(slotId)) emit(id, 'REVIEW', 'UNKNOWN_SLOT')
        else if (free.get(slotId) <= 0) emit(id, 'WAITLIST', 'SLOT_FULL')
        else {
          free.set(slotId, free.get(slotId) - 1)
          emit(id, 'BOOKED', 'CAPACITY_AVAILABLE')
        }
      }
      break
    }
    case 'property':
      for (const {id, dueAt, observedAt, urgent} of rows('property', 'requests')) {
        const early = new Date(dueAt) < new Date(observedAt)
        const reason = early ? 'CHECK_DEADLINE' : urgent ? 'REPORTED_URGENT' : 'REPORTED_ROUTINE'
        emit(id, early || urgent ? 'URGENT' : 'ROUTINE', reason, 0, 'NOT_INFERRED')
      }
      break
    case 'manufacturing': {
      const stock = new Map(rows('manufacturing', 'inventory').map(i => [i.sku, i.onHand]))
      const lots = new Map(rows('manufacturing', 'lots').map(l => [l.id, {...l}]))
      const blocked = new Set()
      for (const {id, sku, lotId, qty} of rows('manufacturing', 'reservations')) {
        const lot = lots.get(lotId)
        if (!lot || lot.sku !== sku) emit(id, 'REVIEW', 'UNKNOWN_LOT')
        else if (blocked.has(sku)) emit(id, 'HOLD', 'EARLIER_SHORTAGE')
        else {
          const available = Math.min(lot.onHand, stock.get(sku) ?? 0)
          if (qty > available) {
            blocked.add(sku)
            emit(id, 'SHORT', 'INSUFFICIENT_INVENTORY', qty - available)
          } else {
            lot.onHand -= qty
            stock.set(sku, stock.get(sku) - qty)
            emit(id, 'RESERVED', 'ALLOCATED')
          }
        }
      }
      break
    }
    default: throw new Error('Unknown domain')
  }
  return result
}
