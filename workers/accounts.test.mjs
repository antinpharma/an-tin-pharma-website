import test from 'node:test';
import assert from 'node:assert/strict';
import {scryptSync,randomUUID} from 'node:crypto';
import {CustomerAccounts,normalizePhone,normalizeEmail,normalizeIdentifier,normalizeTaxCode,validateProfile,validateBusiness,validateInvoice,validateShippingAddresses,passwordRecord,verifyPassword} from './accounts.mjs';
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

test('B2B pharma 4-section registration, section updates, private license docs isolation, and order metadata',async()=>{
  // Tax code & entity validators
  assert.equal(normalizeTaxCode('0402298788',true),'0402298788');
  assert.equal(normalizeTaxCode('0402298788-001',true),'0402298788-001');
  assert.equal(normalizeTaxCode('049099005229',true),'049099005229');
  assert.throws(()=>normalizeTaxCode('12345',true));
  assert.throws(()=>validateBusiness({entityType:'Không hợp lệ',businessName:'Nhà thuốc X',legalRep:'A',taxCode:'0402298788',provinceCode:'1',wardCode:'4',address:'12 Phố ABC'},{requireCore:true}));
  assert.throws(()=>validateInvoice({companyName:'Nhà thuốc X',taxCode:'',companyAddress:'12 Phố ABC'},{requireCore:true}));
  assert.equal(validateShippingAddresses([{name:'Kho 1',phone:'0905561550',provinceCode:'1',wardCode:'4',address:'12 Phố ABC',isDefault:false}])[0].isDefault,true);

  const state=memoryState(),api=client(new CustomerAccounts(state)),secret=password();
  const b2bReg=await api('register',registration(secret,{
    email:'nhathuoc@antin.vn',
    birthDate:'1990-05-12',
    business:{
      entityType:'Nhà thuốc',
      businessName:'Nhà thuốc Minh Tâm',
      legalRep:'Nguyễn Minh Tâm',
      taxCode:'0402298788',
      provinceCode:'1',
      wardCode:'4',
      address:'12 Phố kiểm thử',
      licenses:{
        businessReg:{number:'32B8019905',issueDate:'2021-06-30',issuePlace:'Thành phố Đà Nẵng',files:[]},
        pharmaEligibility:{number:'0371/DKKDD-DNA',issueDate:'2021-07-14',issuePlace:'Thành phố Đà Nẵng',files:[]},
        gpp:{number:'GPP-2024-01',issueDate:'2024-01-15',issuePlace:'Thành phố Đà Nẵng',files:[]},
      },
    },
    invoice:{
      buyerFullName:'Nguyễn Minh Tâm',
      companyName:'Hộ Kinh Doanh Nhà thuốc Minh Tâm',
      taxCode:'0402298788',
      companyAddress:'12 Phố kiểm thử, Phường Ba Đình, Thành phố Hà Nội',
      email:'ketoan@antin.vn',
    },
    shippingAddresses:[
      {id:'ship-main',name:'Quầy nhận hàng 1',phone:'0905561550',provinceCode:'1',wardCode:'4',address:'12 Phố kiểm thử',isDefault:true},
    ],
  }));
  assert.equal(b2bReg.status,201);
  assert.equal(b2bReg.profile.business.entityType,'Nhà thuốc');
  assert.equal(b2bReg.profile.business.profileStatus,'complete');
  assert.equal(b2bReg.profile.invoice.taxCode,'0402298788');
  assert.equal(b2bReg.profile.birthDate,'1990-05-12');
  assert.equal(b2bReg.profile.shippingAddresses.length,1);

  // Private document upload verifies magic bytes and rejects fake payloads or PDF in image-only slot
  const fakePayload=Buffer.from('<html>not an image</html>').toString('base64');
  assert.equal((await api('doc/upload',{slot:'businessReg',filename:'evil.jpg',dataBase64:fakePayload},b2bReg.token)).status,400);
  const pdfPayload='data:application/pdf;base64,'+Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n').toString('base64');
  assert.equal((await api('doc/upload',{slot:'idCard',filename:'cccd.pdf',dataBase64:pdfPayload},b2bReg.token)).status,400);
  const upPdf=await api('doc/upload',{slot:'businessReg',filename:'gpkd.pdf',dataBase64:pdfPayload},b2bReg.token);
  assert.equal(upPdf.status,201);
  assert.equal(upPdf.doc.kind,'PDF');

  const pngBytes=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82]);
  const upImg=await api('doc/upload',{slot:'pharmacyPhotos',filename:'nhathuoc.png',dataBase64:'data:image/png;base64,'+pngBytes.toString('base64')},b2bReg.token);
  assert.equal(upImg.status,201);
  assert.equal(upImg.doc.kind,'IMG');

  // Owner can read own document; another user CANNOT read it
  const ownGet=await api('doc/get',{id:upPdf.doc.id},b2bReg.token);
  assert.equal(ownGet.status,200);
  assert.match(ownGet.doc.dataUrl,/^data:application\/pdf;base64,/);

  const otherUser=await api('register',registration(secret,{phone:'0902222222',name:'Khách khác'}));
  assert.equal((await api('doc/get',{id:upPdf.doc.id},otherUser.token)).status,404);

  // Attach uploaded docs via section:'business' without losing invoice/shipping/birthDate
  const bizUpd=await api('profile',{
    section:'business',
    business:{
      ...b2bReg.profile.business,
      licenses:{
        ...b2bReg.profile.business.licenses,
        businessReg:{...b2bReg.profile.business.licenses.businessReg,files:[upPdf.doc]},
      },
      pharmacyPhotoFiles:[upImg.doc],
    },
  },b2bReg.token);
  assert.equal(bizUpd.status,200);
  assert.equal(bizUpd.profile.business.licenses.businessReg.files.length,1);
  assert.equal(bizUpd.profile.invoice.taxCode,'0402298788');
  assert.equal(bizUpd.profile.birthDate,'1990-05-12');

  // Add second shipping address and set it as default -> top-level address syncs automatically
  const shipUpd=await api('profile',{
    section:'shipping',
    shippingAddresses:[
      ...bizUpd.profile.shippingAddresses.map(a=>({...a,isDefault:false})),
      {id:'ship-kho2',name:'Kho chi nhánh 2',phone:'0903333333',provinceCode:'1',wardCode:'4',address:'88 Phố mới',isDefault:true},
    ],
  },b2bReg.token);
  assert.equal(shipUpd.status,200);
  assert.equal(shipUpd.profile.shippingAddresses.length,2);
  assert.equal(shipUpd.profile.address,'88 Phố mới');

  // Order endpoint pulls selected shippingAddressId + stored business + VAT invoice automatically
  let forwarded;
  const origin='https://antinpharma.vn';
  const env={
    ALLOWED_ORIGIN:origin,
    REQUIRE_ACCOUNT_LOGIN:'true',
    ACCOUNTS:{idFromName:x=>x,get:()=>new CustomerAccounts(state)},
    ORDERS:{idFromName:x=>x,get:()=>({fetch:async req=>{forwarded=await req.json();return Response.json({ok:true});}})},
  };
  const ordRes=await worker.fetch(new Request('https://worker.test/orders',{
    method:'POST',
    headers:{Origin:origin,Authorization:'Bearer '+b2bReg.token},
    body:JSON.stringify({requestId:'11111111-1111-4111-8111-111111111111',shippingAddressId:'ship-main',items:[]}),
  }),env);
  assert.equal(ordRes.status,200);
  assert.equal(forwarded.customer.name,'Quầy nhận hàng 1');
  assert.match(forwarded.customer.business,/Nhà thuốc Minh Tâm/);
  assert.match(forwarded.customer.invoice,/0402298788/);

  // Account deletion wipes all private doc:<userId>:* keys
  assert.equal((await api('delete',{currentPassword:secret},b2bReg.token)).status,200);
  assert.equal([...state.data.keys()].some(k=>k.startsWith(`doc:${b2bReg.profile.id}:`)),false);
});

