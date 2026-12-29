const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const shared = vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','shared-state.js'),'utf8') +
  '\nPgShared', {crypto:require('node:crypto').webcrypto});
const rent = {upi:'store@bank',acn:'Acme',pq:'mock PNG'};
function mock(pub) {
  const db = {pub,reads:0,writes:[],active:true};
  db.from = table => {
    assert.equal(table,'app_state');
    let key,revision,change,method;
    return {
      select(){return this},
      update(value){method='update';change=value;return this},
      insert(value){method='insert';key=value.key;change=value;return this},
      eq(k,v){if(k==='key')key=v;else {assert.equal(k,'data->>sharedRevision');revision=v}return this},
      is(k,v){return this.eq(k,v)},
      async maybeSingle(){
        assert.equal(key,'pub');
        if (!method) {
          db.reads++;
          return {data: db.pub ? {data:structuredClone(db.pub)} : null};
        }
        db.writes.push(method);
        if (db.denied) return {error:{code:'42501'}};
        if (db.empty) return {data:null};
        if (method==='update') assert.equal(revision, db.pub.sharedRevision ?? null);
        if (!db.stale) db.pub=structuredClone(change.data);
        return {data:{key}};
      }
    };
  };
  db.api=shared.create(db,()=>db.active);
  return db;
}
test('existing settings only require one targeted update and a separate verification read',async()=>{
  const before={meals:[['idli']],tm:['8 am'],other:'preserve me'};
  const db=mock(before);
  await db.api.publishRent(rent,before);
  assert.deepEqual(db.writes,['update']);
  assert.equal(db.reads,2);
  assert.equal(db.pub.other,before.other);
  assert.deepEqual(db.pub.meals,before.meals);
  assert.equal(db.pub.pq,rent.pq);
});
test('a missing shared row is inserted and checked',async()=>{
  const db=mock(null);
  await db.api.publishRent(rent,null);
  assert.deepEqual(db.writes,['insert']);
  assert.equal(db.reads,2);
});
test('a failed, filtered or stale database response never reports success',async()=>{
  for (const flag of ['denied','empty','stale']) {
    const db=mock({});db[flag]=true;
    await assert.rejects(db.api.publishRent(rent,{}),err=>flag==='stale'?err.code==='STALE':shared.denied(err));
    assert.equal(db.pub.pq,undefined);
  }
});
test('a menu update preserves a simultaneous QR save, including after a retry',async()=>{
  const db=mock({});
  db.denied=true;
  await assert.rejects(db.api.publishRent(rent,{}));
  db.denied=false;
  await Promise.all([db.api.publishRent(rent,{}),db.api.publishMenu([['dosa']],['8 am'])]);
  assert.deepEqual(db.pub.meals,[['dosa']]);
  assert.equal(db.pub.upi,rent.upi);
  assert.equal(db.pub.pq,rent.pq);
});
test('no overwrite after an owner changes the destination or logs out',async()=>{
  const db=mock({upi:'new@bank'});
  await assert.rejects(db.api.publishRent(rent,{upi:'old@bank'}),{code:'STALE'});
  db.active=false;
  await assert.rejects(db.api.publishRent(rent,db.pub));
  assert.deepEqual(db.writes,[]);
});
