import test from 'node:test';
import assert from 'node:assert/strict';
import {scryptSync,randomUUID} from 'node:crypto';
import {CustomerAccounts,normalizePhone,normalizeEmail,normalizeIdentifier,validateProfile,passwordRecord,verifyPassword} from './accounts.mjs';
import worker,{OrderReceiver} from './orders.mjs';

const password=()=>randomUUID()+'Ab';
const profile={name:'Khách kiểm thử',phone:'0905561550',provinceCode:'1',wardCode:'4',address:'12 Phố kiểm thử'};
export function memoryState(){
  const data=new Map();let alarm=null,queue=Promise.resolve();
  return {data,storage:{get:async key=>structuredClone(data.get(key)),put:async(key,value)=>data.set(key,structuredClone(value)),
    delete:async key=>Array.isArray(key)?key.forEach(k=>data.delete(k)):data.delete(key),getAlarm:async()=>alarm,setAlarm:async value=>{alarm=value;},
    list:async({prefix,limit,startAfter})=>new Map([...data].filter(([key])=>key.startsWith(prefix)&&(!startAfter||key>startAfter)).sort(([a],[b])=>a.localeCompare(b)).slice(0,limit))},
    blockConcurrencyWhile:callback=>{const result=queue.then(callback);queue=result.catch(()=>{});return result;}};
}
function client(receiver){return async(action,body={},token='',ip='test-ip')=>{
  const res=await receiver.fetch(new Request('https://internal/auth/'+action,{method:'POST',headers:{'X-Client-Key':ip,Authorization:token?'Bearer '+token:''},body:JSON.stringify(body)}));
  return {status:res.status,...await res.json()};
};}
const registration=(secret,extra={})=>({...profile,password:secret,confirmPassword:secret,consent:true,...extra});

test('canonical phone and province/ward validation; no invented addresses or customer categories',()=>{
  assert.equal(normalizePhone('+84 905 561 550'),profile.phone);
  assert.equal(normalizePhone('84905561550'),profile.phone);
  assert.equal(normalizePhone('\u200b0905-561-550\ufeff'),profile.phone);
  assert.throws(()=>normalizePhone('12345'));
  assert.equal(normalizeEmail('  Test.User@Gmail.COM  '),'test.user@gmail.com');
  assert.equal(normalizeEmail(''), '');
  assert.throws(()=>normalizeEmail('not-an-email'));
  assert.deepEqual(normalizeIdentifier('Test@Gmail.com'),{kind:'email',value:'test@gmail.com'});
  assert.deepEqual(normalizeIdentifier('84905561550'),{kind:'phone',value:'0905561550'});
  assert.equal(validateProfile(profile).province,'Thành phố Hà Nội');
  assert.equal('type' in validateProfile({...profile,type:'admin'}),false);
  assert.throws(()=>validateProfile({...profile,provinceCode:'79',wardCode:'4'}));
});
test('passwords use salted scrypt matching Node crypto, not reversible/plain storage',()=>{
  const secret=password(),record=passwordRecord(secret);
  assert.equal(record.hash,scryptSync(secret,record.salt,32,{N:16384,r:8,p:5}).toString('hex'));
  assert.ok(verifyPassword(secret,record));assert.ok(!verifyPassword(secret+'x',record));
  assert.notEqual(passwordRecord(secret).salt,record.salt);
  assert.ok(!JSON.stringify(record).includes(secret));
});
test('simultaneous registrations cannot claim the same phone twice; responses contain no hashes',async()=>{
  const state=memoryState(),api=client(new CustomerAccounts(state)),secret=password();
  const responses=await Promise.all([api('register',registration(secret)),api('register',registration(secret,{phone:'+84905561550'}))]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[201,409]);
  const result=responses.find(r=>r.status===201);
  assert.ok(result.token);assert.ok(!('password' in result.profile));
  assert.ok(!JSON.stringify([...state.data]).includes(secret));
  assert.ok(!JSON.stringify([...state.data]).includes(result.token));
});
test('own profile only, unknown/wrong login uniform, logout invalidates session, expired sessions fail',async()=>{
  const state=memoryState(),api=client(new CustomerAccounts(state)),secret=password();
  const a=await api('register',registration(secret));
  assert.equal((await api('me')).status,401);
  assert.equal((await api('login',{phone:profile.phone,password:'incorrect'})).error,(await api('login',{phone:'0901111111',password:'incorrect'})).error);
  const b=await api('register',registration(secret,{phone:'0901111111',name:'Khách B'}));
  const updated=await api('profile',{...profile,id:b.profile.id,name:'Khách A sửa'},a.token);
  assert.equal(updated.profile.id,a.profile.id);
  assert.equal((await api('me',{},b.token)).profile.name,'Khách B');
  assert.equal((await api('logout',{},a.token)).status,200);
  assert.equal((await api('me',{},a.token)).status,401);
  for(const [key,value] of state.data)if(key.startsWith('session:'))state.data.set(key,{...value,expiresAt:1});
  assert.equal((await api('me',{},b.token)).status,401);
});
test('password change revokes all prior sessions; deletion requires password and removes account data',async()=>{
  const state=memoryState(),api=client(new CustomerAccounts(state)),old=password(),next=password();
  const first=await api('register',registration(old));
  const second=await api('login',{phone:profile.phone,password:old});
  assert.equal((await api('password',{currentPassword:'wrong',password:next,confirmPassword:next},first.token)).status,403);
  const changed=await api('password',{currentPassword:old,password:next,confirmPassword:next},first.token);
  assert.equal(changed.status,200);
  assert.equal((await api('me',{},first.token)).status,401);assert.equal((await api('me',{},second.token)).status,401);
  assert.equal((await api('delete',{currentPassword:'wrong'},changed.token)).status,403);
  assert.equal((await api('delete',{currentPassword:next},changed.token)).status,200);
  assert.equal((await api('me',{},changed.token)).status,401);
  assert.equal([...state.data.keys()].some(key=>key.startsWith('user:')||key.startsWith('phone:')),false);
});
test('rate limits stop repeated credential attempts before more password work',async()=>{
  const state=memoryState(),api=client(new CustomerAccounts(state));
  // Invalid format attempts count against the source IP as well.
  for(let n=0;n<20;n++)assert.equal((await api('login',{phone:'invalid'})).status,400);
  assert.equal((await api('login',{phone:'invalid'})).status,429);
});
test('order endpoint enforces authentication and replaces forged identity with stored profile',async()=>{
  let forwarded;
  const origin='https://shop.test';
  const env={ALLOWED_ORIGIN:origin,REQUIRE_ACCOUNT_LOGIN:'true',ACCOUNTS:{idFromName:x=>x,get:()=>({fetch:async req=>req.headers.get('Authorization')==='Bearer valid'?Response.json({profile:{id:'actual-id',...profile,province:'Hà Nội',ward:'Ba Đình'}}):Response.json({error:'login'},{status:401})})},ORDERS:{idFromName:x=>x,get:()=>({fetch:async req=>{forwarded=await req.json();return Response.json({ok:true});}})}};
  const request=token=>new Request('https://worker.test/orders',{method:'POST',headers:{Origin:origin,Authorization:token},body:JSON.stringify({accountId:'forged',customer:{name:'forged',phone:'123'},items:[]})});
  assert.equal((await worker.fetch(request(''),env)).status,401);assert.equal(forwarded,undefined);
  assert.equal((await worker.fetch(request('Bearer valid'),env)).status,200);
  assert.equal(forwarded.accountId,'actual-id');assert.equal(forwarded.customer.name,profile.name);assert.match(forwarded.customer.address,/Hà Nội/);
});

