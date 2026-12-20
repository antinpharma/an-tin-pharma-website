import {CustomerAccounts} from './accounts.mjs';
import {ServiceError,priceVnd,historySnapshot,listHistory,validateFeedback,feedbackMessage} from './customer-services.mjs';
import {SellerError,handlePublicOverlay,handlePublicMedia,handleSellerAction,getAllSellerItems,mergePricesWithSeller,mergeCatalogueWithSeller} from './seller.mjs';
export {CustomerAccounts};

const MAX_BODY = 16000;
const MAX_PRICE_BODY = 256000;
const MAX_SELLER_BODY = 600000;
const SELLER_PATHS = new Set(['/seller/login','/seller/me','/seller/logout','/seller/password','/seller/bootstrap','/seller/misa','/seller/banners/save','/seller/sheet-sync/config','/seller/sheet-sync/push','/seller/product/save','/seller/product/reset','/seller/product/bulk','/seller/draft/save','/seller/draft/delete','/seller/media/upload','/seller/pool/import','/seller/pool/search','/seller/pool/clear','/seller/orders']);
const SELLER_MUTATION_PATHS = new Set(['/seller/product/save','/seller/product/reset','/seller/product/bulk','/seller/banners/save','/seller/sheet-sync/push']);
const AUTH_PATHS = new Set(['/auth/register','/auth/login','/auth/me','/auth/logout','/auth/profile','/auth/password','/auth/delete','/auth/reset/confirm']);
const ALLOWED_POST_PATHS = new Set(['/orders','/orders/history','/prices','/feedback','/admin/check','/admin/pair','/admin/prices','/auth/reset/request',...AUTH_PATHS,...SELLER_PATHS]);
const DAY = 86400000;
const json = (data, status=200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
class OrderError extends Error {
  constructor(message,status=400){super(message);this.status=status;}
}
const singleLine = value => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g,' ').trim();
const money = value => value.toLocaleString('vi-VN')+'đ';
const validPriceText = value => value==='Liên hệ' || /^(?:\d+|\d{1,3}(?:\.\d{3})+)đ$/.test(value);
const parseVnd = value => typeof value==='string' && /^(?:\d+|\d{1,3}(?:\.\d{3})+)đ$/.test(value) ? Number(value.replace(/[.đ]/g,'')) : null;

export function validatePriceMap(body){
  const raw=body?.prices;
  if(!raw || typeof raw!=='object' || Array.isArray(raw)) throw new OrderError('Thiếu danh sách giá hợp lệ.');
  const entries=Object.entries(raw);
  if(!entries.length || entries.length>5000) throw new OrderError('Số lượng sản phẩm trong bảng giá không hợp lệ.');
  const sorted={};
  for(const [id,value] of entries.sort(([a],[b])=>a.localeCompare(b))){
    if(!/^(?:\d+|AT[A-Za-z0-9_-]{1,38})$/.test(id)) throw new OrderError(`Mã sản phẩm không hợp lệ: ${singleLine(id).slice(0,40)}`);
    if(typeof value!=='string' || !validPriceText(value)) throw new OrderError(`Giá không hợp lệ cho mã ${id}.`);
    sorted[id]=value;
  }
  return sorted;
}

export function validateStockMap(raw){
  if(raw===undefined||raw===null) return null;
  if(typeof raw!=='object'||Array.isArray(raw)) throw new OrderError('Danh sách tồn kho không hợp lệ.');
  const entries=Object.entries(raw);
  if(entries.length>5000) throw new OrderError('Số lượng sản phẩm trong bảng tồn kho vượt giới hạn.');
  const sorted={};
  for(const [id,value] of entries.sort(([a],[b])=>a.localeCompare(b))){
    if(!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new OrderError(`Mã sản phẩm tồn kho không hợp lệ: ${singleLine(id).slice(0,40)}`);
    if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>100000000) throw new OrderError(`Số lượng tồn không hợp lệ cho mã ${id}.`);
    sorted[id]=value;
  }
  return sorted;
}

export function checkPriceScale(previous,next){
  if(!previous || typeof previous!=='object') return;
  let compared=0,unitShift=0;
  for(const [id,nextText] of Object.entries(next)){
    const oldVal=parseVnd(previous[id]),newVal=parseVnd(nextText);
    if(!oldVal || !newVal) continue;
    compared++;
    const ratio=newVal/oldVal;
    if((ratio>=0.0008 && ratio<=0.0012) || (ratio>=800 && ratio<=1200)) unitShift++;
  }
  if(compared>=10 && unitShift/compared>=0.8){
    throw new OrderError('Phát hiện thay đổi giá hàng loạt 1.000 lần. Bảng giá chưa được cập nhật.',409);
  }
}

