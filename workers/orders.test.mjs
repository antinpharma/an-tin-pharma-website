import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker,{OrderReceiver,CustomerAccounts,validateOrder,readCatalogue,buildMessages,validatePriceMap,validateLotsMap,resolveSiteFromOrigin,checkPriceScale,normalizeClientIp,verifyTurnstile} from './orders.mjs';

const id='e387f966-064c-4fd5-8f6b-85ea1dc21ac6';
const body=()=>({requestId:id,customer:{name:'Khách thử',phone:'0905561550'},items:[{productId:'1146',quantity:2}]});
const products=[{productId:'1146',name:'Klenzit-C Gel',spec:'Tuýp 15g',price:'113.000đ',visible:true},{productId:'1505',name:'Nexium',price:'Liên hệ',visible:true}];

test('validate ID, customer, quantity and duplicate product IDs; ignore client prices and recipients',()=>{
  const input={...body(),chat_id:'attacker',text:'forged',price:1};
  assert.deepEqual(validateOrder(input),body());
  for(const items of [[],[{productId:'1146',quantity:0}],[{productId:'1146',quantity:1.5}],[{productId:'1146',quantity:10000}],[body().items[0],body().items[0]]]) assert.throws(()=>validateOrder({...body(),items}));
  assert.throws(()=>validateOrder({...body(),customer:{name:'X',phone:'abc'}}));
});
test('catalogue source is data, never executed; production catalogue remains readable',async()=>{
  assert.deepEqual(readCatalogue('window.ANTIN_PRODUCTS = '+JSON.stringify(products)+';'),products);
  assert.throws(()=>readCatalogue('window.ANTIN_PRODUCTS = [process.exit()];'));
  assert.throws(()=>readCatalogue('window.ANTIN_PRODUCTS = '+JSON.stringify([products[0],products[0]])+';'));
  assert.ok(readCatalogue(await readFile(new URL('../catalogue.js',import.meta.url),'utf8')).length);
});
test('authoritative prices and uncertain prices; rejects unavailable products',()=>{
  let text=buildMessages(validateOrder(body()),products).join('\n');
  assert.match(text,/226.000đ/);
  assert.doesNotMatch(text,/Quy cách/);
  const order=validateOrder({...body(),items:[...body().items,{productId:'1505',quantity:3}]});
  text=buildMessages(order,products).join('\n');
  assert.match(text,/Chưa gồm 1 sản phẩm cần báo giá/);
  assert.match(text,/Tạm tính: 226.000đ/);
  assert.throws(()=>buildMessages(order,products.slice(0,1)));
  assert.throws(()=>buildMessages(validateOrder(body()),[{...products[0],availability:'out_of_stock'}]),/hết hàng/);
  assert.ok(buildMessages(validateOrder(body()),[{...products[0],availability:'unknown'}]).length);
});
test('large orders split into messages below the Zalo length limit',()=>{
  const many=Array.from({length:30},(_,i)=>({...products[0],productId:String(i),name:'Sản phẩm '.repeat(25),spec:'Quy cách '.repeat(25)}));
  const order=validateOrder({...body(),items:many.map(p=>({productId:p.productId,quantity:1}))});
  const parts=buildMessages(order,many);
  assert.ok(parts.length>1);
  assert.ok(parts.every(text=>text.length<=2000));
  for(const p of many) assert.ok(parts.some(text=>text.includes(`(Mã ${p.productId})`)));
});

function state(owner='owner-private-chat'){
  const data=new Map(owner?[['owner',owner]]:[]);
  let alarm=null,queue=Promise.resolve();
  return {storage:{get:async key=>data.get(key),put:async(key,value)=>data.set(key,value),getAlarm:async()=>alarm,setAlarm:async value=>{alarm=value;}},
    blockConcurrencyWhile:callback=>{const result=queue.then(callback);queue=result.catch(()=>{});return result;}};
}
const env={ZALO_BOT_TOKEN:'123:test-token-not-real',CATALOGUE_URL:'https://catalogue.test/catalogue.js',ALLOWED_ORIGIN:'https://shop.test'};
const request=(data=body())=>new Request('https://internal/orders',{method:'POST',headers:{'X-Client-Key':'client'},body:JSON.stringify(data)});

