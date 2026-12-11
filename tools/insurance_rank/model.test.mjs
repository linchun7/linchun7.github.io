import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixtures, validate, view, METRICS} from './model.mjs';
test('all four metrics calculate eligibility independently',()=>{
  assert.deepEqual(Object.fromEntries(Object.keys(METRICS).map(k=>[k,view(fixtures,k).eligible])),{premium:3,profit:3,assets:3,equity:4});
  assert.equal(view(fixtures,'premium').rows[0].id,'demo-1');
  assert.equal(view(fixtures,'assets').rows[0].id,'demo-3');
});
test('missing remains searchable and last in either sort; ties and official-style rank are stable',()=>{
  for (const d of ['asc','desc']) {
    assert.equal(view(fixtures,'premium',d).rows.at(-1).rank,null);
    assert.equal(view(fixtures,'premium',d,'丙').rows[0].rank,null);
    assert.equal(view(fixtures,'premium',d,'丙').eligible,3);
  }
  assert.deepEqual(view(fixtures,'premium').rows.map(x=>x.rank),[1,1,3,null]);
  assert.deepEqual(view(fixtures,'premium','asc').rows.map(x=>x.rank),[3,1,1,null]);
  assert.deepEqual(view(fixtures,'profit','asc').rows.map(x=>x.id),['demo-2','demo-3','demo-1','demo-4']);
});
test('reject duplicate, wrong period, public extra fields, aliases for premiums and invalid values',()=>{
  const row = fixtures[0]; assert.throws(()=>validate([row,row]));
  assert.throws(()=>validate([{...row,year:2024}]));
  assert.throws(()=>validate([{...row,evidence:'should not be in projection'}]));
  assert.throws(()=>validate([{...row,metrics:{...row.metrics,service:10}}]));
  assert.throws(()=>validate([{...row,metrics:{...row.metrics,premium:-1}}]));
  assert.throws(()=>validate([{...row,metrics:{...row.metrics,premium:1.5}}]));
});