export function validateOrder(body){
  if(!body || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId||'')) throw new OrderError('Mã yêu cầu không hợp lệ. Vui lòng tải lại trang.');
  const name=singleLine(body.customer?.name);
  const phone=String(body.customer?.phone||'').replace(/[\s().-]/g,'');
  if(name.length<2 || name.length>80) throw new OrderError('Vui lòng nhập tên từ 2 đến 80 ký tự.');
  if(!/^(?:0|\+84)[0-9]{9}$/.test(phone)) throw new OrderError('Vui lòng nhập số điện thoại Việt Nam hợp lệ.');
  if(!Array.isArray(body.items) || !body.items.length || body.items.length>50) throw new OrderError('Mỗi yêu cầu cần có từ 1 đến 50 loại sản phẩm.');
  const seen=new Set();
  const items=body.items.map(item=>{
    if(!item || typeof item.productId!=='string' || !item.productId || item.productId.length>100 || seen.has(item.productId)
      || !Number.isInteger(item.quantity) || item.quantity<1 || item.quantity>9999) throw new OrderError('Danh sách hoặc số lượng sản phẩm không hợp lệ.');
    seen.add(item.productId);
    return {productId:item.productId,quantity:item.quantity};
  }).sort((a,b)=>a.productId.localeCompare(b.productId));
  const customer={name,phone};
  if(body.customer?.address)customer.address=singleLine(body.customer.address).slice(0,400);
  return {requestId:body.requestId,customer,items,...(body.accountId?{accountId:body.accountId}:{})};
}

export function readCatalogue(source){
  // The price-sync workflow writes JSON inside this assignment. Never evaluate remote JavaScript.
  const match=source.match(/^\s*window\.ANTIN_PRODUCTS\s*=\s*(\[[\s\S]*\])\s*;?\s*$/);
  let products;
  try{products=JSON.parse(match?.[1]);}catch{throw new OrderError('Chưa đọc được danh mục. Vui lòng thử lại sau.',503);}
  if(!Array.isArray(products) || !products.length) throw new OrderError('Danh mục chưa sẵn sàng.',503);
  const ids=products.filter(p=>p.visible && p.productId).map(p=>String(p.productId));
  if(new Set(ids).size!==ids.length) throw new OrderError('Danh mục cần được kiểm tra lại.',503);
  return products;
}

const catalogueCache = new Map();
const catalogueEtagCache = new WeakMap();
const CATALOGUE_TTL_MS = 5 * 60000;

async function getCatalogueEtag(products){
  const hit = catalogueEtagCache.get(products);
  if(hit) return hit;
  const tag = (await hash(JSON.stringify(products))).slice(0, 24);
  catalogueEtagCache.set(products, tag);
  return tag;
}