test('concurrent duplicate submission sends only once and reports confirmed delivery',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.redirect,'manual');
    if(url===env.CATALOGUE_URL) return new Response('window.ANTIN_PRODUCTS = '+JSON.stringify(products)+';');
    calls++;
    const payload=JSON.parse(options.body);
    assert.equal(payload.chat_id,'owner-private-chat');
    assert.match(payload.text,/226.000đ/);
    return Response.json({ok:true,result:{message_id:'receipt'}});
  });
  const receiver=new OrderReceiver(state(),env);
  const responses=await Promise.all([receiver.fetch(request()),receiver.fetch(request())]);
  assert.deepEqual(await Promise.all(responses.map(res=>res.json())),[{ok:true,requestId:id},{ok:true,requestId:id}]);
  assert.equal(calls,1);
  const conflict=await receiver.fetch(request({...body(),customer:{...body().customer,name:'Another'}}));
  assert.equal(conflict.status,409);
});
test('transient catalogue failures recover before a single delivery',async t=>{
  for(const failure of ['network','body',503]){
    let reads=0,sends=0;
    t.mock.method(globalThis,'fetch',async url=>{
      if(url===env.CATALOGUE_URL){
        if(++reads===1){
          if(failure==='network')throw new TypeError('Network unavailable');
          if(failure==='body')return {ok:true,text:async()=>{throw new DOMException('Timed out','TimeoutError');}};
          return new Response('',{status:failure});
        }
        return new Response('window.ANTIN_PRODUCTS = '+JSON.stringify(products)+';');
      }
      sends++;return Response.json({ok:true,result:{message_id:'receipt'}});
    });
    const receiver=new OrderReceiver(state(),env);
    assert.equal((await receiver.fetch(request())).status,200);
    assert.equal((await receiver.fetch(request())).status,200);
    assert.equal(reads,2);assert.equal(sends,1);
    t.mock.restoreAll();
  }
});

test('exhausted catalogue reads leave no delivery receipt and allow the same request to recover',async t=>{
  let reads=0,sends=0,healthy=false;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url===env.CATALOGUE_URL){
      reads++;if(!healthy)throw new TypeError('Private upstream details');
      return new Response('window.ANTIN_PRODUCTS = '+JSON.stringify(products)+';');
    }
    sends++;return Response.json({ok:true,result:{message_id:'receipt'}});
  });
  const storage=state(),receiver=new OrderReceiver(storage,env),response=await receiver.fetch(request());
  assert.equal(response.status,503);
  assert.match((await response.json()).error,/Đơn chưa được gửi/);
  assert.equal(reads,2);assert.equal(sends,0);
  assert.equal(await storage.storage.get('order:'+id),undefined);
  healthy=true;
  assert.equal((await receiver.fetch(request())).status,200);
  assert.equal(sends,1);
});

test('permanent HTTP errors and malformed catalogues are not retried or sent',async t=>{
  for(const status of [404,200]){
    let reads=0;
    t.mock.method(globalThis,'fetch',async url=>{
      assert.equal(url,env.CATALOGUE_URL);reads++;
      return new Response('invalid catalogue',{status});
    });
    assert.equal((await new OrderReceiver(state(),env).fetch(request())).status,503);
    assert.equal(reads,1);t.mock.restoreAll();
  }
});

test('account service outages do not expire a valid login or forward an order',async()=>{
  for(const status of [503,429,401]){
    const settings={...env,REQUIRE_ACCOUNT_LOGIN:'true',ACCOUNTS:{idFromName:()=>1,get:()=>({fetch:async()=>Response.json({error:'unavailable'},{status})})},ORDERS:{get:()=>assert.fail('Must not forward unauthenticated order')}};
    const response=await worker.fetch(new Request('https://worker.test/orders',{method:'POST',headers:{Origin:env.ALLOWED_ORIGIN},body:JSON.stringify(body())}),settings);
    assert.equal(response.status,status);
    if(status===503)assert.match((await response.json()).error,/Đơn chưa được gửi/);
  }
});

test('network ambiguity never reports success or blindly resends; token stays out of errors',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url===env.CATALOGUE_URL) return new Response('window.ANTIN_PRODUCTS = '+JSON.stringify(products)+';');
    calls++;throw new Error('Private token '+env.ZALO_BOT_TOKEN);
  });
  const receiver=new OrderReceiver(state(),env);
  const first=await receiver.fetch(request());
  assert.equal(first.status,502);
  const result=await first.json();assert.equal(result.uncertain,true);
  assert.ok(!JSON.stringify(result).includes(env.ZALO_BOT_TOKEN));
  assert.equal((await receiver.fetch(request())).status,409);
  assert.equal(calls,1);
});

test('stale carts cannot send sold-out products to Zalo',async t=>{
  let providerCalls=0;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url===env.CATALOGUE_URL)return new Response('window.ANTIN_PRODUCTS = '+JSON.stringify([{...products[0],availability:'out_of_stock'}])+';');
    providerCalls++;return Response.json({ok:true,result:{message_id:'unexpected'}});
  });
  const receiver=new OrderReceiver(state(),env),response=await receiver.fetch(request());
  assert.equal(response.status,409);assert.match((await response.json()).error,/hết hàng/);assert.equal(providerCalls,0);
});

