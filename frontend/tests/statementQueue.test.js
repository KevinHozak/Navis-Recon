import test from 'node:test'
import assert from 'node:assert/strict'
import { statementQueue } from '../src/utils/statementQueue.js'

test('groups by portal, preserves account and priority, removes resolved months on refresh',()=>{
  const cells=[
    {name:'Chase Checking (K)',month:'2026-07',status:'Expected'},
    {name:'Chase Mortgage',month:'2026-08',status:'Gap'},
    {name:'Chase Mortgage',month:'2026-06',status:'Gap'},
    {name:'Chase Mortgage',month:'2026-10',status:'Expected'},
    ...['Open','Changed','Unknown','Check','Period','Dated','Both','File'].map(status=>({status}))
  ]
  const {gaps,projected}=statementQueue(cells)
  assert.equal(gaps.count,2)
  assert.deepEqual(gaps.locations[0].rows[0][1].map(c=>c.month),['2026-06','2026-08'])
  assert.equal(projected.count,2)
  assert.equal(projected.locations.length,1)
  assert.equal(projected.locations[0].rows.length,2)
  cells[1].status='Period'
  assert.equal(statementQueue(cells).gaps.count,1)
})

test('separates Fidelity portals and keeps unmapped institutions visible',()=>{
  const names=['Fidelity • retirement','Fidelity • investment','Other']
  const {projected}=statementQueue(names.map(name=>({name,status:'Expected',month:'2026-07'})))
  assert.deepEqual(projected.locations.map(g=>g.url && new URL(g.url).hostname),
    ['www.fidelity.com','workplaceservices.fidelity.com',undefined])
})
