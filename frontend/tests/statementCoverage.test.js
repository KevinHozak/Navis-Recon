import test from 'node:test'
import assert from 'node:assert/strict'
import { coverageGrid } from '../src/utils/statementCoverage.js'

test('printed dates override filenames, count overlapping copies once and flag conflicts',()=>{
  const printed={series:'Bank',start:'2025-12-25',end:'2026-01-24'}
  const source={year:2026,statements:[{institution:'Bank'}],rules:{},files:[
    {key:'Inbox/Bank 2026-02-01.pdf',printed},{key:'Archive/other.pdf',printed}]}
  const grid=()=>coverageGrid(source,new Date(2026,5,1)).cells
  assert.equal(grid().filter(c=>c.status==='Period').length,1)
  assert.equal(grid()[0].periods.length,2)
  assert.equal(grid()[1].status,'Unknown')
  source.files[1].printed={...printed,start:'2025-12-26'}
  assert.equal(grid()[0].status,'Changed')
})

test('only matching content verifies dates and a filename cannot fill a gap', () => {
  const key = 'Inbox/nested/report.pdf'
  const source = {year:2026, statements:[{institution:'Bank', months:[true]}],
    files:[{key,verified:true},{key:'Archive/Bank 2026-02-20.pdf'}],
    rules:{periods:{[key]:{series:'Bank',month:'2026-01',end:'2026-01-31'}},
      gaps:[{series:'Bank',month:'2026-02',action:'Find cycle'}]}}
  const grid=()=>coverageGrid(source,new Date(2026,2,1)).cells
  assert.deepEqual(grid().slice(0,3).map(c=>c.status),['Dated','Gap','Open'])
  source.files[0].verified=false
  assert.equal(grid()[0].status,'Changed')
  source.files.shift()
  assert.match(grid()[0].warnings[0], /Missing/)
  source.year=2027
  assert.equal(grid()[0].status,'Check')
})
test('new nested PDFs are leads and checks never imply a verified period',()=>{
  const source={year:2026,statements:[{institution:'Bank',months:[false]}],rules:{},files:[{key:'Inbox/other.pdf'}]}
  const grid=()=>coverageGrid(source,new Date(2026,5,1))
  assert.equal(grid().cells[0].status,'Unknown')
  source.files.push({key:'Inbox/sub/Bank 2026-01-20.PDF'})
  assert.equal(grid().cells[0].status,'File')
  source.statements[0].months[0]=true
  assert.equal(grid().cells[0].status,'Both')
  assert.deepEqual(grid().unassigned,['Inbox/other.pdf'])
})

test('as-of dates cannot close gaps and printed routing discrepancies are visible',()=>{
  const files=[{key:'Archive/A 2026-01-05.pdf', printed:{series:'B',start:null,end:'2026-01-05'}}]
  const rules={series:{A:[],B:[]},gaps:[{series:'B',month:'2026-01',action:'Find range'}]}
  const grid=coverageGrid({year:2026, statements:[], files, rules})
  assert.equal(grid.cells[12].status,'Gap')
  assert.equal(grid.cells[0].files.length,0)
  assert.match(grid.issues[0],/Printed account/)
})

function schedule(months, policy) {
  const files = months.map((value,i)=>{
    const [from,to] = Array.isArray(value) ? value : [value,value]
    const date = m=>'2026-'+String(m).padStart(2,'0')
    return {key:'Inbox/'+i+'.pdf', printed:{series:'Bank',start:date(from)+'-01',end:date(to)+'-28'}}
  })
  return coverageGrid({year:2026, statements:[], files, rules:{series:{Bank:[]},cadence:{Bank:policy}}}, new Date(2026,10,1)).cells
}

test('internal gaps, projections and open months remain distinct',()=>{
  const row=schedule([1,2,3,5])
  assert.equal(row[3].status,'Gap')
  assert.match(row[3].gap,/2026-03-28 and 2026-05-28/)
  assert.equal(row[5].status,'Expected')
  assert.equal(row[10].status,'Open')
  assert.equal(schedule([1,2,3,4,5])[3].status,'Period')
  assert.equal(schedule([1,4],{months:1})[1].status,'Gap')
  assert.equal(schedule([1,4],{months:1})[4].status,'Unknown')
})

test('quarterly cadence, duplicates, combined cycles and disabled rules',()=>{
  assert.equal(schedule([1,4,7])[9].status,'Expected')
  assert.equal(schedule([1,4,7])[1].status,'Unknown')
  assert.equal(schedule([1,1,2])[2].status,'Unknown')
  const row=schedule([1,[2,3],4,5])
  assert.equal(row[1].status,'Unknown')
  assert.equal(row[5].status,'Unknown')
  assert.equal(schedule([1,2,3,5],{disabled:true})[3].status,'Unknown')
})

test('a reviewed route requires matching hash and printed series',()=>{
  const key='Archive/Other 2026-01-01.pdf'
  const printed={series:'Bank',start:'2026-01-01',end:'2026-01-31'}
  const source={year:2026, statements:[],files:[{key,printed,verified:true}],
    rules:{series:{Bank:[]},periods:{[key]:{...printed,month:'2026-01',reviewedRoute:true}}}}
  assert.equal(coverageGrid(source).issues.length,0)
  source.files[0].verified=false
  assert.equal(coverageGrid(source).cells[0].status,'Changed')
  source.files[0].verified=true
  printed.series='Other'
  assert.equal(coverageGrid(source).cells[0].status,'Changed')
})