test('a 50-product order sends every part outside the short lock, even with overlapping retries',async t=>{
  const many=Array.from({length:50},(_,i)=>({...products[0],productId:String(i),name:'Sản phẩm '.repeat(20),spec:'Quy cách '.repeat(20)}));
  const input={...body(),items:many.map(p=>({productId:p.productId,quantity:1}))};
  const expected=buildMessages(validateOrder(input),many),storage=state();
  let locked=false,calls=0,release,started;
  const began=new Promise(resolve=>{started=resolve;}),hold=new Promise(resolve=>{release=resolve;});
  const block=storage.blockConcurrencyWhile;
  storage.blockConcurrencyWhile=callback=>block(async()=>{locked=true;try{return await callback();}finally{locked=false;}});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(locked,false,'External catalogue and Zalo network calls must not hold the 30-second lock');
    if(url===env.CATALOGUE_URL) return new Response('window.ANTIN_PRODUCTS = '+JSON.stringify(many)+';');
    assert.equal(JSON.parse(options.body).text,expected[calls++]);
    if(calls===1){started();await hold;}
    return Response.json({ok:true,result:{message_id:'part-'+calls}});
  });
  assert.ok(expected.length>2);
  const receiver=new OrderReceiver(storage,env),first=receiver.fetch(request(input));
  await began;
  const duplicate=receiver.fetch(request(input));
  assert.equal((await receiver.fetch(request({...input,customer:{name:'Changed',phone:'0905561550'}}))).status,409);
  release();
  for(const response of await Promise.all([first,duplicate])) assert.deepEqual(await response.json(),{ok:true,requestId:id});
  assert.equal(calls,expected.length);
  // A restarted object must still recognize the completed receipt.
  assert.equal((await new OrderReceiver(storage,env).fetch(request(input))).status,200);
  assert.equal(calls,expected.length);
});

test('failure partway through a long order never reports success or resends accepted parts',async t=>{
  const many=Array.from({length:50},(_,i)=>({...products[0],productId:String(i),name:'Sản phẩm '.repeat(20),spec:'Quy cách '.repeat(20)}));
  const input={...body(),items:many.map(p=>({productId:p.productId,quantity:1}))},storage=state();
  let calls=0;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url===env.CATALOGUE_URL) return new Response('window.ANTIN_PRODUCTS = '+JSON.stringify(many)+';');
    if(++calls===3) throw new Error('Connection lost');
    return Response.json({ok:true,result:{message_id:'part-'+calls}});
  });
  const receiver=new OrderReceiver(storage,env),response=await receiver.fetch(request(input));
  assert.equal(response.status,502);
  assert.equal((await response.json()).uncertain,true);
  for(const instance of [receiver,new OrderReceiver(storage,env)]) assert.equal((await instance.fetch(request(input))).status,409);
  assert.equal(calls,3);
});
test('requests from other origins and unauthenticated admin calls are rejected before provider access',async()=>{
  assert.equal((await worker.fetch(new Request('https://worker.test/orders',{method:'POST',headers:{Origin:'https://evil.test'},body:'{}'}),env)).status,403);
  assert.equal((await worker.fetch(new Request('https://worker.test/admin/check',{method:'POST',body:'{}'}),env)).status,403);
  const preflight=await worker.fetch(new Request('https://worker.test/orders',{method:'OPTIONS',headers:{Origin:env.ALLOWED_ORIGIN}}),env);
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),env.ALLOWED_ORIGIN);
  const dualEnv={...env,ALLOWED_ORIGIN:'https://antinpharma.vn, https://antinpharma.github.io'};
  for(const okOrigin of ['https://antinpharma.vn','https://antinpharma.github.io']){
    const res=await worker.fetch(new Request('https://worker.test/orders',{method:'OPTIONS',headers:{Origin:okOrigin}}),dualEnv);
    assert.equal(res.status,204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'),okOrigin);
  }
  assert.equal((await worker.fetch(new Request('https://worker.test/orders',{method:'OPTIONS',headers:{Origin:'https://antinpharma.vn.evil.test'}}),dualEnv)).status,403);
});

