import {scrypt} from '@noble/hashes/scrypt.js';
import locations from '../data/locations.json' with {type:'json'};

const HOUR=3600000,DAY=24*HOUR;
const options={N:16384,r:8,p:5,dkLen:32}; // OWASP scrypt memory/CPU trade-off: 16 MiB.
const encoder=new TextEncoder();
const hex=bytes=>[...bytes].map(n=>n.toString(16).padStart(2,'0')).join('');
const randomHex=length=>hex(crypto.getRandomValues(new Uint8Array(length)));
const digest=async value=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))));
const clean=value=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim():'';
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
export class AccountError extends Error{constructor(message,status=400){super(message);this.status=status;}}

export const ENTITY_TYPES=[
  'Nhà thuốc',
  'Quầy thuốc',
  'Phòng khám',
  'Công ty dược',
  'Bệnh viện / Cơ sở y tế',
  'Cửa hàng TPCN / Dược mỹ phẩm',
];
const ENTITY_TYPE_SET=new Set(ENTITY_TYPES);
export const DOC_SLOTS=new Set(['businessReg','pharmaEligibility','gpp','idCard','pharmacyPhotos']);
const MAX_DOCS_PER_SLOT=3;
const MAX_TOTAL_DOCS=15;
const MAX_DOC_BYTES=900*1024;
const MAX_SHIPPING_ADDRESSES=10;