test('Seller Center admin endpoints list customers, set MISA code/review status, and inspect private docs with strict auth',async()=>{
  const accState=memoryState(),accDo=new CustomerAccounts(accState);
  const ordData=new Map();let ordAlarm=null,ordQueue=Promise.resolve();
  const ordState={
    storage:{
      get:async k=>structuredClone(ordData.get(k)),
      put:async(k,v)=>ordData.set(k,structuredClone(v)),
      delete:async k=>Array.isArray(k)?k.forEach(x=>ordData.delete(x)):ordData.delete(k),
      getAlarm:async()=>ordAlarm,
      setAlarm:async v=>{ordAlarm=v;},
      list:async({prefix,limit=100,startAfter}={})=>new Map([...ordData].filter(([k])=>k.startsWith(prefix)&&(!startAfter||k>startAfter)).sort(([a],[b])=>a.localeCompare(b)).slice(0,limit)),
    },
    blockConcurrencyWhile:fn=>{const r=ordQueue.then(fn);ordQueue=r.catch(()=>{});return r;},
  };
  const sellerEnv={
    ALLOWED_ORIGIN:'https://antinpharma.vn',
    SELLER_ALLOWED_ORIGIN:'https://sellercenter.antinpharma.vn',
    SELLER_ADMIN_USER:'antinpharma',
    SELLER_ADMIN_PASSWORD:'AdminPassword123',
    ACCOUNTS:{idFromName:()=>1,get:()=>accDo},
    ORDERS:{idFromName:()=>1,get:()=>new OrderReceiver(ordState,sellerEnv)},
  };
  const sellerCall=async(path,body={},token='')=>{
    const res=await worker.fetch(new Request('https://worker.test'+path,{
      method:'POST',
      headers:{Origin:'https://sellercenter.antinpharma.vn','Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body),
    }),sellerEnv);
    return {status:res.status,data:await res.json()};
  };

  // Unauthenticated calls rejected (401); internal customer admin routes blocked publicly (403/404)
  assert.equal((await sellerCall('/seller/customers',{})).status,401);
  assert.equal((await sellerCall('/internal/admin/customers/list',{})).status,403);
  const directInternal=await worker.fetch(new Request('https://worker.test/internal/admin/customers/list',{
    method:'POST',headers:{Origin:'https://antinpharma.vn','Content-Type':'application/json'},body:'{}',
  }),sellerEnv);
  assert.equal(directInternal.status,404);

  // Register a customer with a PDF license
  const api=client(accDo),secret=password();
  const reg=await api('register',registration(secret,{
    business:{entityType:'Nhà thuốc',businessName:'Nhà thuốc An Tâm',legalRep:'Trần An',taxCode:'0402298788',provinceCode:'1',wardCode:'4',address:'12 Phố kiểm thử',licenses:{businessReg:{number:'GPKD-99'}}},
  }));
  const pdfPayload='data:application/pdf;base64,'+Buffer.from('%PDF-1.7\n%%EOF\n').toString('base64');
  const up=await api('doc/upload',{slot:'businessReg',filename:'gpkd.pdf',dataBase64:pdfPayload},reg.token);

  // Admin logs in to Seller Center
  const login=await sellerCall('/seller/login',{username:'antinpharma',password:'AdminPassword123'});
  assert.equal(login.status,200);
  const adminToken=login.data.token;

  // Admin lists customers (never leaks password hash or sessions)
  const listed=await sellerCall('/seller/customers',{},adminToken);
  assert.equal(listed.status,200);
  assert.equal(listed.data.customers.length,1);
  assert.equal(listed.data.customers[0].profile.business.businessName,'Nhà thuốc An Tâm');
  assert.equal('password' in listed.data.customers[0],false);

  // Admin approves customer and assigns MISA customer code
  const reviewed=await sellerCall('/seller/customer/review',{
    customerId:reg.profile.id,
    misaCode:'kh_antam_01',
    reviewStatus:'approved',
    reviewNote:'Đã đối chiếu GPKD gốc',
  },adminToken);
  assert.equal(reviewed.status,200);
  assert.equal(reviewed.data.customer.admin.misaCode,'KH_ANTAM_01');
  assert.equal(reviewed.data.customer.admin.reviewStatus,'approved');

  // Customer /auth/me sees approved status without leaking internal reviewNote or misaCode
  const me=await api('me',{},reg.token);
  assert.equal(me.profile.reviewStatus,'approved');
  assert.equal('misaCode' in me.profile,false);

  // Admin securely views uploaded customer license document
  const docRes=await sellerCall('/seller/customer/doc',{customerId:reg.profile.id,docId:up.doc.id},adminToken);
  assert.equal(docRes.status,200);
  assert.match(docRes.data.doc.dataUrl,/^data:application\/pdf;base64,/);
});

test('registration stores valid affiliate referral code + UTM and ignores malformed codes safely',async()=>{
  const accDo=new CustomerAccounts(memoryState());
  const api=client(accDo),secret=password();

  const regRef=await api('register',registration(secret,{
    phone:'0912345678',
    referral:{
      referCode:'at7k9m2p4x',
      utmSource:'seller_center',
      utmMedium:'referral_link',
      utmCampaign:'seller_affiliate',
      utmTerm:'202701',
    },
  }));
  assert.equal(regRef.profile.referCode,'AT7K9M2P4X');

  const regBad=await api('register',registration(secret,{
    phone:'0912345679',
    referral:{referCode:'<script>bad</script>'},
  }));
  assert.equal(regBad.profile.referCode,undefined);

  const listRes=await accDo.fetch(new Request('https://internal/internal/admin/customers/list',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({limit:10}),
  }));
  const listData=await listRes.json();
  const refCust=listData.customers.find(c=>c.id===regRef.profile.id);
  const badCust=listData.customers.find(c=>c.id===regBad.profile.id);
  assert.equal(refCust.referral.referCode,'AT7K9M2P4X');
  assert.equal(refCust.referral.utmSource,'seller_center');
  assert.equal(refCust.referral.utmTerm,'202701');
  assert.equal(badCust.referral,undefined);
});