test('pairing requires the selected bot and exact code in a private chat; cannot replace an owner',async t=>{
  const code='ANTIN-0123456789AB',storage=state(null);
  let botId='wrong-bot',message={text:code,chat:{id:'owner',chat_type:'PRIVATE'}};
  t.mock.method(globalThis,'fetch',async url=>Response.json({ok:true,result:url.endsWith('/getMe')?{id:botId}:{message}}));
  const receiver=new OrderReceiver(storage,{...env,EXPECTED_BOT_ID:'576169620734670481'});
  const pair=()=>receiver.fetch(new Request('https://internal/admin/pair',{method:'POST',body:JSON.stringify({code})}));
  assert.equal((await pair()).status,409);
  assert.equal(await storage.storage.get('owner'),undefined);
  botId='576169620734670481';message.chat.chat_type='GROUP';
  assert.equal((await pair()).status,409);
  message.chat.chat_type='PRIVATE';message.text='a different code';
  assert.equal((await pair()).status,409);
  message.text=code;
  assert.deepEqual(await (await pair()).json(),{ok:true,paired:true});
  assert.equal(await storage.storage.get('owner'),'owner');
  message.chat.id='replacement';
  assert.equal((await pair()).status,409);
  assert.equal(await storage.storage.get('owner'),'owner');
});

test('token diagnostics reject a link without revealing it and accept URL-encoded secret characters',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async url=>{
    calls++;
    assert.equal(url,'https://bot-api.zaloplatforms.com/bot123/never');
  });
  const check=receiver=>receiver.fetch(new Request('https://internal/admin/check',{method:'POST',body:'{}'}));
  const badToken='https://private.test/not-a-token';
  const result=await (await check(new OrderReceiver(state(),{...env,ZALO_BOT_TOKEN:badToken}))).json();
  assert.match(result.error,/đường dẫn/);
  assert.ok(!JSON.stringify(result).includes(badToken));
  assert.equal(calls,0);
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://bot-api.zaloplatforms.com/bot123:secret%2B%2F%3D/getMe');
    return Response.json({ok:true,result:{id:'123'}});
  });
  assert.equal((await check(new OrderReceiver(state(),{...env,ZALO_BOT_TOKEN:'123:secret+/=',EXPECTED_BOT_ID:'123'}))).status,200);
});