export function normalizePhone(value){
  const phone=clean(value).replace(/[\s().\-\u200b-\u200d\ufeff]/g,'').replace(/^(?:\+?84)(?=[35789]\d{8}$)/,'0');
  if(!/^0[35789]\d{8}$/.test(phone))throw new AccountError('Vui lòng nhập số điện thoại di động Việt Nam hợp lệ.');
  return phone;
}
export function normalizeEmail(value,required=false){
  const email=clean(value).replace(/[\u200b-\u200d\ufeff]/g,'').toLowerCase();
  if(!email){
    if(required)throw new AccountError('Vui lòng nhập địa chỉ email hợp lệ.');
    return '';
  }
  if(email.length>120||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)){
    throw new AccountError('Vui lòng nhập địa chỉ email hợp lệ.');
  }
  return email;
}
export function normalizeIdentifier(value){
  const raw=clean(value).replace(/[\u200b-\u200d\ufeff]/g,'');
  if(!raw)throw new AccountError('Vui lòng nhập số điện thoại hoặc email.');
  if(raw.includes('@'))return {kind:'email',value:normalizeEmail(raw,true)};
  return {kind:'phone',value:normalizePhone(raw)};
}
export function normalizeTaxCode(value,required=false){
  const raw=clean(value).replace(/[\s\u200b-\u200d\ufeff]/g,'');
  if(!raw){
    if(required)throw new AccountError('Vui lòng nhập Mã số thuế hoặc Căn cước công dân hợp lệ.');
    return '';
  }
  if(!/^(?:\d{10}(?:-\d{3})?|\d{12})$/.test(raw)){
    throw new AccountError('Mã số thuế (10 số hoặc 10-3 số) / CCCD (12 số) chưa đúng định dạng.');
  }
  return raw;
}
export function normalizeDateIso(value,label='Ngày'){
  const raw=clean(value);
  if(!raw)return '';
  let y,m,d;
  let match=raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(match){y=Number(match[1]);m=Number(match[2]);d=Number(match[3]);}
  else{
    match=raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if(!match)throw new AccountError(`${label} chưa đúng định dạng (DD/MM/YYYY hoặc YYYY-MM-DD).`);
    d=Number(match[1]);m=Number(match[2]);y=Number(match[3]);
  }
  const dt=new Date(Date.UTC(y,m-1,d));
  if(y<1920||y>2100||dt.getUTCFullYear()!==y||dt.getUTCMonth()!==m-1||dt.getUTCDate()!==d){
    throw new AccountError(`${label} không hợp lệ.`);
  }
  return `${String(y).padStart(4,'0')}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}
function randomResetCode(){
  const max=Math.floor(0xffffffff/1000000)*1000000;
  const buf=new Uint32Array(1);
  while(true){
    crypto.getRandomValues(buf);
    if(buf[0]<max)return String(buf[0]%1000000).padStart(6,'0');
  }
}
function sameHex(a,b){
  if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
  let diff=0;
  for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
const provinceByCode=new Map(locations.provinces.map(p=>[p.code,{province:p,wardsByCode:new Map(p.wards.map(w=>[w.code,w]))}]));

function resolveLocation(provinceCode,wardCode,label='Địa chỉ'){
  const provEntry=provinceByCode.get(String(provinceCode||''));
  const province=provEntry?.province;
  const ward=provEntry?.wardsByCode.get(String(wardCode||''));
  if(!province||!ward)throw new AccountError(`${label}: vui lòng chọn tỉnh/thành phố và xã/phường tương ứng.`);
  return {provinceCode:province.code,province:province.name,wardCode:ward.code,ward:ward.name};
}

function validateDocRefs(raw,allowedDocIds=null){
  if(!Array.isArray(raw))return [];
  const out=[];
  const seen=new Set();
  for(const entry of raw){
    if(!entry||typeof entry!=='object'||Array.isArray(entry))continue;
    const id=clean(entry.id);
    if(!/^[a-f0-9]{24}$/.test(id)||seen.has(id))continue;
    if(allowedDocIds&&!allowedDocIds.has(id))continue;
    seen.add(id);
    const kind=entry.kind==='PDF'||entry.mime==='application/pdf'?'PDF':'IMG';
    const name=clean(entry.name).slice(0,100)||(kind==='PDF'?'giay-phep.pdf':'giay-phep.webp');
    const size=Number.isInteger(entry.size)&&entry.size>=0&&entry.size<=MAX_DOC_BYTES?entry.size:0;
    out.push({id,name,kind,size});
    if(out.length>=MAX_DOCS_PER_SLOT)break;
  }
  return out;
}

function validateLicense(raw,label,allowedDocIds=null){
  const obj=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{};
  const number=clean(obj.number).slice(0,60);
  const issueDate=normalizeDateIso(obj.issueDate,`Ngày cấp (${label})`);
  const issuePlace=clean(obj.issuePlace).slice(0,100);
  const files=validateDocRefs(obj.files,allowedDocIds);
  return {number,issueDate,issuePlace,files};
}

export function validateBusiness(raw,{requireCore=false,allowedDocIds=null}={}){
  if(raw===undefined||raw===null){
    if(requireCore)throw new AccountError('Vui lòng nhập đầy đủ thông tin doanh nghiệp.');
    return null;
  }
  if(typeof raw!=='object'||Array.isArray(raw))throw new AccountError('Thông tin doanh nghiệp không hợp lệ.');
  const entityType=clean(raw.entityType);
  if(entityType&&!ENTITY_TYPE_SET.has(entityType)){
    throw new AccountError('Loại hình đơn vị không hợp lệ.');
  }
  const businessName=clean(raw.businessName).slice(0,150);
  const legalRep=clean(raw.legalRep).slice(0,100);
  const taxCode=normalizeTaxCode(raw.taxCode,requireCore);
  if(requireCore){
    if(!entityType)throw new AccountError('Vui lòng chọn loại hình doanh nghiệp (Bạn là).');
    if(businessName.length<2)throw new AccountError('Tên nhà thuốc / phòng khám / công ty cần từ 2 đến 150 ký tự.');
    if(legalRep.length<2)throw new AccountError('Tên người đại diện pháp luật cần từ 2 đến 100 ký tự.');
  }else{
    if(businessName&&businessName.length<2)throw new AccountError('Tên nhà thuốc / phòng khám / công ty cần từ 2 đến 150 ký tự.');
    if(legalRep&&legalRep.length<2)throw new AccountError('Tên người đại diện pháp luật cần từ 2 đến 100 ký tự.');
  }
  const hasAnyAddr=Boolean(clean(raw.address)||clean(String(raw.provinceCode||''))||clean(String(raw.wardCode||'')));
  let loc={provinceCode:'',province:'',wardCode:'',ward:''};
  let address='';
  if(hasAnyAddr||requireCore){
    loc=resolveLocation(raw.provinceCode,raw.wardCode,'Địa chỉ doanh nghiệp');
    address=clean(raw.address);
    if(address.length<5||address.length>200)throw new AccountError('Địa chỉ doanh nghiệp cụ thể cần từ 5 đến 200 ký tự.');
  }
  const lic=raw.licenses&&typeof raw.licenses==='object'&&!Array.isArray(raw.licenses)?raw.licenses:{};
  const licenses={
    businessReg:validateLicense(lic.businessReg,'Giấy chứng nhận đăng ký kinh doanh',allowedDocIds),
    pharmaEligibility:validateLicense(lic.pharmaEligibility,'Giấy chứng nhận đủ điều kiện kinh doanh dược',allowedDocIds),
    gpp:validateLicense(lic.gpp,'Giấy chứng nhận GPP / GDP',allowedDocIds),
  };
  if(requireCore&&!licenses.businessReg.number&&!licenses.businessReg.files.length){
    throw new AccountError('Vui lòng nhập số Giấy chứng nhận đăng ký kinh doanh.');
  }
  const idCardFiles=validateDocRefs(raw.idCardFiles,allowedDocIds);
  const pharmacyPhotoFiles=validateDocRefs(raw.pharmacyPhotoFiles,allowedDocIds);
  const isComplete=Boolean(entityType&&businessName.length>=2&&legalRep.length>=2&&taxCode&&address.length>=5&&loc.provinceCode&&loc.wardCode&&(licenses.businessReg.number||licenses.businessReg.files.length));
  const today=new Date().toISOString().slice(0,10);
  return {
    entityType,
    businessName,
    legalRep,
    taxCode,
    ...loc,
    address,
    addressConfirmedAt:address?today:'',
    licenses,
    idCardFiles,
    pharmacyPhotoFiles,
    profileStatus:isComplete?'complete':'incomplete',
  };
}

export function validateInvoice(raw,{requireCore=false}={}){
  if(raw===undefined||raw===null){
    if(requireCore)throw new AccountError('Vui lòng nhập thông tin xuất hoá đơn.');
    return null;
  }
  if(typeof raw!=='object'||Array.isArray(raw))throw new AccountError('Thông tin xuất hoá đơn không hợp lệ.');
  const buyerFullName=clean(raw.buyerFullName).slice(0,100);
  const companyName=clean(raw.companyName).slice(0,180);
  const taxCode=normalizeTaxCode(raw.taxCode,false);
  const companyAddress=clean(raw.companyAddress).slice(0,300);
  const email=normalizeEmail(raw.email,false);
  const hasAny=Boolean(buyerFullName||companyName||taxCode||companyAddress||email);
  if(!hasAny&&!requireCore)return null;
  if(companyName.length<2)throw new AccountError('Tên công ty / Nhà thuốc / Quầy thuốc xuất hoá đơn cần từ 2 đến 180 ký tự.');
  if(!taxCode)throw new AccountError('Vui lòng nhập Mã số thuế xuất hoá đơn hợp lệ.');
  if(companyAddress.length<5)throw new AccountError('Địa chỉ xuất hoá đơn cần từ 5 đến 300 ký tự.');
  return {buyerFullName,companyName,taxCode,companyAddress,email};
}

export function validateShippingAddresses(rawList){
  if(rawList===undefined||rawList===null)return null;
  if(!Array.isArray(rawList)||!rawList.length||rawList.length>MAX_SHIPPING_ADDRESSES){
    throw new AccountError(`Danh sách địa chỉ giao hàng cần có từ 1 đến ${MAX_SHIPPING_ADDRESSES} địa chỉ.`);
  }
  const seen=new Set();
  const today=new Date().toISOString().slice(0,10);
  const out=rawList.map(item=>{
    if(!item||typeof item!=='object'||Array.isArray(item))throw new AccountError('Thông tin địa chỉ giao hàng không hợp lệ.');
    let id=clean(item.id);
    if(!/^[A-Za-z0-9_-]{3,40}$/.test(id)||seen.has(id))id='addr-'+randomHex(5);
    seen.add(id);
    const name=clean(item.name);
    if(name.length<2||name.length>80)throw new AccountError('Tên người nhận hàng cần từ 2 đến 80 ký tự.');
    const phone=normalizePhone(item.phone);
    const loc=resolveLocation(item.provinceCode,item.wardCode,'Địa chỉ giao hàng');
    const address=clean(item.address);
    if(address.length<5||address.length>200)throw new AccountError('Địa chỉ giao hàng cụ thể cần từ 5 đến 200 ký tự.');
    return {id,name,phone,...loc,address,isDefault:Boolean(item.isDefault),updatedAt:today};
  });
  let defaultIdx=out.findIndex(a=>a.isDefault);
  if(defaultIdx<0)defaultIdx=0;
  return out.map((a,idx)=>({...a,isDefault:idx===defaultIdx}));
}

function detectDocumentMagic(bytes){
  if(bytes.length>=5&&bytes[0]===0x25&&bytes[1]===0x50&&bytes[2]===0x44&&bytes[3]===0x46&&bytes[4]===0x2d){
    return {mime:'application/pdf',ext:'pdf',kind:'PDF'};
  }
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff){
    return {mime:'image/jpeg',ext:'jpg',kind:'IMG'};
  }
  if(bytes.length>=8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47&&bytes[4]===0x0d&&bytes[5]===0x0a&&bytes[6]===0x1a&&bytes[7]===0x0a){
    return {mime:'image/png',ext:'png',kind:'IMG'};
  }
  if(bytes.length>=12&&bytes[0]===0x52&&bytes[1]===0x49&&bytes[2]===0x46&&bytes[3]===0x46&&bytes[8]===0x57&&bytes[9]===0x45&&bytes[10]===0x42&&bytes[11]===0x50){
    return {mime:'image/webp',ext:'webp',kind:'IMG'};
  }
  return null;
}

function decodeBase64Bytes(raw){
  const str=typeof raw==='string'?raw.trim():'';
  const b64=str.startsWith('data:')?str.slice(str.indexOf(',')+1):str;
  if(!b64||b64.length>1400000)throw new AccountError('Tệp tải lên quá lớn (tối đa 900 KB mỗi tệp).');
  let binary;
  try{binary=atob(b64.replace(/\s+/g,''));}catch{throw new AccountError('Dữ liệu tệp không hợp lệ.');}
  const bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  if(!bytes.length||bytes.length>MAX_DOC_BYTES)throw new AccountError('Tệp tải lên phải từ 1 byte đến 900 KB.');
  return bytes;
}

function encodeBase64Bytes(bytes){
  let bin='';
  const chunk=0x8000;
  for(let i=0;i<bytes.length;i+=chunk){
    bin+=String.fromCharCode(...bytes.subarray(i,i+chunk));
  }
  return btoa(bin);
}

export function validateProfile(body,{allowedDocIds=null}={}){
  const name=clean(body.name);
  if(name.length<2||name.length>80)throw new AccountError('Họ tên cần từ 2 đến 80 ký tự.');
  const shippingAddresses=body.shippingAddresses!==undefined?validateShippingAddresses(body.shippingAddresses):null;
  const defaultShipping=shippingAddresses?.find(a=>a.isDefault)||shippingAddresses?.[0]||null;
  let loc,address;
  if(body.provinceCode!==undefined||body.wardCode!==undefined||body.address!==undefined){
    const provEntry=provinceByCode.get(String(body.provinceCode));
    const province=provEntry?.province;
    const ward=provEntry?.wardsByCode.get(String(body.wardCode));
    address=clean(body.address);
    if(!province||!ward)throw new AccountError('Vui lòng chọn tỉnh/thành phố và xã/phường tương ứng.');
    if(address.length<5||address.length>200)throw new AccountError('Địa chỉ cụ thể cần từ 5 đến 200 ký tự.');
    loc={provinceCode:province.code,province:province.name,wardCode:ward.code,ward:ward.name};
  }else if(defaultShipping){
    loc={provinceCode:defaultShipping.provinceCode,province:defaultShipping.province,wardCode:defaultShipping.wardCode,ward:defaultShipping.ward};
    address=defaultShipping.address;
  }else{
    throw new AccountError('Vui lòng chọn tỉnh/thành phố và xã/phường tương ứng.');
  }
  const birthDate=body.birthDate!==undefined?normalizeDateIso(body.birthDate,'Ngày sinh'):'';
  const business=body.business!==undefined?validateBusiness(body.business,{allowedDocIds}):undefined;
  const invoice=body.invoice!==undefined?validateInvoice(body.invoice):undefined;
  const result={name,...loc,address};
  if(birthDate)result.birthDate=birthDate;
  if(business!==undefined&&business!==null)result.business=business;
  if(invoice!==undefined&&invoice!==null)result.invoice=invoice;
  if(shippingAddresses)result.shippingAddresses=shippingAddresses;
  return result;
}
export function validatePassword(password){
  if(typeof password!=='string'||password.length<8||password.length>128)throw new AccountError('Mật khẩu cần từ 8 đến 128 ký tự.');
  return password;
}
export function passwordRecord(password){
  const salt=randomHex(16);
  return {algorithm:'scrypt-16384-8-5',salt,hash:hex(scrypt(encoder.encode(validatePassword(password)),encoder.encode(salt),options))};
}
export function verifyPassword(password,record){
  if(typeof password!=='string'||password.length>128||!record)return false;
  const actual=hex(scrypt(encoder.encode(password),encoder.encode(record.salt),options));
  let mismatch=actual.length^record.hash.length;
  for(let i=0;i<actual.length;i++)mismatch|=actual.charCodeAt(i)^(record.hash.charCodeAt(i)||0);
  return mismatch===0;
}

function defaultShippingFromUser(user){
  const p=user.profile||{};
  if(Array.isArray(p.shippingAddresses)&&p.shippingAddresses.length)return p.shippingAddresses;
  if(!p.provinceCode||!p.wardCode||!p.address)return [];
  return [{
    id:'default',
    name:p.name||'',
    phone:user.phone||'',
    provinceCode:p.provinceCode,
    province:p.province||'',
    wardCode:p.wardCode,
    ward:p.ward||'',
    address:p.address,
    isDefault:true,
    updatedAt:user.createdAt?new Date(user.createdAt).toISOString().slice(0,10):'',
  }];
}

export function normalizeReferral(body){
  const src=body?.referral&&typeof body.referral==='object'&&!Array.isArray(body.referral)?body.referral:null;
  const rawCode=clean(src?.referCode??body?.referCode??'').toUpperCase();
  if(!rawCode||!/^[A-Z0-9_-]{4,32}$/.test(rawCode))return null;
  return {
    referCode:rawCode,
    utmSource:clean(src?.utmSource??body?.utmSource??'').slice(0,80),
    utmMedium:clean(src?.utmMedium??body?.utmMedium??'').slice(0,80),
    utmCampaign:clean(src?.utmCampaign??body?.utmCampaign??'').slice(0,80),
    utmTerm:clean(src?.utmTerm??body?.utmTerm??'').slice(0,40),
    registeredAt:new Date().toISOString(),
  };
}

const publicProfile=user=>({
  id:user.id,
  phone:user.phone,
  email:user.email||'',
  ...user.profile,
  shippingAddresses:defaultShippingFromUser(user),
  ...(user.admin?.reviewStatus?{reviewStatus:user.admin.reviewStatus}:{}),
  ...(user.referral?.referCode?{referCode:user.referral.referCode}:{}),
});

const normalizeSourceSite=raw=>{
  const s=clean(raw).toLowerCase();
  return s==='thuocre.vn'||s==='thuocre'?'thuocre.vn':'antinpharma.vn';
};

const adminCustomerView=user=>({
  id:user.id,
  phone:user.phone,
  email:user.email||'',
  sourceSite:user.sourceSite||'antinpharma.vn',
  lastLoginSite:user.lastLoginSite||user.sourceSite||'antinpharma.vn',
  createdAt:user.createdAt?new Date(user.createdAt).toISOString():null,
  ...(user.referral?{referral:user.referral}:{}),
  profile:{
    ...(user.profile||{}),
    shippingAddresses:defaultShippingFromUser(user),
  },
  admin:{
    misaCode:user.admin?.misaCode||'',
    reviewStatus:user.admin?.reviewStatus||'pending',
    reviewNote:user.admin?.reviewNote||'',
    reviewedAt:user.admin?.reviewedAt||null,
  },
});

const VALID_REVIEW_STATUSES=new Set(['pending','approved','needs_info']);

export class CustomerAccounts{
  constructor(state){
    this.state=state;
    this.alarmSet=false;
    this.sessionRates=new Map();
  }
  async ensureAlarm(now=Date.now()){
    if(this.alarmSet)return;
    if(!await this.state.storage.getAlarm())await this.state.storage.setAlarm(now+DAY);
    this.alarmSet=true;
  }
  checkSessionRate(client){
    const now=Date.now();
    const prev=this.sessionRates.get(client);
    const record=prev&&prev.until>now?prev:{count:0,until:now+60000};
    if(record.count>=100)throw new AccountError('Bạn đã thử nhiều lần. Vui lòng chờ ít phút rồi thử lại.',429);
    record.count++;
    this.sessionRates.set(client,record);
    if(this.sessionRates.size>1000){
      for(const [k,v] of this.sessionRates)if(v.until<=now)this.sessionRates.delete(k);
    }
  }
  async fetch(request){
    // Read-only /auth/me skips blockConcurrencyWhile and in-storage rate writes so
    // session checks on /prices, /orders, and page loads never queue behind scrypt logins.
    const path=new URL(request.url).pathname;
    if(path==='/auth/me'){
      try{
        const client=request.headers.get('X-Client-Key')||'unknown';
        this.checkSessionRate(client);
        const {user,session}=await this.session(request);
        return json({ok:true,profile:publicProfile(user),expiresAt:session.expiresAt});
      }catch(error){
        return json({error:error instanceof AccountError?error.message:'Dịch vụ tài khoản tạm thời chưa sẵn sàng.'},error instanceof AccountError?error.status:503);
      }
    }
    // Catch expected validation/auth errors inside the gate: a thrown callback
    // resets a real Durable Object and aborts the response.
    return this.state.blockConcurrencyWhile(async()=>{
      try{return await this.handle(request);}
      catch(error){return json({error:error instanceof AccountError?error.message:'Dịch vụ tài khoản tạm thời chưa sẵn sàng.'},error instanceof AccountError?error.status:503);}
    });
  }
  async rate(key,limit,windowMs){
    const now=Date.now(),storage=this.state.storage;
    const previous=await storage.get('rate:'+key);
    const record=previous&&previous.until>now?previous:{count:0,until:now+windowMs};
    if(record.count>=limit)throw new AccountError('Bạn đã thử nhiều lần. Vui lòng chờ ít phút rồi thử lại.',429);
    record.count++;await storage.put('rate:'+key,record);
    await this.ensureAlarm(now);
  }
  async session(request){
    const authorization=request.headers.get('Authorization')||'';
    if(!/^Bearer [a-f0-9]{64}$/.test(authorization))throw new AccountError('Vui lòng đăng nhập để tiếp tục.',401);
    const key='session:'+await digest(authorization.slice(7));
    const session=await this.state.storage.get(key);
    if(!session||session.expiresAt<=Date.now())throw new AccountError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',401);
    const user=await this.state.storage.get('user:'+session.userId);
    if(!user)throw new AccountError('Phiên đăng nhập không còn hiệu lực.',401);
    return {user,key,session};
  }
  async createSession(user){
    const token=randomHex(32),key='session:'+await digest(token),expiresAt=Date.now()+8*HOUR;
    const sessions=user.sessions||[];
    const evicted=[];
    while(sessions.length>=5)evicted.push(sessions.shift());
    if(evicted.length)await this.state.storage.delete(evicted);
    sessions.push(key);user.sessions=sessions;
    await Promise.all([
      this.state.storage.put('user:'+user.id,user),
      this.state.storage.put(key,{userId:user.id,expiresAt}),
    ]);
    await this.ensureAlarm();
    return {ok:true,token,expiresAt,profile:publicProfile(user)};
  }
  async revoke(user){
    if(user.sessions?.length)await this.state.storage.delete(user.sessions);
    user.sessions=[];
  }
  async findUserByIdentifier(identifier){
    const key=`${identifier.kind}:${await digest(identifier.value)}`;
    const id=await this.state.storage.get(key);
    return id?await this.state.storage.get('user:'+id):null;
  }
  async listUserDocIds(userId){
    const prefix=`doc:${userId}:`;
    const rows=await this.state.storage.list({prefix,limit:MAX_TOTAL_DOCS+5});
    return new Set([...rows.keys()].map(k=>k.slice(prefix.length)));
  }
  async deleteAllUserDocs(userId){
    const prefix=`doc:${userId}:`;
    const rows=await this.state.storage.list({prefix,limit:100});
    const keys=[...rows.keys()];
    if(keys.length)await this.state.storage.delete(keys);
  }
  async handle(request){
    const path=new URL(request.url).pathname,body=await request.json(),storage=this.state.storage;
    const client=request.headers.get('X-Client-Key')||'unknown';
    if(path==='/internal/admin/customers/list'){
      const limit=Math.min(2000,Math.max(1,Number.parseInt(body?.limit,10)||300));
      const customers=[];
      let startAfter;
      do{
        const rows=await storage.list({prefix:'user:',limit:200,...(startAfter?{startAfter}:{})});
        for(const [,user] of rows){
          if(user?.id)customers.push(adminCustomerView(user));
        }
        startAfter=rows.size===200?[...rows.keys()].at(-1):null;
      }while(startAfter&&customers.length<2000);
      customers.sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||''));
      return json({ok:true,total:customers.length,customers:customers.slice(0,limit)});
    }
    if(path==='/internal/admin/customers/review'){
      const customerId=clean(body?.customerId);
      if(!customerId||customerId.length>80)throw new AccountError('Thiếu mã khách hàng hợp lệ.');
      const user=await storage.get('user:'+customerId);
      if(!user)throw new AccountError('Không tìm thấy khách hàng.',404);
      const misaCode=clean(body?.misaCode).replace(/\s+/g,'').toUpperCase();
      if(misaCode&&!/^[A-Z0-9._-]{1,30}$/.test(misaCode)){
        throw new AccountError('Mã khách hàng MISA chỉ gồm chữ không dấu, số và ký tự . _ - (tối đa 30 ký tự).');
      }
      const reviewStatus=clean(body?.reviewStatus||'pending');
      if(!VALID_REVIEW_STATUSES.has(reviewStatus))throw new AccountError('Trạng thái duyệt hồ sơ không hợp lệ.');
      const reviewNote=clean(body?.reviewNote).slice(0,300);
      user.admin={
        misaCode,
        reviewStatus,
        reviewNote,
        reviewedAt:new Date().toISOString(),
      };
      await storage.put('user:'+user.id,user);
      return json({ok:true,customer:adminCustomerView(user)});
    }
    if(path==='/internal/admin/customers/doc'){
      const customerId=clean(body?.customerId);
      const docId=clean(body?.docId);
      if(!customerId||customerId.length>80||!/^[a-f0-9]{24}$/.test(docId)){
        throw new AccountError('Mã khách hàng hoặc mã tệp không hợp lệ.');
      }
      const doc=await storage.get(`doc:${customerId}:${docId}`);
      if(!doc?.bytes||!doc?.mime)throw new AccountError('Không tìm thấy tệp hồ sơ.',404);
      const bytes=doc.bytes instanceof Uint8Array?doc.bytes:new Uint8Array(doc.bytes);
      return json({
        ok:true,
        doc:{
          id:doc.id,
          name:doc.name,
          mime:doc.mime,
          kind:doc.kind,
          size:doc.size,
          dataUrl:`data:${doc.mime};base64,${encodeBase64Bytes(bytes)}`,
        },
      });
    }
    if(path==='/auth/reset/abort'){
      if(typeof body.userId==='string'&&body.userId)await storage.delete('reset:'+body.userId);
      return json({ok:true});
    }
    if(path==='/auth/reset/request'){
      await this.rate('reset-ip:'+client,5,15*60000);
      const identifier=normalizeIdentifier(body.identifier??body.phone??body.email);
      const idHash=await digest(identifier.kind+':'+identifier.value);
      await this.rate('reset-id:'+idHash,3,15*60000);
      const now=Date.now();
      const cdKey='reset-cd:'+idHash;
      const cd=await storage.get(cdKey);
      if(cd&&cd.until>now)throw new AccountError('Bạn vừa yêu cầu mã đặt lại mật khẩu. Vui lòng chờ 1 phút rồi thử lại.',429);
      await storage.put(cdKey,{until:now+60000});
      await this.ensureAlarm(now);
      const user=await this.findUserByIdentifier(identifier);
      if(!user)return json({ok:true,found:false});
      const code=randomResetCode();
      const salt=randomHex(16);
      const codeHash=await digest(salt+':'+code);
      await storage.put('reset:'+user.id,{salt,codeHash,expiresAt:now+15*60000,attempts:0,createdAt:now});
      await this.ensureAlarm(now);
      return json({ok:true,found:true,userId:user.id,code,user:{name:user.profile?.name||'',phone:user.phone,email:user.email||''}});
    }
    if(path==='/auth/reset/confirm'){
      await this.rate('reset-confirm:'+client,10,15*60000);
      const identifier=normalizeIdentifier(body.identifier??body.phone??body.email);
      const idHash=await digest(identifier.kind+':'+identifier.value);
      await this.rate('reset-confirm-id:'+idHash,10,15*60000);
      const code=clean(body.code).replace(/\s+/g,'');
      if(!/^\d{6}$/.test(code))throw new AccountError('Mã xác nhận cần gồm đúng 6 chữ số.');
      validatePassword(body.password);
      if(body.password!==body.confirmPassword)throw new AccountError('Mật khẩu nhập lại chưa trùng khớp.');
      const user=await this.findUserByIdentifier(identifier);
      const invalidMsg='Mã xác nhận chưa đúng hoặc đã hết hạn. Vui lòng kiểm tra lại hoặc gửi yêu cầu mã mới.';
      if(!user)throw new AccountError(invalidMsg,400);
      const resetKey='reset:'+user.id;
      const record=await storage.get(resetKey);
      if(!record||record.expiresAt<=Date.now()){
        if(record)await storage.delete(resetKey);
        throw new AccountError(invalidMsg,400);
      }
      const actualHash=await digest(record.salt+':'+code);
      if(!sameHex(actualHash,record.codeHash)){
        const attempts=(record.attempts||0)+1;
        if(attempts>=5)await storage.delete(resetKey);
        else await storage.put(resetKey,{...record,attempts});
        throw new AccountError(attempts>=5?'Bạn đã nhập sai mã quá nhiều lần. Vui lòng gửi yêu cầu mã mới.':invalidMsg,400);
      }
      await storage.delete(resetKey);
      user.password=passwordRecord(body.password);
      await this.revoke(user);
      return json(await this.createSession(user));
    }
    if(path==='/auth/register'||path==='/auth/login'){
      await this.rate('entry:'+client,20,15*60000);
      const sourceSite=normalizeSourceSite(request.headers.get('X-Source-Site'));
      if(path==='/auth/register'){
        const phone=normalizePhone(body.phone),phoneKey='phone:'+await digest(phone);
        await this.rate('phone:'+await digest(phone),10,15*60000);
        await this.rate('register:'+client,5,DAY);
        const email=normalizeEmail(body.email,false);
        const emailKey=email?'email:'+await digest(email):'';
        const profile=validateProfile(body,{allowedDocIds:new Set()});
        if(!profile.shippingAddresses){
          profile.shippingAddresses=[{
            id:'default',
            name:profile.name,
            phone,
            provinceCode:profile.provinceCode,
            province:profile.province,
            wardCode:profile.wardCode,
            ward:profile.ward,
            address:profile.address,
            isDefault:true,
            updatedAt:new Date().toISOString().slice(0,10),
          }];
        }
        validatePassword(body.password);
        if(body.password!==body.confirmPassword)throw new AccountError('Mật khẩu nhập lại chưa trùng khớp.');
        if(body.consent!==true)throw new AccountError('Vui lòng đồng ý lưu thông tin để tạo tài khoản.');
        const [existingPhone,existingEmail]=await Promise.all([
          storage.get(phoneKey),
          emailKey?storage.get(emailKey):Promise.resolve(null),
        ]);
        if(existingPhone)throw new AccountError('Không thể đăng ký số điện thoại này. Hãy thử đăng nhập hoặc bấm Quên mật khẩu.',409);
        if(existingEmail)throw new AccountError('Email này đã được dùng cho tài khoản khác. Hãy thử đăng nhập hoặc dùng email khác.',409);
        const referral=normalizeReferral(body);
        const user={id:crypto.randomUUID(),phone,...(email?{email}:{}),...(sourceSite!=='antinpharma.vn'?{sourceSite,lastLoginSite:sourceSite}:{}),...(referral?{referral}:{}),profile,password:passwordRecord(body.password),createdAt:Date.now(),sessions:[]};
        // Serialize uniqueness check + writes in the Durable Object.
        await Promise.all([
          storage.put('user:'+user.id,user),
          storage.put(phoneKey,user.id),
          ...(emailKey?[storage.put(emailKey,user.id)]:[]),
        ]);
        return json(await this.createSession(user),201);
      }
      const identifier=normalizeIdentifier(body.identifier??body.phone??body.email);
      await this.rate('id:'+await digest(identifier.kind+':'+identifier.value),10,15*60000);
      const user=await this.findUserByIdentifier(identifier);
      // A fixed dummy record gives unknown accounts the same password hashing work.
      const record=user?.password||{salt:'00000000000000000000000000000000',hash:'0'.repeat(64)};
      const valid=verifyPassword(body.password,record);
      if(!valid||!user)throw new AccountError('Số điện thoại/email hoặc mật khẩu chưa đúng.',401);
      if(sourceSite==='thuocre.vn'||user.lastLoginSite){
        user.lastLoginSite=sourceSite;
      }
      return json(await this.createSession(user));
    }
    this.checkSessionRate(client);
    const {user,key,session}=await this.session(request);
    if(path==='/auth/me')return json({ok:true,profile:publicProfile(user),expiresAt:session.expiresAt});
    if(path==='/auth/logout'){
      user.sessions=user.sessions.filter(value=>value!==key);
      await Promise.all([storage.delete(key),storage.put('user:'+user.id,user)]);
      return json({ok:true});
    }
    if(path==='/auth/doc/upload'){
      await this.rate('doc-upload:'+user.id,30,15*60000);
      const slot=clean(body.slot);
      if(!DOC_SLOTS.has(slot))throw new AccountError('Loại hồ sơ tải lên không hợp lệ.');
      const existingIds=await this.listUserDocIds(user.id);
      if(existingIds.size>=MAX_TOTAL_DOCS)throw new AccountError(`Mỗi tài khoản lưu tối đa ${MAX_TOTAL_DOCS} tệp hồ sơ. Vui lòng xóa tệp cũ trước khi tải mới.`);
      const bytes=decodeBase64Bytes(body.dataBase64);
      const detected=detectDocumentMagic(bytes);
      if(!detected)throw new AccountError('Chỉ hỗ trợ định dạng PDF, JPG, PNG hoặc WebP.');
      if((slot==='idCard'||slot==='pharmacyPhotos')&&detected.kind!=='IMG'){
        throw new AccountError('Mục này chỉ nhận tệp ảnh (PNG, JPG, WebP).');
      }
      const rawName=clean(body.filename).replace(/[\\/:*?"<>|]/g,'').slice(0,100);
      const name=rawName||`${slot}.${detected.ext}`;
      const id=randomHex(12);
      const createdAt=new Date().toISOString();
      await storage.put(`doc:${user.id}:${id}`,{id,slot,name,mime:detected.mime,kind:detected.kind,ext:detected.ext,size:bytes.byteLength,bytes,createdAt});
      return json({ok:true,doc:{id,slot,name,mime:detected.mime,kind:detected.kind,size:bytes.byteLength,createdAt}},201);
    }
    if(path==='/auth/doc/get'){
      await this.rate('doc-get:'+user.id,60,15*60000);
      const id=clean(body.id);
      if(!/^[a-f0-9]{24}$/.test(id))throw new AccountError('Mã tệp không hợp lệ.');
      const doc=await storage.get(`doc:${user.id}:${id}`);
      if(!doc?.bytes||!doc?.mime)throw new AccountError('Không tìm thấy tệp hồ sơ.',404);
      const bytes=doc.bytes instanceof Uint8Array?doc.bytes:new Uint8Array(doc.bytes);
      return json({
        ok:true,
        doc:{
          id:doc.id,
          name:doc.name,
          mime:doc.mime,
          kind:doc.kind,
          size:doc.size,
          dataUrl:`data:${doc.mime};base64,${encodeBase64Bytes(bytes)}`,
        },
      });
    }
    if(path==='/auth/doc/delete'){
      await this.rate('doc-del:'+user.id,40,15*60000);
      const id=clean(body.id);
      if(!/^[a-f0-9]{24}$/.test(id))throw new AccountError('Mã tệp không hợp lệ.');
      await storage.delete(`doc:${user.id}:${id}`);
      if(user.profile?.business){
        const b=user.profile.business;
        const drop=arr=>Array.isArray(arr)?arr.filter(f=>f?.id!==id):[];
        if(b.licenses){
          if(b.licenses.businessReg)b.licenses.businessReg.files=drop(b.licenses.businessReg.files);
          if(b.licenses.pharmaEligibility)b.licenses.pharmaEligibility.files=drop(b.licenses.pharmaEligibility.files);
          if(b.licenses.gpp)b.licenses.gpp.files=drop(b.licenses.gpp.files);
        }
        b.idCardFiles=drop(b.idCardFiles);
        b.pharmacyPhotoFiles=drop(b.pharmacyPhotoFiles);
        await storage.put('user:'+user.id,user);
      }
      return json({ok:true,profile:publicProfile(user)});
    }
    if(path==='/auth/profile'){
      await this.rate('profile:'+user.id,20,15*60000);
      const section=clean(body.section);
      const prev=user.profile||{};
      const updateEmail=async()=>{
        if(body.email===undefined)return;
        const nextEmail=normalizeEmail(body.email,false);
        const prevEmail=user.email||'';
        if(nextEmail!==prevEmail){
          const nextKey=nextEmail?'email:'+await digest(nextEmail):'';
          if(nextKey){
            const ownerId=await storage.get(nextKey);
            if(ownerId&&ownerId!==user.id)throw new AccountError('Email này đã được dùng cho tài khoản khác.',409);
          }
          if(prevEmail)await storage.delete('email:'+await digest(prevEmail));
          if(nextKey)await storage.put(nextKey,user.id);
          if(nextEmail)user.email=nextEmail; else delete user.email;
        }
      };
      if(section==='account'){
        const name=clean(body.name);
        if(name.length<2||name.length>80)throw new AccountError('Họ tên cần từ 2 đến 80 ký tự.');
        const birthDate=body.birthDate!==undefined?normalizeDateIso(body.birthDate,'Ngày sinh'):(prev.birthDate||'');
        await updateEmail();
        user.profile={...prev,name,...(birthDate?{birthDate}:{})};
        if(!birthDate)delete user.profile.birthDate;
        await storage.put('user:'+user.id,user);
        return json({ok:true,profile:publicProfile(user)});
      }
      if(section==='business'){
        const allowedDocIds=await this.listUserDocIds(user.id);
        const nextBusiness=validateBusiness(body.business,{requireCore:true,allowedDocIds});
        user.profile={...prev,business:nextBusiness};
        await storage.put('user:'+user.id,user);
        return json({ok:true,profile:publicProfile(user)});
      }
      if(section==='invoice'){
        const nextInvoice=validateInvoice(body.invoice,{requireCore:true});
        user.profile={...prev,invoice:nextInvoice};
        await storage.put('user:'+user.id,user);
        return json({ok:true,profile:publicProfile(user)});
      }
      if(section==='shipping'){
        const nextList=validateShippingAddresses(body.shippingAddresses);
        const def=nextList.find(a=>a.isDefault)||nextList[0];
        user.profile={
          ...prev,
          provinceCode:def.provinceCode,
          province:def.province,
          wardCode:def.wardCode,
          ward:def.ward,
          address:def.address,
          shippingAddresses:nextList,
        };
        await storage.put('user:'+user.id,user);
        return json({ok:true,profile:publicProfile(user)});
      }
      // Full profile update (backward-compatible)
      const allowedDocIds=body.business!==undefined?await this.listUserDocIds(user.id):null;
      const nextProfile=validateProfile(body,{allowedDocIds});
      if(body.business===undefined&&prev.business)nextProfile.business=prev.business;
      if(body.invoice===undefined&&prev.invoice)nextProfile.invoice=prev.invoice;
      if(body.birthDate===undefined&&prev.birthDate)nextProfile.birthDate=prev.birthDate;
      if(body.shippingAddresses===undefined){
        const prevList=defaultShippingFromUser(user);
        if(prevList.length){
          const defIdx=Math.max(0,prevList.findIndex(a=>a.isDefault));
          prevList[defIdx]={
            ...prevList[defIdx],
            name:nextProfile.name,
            provinceCode:nextProfile.provinceCode,
            province:nextProfile.province,
            wardCode:nextProfile.wardCode,
            ward:nextProfile.ward,
            address:nextProfile.address,
            isDefault:true,
            updatedAt:new Date().toISOString().slice(0,10),
          };
          nextProfile.shippingAddresses=prevList;
        }
      }
      await updateEmail();
      user.profile=nextProfile;
      await storage.put('user:'+user.id,user);
      return json({ok:true,profile:publicProfile(user)});
    }
    if(path==='/auth/password'||path==='/auth/delete'){
      await this.rate('password:'+user.id,5,15*60000);
      if(!verifyPassword(body.currentPassword,user.password))throw new AccountError('Mật khẩu hiện tại chưa đúng.',403);
      if(path==='/auth/delete'){
        await this.revoke(user);
        const keysToDelete=['user:'+user.id,'phone:'+await digest(user.phone),'reset:'+user.id];
        if(user.email)keysToDelete.push('email:'+await digest(user.email));
        await Promise.all([storage.delete(keysToDelete),this.deleteAllUserDocs(user.id)]);
        return json({ok:true});
      }
      validatePassword(body.password);
      if(body.password!==body.confirmPassword)throw new AccountError('Mật khẩu nhập lại chưa trùng khớp.');
      user.password=passwordRecord(body.password);await this.revoke(user);
      return json(await this.createSession(user));
    }
    throw new AccountError('Không tìm thấy chức năng tài khoản.',404);
  }
  async alarm(){
    const now=Date.now();
    this.alarmSet=false;
    for(const [k,v] of this.sessionRates)if(v.until<=now)this.sessionRates.delete(k);
    for(const prefix of ['session:','rate:','reset:','reset-cd:']){
      let startAfter;
      do{
        const rows=await this.state.storage.list({prefix,limit:500,...(startAfter?{startAfter}:{})});
        const keys=[...rows].filter(([,v])=>(v.expiresAt||v.until)<=now).map(([key])=>key);
        if(keys.length)await this.state.storage.delete(keys);
        startAfter=rows.size===500?[...rows.keys()].at(-1):null;
      }while(startAfter);
    }
    await this.state.storage.setAlarm(now+DAY);
    this.alarmSet=true;
  }
}