test('email login, 8-char password minimum, profile email update, and Zalo 6-digit password reset flow',async t=>{
  const accState=memoryState(),accDo=new CustomerAccounts(accState);
  const ordData=new Map([['owner','owner-chat']]);
  let ordAlarm=null,ordQueue=Promise.resolve();
  const ordState={storage:{get:async k=>ordData.get(k),put:async(k,v)=>ordData.set(k,v),getAlarm:async()=>ordAlarm,setAlarm:async v=>{ordAlarm=v;}},
    blockConcurrencyWhile:fn=>{const r=ordQueue.then(fn);ordQueue=r.catch(()=>{});return r;}};
  const env={ALLOWED_ORIGIN:'https://antinpharma.vn',ZALO_BOT_TOKEN:'123:test-token',ACCOUNTS:{idFromName:()=>1,get:()=>accDo},ORDERS:{idFromName:()=>1,get:()=>new OrderReceiver(ordState,{ZALO_BOT_TOKEN:'123:test-token'})}};
  const post=async(path,body,token='')=>{
    const res=await worker.fetch(new Request('https://worker.test'+path,{method:'POST',headers:{Origin:'https://antinpharma.vn','Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)}),env);
    return {status:res.status,data:await res.json()};
  };
  // 7-char password rejected; 8-char password + email accepted.
  assert.equal((await post('/auth/register',registration('1234567',{email:'khai@gmail.com'}))).status,400);
  const reg=await post('/auth/register',registration('12345678',{email:'Khai@Gmail.com'}));
  assert.equal(reg.status,201);
  assert.equal(reg.data.profile.email,'khai@gmail.com');
  // Duplicate email rejected.
  assert.equal((await post('/auth/register',registration('12345678',{phone:'0901111111',email:'khai@gmail.com'}))).status,409);
  // Login works with email (case-insensitive) AND phone.
  const byEmail=await post('/auth/login',{identifier:'KHAI@GMAIL.COM',password:'12345678'});
  assert.equal(byEmail.status,200);
  assert.equal(byEmail.data.profile.phone,profile.phone);
  // Profile update can change email and old email stops working.
  const upd=await post('/auth/profile',{...profile,email:'newmail@gmail.com'},byEmail.data.token);
  assert.equal(upd.status,200);
  assert.equal(upd.data.profile.email,'newmail@gmail.com');
  assert.equal((await post('/auth/login',{identifier:'khai@gmail.com',password:'12345678'})).status,401);
  assert.equal((await post('/auth/login',{identifier:'newmail@gmail.com',password:'12345678'})).status,200);
  // Password reset request sends 6-digit code ONLY to owner's Zalo Bot, never leaks code in HTTP response.
  let zaloSent='';
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    zaloSent=JSON.parse(options.body).text;
    return Response.json({ok:true,result:{message_id:'z1'}});
  });
  const reqUnknown=await post('/auth/reset/request',{identifier:'0909999999'});
  assert.equal(reqUnknown.status,200);
  assert.equal(zaloSent,'');
  const reqKnown=await post('/auth/reset/request',{identifier:'newmail@gmail.com'});
  assert.equal(reqKnown.status,200);
  assert.match(zaloSent,/YÊU CẦU ĐẶT LẠI MẬT KHẨU AN TÍN/);
  const code=zaloSent.match(/Mã xác nhận \(hiệu lực 15 phút\): (\d{6})/)?.[1];
  assert.ok(code,'Zalo message must contain 6-digit reset code');
  assert.equal(JSON.stringify(reqKnown.data).includes(code),false,'HTTP response must never expose reset code');
  // Internal routes cannot be called publicly.
  assert.equal((await post('/internal/reset-notify',{code:'123456'})).status,404);
  assert.equal((await post('/auth/reset/abort',{userId:'x'})).status,404);
  // Wrong code rejected; valid code resets password, revokes old sessions, and signs user in immediately.
  assert.equal((await post('/auth/reset/confirm',{identifier:'newmail@gmail.com',code:'000000'===code?'111111':'000000',password:'newpass88',confirmPassword:'newpass88'})).status,400);
  const confirmed=await post('/auth/reset/confirm',{identifier:'newmail@gmail.com',code,password:'newpass88',confirmPassword:'newpass88'});
  assert.equal(confirmed.status,200);
  assert.ok(confirmed.data.token);
  assert.equal((await post('/auth/me',{},byEmail.data.token)).status,401);
  assert.equal((await post('/auth/me',{},confirmed.data.token)).status,200);
  // Reset code is single-use.
  assert.equal((await post('/auth/reset/confirm',{identifier:'newmail@gmail.com',code,password:'otherpass8',confirmPassword:'otherpass8'})).status,400);
  // Delete removes user, phone, AND email indexes cleanly.
  assert.equal((await post('/auth/delete',{currentPassword:'newpass88'},confirmed.data.token)).status,200);
  assert.equal([...accState.data.keys()].some(k=>k.startsWith('email:')||k.startsWith('phone:')||k.startsWith('user:')||k.startsWith('reset:')),false);
});

test('/auth/me bypasses blockConcurrencyWhile and avoids DO storage writes while enforcing session rate limits',async()=>{
  const state=memoryState();
  let puts=0,locks=0;
  const origPut=state.storage.put,origLock=state.blockConcurrencyWhile;
  state.storage.put=async(k,v)=>{puts++;return origPut(k,v);};
  state.blockConcurrencyWhile=fn=>{locks++;return origLock(fn);};
  const api=client(new CustomerAccounts(state)),secret=password();
  const reg=await api('register',registration(secret));
  assert.equal(reg.status,201);
  puts=0;locks=0;
  for(let i=0;i<5;i++){
    const res=await api('me',{},reg.token,'fast-ip');
    assert.equal(res.status,200);
    assert.equal(res.profile.id,reg.profile.id);
  }
  assert.equal(puts,0,'/auth/me must not write rate-limit records into DO storage');
  assert.equal(locks,0,'/auth/me must not acquire blockConcurrencyWhile');
  for(let i=5;i<100;i++)assert.equal((await api('me',{},reg.token,'fast-ip')).status,200);
  assert.equal((await api('me',{},reg.token,'fast-ip')).status,429);
});

test('/auth/reset/request applies uniform 60s cooldown for unknown and known identifiers to prevent enumeration',async()=>{
  const state=memoryState(),api=client(new CustomerAccounts(state)),secret=password();
  await api('register',registration(secret));
  const unknown1=await api('reset/request',{identifier:'0909888777'},'','ip-a');
  const unknown2=await api('reset/request',{identifier:'0909888777'},'','ip-b');
  const known1=await api('reset/request',{identifier:profile.phone},'','ip-c');
  const known2=await api('reset/request',{identifier:profile.phone},'','ip-d');
  assert.equal(unknown1.status,200);
  assert.equal(known1.status,200);
  assert.equal(unknown2.status,429);
  assert.equal(known2.status,429);
  assert.equal(unknown2.error,known2.error);
});