test('private price store validates auth, format, 1000x guard, and serves prices only to signed-in users',async t=>{
  const storage=state();
  const receiver=new OrderReceiver(storage,env);
  const priceKey='test-price-sync-secret-not-real';
  const authProfile={id:'acct-1',name:'Khách thử',phone:'0905561550',address:'123 Đường A',ward:'Phường 1',province:'Đà Nẵng'};
  let signedIn=false;
  const fullEnv={
    ...env,
    ZALO_SETUP_KEY:'other-setup-key',
    PRICE_SYNC_KEY:priceKey,
    ACCOUNTS:{idFromName:()=>1,get:()=>({fetch:async()=>signedIn?Response.json({ok:true,profile:authProfile}):Response.json({error:'Vui lòng đăng nhập.'},{status:401})})},
    ORDERS:{idFromName:()=>1,get:()=>receiver}
  };
  // Admin upload rejects missing key, wrong key, and ZALO_SETUP_KEY (least privilege).
  for(const header of [undefined,'Bearer wrong','Bearer other-setup-key']){
    const res=await worker.fetch(new Request('https://worker.test/admin/prices',{method:'POST',headers:header?{Authorization:header}:{},body:JSON.stringify({prices:{'1146':'113.000đ'}})}),fullEnv);
    assert.equal(res.status,403);
  }
  // Customer /prices rejects unauthenticated requests before touching ORDERS.
  const unauth=await worker.fetch(new Request('https://worker.test/prices',{method:'POST',headers:{Origin:env.ALLOWED_ORIGIN},body:'{}'}),fullEnv);
  assert.equal(unauth.status,401);
  // Signed-in request before initial seed returns 503.
  signedIn=true;
  const beforeSeed=await worker.fetch(new Request('https://worker.test/prices',{method:'POST',headers:{Origin:env.ALLOWED_ORIGIN,Authorization:'Bearer ' + 'a'.repeat(64)},body:'{}'}),fullEnv);
  assert.equal(beforeSeed.status,503);
  // Invalid price entries are rejected.
  for(const bad of [{prices:{}},{prices:{'abc':'10.000đ'}},{prices:{'1146':'10000'}},{prices:{'1146':113000}}]){
    const res=await worker.fetch(new Request('https://worker.test/admin/prices',{method:'POST',headers:{Authorization:'Bearer '+priceKey},body:JSON.stringify(bad)}),fullEnv);
    assert.equal(res.status,400);
  }
  // Valid initial seed succeeds with priceChanged = 0.
  const initialPrices=Object.fromEntries(Array.from({length:12},(_,i)=>[String(1000+i),'100.000đ']));
  initialPrices['1146']='113.000đ';
  initialPrices['1505']='Liên hệ';
  const seedRes=await worker.fetch(new Request('https://worker.test/admin/prices',{method:'POST',headers:{Authorization:'Bearer '+priceKey},body:JSON.stringify({prices:initialPrices})}),fullEnv);
  assert.equal(seedRes.status,200);
  const seedJson=await seedRes.json();
  assert.equal(seedJson.ok,true);
  assert.equal(seedJson.count,14);
  assert.equal(seedJson.priceChanged,0);
  assert.match(seedJson.pricesSha256,/^[a-f0-9]{64}$/);
  // 1000x unit shift is rejected with 409 and preserves existing prices.
  const shifted=Object.fromEntries(Object.keys(initialPrices).map(id=>[id,id==='1505'?'Liên hệ':'100đ']));
  const shiftRes=await worker.fetch(new Request('https://worker.test/admin/prices',{method:'POST',headers:{Authorization:'Bearer '+priceKey},body:JSON.stringify({prices:shifted})}),fullEnv);
  assert.equal(shiftRes.status,409);
  // Ordinary price update computes exact priceChanged count.
  const updatedPrices={...initialPrices,'1146':'115.000đ'};
  const updRes=await worker.fetch(new Request('https://worker.test/admin/prices',{method:'POST',headers:{Authorization:'Bearer '+priceKey},body:JSON.stringify({prices:updatedPrices})}),fullEnv);
  assert.equal(updRes.status,200);
  assert.equal((await updRes.json()).priceChanged,1);
  // Signed-in customer receives authoritative prices with Cache-Control: no-store.
  const okPrices=await worker.fetch(new Request('https://worker.test/prices',{method:'POST',headers:{Origin:env.ALLOWED_ORIGIN,Authorization:'Bearer ' + 'a'.repeat(64)},body:'{}'}),fullEnv);
  assert.equal(okPrices.status,200);
  assert.equal(okPrices.headers.get('Cache-Control'),'no-store');
  const okBody=await okPrices.json();
  assert.equal(okBody.prices['1146'],'115.000đ');
  assert.equal(okBody.prices['1505'],'Liên hệ');
  // Orders against a price-free public catalogue use stored private prices, and fail closed if unseeded.
  const publicOnly=products.map(({price:_,...rest})=>rest);
  let sentText='';
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url===env.CATALOGUE_URL) return new Response('window.ANTIN_PRODUCTS = '+JSON.stringify(publicOnly)+';');
    sentText=JSON.parse(options.body).text;
    return Response.json({ok:true,result:{message_id:'ok'}});
  });
  // Unseeded storage fails closed (503) for price-free catalogue.
  const unseededOrder=await new OrderReceiver(state(),env).fetch(request());
  assert.equal(unseededOrder.status,503);
  // Seeded storage uses authoritative private price (2 * 115.000đ = 230.000đ).
  const seededOrder=await receiver.fetch(request());
  assert.equal(seededOrder.status,200);
  assert.match(sentText,/230\.000đ/);

  // Repeated /prices calls hit OrderReceiver in-memory cache (0 storage reads) and invalidate on /admin/prices.
  let storageGets=0;
  const origGet=storage.storage.get;
  storage.storage.get=async k=>{storageGets++;return origGet(k);};
  const cachedPrices=await worker.fetch(new Request('https://worker.test/prices',{method:'POST',headers:{Origin:env.ALLOWED_ORIGIN,Authorization:'Bearer '+'a'.repeat(64)},body:'{}'}),fullEnv);
  assert.equal(cachedPrices.status,200);
  assert.equal(storageGets,0,'warm /prices cache should avoid DO storage reads');
  const bumpedPrices={...updatedPrices,'1146':'120.000đ'};
  assert.equal((await worker.fetch(new Request('https://worker.test/admin/prices',{method:'POST',headers:{Authorization:'Bearer '+priceKey},body:JSON.stringify({prices:bumpedPrices})}),fullEnv)).status,200);
  const refreshed=await (await worker.fetch(new Request('https://worker.test/prices',{method:'POST',headers:{Origin:env.ALLOWED_ORIGIN,Authorization:'Bearer '+'a'.repeat(64)},body:'{}'}),fullEnv)).json();
  assert.equal(refreshed.prices['1146'],'120.000đ');
});