function matchesIfNoneMatch(headerValue, etag){
  if(!headerValue || !etag) return false;
  const clean = tag => tag.trim().replace(/^W\//, '');
  const target = clean(etag);
  return headerValue.split(',').some(part => {
    const trimmed = part.trim();
    return trimmed === '*' || clean(trimmed) === target;
  });
}

async function fetchCatalogue(url, {allowTtl = false, forceRefresh = false} = {}){
  // Retry only this read, before reserving a delivery. Never retry Zalo sends.
  const cached = catalogueCache.get(url);
  if(allowTtl && !forceRefresh && cached?.products && Date.now() - cached.ts < CATALOGUE_TTL_MS){
    return cached.products;
  }
  for(let attempt=0;attempt<2;attempt++){
    let source;
    try{
      const headers = !forceRefresh && cached?.etag ? {'If-None-Match': cached.etag} : {};
      const res=await fetch(url,{headers,signal:AbortSignal.timeout(8000),redirect:'manual',cache:'no-store'});
      if(res.status===304 && cached?.products){
        await res.body?.cancel();
        cached.ts = Date.now();
        return cached.products;
      }
      if(!res.ok){
        await res.body?.cancel();
        if(attempt===0 && [408,429,500,502,503,504].includes(res.status)) continue;
        break;
      }
      const etag = res.headers?.get?.('etag') || '';
      source=await res.text();
      const products = readCatalogue(source);
      if(etag || allowTtl){
        catalogueCache.set(url, {etag, products, ts: Date.now()});
      }
      return products;
    }catch(err){
      if(err instanceof OrderError) throw err;
      if(attempt===0) continue;
      break;
    }
  }
  if(allowTtl && cached?.products) return cached.products;
  throw new OrderError('Chưa tải được danh mục để kiểm tra giá và tồn kho. Đơn chưa được gửi; vui lòng thử lại sau ít giây.',503);
}

export function buildMessages(order,products){
  const visibleById=new Map();
  for(const p of products){
    if(p?.visible && p.productId!==undefined && p.productId!==null){
      visibleById.set(String(p.productId),p);
    }
  }
  let total=0,unknown=0,quantity=0;
  const lines=order.items.map((item,index)=>{
    const p=visibleById.get(item.productId);
    if(!p || !p.name) throw new OrderError('Một sản phẩm không còn khả dụng. Vui lòng tải lại danh mục.',409);
    if(p.availability==='out_of_stock') throw new OrderError(`${singleLine(p.name).slice(0,150)} đã hết hàng. Vui lòng tải lại trang và bỏ sản phẩm này khỏi đơn, hoặc liên hệ Zalo để hỏi hàng.`,409);
    const price=priceVnd(p,item.quantity);
    if(price===null) unknown++; else total+=price*item.quantity;
    quantity+=item.quantity;
    return `${index+1}. ${singleLine(p.name).slice(0,150)} (Mã ${item.productId})\nSL: ${item.quantity} | Giá: ${price===null?'Liên hệ':money(price)} | Thành tiền: ${price===null?'Liên hệ':money(price*item.quantity)}`;
  });
  if(!Number.isSafeInteger(total)) throw new OrderError('Tạm tính vượt giới hạn. Vui lòng liên hệ trực tiếp.');
  const heading=`YÊU CẦU ĐẶT HÀNG AN TÍN\nMã: ${order.requestId}\nKhách: ${order.customer.name}\nSĐT: ${order.customer.phone}${order.customer.address?'\nĐịa chỉ: '+order.customer.address:''}${order.accountId?'\nMã khách: '+order.accountId:''}`;
  const footer=`Số loại: ${order.items.length} | Tổng SL: ${quantity}\nTạm tính: ${unknown===order.items.length?'Liên hệ':money(total)}${unknown?`\nChưa gồm ${unknown} sản phẩm cần báo giá.`:''}\nVui lòng liên hệ khách để xác nhận giá và tình trạng hàng.`;
  const chunks=[];
  let text=heading;
  for(const line of [...lines,footer]){
    if(text.length+line.length+2>1850){chunks.push(text);text=`Tiếp đơn ${order.requestId}`;}
    text+='\n\n'+line;
  }
  chunks.push(text);
  return chunks.map((text,index)=>`${text}\n[Phần ${index+1}/${chunks.length}]`);
}

async function boundedJson(request,limit=MAX_BODY){
  const reader=request.body?.getReader();
  if(!reader) throw new OrderError('Thiếu nội dung yêu cầu.');
  const chunks=[];let size=0;
  while(true){
    const {done,value}=await reader.read();if(done) break;
    size+=value.byteLength;
    if(size>limit){await reader.cancel();throw new OrderError('Yêu cầu quá lớn.',413);}
    chunks.push(value);
  }
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  try{const value=JSON.parse(new TextDecoder().decode(bytes));if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();return value;}catch{throw new OrderError('Nội dung yêu cầu không hợp lệ.');}
}

async function hash(value){
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(n=>n.toString(16).padStart(2,'0')).join('');
}

async function sameSecret(expected,actual){
  if(typeof expected!=='string'||typeof actual!=='string'||!expected||!actual) return false;
  const a=await hash(expected),b=await hash(actual);
  let diff=a.length^b.length;
  for(let i=0;i<a.length;i++) diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}

async function zalo(env,method,data){
  if(!env.ZALO_BOT_TOKEN) throw new OrderError('Kết nối Zalo chưa sẵn sàng.',503);
  const token=String(env.ZALO_BOT_TOKEN).trim();
  if(/^https?:/i.test(token)) throw new OrderError('Secret đang chứa đường dẫn. Cần thay bằng giá trị Bot Token trong tin nhắn Zalo Bot Manager.',503);
  if(/[\s\u0080-\uffff]/.test(token)) throw new OrderError('Secret chứa khoảng trắng hoặc chữ có dấu. Chỉ sao chép mã Bot Token, không kèm nội dung tin nhắn.',503);
  // Let Zalo validate the credential instead of assuming a token format.
  // Encode path delimiters so a malformed value cannot change the destination.
  const tokenPath=encodeURIComponent(token).replace(/%3A/gi,':');
  try{
    const res=await fetch(`https://bot-api.zaloplatforms.com/bot${tokenPath}/${method}`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(method==='getUpdates'?35000:8000),redirect:'manual'
    });
    let result;
    try{result=await res.json();}catch{throw new OrderError(`Zalo chưa trả dữ liệu hợp lệ (HTTP ${res.status}).`,502);}
    if(!res.ok || result.ok!==true){
      const code=Number.isInteger(result.error_code)?`, mã ${result.error_code}`:'';
      throw new OrderError(`Zalo từ chối kết nối (HTTP ${res.status}${code}).`,502);
    }
    return result.result;
  }catch(error){
    if(error instanceof OrderError) throw error;
    // Never include upstream URLs, response bodies or tokens in logs or errors.
    const reason=['TimeoutError','AbortError','TypeError'].includes(error?.name)?` (${error.name})`:'';
    throw new OrderError(`Chưa xác nhận được phản hồi từ Zalo${reason}.`,502);
  }
}

export default {
  async fetch(request,env,ctx){
    const reqUrl=new URL(request.url);
    const path=reqUrl.pathname;
    const workerOrigin=reqUrl.origin;
    const edgeCache=typeof caches!=='undefined'&&caches?.default?caches.default:null;
    const isHead=request.method==='HEAD';
    if((request.method==='GET' || isHead) && (path==='/catalog/overlay' || path.startsWith('/media/'))){
      const ifNoneMatch=request.headers.get('If-None-Match')||'';
      const cacheKey=edgeCache?new Request(workerOrigin+path,{method:'GET'}):null;
      const respondPublic=res=>{
        const etag=res.headers.get('ETag')||'';
        if(res.ok && etag && matchesIfNoneMatch(ifNoneMatch,etag)){
          const notModHeaders=new Headers({'Access-Control-Allow-Origin':'*',ETag:etag});
          const cc=res.headers.get('Cache-Control');
          if(cc) notModHeaders.set('Cache-Control',cc);
          return new Response(null,{status:304,headers:notModHeaders});
        }
        if(isHead){
          return new Response(null,{status:res.status,statusText:res.statusText,headers:res.headers});
        }
        return res;
      };
      if(edgeCache && cacheKey){
        const cached=await edgeCache.match(cacheKey).catch(()=>null);
        if(cached) return respondPublic(cached);
      }
      const stub=env.ORDERS.get(env.ORDERS.idFromName('antin-order-receiver'));
      const internalPath=path==='/catalog/overlay'?`/catalog/overlay?origin=${encodeURIComponent(workerOrigin)}`:path;
      const publicRes=await stub.fetch(new Request('https://internal'+internalPath,{method:'GET'}));
      const headers=new Headers(publicRes.headers);
      headers.set('Access-Control-Allow-Origin','*');
      if(path==='/catalog/overlay' && publicRes.ok){
        headers.set('Cache-Control','public, max-age=15, s-maxage=60, stale-while-revalidate=300');
      }
      const out=new Response(publicRes.body,{status:publicRes.status,headers});
      if(edgeCache && cacheKey && out.ok){
        const putPromise=edgeCache.put(cacheKey,out.clone()).catch(()=>{});
        if(ctx?.waitUntil) ctx.waitUntil(putPromise);
        else await putPromise;
      }
      return respondPublic(out);
    }
    const origin=request.headers.get('Origin');
    const admin=path.startsWith('/admin/');
    const allowedOrigins=String(env.ALLOWED_ORIGIN||'').split(',').map(v=>v.trim()).filter(Boolean);
    const allowedOrigin=origin && allowedOrigins.includes(origin)?origin:'';
    const cors={'Access-Control-Allow-Origin':allowedOrigin,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Max-Age':'86400','Vary':'Origin'};
    if(!admin && !allowedOrigin) return json({error:'Nguồn yêu cầu không hợp lệ.'},403);
    if(!admin && request.method==='OPTIONS') return new Response(null,{status:204,headers:cors});
    let response;
    try{
      if(request.method!=='POST') throw new OrderError('Chỉ hỗ trợ POST.',405);
      const authHeader=request.headers.get('Authorization')||'';
      if(path==='/admin/prices'){
        if(!env.PRICE_SYNC_KEY || !await sameSecret(`Bearer ${env.PRICE_SYNC_KEY}`,authHeader)) throw new OrderError('Không có quyền truy cập.',403);
      }else if(admin){
        if(!env.ZALO_SETUP_KEY || !await sameSecret(`Bearer ${env.ZALO_SETUP_KEY}`,authHeader)) throw new OrderError('Không có quyền truy cập.',403);
      }
      if(!ALLOWED_POST_PATHS.has(path)) throw new OrderError('Không tìm thấy.',404);
      const bodyLimit=path==='/admin/prices'?MAX_PRICE_BODY:SELLER_PATHS.has(path)?MAX_SELLER_BODY:MAX_BODY;
      const body=await boundedJson(request,bodyLimit);
      const headers={'Content-Type':'application/json','X-Client-Key':await hash(request.headers.get('CF-Connecting-IP')||'unknown'),Authorization:authHeader,'X-Worker-Origin':workerOrigin};
      if(SELLER_PATHS.has(path)){
        const stub=env.ORDERS.get(env.ORDERS.idFromName('antin-order-receiver'));
        response=await stub.fetch(new Request('https://internal'+path,{method:'POST',headers,body:JSON.stringify(body)}));
        if(edgeCache && response.ok && SELLER_MUTATION_PATHS.has(path)){
          const delPromise=edgeCache.delete(new Request(workerOrigin+'/catalog/overlay',{method:'GET'})).catch(()=>{});
          if(ctx?.waitUntil) ctx.waitUntil(delPromise);
          else await delPromise;
        }
      }else if(path==='/auth/reset/request'){
        const accounts=env.ACCOUNTS.get(env.ACCOUNTS.idFromName('customer-accounts'));
        const reqRes=await accounts.fetch(new Request('https://internal/auth/reset/request',{method:'POST',headers,body:JSON.stringify(body)}));
        if(!reqRes.ok){
          response=reqRes;
        }else{
          const data=await reqRes.json();
          const okMessage='Nếu tài khoản tồn tại, mã xác nhận 6 số đã được gửi tới An Tín Pharma. Vui lòng liên hệ Zalo OA để nhận mã (hiệu lực 15 phút), sau đó nhập mã và mật khẩu mới bên dưới.';
          if(data.found && data.code){
            const stub=env.ORDERS.get(env.ORDERS.idFromName('antin-order-receiver'));
            const notify=await stub.fetch(new Request('https://internal/internal/reset-notify',{method:'POST',headers,body:JSON.stringify({code:data.code,user:data.user})}));
            if(!notify.ok){
              await accounts.fetch(new Request('https://internal/auth/reset/abort',{method:'POST',headers,body:JSON.stringify({userId:data.userId})})).catch(()=>{});
              response=notify;
            }else{
              response=json({ok:true,message:okMessage});
            }
          }else{
            response=json({ok:true,message:okMessage});
          }
        }
      }else if(AUTH_PATHS.has(path)){
        const accounts=env.ACCOUNTS.get(env.ACCOUNTS.idFromName('customer-accounts'));
        response=await accounts.fetch(new Request('https://internal'+path,{method:'POST',headers,body:JSON.stringify(body)}));
      }else{
        delete body.accountId;
        if(path==='/prices'||path==='/orders/history'||path==='/orders'&&(env.REQUIRE_ACCOUNT_LOGIN==='true'||headers.Authorization)||path==='/feedback'&&headers.Authorization){
          const accounts=env.ACCOUNTS.get(env.ACCOUNTS.idFromName('customer-accounts'));
          const auth=await accounts.fetch(new Request('https://internal/auth/me',{method:'POST',headers,body:'{}'}));
          if(!auth.ok){
            if(auth.status>=500)throw new OrderError(path==='/prices'?'Chưa kiểm tra được tài khoản để tải giá. Vui lòng thử lại sau ít giây.':'Chưa kiểm tra được tài khoản. Đơn chưa được gửi; vui lòng thử lại sau ít giây.',503);
            if(auth.status===429)throw new OrderError('Bạn đã gửi nhiều yêu cầu. Vui lòng chờ một phút.',429);
            throw new OrderError(path==='/prices'?'Vui lòng đăng nhập tài khoản để xem giá.':'Vui lòng đăng nhập tài khoản để tiếp tục.',401);
          }
          const {profile}=await auth.json();
          body.accountId=profile.id;
          body.customer={name:profile.name,phone:profile.phone,address:[profile.address,profile.ward,profile.province].join(', ')};
        }
        const stub=env.ORDERS.get(env.ORDERS.idFromName('antin-order-receiver'));
        response=await stub.fetch(new Request('https://internal'+path,{method:'POST',headers,body:JSON.stringify(body)}));
      }
    }catch(error){
      const status=error instanceof OrderError?error.status:503;
      if(status>=500){
        console.error(JSON.stringify({event:'orders_worker_error',path,status,errorName:error?.name||'Error'}));
      }
      response=json({error:error instanceof OrderError?error.message:'Dịch vụ tạm thời chưa sẵn sàng.'},status);
    }
    if(admin) return response;
    const headers=new Headers(response.headers);
    for(const [key,value] of Object.entries(cors)) headers.set(key,value);
    return new Response(response.body,{status:response.status,headers});
  }
};

export class OrderReceiver {
  constructor(state,env){
    this.state=state;
    this.env=env;
    this.inFlight=new Map();
    this.pricesCache=null;
    this.overlayCache=new Map();
    this.alarmSet=false;
  }
  invalidateCaches(){
    this.pricesCache=null;
    this.overlayCache.clear();
  }
  async ensureAlarm(now=Date.now()){
    if(this.alarmSet) return;
    if(!await this.state.storage.getAlarm()) await this.state.storage.setAlarm(now+DAY);
    this.alarmSet=true;
  }
  async fetch(request){
    try{
      const url=new URL(request.url),path=url.pathname;
      if(request.method==='GET' && path==='/catalog/overlay'){
        const originParam=url.searchParams.get('origin')||'';
        const cached=this.overlayCache.get(originParam);
        if(cached){
          return new Response(cached.body,{status:200,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'public, max-age=15, s-maxage=60, stale-while-revalidate=300',ETag:cached.etag}});
        }
        const fresh=await handlePublicOverlay(this.state.storage,originParam);
        if(fresh.ok){
          const body=await fresh.text();
          const etag=fresh.headers.get('ETag')||'';
          if(this.overlayCache.size>=8) this.overlayCache.clear();
          this.overlayCache.set(originParam,{body,etag});
          return new Response(body,{status:200,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':fresh.headers.get('Cache-Control')||'public, max-age=15, s-maxage=60, stale-while-revalidate=300',...(etag?{ETag:etag}:{})}});
        }
        return fresh;
      }
      if(request.method==='GET' && path.startsWith('/media/')){
        return await handlePublicMedia(this.state.storage,path.slice(7));
      }
      const body=await request.json();
      if(path.startsWith('/seller/')){
        const res=await handleSellerAction({
          path,body,
          authHeader:request.headers.get('Authorization')||'',
          clientKey:request.headers.get('X-Client-Key')||'unknown',
          storage:this.state.storage,state:this.state,env:this.env,
          fetchCatalogue,
          getCatalogueEtag,
          workerOrigin:request.headers.get('X-Worker-Origin')||'',
        });
        if(res.ok && SELLER_MUTATION_PATHS.has(path)) this.invalidateCaches();
        return res;
      }
      if(path==='/orders/history') return json(await listHistory(this.state.storage,body));
      if(path==='/internal/reset-notify'){
        const owner=await this.state.storage.get('owner');
        if(!owner) throw new OrderError('Kênh hỗ trợ Zalo chưa sẵn sàng. Vui lòng liên hệ Zalo OA An Tín Pharma.',503);
        const u=body.user||{};
        const text=`YÊU CẦU ĐẶT LẠI MẬT KHẨU AN TÍN\nKhách: ${singleLine(u.name||'Chưa rõ')}\nSĐT: ${singleLine(u.phone||'')}${u.email?'\nEmail: '+singleLine(u.email):''}\nMã xác nhận (hiệu lực 15 phút): ${singleLine(body.code)}\n\nChỉ cung cấp mã này sau khi xác minh đúng chủ tài khoản.`;
        const result=await zalo(this.env,'sendMessage',{chat_id:owner,text});
        if(!result?.message_id) throw new OrderError('Chưa gửi được yêu cầu qua Zalo An Tín. Vui lòng thử lại hoặc liên hệ Zalo OA.',502);
        return json({ok:true});
      }
      if(path==='/prices'){
        if(this.pricesCache){
          return new Response(this.pricesCache,{status:200,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
        }
        const [record,sellerItems,sellerMeta]=await Promise.all([
          this.state.storage.get('prices:current'),
          typeof this.state.storage.list==='function'?getAllSellerItems(this.state.storage):{},
          this.state.storage.get('seller:meta'),
        ]);
        if(!record?.prices) throw new OrderError('Bảng giá đang được cập nhật. Vui lòng thử lại sau ít giây.',503);
        const prices=mergePricesWithSeller(record.prices,sellerItems);
        const updatedAt=sellerMeta?.updatedAt && sellerMeta.updatedAt>(record.updatedAt||'')?sellerMeta.updatedAt:record.updatedAt;
        const payload=JSON.stringify({ok:true,updatedAt,pricesSha256:record.pricesSha256,count:Object.keys(prices).length,prices});
        this.pricesCache=payload;
        return new Response(payload,{status:200,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
      }
      if(path==='/admin/prices'){
        const prices=validatePriceMap(body);
        const bdStocks=validateStockMap(body?.bdStocks);
        const pricesSha256=await hash(JSON.stringify(prices));
        const count=Object.keys(prices).length;
        const result=await this.state.blockConcurrencyWhile(async()=>{
          const previous=await this.state.storage.get('prices:current');
          checkPriceScale(previous?.prices,prices);
          const priceChanged=previous?.prices
            ? Object.entries(prices).filter(([id,val])=>Object.hasOwn(previous.prices,id)&&previous.prices[id]!==val).length
            : 0;
          const updatedAt=new Date().toISOString();
          await this.state.storage.put('prices:current',{version:1,updatedAt,pricesSha256,count,prices});
          if(bdStocks){
            await this.state.storage.put('stocks:current',{version:1,updatedAt,count:Object.keys(bdStocks).length,bdStocks});
          }
          this.pricesCache=null;
          return {ok:true,count,pricesSha256,priceChanged,updatedAt,...(bdStocks?{bdStockCount:Object.keys(bdStocks).length}:{})};
        });
        return json(result);
      }
      if(path==='/feedback') {
        const feedback=validateFeedback(body),fingerprint=await hash(JSON.stringify(feedback));
        const id='feedback:'+feedback.requestId,active=this.inFlight.get(id);
        if(active){
          if(active.fingerprint!==fingerprint)throw new ServiceError('Mã góp ý đã được dùng cho nội dung khác.',409);
          return (await active.promise).clone();
        }
        const promise=this.receiveFeedback(feedback,request.headers.get('X-Client-Key'),fingerprint);
        this.inFlight.set(id,{fingerprint,promise});
        try{return (await promise).clone();}finally{this.inFlight.delete(id);}
      }
      if(path==='/admin/check'){
        const bot=await zalo(this.env,'getMe',{});
        if(String(bot.id)!==this.env.EXPECTED_BOT_ID) return json({ok:false,error:'ID do API Zalo trả về khác ID đang cấu hình.',botId:String(bot.id),accountName:singleLine(bot.account_name),paired:!!await this.state.storage.get('owner')},409);
        return json({ok:true,botId:String(bot.id),paired:!!await this.state.storage.get('owner')});
      }
      if(path==='/admin/pair'){
        if(!/^ANTIN-[A-Z0-9]{12,32}$/.test(body.code||'')) throw new OrderError('Mã xác minh không hợp lệ.');
        if(await this.state.storage.get('owner')) throw new OrderError('Bot đã có tài khoản nhận đơn.',409);
        const bot=await zalo(this.env,'getMe',{});
        if(String(bot.id)!==this.env.EXPECTED_BOT_ID) throw new OrderError('Sai bot.',409);
        const result=await zalo(this.env,'getUpdates',{timeout:'30'});
        const updates=Array.isArray(result)?result:[result];
        const message=updates.map(update=>update?.message).find(message=>message?.text?.trim()===body.code && message.chat?.id && message.chat?.chat_type==='PRIVATE');
        if(!message) return json({ok:false,error:'Chưa thấy mã xác minh trong tin nhắn riêng gửi cho bot.'},409);
        await this.state.blockConcurrencyWhile(async()=>{
          if(await this.state.storage.get('owner')) throw new OrderError('Bot đã có tài khoản nhận đơn.',409);
          await this.state.storage.put('owner',String(message.chat.id));
        });
        return json({ok:true,paired:true});
      }
      const order=validateOrder(body),fingerprint=await hash(JSON.stringify(order));
      const active=this.inFlight.get(order.requestId);
      if(active){
        if(active.fingerprint!==fingerprint) throw new OrderError('Mã yêu cầu đã dùng cho nội dung khác.',409);
        return (await active.promise).clone();
      }
      // Retries share the ongoing delivery; persisted receipts protect across restarts.
      const promise=this.receive(order,request.headers.get('X-Client-Key'),fingerprint);
      this.inFlight.set(order.requestId,{fingerprint,promise});
      try{return (await promise).clone();}
      finally{this.inFlight.delete(order.requestId);}
    }catch(error){return json({error:error instanceof OrderError||error instanceof ServiceError||error instanceof SellerError?error.message:'Dịch vụ tạm thời chưa sẵn sàng.'},error instanceof OrderError||error instanceof ServiceError||error instanceof SellerError?error.status:503);}
  }
  async reserve(order,clientKey,fingerprint,rawProducts){
    const [owner,previous,rate]=await Promise.all([
      this.state.storage.get('owner'),
      this.state.storage.get('order:'+order.requestId),
      this.state.storage.get('rate:'+clientKey),
    ]);
    if(!owner) throw new OrderError('Dịch vụ nhận đơn đang được thiết lập. Vui lòng liên hệ Zalo trực tiếp.',503);
    const key='order:'+order.requestId;
    if(previous){
      if(previous.hash!==fingerprint) throw new OrderError('Mã yêu cầu đã dùng cho nội dung khác.',409);
      if(previous.status==='sent') return json({ok:true,requestId:order.requestId});
      return json({error:'Yêu cầu này chưa xác nhận gửi đủ. Vui lòng liên hệ Zalo và cung cấp mã yêu cầu để kiểm tra.',requestId:order.requestId,uncertain:true},409);
    }
    const rateKey='rate:'+clientKey,now=Date.now();
    if(rate && now-rate.time<60000 && rate.count>=3) throw new OrderError('Bạn đã gửi nhiều yêu cầu. Vui lòng chờ một phút.',429);
    await this.state.storage.put(rateKey,{time:rate && now-rate.time<60000?rate.time:now,count:rate && now-rate.time<60000?rate.count+1:1});
    await this.ensureAlarm(now);
    const [priceStore,sellerItems]=await Promise.all([
      this.state.storage.get('prices:current'),
      typeof this.state.storage.list==='function'?getAllSellerItems(this.state.storage):{},
    ]);
    if(!priceStore?.prices && rawProducts.some(p=>p.visible && p.price===undefined)){
      throw new OrderError('Chưa tải được bảng giá để kiểm tra đơn hàng. Đơn chưa được gửi; vui lòng thử lại sau ít giây.',503);
    }
    const products=mergeCatalogueWithSeller(rawProducts,sellerItems,priceStore?.prices??null);
    const messages=buildMessages(order,products),history=historySnapshot(order,products,now);
    await Promise.all([
      this.state.storage.put(key,{hash:fingerprint,status:'sending',time:now}),
      ...(history?[this.state.storage.put(history.key,history.record)]:[]),
    ]);
    return {key,owner,messages,time:now,history};
  }
  async receive(order,clientKey,fingerprint){
    // Fast read-only pre-check & external catalogue fetch stay OUTSIDE blockConcurrencyWhile
    // so external HTTP latency never blocks /prices, /catalog/overlay, or other requests.
    try{
      const [owner,previous,rate]=await Promise.all([
        this.state.storage.get('owner'),
        this.state.storage.get('order:'+order.requestId),
        this.state.storage.get('rate:'+clientKey),
      ]);
      if(!owner) throw new OrderError('Dịch vụ nhận đơn đang được thiết lập. Vui lòng liên hệ Zalo trực tiếp.',503);
      if(previous){
        if(previous.hash!==fingerprint) throw new OrderError('Mã yêu cầu đã dùng cho nội dung khác.',409);
        if(previous.status==='sent') return json({ok:true,requestId:order.requestId});
        return json({error:'Yêu cầu này chưa xác nhận gửi đủ. Vui lòng liên hệ Zalo và cung cấp mã yêu cầu để kiểm tra.',requestId:order.requestId,uncertain:true},409);
      }
      if(rate && Date.now()-rate.time<60000 && rate.count>=3) throw new OrderError('Bạn đã gửi nhiều yêu cầu. Vui lòng chờ một phút.',429);
    }catch(error){
      return json({error:error instanceof OrderError?error.message:'Dịch vụ tạm thời chưa sẵn sàng.'},error instanceof OrderError?error.status:503);
    }
    let rawProducts;
    try{
      rawProducts=await fetchCatalogue(this.env.CATALOGUE_URL);
    }catch(error){
      return json({error:error instanceof OrderError?error.message:'Dịch vụ tạm thời chưa sẵn sàng.'},error instanceof OrderError?error.status:503);
    }
    // Only atomic local DO storage reservation runs under the short lock.
    const plan=await this.state.blockConcurrencyWhile(async()=>{
      try{return await this.reserve(order,clientKey,fingerprint,rawProducts);}
      catch(error){return json({error:error instanceof OrderError?error.message:'Dịch vụ tạm thời chưa sẵn sàng.'},error instanceof OrderError?error.status:503);}
    });
    if(plan instanceof Response) return plan;
    const {key,owner,messages,time,history}=plan;
    try{
      for(const text of messages){
        const result=await zalo(this.env,'sendMessage',{chat_id:owner,text});
        if(!result?.message_id) throw new Error('Missing receipt');
      }
      await Promise.all([
        this.state.storage.put(key,{hash:fingerprint,status:'sent',time}),
        ...(history?[this.state.storage.put(history.key,{...history.record,status:'sent'})]:[]),
      ]);
      return json({ok:true,requestId:order.requestId});
    }catch{
      if(history)try{await this.state.storage.put(history.key,{...history.record,status:'uncertain'});}catch{}
      return json({error:'Chưa xác nhận gửi đủ danh sách. Vui lòng liên hệ Zalo và cung cấp mã yêu cầu để kiểm tra.',requestId:order.requestId,uncertain:true},502);
    }
  }
  async receiveFeedback(feedback,clientKey,fingerprint){
    const key='feedback:'+feedback.requestId;
    const plan=await this.state.blockConcurrencyWhile(async()=>{
      const [previous,owner,rate]=await Promise.all([
        this.state.storage.get(key),
        this.state.storage.get('owner'),
        this.state.storage.get('feedback-rate:'+clientKey),
      ]);
      if(previous){
        if(previous.hash!==fingerprint)throw new ServiceError('Mã góp ý đã được dùng cho nội dung khác.',409);
        return json(previous.status==='sent'?{ok:true,requestId:feedback.requestId}:{error:'Chưa xác nhận góp ý đã gửi. Vui lòng liên hệ Zalo và cung cấp mã góp ý.',uncertain:true,requestId:feedback.requestId},previous.status==='sent'?200:409);
      }
      if(!owner)throw new ServiceError('Kênh nhận góp ý chưa sẵn sàng.',503);
      const now=Date.now(),rateKey='feedback-rate:'+clientKey;
      const fresh=rate&&now-rate.time<DAY;
      if(fresh&&(rate.count>=10||now-rate.last<30000))throw new ServiceError('Bạn đã gửi góp ý gần đây. Vui lòng chờ trước khi gửi thêm.',429);
      await Promise.all([
        this.state.storage.put(rateKey,{time:fresh?rate.time:now,last:now,count:fresh?rate.count+1:1}),
        this.state.storage.put(key,{hash:fingerprint,status:'sending',time:now}),
      ]);
      await this.ensureAlarm(now);
      return {owner,time:now};
    });
    if(plan instanceof Response)return plan;
    try{
      const receipt=await zalo(this.env,'sendMessage',{chat_id:plan.owner,text:feedbackMessage(feedback)});
      if(!receipt?.message_id)throw Error();
      await this.state.storage.put(key,{hash:fingerprint,status:'sent',time:plan.time});
      return json({ok:true,requestId:feedback.requestId});
    }catch{return json({error:'Chưa xác nhận gửi góp ý thành công. Vui lòng liên hệ Zalo và cung cấp mã góp ý.',requestId:feedback.requestId,uncertain:true},502);}
  }
  async alarm(){
    const now=Date.now();
    this.alarmSet=false;
    // Receipts contain only a hash/status, never customer names, phone numbers or order contents.
    for(const prefix of ['order:','rate:','feedback:','feedback-rate:','seller-session:','seller-rate:']){
      let startAfter;
      do{
        const entries=await this.state.storage.list({prefix,limit:500,...(startAfter?{startAfter}:{})});
        const expired=[...entries].filter(([,item])=>prefix==='seller-session:'?(item.expiresAt<=now||now-item.time>DAY):now-item.time>(['order:','feedback:'].includes(prefix)?30*DAY:DAY)).map(([key])=>key);
        if(expired.length) await this.state.storage.delete(expired);
        startAfter=entries.size===500?[...entries.keys()].at(-1):null;
      }while(startAfter);
    }
    await this.state.storage.setAlarm(now+DAY);
    this.alarmSet=true;
  }
}