test('IPv6 /64 normalization, security headers, Turnstile siteverify, HttpOnly cookies, and per-account order limits',async t=>{
  // 1. IPv6 addresses in the same /64 collapse to one rate-limit key; IPv4 stays exact.
  assert.equal(normalizeClientIp('203.0.113.5'), '203.0.113.5');
  assert.equal(normalizeClientIp('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(normalizeClientIp('2001:db8:abcd:12::1'), normalizeClientIp('2001:db8:abcd:12:ffff:ffff:ffff:9999'));
  assert.notEqual(normalizeClientIp('2001:db8:abcd:12::1'), normalizeClientIp('2001:db8:abcd:13::1'));

  // 2. Turnstile fails closed on missing token, wrong action, wrong hostname, or upstream error; passes when valid.
  const tsEnv = {TURNSTILE_SECRET: 'test-ts-secret', TURNSTILE_HOSTNAMES: 'antinpharma.vn,antinpharma.github.io'};
  await assert.rejects(() => verifyTurnstile(tsEnv, {token: '', action: 'register', remoteip: '1.2.3.4'}), /xác minh/i);
  t.mock.method(globalThis, 'fetch', async () => Response.json({success: true, action: 'wrong', hostname: 'antinpharma.vn'}));
  await assert.rejects(() => verifyTurnstile(tsEnv, {token: 'tok', action: 'register', remoteip: '1.2.3.4'}), /chưa hợp lệ/i);
  t.mock.method(globalThis, 'fetch', async () => Response.json({success: true, action: 'register', hostname: 'evil.test'}));
  await assert.rejects(() => verifyTurnstile(tsEnv, {token: 'tok', action: 'register', remoteip: '1.2.3.4'}), /chưa hợp lệ/i);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('network down'); });
  await assert.rejects(() => verifyTurnstile(tsEnv, {token: 'tok', action: 'register', remoteip: '1.2.3.4'}), /Chưa xác minh/i);
  t.mock.method(globalThis, 'fetch', async () => Response.json({success: true, action: 'register', hostname: 'antinpharma.vn'}));
  await verifyTurnstile(tsEnv, {token: 'tok', action: 'register', remoteip: '1.2.3.4'});

  // 3. HttpOnly cookie authMode strips token from JSON, sets __Host-antin_session, authenticates /prices via Cookie, and clears on logout.
  const tokenHex = 'b'.repeat(64);
  const cookieEnv = {
    ...env,
    ALLOWED_ORIGIN: 'https://antinpharma.vn',
    SELLER_ALLOWED_ORIGIN: 'https://sellercenter.antinpharma.vn',
    ACCOUNTS: {
      idFromName: () => 1,
      get: () => ({
        fetch: async req => {
          const p = new URL(req.url).pathname;
          if (p === '/auth/login') return Response.json({ok: true, token: tokenHex, expiresAt: Date.now() + 3600000, profile: {id: 'u1', name: 'A', phone: '0905561550', address: '123', ward: 'W', province: 'P'}});
          if (p === '/auth/logout') return Response.json({ok: true});
          if (p === '/auth/me') {
            return req.headers.get('Authorization') === 'Bearer ' + tokenHex
              ? Response.json({ok: true, profile: {id: 'u1', name: 'A', phone: '0905561550', address: '123', ward: 'W', province: 'P'}})
              : Response.json({error: 'unauth'}, {status: 401});
          }
          return Response.json({error: 'not found'}, {status: 404});
        },
      }),
    },
    ORDERS: {
      idFromName: () => 1,
      get: () => ({fetch: async () => Response.json({ok: true, prices: {'1146': '113.000đ'}})}),
    },
  };
  const loginRes = await worker.fetch(new Request('https://api.antinpharma.vn/auth/login', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json'},
    body: JSON.stringify({identifier: '0905561550', password: 'password123', authMode: 'cookie'}),
  }), cookieEnv);
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(loginRes.headers.get('X-Frame-Options'), 'DENY');
  assert.match(loginRes.headers.get('Strict-Transport-Security') || '', /max-age=31536000/);
  assert.equal(loginRes.headers.get('Access-Control-Allow-Credentials'), 'true');
  const setCookie = loginRes.headers.get('Set-Cookie') || '';
  assert.match(setCookie, new RegExp(`__Host-antin_session=${tokenHex};.*HttpOnly;.*Secure;.*SameSite=Lax`));
  const loginBody = await loginRes.json();
  assert.equal(loginBody.token, undefined);
  assert.equal(loginBody.authMode, 'cookie');

  const pricesByCookie = await worker.fetch(new Request('https://api.antinpharma.vn/prices', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json', Cookie: `__Host-antin_session=${tokenHex}`},
    body: '{}',
  }), cookieEnv);
  assert.equal(pricesByCookie.status, 200);

  const logoutRes = await worker.fetch(new Request('https://api.antinpharma.vn/auth/logout', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json', Cookie: `__Host-antin_session=${tokenHex}`},
    body: '{}',
  }), cookieEnv);
  assert.equal(logoutRes.status, 200);
  assert.match(logoutRes.headers.get('Set-Cookie') || '', /__Host-antin_session=;.*Max-Age=0/);

  // 4. Storefront origin cannot call Seller Center endpoints (CORS origin isolation).
  const crossRole = await worker.fetch(new Request('https://api.antinpharma.vn/seller/me', {
    method: 'POST',
    headers: {Origin: 'https://antinpharma.vn', 'Content-Type': 'application/json'},
    body: '{}',
  }), cookieEnv);
  assert.equal(crossRole.status, 403);

  // 5. Per-account order limit blocks 4th order in 60s even across distinct IPs.
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === env.CATALOGUE_URL) return new Response('window.ANTIN_PRODUCTS=' + JSON.stringify(products) + ';');
    return Response.json({ok: true, result: {message_id: 'ok'}});
  });
  const receiver = new OrderReceiver(state(), env);
  for (let i = 0; i < 3; i++) {
    const reqId = `e387f966-064c-4fd5-8f6b-85ea1dc21ac${i}`;
    const res = await receiver.fetch(new Request('https://internal/orders', {
      method: 'POST',
      headers: {'X-Client-Key': 'distinct-ip-' + i},
      body: JSON.stringify({...body(), accountId: 'acct-spam', requestId: reqId}),
    }));
    assert.equal(res.status, 200);
  }
  const blocked = await receiver.fetch(new Request('https://internal/orders', {
    method: 'POST',
    headers: {'X-Client-Key': 'distinct-ip-99'},
    body: JSON.stringify({...body(), accountId: 'acct-spam', requestId: 'e387f966-064c-4fd5-8f6b-85ea1dc21ac9'}),
  }));
  assert.equal(blocked.status, 429);
});

test('multi-site thuocre.vn: isolated prices + chunked FEFO lots, site-tagged orders and accounts', async t => {
  // 1. Origin resolution for thuocre.vn and preview workers.dev
  const multiEnv = {
    ...env,
    PRICE_SYNC_KEY: 'sync-secret-test',
    ALLOWED_ORIGIN: 'https://antinpharma.vn,https://thuocre.vn,https://thuocre-website.minhtran123hehe.workers.dev',
    THUOCRE_ALLOWED_ORIGIN: 'https://thuocre.vn,https://thuocre-website.minhtran123hehe.workers.dev',
    THUOCRE_CATALOGUE_URL: 'https://thuocre.test/catalogue.js',
  };
  assert.equal(resolveSiteFromOrigin('https://thuocre.vn', multiEnv), 'thuocre');
  assert.equal(resolveSiteFromOrigin('https://thuocre-website.minhtran123hehe.workers.dev', multiEnv), 'thuocre');
  assert.equal(resolveSiteFromOrigin('https://antinpharma.vn', multiEnv), 'antin');

  // 2. Validate lots payload
  const validatedLots = validateLotsMap({
    '1146': [{exp: '17/09/2029', qty: 500, lots: ['L1', 'L2']}, {exp: '', qty: 12}],
  });
  assert.deepEqual(validatedLots['1146'], [{exp: '17/09/2029', qty: 500, lots: ['L1', 'L2']}, {exp: '', qty: 12}]);
  assert.throws(() => validateLotsMap({'1146': [{exp: '2029-09-17', qty: 10}]}));
  assert.throws(() => validateLotsMap({'1146': [{exp: '17/09/2029', qty: 0}]}));

  // 3. Push separate prices for antin and thuocre (with dnStocks + lots)
  const mem = new Map([['owner', 'owner-private-chat']]);
  let alarm = null, queue = Promise.resolve();
  const doState = {
    storage: {
      get: async k => mem.get(k),
      put: async (k, v) => mem.set(k, v),
      delete: async ks => { for (const k of (Array.isArray(ks) ? ks : [ks])) mem.delete(k); },
      list: async ({prefix = ''} = {}) => new Map([...mem].filter(([k]) => k.startsWith(prefix))),
      getAlarm: async () => alarm,
      setAlarm: async v => { alarm = v; },
    },
    blockConcurrencyWhile: cb => { const r = queue.then(cb); queue = r.catch(() => {}); return r; },
  };
  const receiver = new OrderReceiver(doState, multiEnv);

  const pushAntin = await receiver.fetch(new Request('https://internal/admin/prices', {
    method: 'POST',
    body: JSON.stringify({prices: {'1146': '109.900đ'}}),
  }));
  assert.equal(pushAntin.status, 200);

  const pushThuocre = await receiver.fetch(new Request('https://internal/admin/prices', {
    method: 'POST',
    body: JSON.stringify({
      site: 'thuocre',
      prices: {'1146': '111.000đ'},
      dnStocks: {'1146': 4235},
      lots: {'1146': [{exp: '29/08/2027', qty: 1316, lots: ['07225']}, {exp: '12/03/2028', qty: 2919}]},
      lotsUpdatedAt: '27/12/2026 07:23',
    }),
  }));
  assert.equal(pushThuocre.status, 200);
  const trReceipt = await pushThuocre.json();
  assert.equal(trReceipt.site, 'thuocre');
  assert.equal(trReceipt.dnStockCount, 1);
  assert.equal(trReceipt.lotSkuCount, 1);

  // Add an antin manual price override in seller storage: must affect antin, NOT overwrite thuocre CopyofLan price!
  mem.set('seller:item:1146', {productId: '1146', mode: 'override', priceMode: 'manual', price: '115.000đ', visible: true});
  receiver.invalidateCaches();

  const antinPricesRes = await receiver.fetch(new Request('https://internal/prices', {
    method: 'POST', headers: {'X-Site': 'antin'}, body: '{}',
  }));
  const antinPrices = await antinPricesRes.json();
  assert.equal(antinPrices.prices['1146'], '115.000đ');
  assert.equal(antinPrices.lots, undefined);

  const thuocrePricesRes = await receiver.fetch(new Request('https://internal/prices', {
    method: 'POST', headers: {'X-Site': 'thuocre'}, body: '{}',
  }));
  const thuocrePrices = await thuocrePricesRes.json();
  assert.equal(thuocrePrices.site, 'thuocre');
  assert.equal(thuocrePrices.prices['1146'], '111.000đ');
  assert.equal(thuocrePrices.dnStocks['1146'], 4235);
  assert.equal(thuocrePrices.lots['1146'].length, 2);
  assert.equal(thuocrePrices.lotsUpdatedAt, '27/12/2026 07:23');

  // 4. Order from thuocre.vn uses THUOCRE_CATALOGUE_URL, thuocre price (111.000đ), labels Zalo message, and tags history with site='thuocre'
  let sentZaloText = '';
  let fetchedUrl = '';
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (String(url).endsWith('/catalogue.js')) {
      fetchedUrl = String(url);
      return new Response('window.ANTIN_PRODUCTS = ' + JSON.stringify([{productId: '1146', name: 'Klenzit-C Gel', visible: true, availability: 'in_stock'}]) + ';');
    }
    sentZaloText = JSON.parse(opts.body).text;
    return Response.json({ok: true, result: {message_id: 'msg-tr-1'}});
  });
  const ordRes = await receiver.fetch(new Request('https://internal/orders', {
    method: 'POST',
    headers: {'X-Client-Key': 'tr-client', 'X-Site': 'thuocre'},
    body: JSON.stringify({...body(), accountId: 'acct-tr-1', requestId: 'a387f966-064c-4fd5-8f6b-85ea1dc21ac1'}),
  }));
  assert.equal(ordRes.status, 200);
  assert.equal(fetchedUrl, 'https://thuocre.test/catalogue.js');
  assert.match(sentZaloText, /YÊU CẦU ĐẶT HÀNG THUOCRE\.VN \(Kho Đà Nẵng\)/);
  assert.match(sentZaloText, /222\.000đ/);
  const histEntry = [...mem.entries()].find(([k]) => k.startsWith('history:acct-tr-1:'));
  assert.ok(histEntry);
  assert.equal(histEntry[1].site, 'thuocre');

  // 5. CustomerAccounts tags sourceSite when registering from thuocre.vn
  const acctMem = new Map();
  let acctAlarm = null, acctQueue = Promise.resolve();
  const acctDo = new CustomerAccounts({
    storage: {
      get: async k => acctMem.get(k),
      put: async (k, v) => acctMem.set(k, v),
      delete: async ks => { for (const k of (Array.isArray(ks) ? ks : [ks])) acctMem.delete(k); },
      list: async ({prefix = ''} = {}) => new Map([...acctMem].filter(([k]) => k.startsWith(prefix))),
      getAlarm: async () => acctAlarm,
      setAlarm: async v => { acctAlarm = v; },
    },
    blockConcurrencyWhile: cb => { const r = acctQueue.then(cb); acctQueue = r.catch(() => {}); return r; },
  });
  const regRes = await acctDo.fetch(new Request('https://internal/auth/register', {
    method: 'POST',
    headers: {'X-Client-Key': 'c1', 'X-Source-Site': 'thuocre.vn'},
    body: JSON.stringify({
      name: 'Nhà thuốc Đà Nẵng',
      phone: '0905123456',
      provinceCode: '48',
      wardCode: '20194',
      address: '123 Nguyễn Văn Linh',
      password: 'Password123',
      confirmPassword: 'Password123',
      consent: true,
    }),
  }));
  assert.equal(regRes.status, 201);
  const listRes = await acctDo.fetch(new Request('https://internal/internal/admin/customers/list', {
    method: 'POST', headers: {'X-Client-Key': 'admin'}, body: JSON.stringify({limit: 50}),
  }));
  const listData = await listRes.json();
  assert.equal(listData.customers[0].sourceSite, 'thuocre.vn');
});
