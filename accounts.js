/* Customer B2B pharmaceutical profiles stay on the server. On antinpharma.vn, sessions use HttpOnly Secure SameSite=Lax cookies on api.antinpharma.vn; cross-site mirrors fall back to Bearer tokens. */
(()=>{
  const legacyKey='antin-account-session-v1',hintKey='antin-account-hint-v2',referralKey='antin-referral-v1',dialog=document.getElementById('accountDialog');
  const REFERRAL_TTL_MS=30*24*3600*1000;
  let openedViaReferralLink=false,referralFieldTouched=false;

  function readStoredReferral(){
    try{
      const raw=localStorage.getItem(referralKey);
      if(!raw)return null;
      const parsed=JSON.parse(raw);
      if(!parsed||typeof parsed.referCode!=='string'||!/^[A-Za-z0-9_-]{4,32}$/.test(parsed.referCode))return null;
      if(Number.isFinite(parsed.capturedAt)&&Date.now()-parsed.capturedAt>REFERRAL_TTL_MS){
        localStorage.removeItem(referralKey);
        return null;
      }
      return parsed;
    }catch{return null;}
  }
  function captureUrlReferral(){
    try{
      const params=new URLSearchParams(location.search);
      const rawCode=(params.get('referCode')||params.get('ref')||'').trim().toUpperCase();
      if(!/^[A-Z0-9_-]{4,32}$/.test(rawCode))return;
      openedViaReferralLink=true;
      const payload={
        referCode:rawCode,
        utmSource:(params.get('utm_source')||'').trim().slice(0,80),
        utmMedium:(params.get('utm_medium')||'').trim().slice(0,80),
        utmCampaign:(params.get('utm_campaign')||'').trim().slice(0,80),
        utmTerm:(params.get('utm_term')||'').trim().slice(0,40),
        capturedAt:Date.now(),
      };
      try{localStorage.setItem(referralKey,JSON.stringify(payload));}catch{}
    }catch{}
  }
  function clearStoredReferral(){
    try{localStorage.removeItem(referralKey);}catch{}
    if(location.search&&typeof history?.replaceState==='function'){
      try{
        const url=new URL(location.href);
        let changed=false;
        for(const k of ['referCode','ref','utm_source','utm_medium','utm_campaign','utm_term']){
          if(url.searchParams.has(k)){url.searchParams.delete(k);changed=true;}
        }
        if(changed)history.replaceState(null,'',url.pathname+url.search+url.hash);
      }catch{}
    }
  }
  function updateReferralBanner(){
    const input=document.getElementById('registerReferCode');
    const banner=document.getElementById('registerReferralBanner');
    if(!banner)return;
    const code=(input?.value||'').trim().toUpperCase();
    if(code&&/^[A-Z0-9_-]{4,32}$/.test(code)){
      banner.textContent=`✓ Đăng ký với mã giới thiệu: ${code}`;
      banner.hidden=false;
    }else{
      banner.hidden=true;
    }
  }
  function applyReferralToRegisterForm(){
    const stored=readStoredReferral();
    const input=document.getElementById('registerReferCode');
    if(input&&stored?.referCode&&!referralFieldTouched&&!input.value.trim()){
      input.value=stored.referCode;
    }
    updateReferralBanner();
  }
  captureUrlReferral();
  const feedback=document.getElementById('accountFeedback');
  const apiBase=new URL(window.ANTIN_CONFIG.ORDER_API_URL).origin;
  const cookieMode=(()=>{
    try{
      const apiHost=new URL(apiBase).hostname.toLowerCase();
      const pageHost=location.hostname.toLowerCase();
      return location.protocol==='https:' && apiHost==='api.antinpharma.vn' &&
        (pageHost==='antinpharma.vn' || pageHost.endsWith('.antinpharma.vn'));
    }catch{return false;}
  })();

  /* Shared explicit Cloudflare Turnstile helper for accounts & feedback forms. */
  const turnstileWidgets=new Map();
  function turnstileSitekey(){return String(window.ANTIN_CONFIG?.TURNSTILE_SITEKEY||'').trim();}
  function mountTurnstile(containerId,action){
    const sitekey=turnstileSitekey();
    if(!sitekey)return;
    const container=document.getElementById(containerId);
    if(!container)return;
    const existing=turnstileWidgets.get(containerId);
    if(existing?.widgetId!==undefined)return;
    const entry=existing||{action,token:'',widgetId:undefined,waiting:false};
    turnstileWidgets.set(containerId,entry);
    if(entry.waiting)return;
    entry.waiting=true;
    let tries=0;
    const tryRender=()=>{
      if(entry.widgetId!==undefined){entry.waiting=false;return;}
      if(window.turnstile&&typeof window.turnstile.render==='function'){
        entry.waiting=false;
        container.replaceChildren();
        try{
          entry.widgetId=window.turnstile.render(container,{
            sitekey,action,theme:'light',language:'vi',
            callback:value=>{entry.token=String(value||'');},
            'expired-callback':()=>{entry.token='';},
            'error-callback':()=>{entry.token='';},
          });
        }catch{}
        return;
      }
      if(++tries<40)setTimeout(tryRender,200);
      else entry.waiting=false;
    };
    tryRender();
  }
  function getTurnstileToken(containerId){
    const entry=turnstileWidgets.get(containerId);
    if(!entry)return '';
    if(entry.token)return entry.token;
    if(entry.widgetId!==undefined&&window.turnstile&&typeof window.turnstile.getResponse==='function'){
      try{return String(window.turnstile.getResponse(entry.widgetId)||'');}catch{}
    }
    return '';
  }
  function resetTurnstile(containerId){
    const entry=turnstileWidgets.get(containerId);
    if(!entry)return;
    entry.token='';
    if(entry.widgetId!==undefined&&window.turnstile&&typeof window.turnstile.reset==='function'){
      try{window.turnstile.reset(entry.widgetId);}catch{}
    }
  }
  window.AntinTurnstile={enabled:()=>Boolean(turnstileSitekey()),mount:mountTurnstile,getToken:getTurnstileToken,reset:resetTurnstile};

  const DOC_SLOTS=['businessReg','pharmaEligibility','gpp','idCard','pharmacyPhotos'];
  const IMAGE_ONLY_SLOTS=new Set(['idCard','pharmacyPhotos']);
  const MAX_DOCS_PER_SLOT=3;
  const MAX_DOC_BYTES=900*1024;
  const LEGACY_ISSUE_PLACES=[
    'Tỉnh Quảng Nam','Tỉnh Bình Dương','Tỉnh Bà Rịa - Vũng Tàu','Tỉnh Bình Phước','Tỉnh Bình Định',
    'Tỉnh Phú Yên','Tỉnh Kon Tum','Tỉnh Bình Thuận','Tỉnh Ninh Thuận','Tỉnh Long An','Tỉnh Tiền Giang',
    'Tỉnh Bến Tre','Tỉnh Trà Vinh','Tỉnh Sóc Trăng','Tỉnh Bạc Liêu','Tỉnh Hậu Giang','Tỉnh Kiên Giang',
    'Tỉnh Nam Định','Tỉnh Thái Bình','Tỉnh Hà Nam','Tỉnh Hải Dương','Tỉnh Vĩnh Phúc','Tỉnh Hòa Bình',
    'Tỉnh Bắc Kạn','Tỉnh Hà Giang','Tỉnh Yên Bái','Tỉnh Bắc Giang','Tỉnh Quảng Bình','Tỉnh Đắk Nông'
  ];

  let token='',cookieSigned=false,profile=null,busy=false,locationData=null,locationPromise=null;
  let activeProfileTab='business';
  const regDocs=Object.fromEntries(DOC_SLOTS.map(s=>[s,[]]));
  const profDocs=Object.fromEntries(DOC_SLOTS.map(s=>[s,[]]));

  const $=id=>document.getElementById(id);
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtDateVi=iso=>{
    const m=String(iso||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m?`${m[3]}/${m[2]}/${m[1]}`:String(iso||'');
  };

  function readStoredToken(){
    if(cookieMode){
      try{localStorage.removeItem(legacyKey);}catch{}
      try{sessionStorage.removeItem(legacyKey);}catch{}
      return '';
    }
    try{const v=localStorage.getItem(legacyKey);if(v)return v;}catch{}
    try{
      const legacy=sessionStorage.getItem(legacyKey)||'';
      if(legacy){try{localStorage.setItem(legacyKey,legacy);sessionStorage.removeItem(legacyKey);}catch{}return legacy;}
    }catch{}
    return '';
  }
  function readCookieHint(){
    if(!cookieMode)return false;
    try{return localStorage.getItem(hintKey)==='1';}catch{return false;}
  }
  function saveSessionState(nextToken){
    if(cookieMode){
      token='';cookieSigned=true;
      try{localStorage.setItem(hintKey,'1');localStorage.removeItem(legacyKey);}catch{}
      try{sessionStorage.removeItem(legacyKey);}catch{}
      return;
    }
    token=nextToken||'';
    try{localStorage.setItem(legacyKey,token);try{sessionStorage.removeItem(legacyKey);}catch{}return;}catch{}
    try{sessionStorage.setItem(legacyKey,token);}catch{}
  }
  function clearStoredSession(){
    try{localStorage.removeItem(legacyKey);localStorage.removeItem(hintKey);}catch{}
    try{sessionStorage.removeItem(legacyKey);}catch{}
  }
  token=readStoredToken();
  cookieSigned=readCookieHint();

  const report=(message,error=false)=>{
    feedback.textContent=message;
    feedback.dataset.error=String(error);
    if(message&&dialog.open)feedback.scrollIntoView({block:'nearest'});
  };
  function emit(){
    const displayName=profile?.business?.businessName?.trim()||profile?.name?.trim()||'';
    $('accountLabel').textContent=displayName||'Đăng nhập';
    $('accountToggle').title=displayName?'Tài khoản: '+displayName:'Đăng nhập hoặc đăng ký';
    $('accountToggle').setAttribute('aria-label',displayName?'Tài khoản: '+displayName:'Tài khoản khách hàng');
    window.dispatchEvent(new CustomEvent('antin-account-changed',{detail:profile}));
  }
  function clear(){
    token='';cookieSigned=false;profile=null;clearStoredSession();
    dialog.querySelectorAll('form').forEach(form=>form.reset());
    for(const slot of DOC_SLOTS){regDocs[slot]=[];profDocs[slot]=[];renderDocList('reg',slot);renderDocList('prof',slot);}
    $('accountWelcome').textContent='';
    dialog.querySelectorAll('details').forEach(details=>details.open=false);
    emit();
  }
  function accept(data){
    if(data.authMode==='cookie'||cookieMode)saveSessionState('');
    else if(data.token)saveSessionState(data.token);
    if(data.profile)profile=data.profile;
    emit();
  }
  async function request(action,body={}){
    const sessionToken=token,wasCookie=cookieSigned,controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),25000);
    const payload=cookieMode&&['login','register','password','reset/confirm'].includes(action)?{...body,authMode:'cookie'}:body;
    try{
      const response=await fetch(apiBase+'/auth/'+action,{
        method:'POST',
        headers:{'Content-Type':'application/json',...(sessionToken?{Authorization:'Bearer '+sessionToken}:{})},
        body:JSON.stringify(payload),
        credentials:cookieMode?'include':'omit',
        redirect:'error',
        signal:controller.signal
      });
      const result=await response.json().catch(()=>({}));
      if(!response.ok||!result.ok){
        if(response.status===401&&!['login','register','reset/request','reset/confirm'].includes(action)&&(token===sessionToken&&cookieSigned===wasCookie))clear();
        const error=new Error(result.error||'Chưa thực hiện được yêu cầu. Vui lòng thử lại.');error.status=response.status;throw error;
      }
      return result;
    }finally{clearTimeout(timeout);}
  }

  /* Locations helper for all 4 province/ward pairs */
  const LOC_PAIRS=[
    ['regBizProvince','regBizWard'],
    ['registerProvince','registerWard'],
    ['profBizProvince','profBizWard'],
    ['shipEditProvince','shipEditWard'],
  ];
  function addOptions(select,rows,placeholder){
    if(!select)return;
    select.replaceChildren(new Option(placeholder,''),...rows.map(row=>new Option(row.name,row.code)));
  }
  function fillWards(provId,wardId,code=''){
    const provEl=$(provId),wardEl=$(wardId);
    if(!provEl||!wardEl)return;
    const province=locationData?.provinces.find(p=>p.code===provEl.value);
    addOptions(wardEl,province?.wards||[],province?'Chọn phường/xã':'Chọn tỉnh/thành phố trước');
    wardEl.disabled=!province;
    wardEl.value=code||'';
  }
  async function locations(){
    if(locationData)return locationData;
    if(!locationPromise){
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
      locationPromise=fetch('data/locations.json?v=20260923',{signal:controller.signal})
      .then(async response=>{if(!response.ok)throw new Error();return response.json();})
      .then(data=>{
        locationData=data;
        for(const [provId] of LOC_PAIRS)addOptions($(provId),data.provinces,'Chọn tỉnh/thành phố');
        const dl=$('issuePlaceDatalist');
        if(dl){
          const names=[...new Set([...data.provinces.map(p=>p.name),...LEGACY_ISSUE_PLACES])];
          dl.innerHTML=names.map(n=>`<option value="${esc(n)}">`).join('');
        }
        return data;
      })
      .catch(()=>{locationPromise=null;throw new Error('Chưa tải được danh sách tỉnh/thành phố. Vui lòng đóng và mở lại cửa sổ tài khoản.');})
      .finally(()=>clearTimeout(timeout));
    }
    return locationPromise;
  }

  /* Client-side file preparation (compress images to WebP <= 1400px; keep PDFs <= 900KB) */
  function readFileAsDataUrl(file){
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result||''));
      reader.onerror=()=>reject(new Error('Không đọc được tệp từ máy.'));
      reader.readAsDataURL(file);
    });
  }
  async function prepareDocPayload(file,slot){
    const name=String(file.name||'ho-so').slice(0,100);
    const isPdf=file.type==='application/pdf'||/\.pdf$/i.test(name);
    if(isPdf){
      if(IMAGE_ONLY_SLOTS.has(slot))throw new Error('Mục này chỉ hỗ trợ ảnh PNG, JPG hoặc WebP.');
      if(file.size>MAX_DOC_BYTES)throw new Error(`Tệp PDF "${name}" vượt quá 900 KB. Vui lòng nén PDF nhỏ hơn rồi tải lại.`);
      const dataBase64=await readFileAsDataUrl(file);
      return {filename:name,dataBase64,kind:'PDF',size:file.size};
    }
    if(!/^image\/(jpeg|png|webp)$/i.test(file.type)&&!/\.(jpe?g|png|webp)$/i.test(name)){
      throw new Error(`Tệp "${name}" không đúng định dạng (chỉ nhận PDF, JPG, PNG, WebP).`);
    }
    const rawUrl=await readFileAsDataUrl(file);
    try{
      const img=await new Promise((resolve,reject)=>{
        const el=new Image();
        el.onload=()=>resolve(el);
        el.onerror=()=>reject(new Error('Không đọc được hình ảnh.'));
        el.src=rawUrl;
      });
      const maxDim=1400;
      const scale=Math.min(1,maxDim/Math.max(img.width||1,img.height||1));
      const w=Math.max(1,Math.round((img.width||1)*scale));
      const h=Math.max(1,Math.round((img.height||1)*scale));
      const canvas=document.createElement('canvas');
      canvas.width=w;canvas.height=h;
      canvas.getContext('2d').drawImage(img,0,0,w,h);
      let outUrl=canvas.toDataURL('image/webp',0.82);
      if(!outUrl.startsWith('data:image/webp'))outUrl=canvas.toDataURL('image/jpeg',0.82);
      const estSize=Math.round((outUrl.length-outUrl.indexOf(',')-1)*0.75);
      if(estSize>MAX_DOC_BYTES){
        outUrl=canvas.toDataURL('image/jpeg',0.66);
      }
      const finalSize=Math.round((outUrl.length-outUrl.indexOf(',')-1)*0.75);
      if(finalSize>MAX_DOC_BYTES)throw new Error(`Ảnh "${name}" vẫn lớn hơn 900 KB sau khi nén. Vui lòng chọn ảnh nhẹ hơn.`);
      const cleanName=name.replace(/\.(png|jpe?g|webp)$/i,'')+(outUrl.startsWith('data:image/webp')?'.webp':'.jpg');
      return {filename:cleanName,dataBase64:outUrl,kind:'IMG',size:finalSize};
    }catch(err){
      if(file.size<=MAX_DOC_BYTES)return {filename:name,dataBase64:rawUrl,kind:'IMG',size:file.size};
      throw err;
    }
  }

  function renderDocList(scope,slot){
    const box=dialog.querySelector(`[data-doc-list="${scope}:${slot}"]`);
    if(!box)return;
    const list=(scope==='reg'?regDocs:profDocs)[slot]||[];
    box.innerHTML=list.map((doc,idx)=>`
      <span class="doc-chip">
        <span class="doc-chip-tag ${doc.kind==='PDF'?'is-pdf':''}">${doc.kind==='PDF'?'PDF':'IMG'}</span>
        <button type="button" class="doc-chip-name" data-doc-preview="${scope}:${slot}:${idx}" title="${esc(doc.name)}">${esc(doc.name)}</button>
        <button type="button" class="doc-chip-del" data-doc-remove="${scope}:${slot}:${idx}" aria-label="Xóa tệp ${esc(doc.name)}">×</button>
      </span>`).join('');
  }

  async function handleDocFiles(scope,slot,fileList){
    const files=[...(fileList||[])];
    if(!files.length)return;
    const store=(scope==='reg'?regDocs:profDocs)[slot];
    if(store.length>=MAX_DOCS_PER_SLOT){
      report(`Mỗi mục chỉ lưu tối đa ${MAX_DOCS_PER_SLOT} tệp.`,true);
      return;
    }
    const allowed=files.slice(0,MAX_DOCS_PER_SLOT-store.length);
    if(scope==='reg'){
      for(const file of allowed){
        try{
          const prepared=await prepareDocPayload(file,slot);
          store.push({name:prepared.filename,kind:prepared.kind,size:prepared.size,dataBase64:prepared.dataBase64});
          renderDocList('reg',slot);
          report(`Đã đính kèm "${prepared.filename}" (sẽ tự động tải lên khi hoàn tất đăng ký).`);
        }catch(err){report(err.message||'Không thể đính kèm tệp.',true);}
      }
      return;
    }
    await run(async()=>{
      for(const file of allowed){
        const prepared=await prepareDocPayload(file,slot);
        const res=await request('doc/upload',{slot,filename:prepared.filename,dataBase64:prepared.dataBase64});
        store.push({id:res.doc.id,name:res.doc.name,kind:res.doc.kind,size:res.doc.size});
        renderDocList('prof',slot);
      }
      report('Đã tải tệp hồ sơ lên máy chủ. Hãy bấm "Cập nhật thông tin doanh nghiệp" để lưu hồ sơ.');
    });
  }

  /* Registration auto-sync helpers (Mục 1 -> Mục 2 & Mục 4) */
  function getRegBizFullAddress(){
    const addr=$('regBizAddress').value.trim();
    const provEl=$('regBizProvince'),wardEl=$('regBizWard');
    const wardText=wardEl.value?wardEl.selectedOptions[0]?.textContent||'':'';
    const provText=provEl.value?provEl.selectedOptions[0]?.textContent||'':'';
    return [addr,wardText,provText].filter(Boolean).join(', ');
  }
  function syncRegInvoiceFromBiz(){
    const same=$('regSameInvoice')?.checked;
    if(!same)return;
    $('regInvCompany').value=$('regBizName').value.trim();
    $('regInvTax').value=$('regTaxCode').value.trim();
    $('regInvAddress').value=getRegBizFullAddress();
    if(!$('regInvBuyer').value.trim()&&$('regLegalRep').value.trim())$('regInvBuyer').value=$('regLegalRep').value.trim();
  }
  function syncRegShippingFromBiz(){
    const same=$('regSameShipping')?.checked;
    if(!same)return;
    $('regShipName').value=$('registerName').value.trim()||$('regLegalRep').value.trim();
    $('regShipPhone').value=$('registerPhone').value.trim();
    const provCode=$('regBizProvince').value;
    const wardCode=$('regBizWard').value;
    if($('registerProvince').value!==provCode){
      $('registerProvince').value=provCode;
      fillWards('registerProvince','registerWard',wardCode);
    }else if($('registerWard').value!==wardCode){
      $('registerWard').value=wardCode;
    }
    $('registerAddress').value=$('regBizAddress').value.trim();
  }

  function buildBusinessPayload(prefix,docsMap){
    return {
      entityType:$(prefix+'EntityType').value.trim(),
      businessName:$(prefix+'BizName').value.trim(),
      legalRep:$(prefix+'LegalRep').value.trim(),
      taxCode:$(prefix+'TaxCode').value.trim(),
      provinceCode:$(prefix+'BizProvince').value,
      wardCode:$(prefix+'BizWard').value,
      address:$(prefix+'BizAddress').value.trim(),
      licenses:{
        businessReg:{
          number:$(prefix+'LicRegNum').value.trim(),
          issueDate:$(prefix+'LicRegDate').value,
          issuePlace:$(prefix+'LicRegPlace').value.trim(),
          files:(docsMap.businessReg||[]).filter(f=>f.id),
        },
        pharmaEligibility:{
          number:$(prefix+'LicEligNum').value.trim(),
          issueDate:$(prefix+'LicEligDate').value,
          issuePlace:$(prefix+'LicEligPlace').value.trim(),
          files:(docsMap.pharmaEligibility||[]).filter(f=>f.id),
        },
        gpp:{
          number:$(prefix+'LicGppNum').value.trim(),
          issueDate:$(prefix+'LicGppDate').value,
          issuePlace:$(prefix+'LicGppPlace').value.trim(),
          files:(docsMap.gpp||[]).filter(f=>f.id),
        },
      },
      idCardFiles:(docsMap.idCard||[]).filter(f=>f.id),
      pharmacyPhotoFiles:(docsMap.pharmacyPhotos||[]).filter(f=>f.id),
    };
  }

  /* Logged-in Profile Rendering */
  function showProfileTab(tab){
    activeProfileTab=['business','invoice','account','shipping'].includes(tab)?tab:'business';
    document.querySelectorAll('.profile-tabs [data-profile-tab]').forEach(btn=>{
      btn.setAttribute('aria-selected',String(btn.dataset.profileTab===activeProfileTab));
    });
    $('profileTabBusiness').hidden=activeProfileTab!=='business';
    $('profileTabInvoice').hidden=activeProfileTab!=='invoice';
    $('profileTabAccount').hidden=activeProfileTab!=='account';
    $('profileTabShipping').hidden=activeProfileTab!=='shipping';
    report('');
  }

  function renderProfileSummaryHeader(){
    if(!profile)return;
    const biz=profile.business;
    const bizBadge=$('accountBizBadge');
    if(biz?.entityType){bizBadge.hidden=false;bizBadge.textContent=biz.entityType;}
    else bizBadge.hidden=true;
    const statusBadge=$('accountStatusBadge');
    const review=profile.reviewStatus||'';
    const complete=review==='approved'||biz?.profileStatus==='complete';
    statusBadge.classList.toggle('is-complete',complete&&review!=='needs_info');
    statusBadge.textContent=review==='approved'
      ?'✓ Hồ sơ doanh nghiệp đã được An Tín duyệt'
      :review==='needs_info'
        ?'⚠ Cần bổ sung hồ sơ doanh nghiệp'
        :complete
          ?'✓ Đã hoàn thiện hồ sơ (chờ An Tín duyệt)'
          :'Chưa đủ hồ sơ doanh nghiệp';
    const titleName=biz?.businessName?`${biz.businessName} (${profile.name})`:profile.name;
    $('accountWelcome').textContent=`Xin chào ${titleName} · ${profile.phone}`;
  }

  function populateBusinessTab(){
    const biz=profile?.business||{};
    $('profEntityType').value=biz.entityType||'';
    $('profTaxCode').value=biz.taxCode||'';
    $('profBizName').value=biz.businessName||'';
    $('profLegalRep').value=biz.legalRep||'';
    $('profBizProvince').value=biz.provinceCode||profile?.provinceCode||'';
    fillWards('profBizProvince','profBizWard',biz.wardCode||(biz.provinceCode?'':profile?.wardCode||''));
    $('profBizAddress').value=biz.address||'';
    const badge=$('profBizAddrBadge');
    if(biz.addressConfirmedAt){
      badge.hidden=false;
      badge.textContent=`✓ Đã xác nhận ${fmtDateVi(biz.addressConfirmedAt)}`;
    }else badge.hidden=true;
    const lic=biz.licenses||{};
    $('profLicRegNum').value=lic.businessReg?.number||'';
    $('profLicRegDate').value=lic.businessReg?.issueDate||'';
    $('profLicRegPlace').value=lic.businessReg?.issuePlace||'';
    $('profLicEligNum').value=lic.pharmaEligibility?.number||'';
    $('profLicEligDate').value=lic.pharmaEligibility?.issueDate||'';
    $('profLicEligPlace').value=lic.pharmaEligibility?.issuePlace||'';
    $('profLicGppNum').value=lic.gpp?.number||'';
    $('profLicGppDate').value=lic.gpp?.issueDate||'';
    $('profLicGppPlace').value=lic.gpp?.issuePlace||'';
    profDocs.businessReg=[...(lic.businessReg?.files||[])];
    profDocs.pharmaEligibility=[...(lic.pharmaEligibility?.files||[])];
    profDocs.gpp=[...(lic.gpp?.files||[])];
    profDocs.idCard=[...(biz.idCardFiles||[])];
    profDocs.pharmacyPhotos=[...(biz.pharmacyPhotoFiles||[])];
    for(const slot of DOC_SLOTS)renderDocList('prof',slot);
  }

  function renderInvoiceTab(editing=false){
    const inv=profile?.invoice||null;
    const rowsEl=$('invoiceSummaryRows');
    if(inv&&inv.companyName){
      rowsEl.innerHTML=`
        <div class="invoice-summary-row"><span>Người mua hàng:</span><strong>${esc(inv.buyerFullName||'—')}</strong></div>
        <div class="invoice-summary-row"><span>Tên đơn vị:</span><strong>${esc(inv.companyName)}</strong></div>
        <div class="invoice-summary-row"><span>Mã số thuế:</span><strong>${esc(inv.taxCode)}</strong></div>
        <div class="invoice-summary-row"><span>Địa chỉ:</span><strong>${esc(inv.companyAddress)}</strong></div>
        ${inv.email?`<div class="invoice-summary-row"><span>Email nhận HĐ:</span><strong>${esc(inv.email)}</strong></div>`:''}`;
    }else{
      rowsEl.innerHTML='<p style="margin:0;color:var(--ink-500)">Chưa có thông tin xuất hoá đơn VAT. Bấm <b>Sửa</b> để bổ sung.</p>';
    }
    const openEdit=editing||!inv?.companyName;
    $('invoiceForm').hidden=!openEdit;
    $('cancelInvoiceEditBtn').hidden=!inv?.companyName;
    if(openEdit){
      $('profInvBuyer').value=inv?.buyerFullName||profile?.business?.legalRep||profile?.name||'';
      $('profInvCompany').value=inv?.companyName||profile?.business?.businessName||'';
      $('profInvTax').value=inv?.taxCode||profile?.business?.taxCode||'';
      $('profInvAddress').value=inv?.companyAddress||(profile?.business?.address?[profile.business.address,profile.business.ward,profile.business.province].filter(Boolean).join(', '):'');
      $('profInvEmail').value=inv?.email||profile?.email||'';
    }
  }

  function populateAccountTab(){
    if(!profile)return;
    $('profileName').value=profile.name||'';
    $('profilePhone').value=profile.phone||'';
    $('profileEmail').value=profile.email||'';
    $('profileBirthDate').value=profile.birthDate||'';
  }

  function getShippingList(){
    return Array.isArray(profile?.shippingAddresses)?profile.shippingAddresses:[];
  }
  function renderShippingTab(){
    const grid=$('shippingCardsGrid');
    const list=getShippingList();
    if(!list.length){
      grid.innerHTML='<p style="margin:0;color:var(--ink-500)">Chưa có địa chỉ giao hàng nào. Bấm "+ Thêm địa chỉ" để tạo mới.</p>';
      return;
    }
    const sorted=[...list].sort((a,b)=>(b.isDefault?1:0)-(a.isDefault?1:0));
    grid.innerHTML=sorted.map(addr=>`
      <article class="shipping-card ${addr.isDefault?'is-default':''}">
        <div class="shipping-card-head">
          <span class="shipping-card-title">${addr.isDefault?'Địa chỉ mặc định':'Địa chỉ giao hàng'}</span>
          ${addr.isDefault?`<span class="b2b-badge-green">✓ Sau sáp nhập${addr.updatedAt?' · '+esc(fmtDateVi(addr.updatedAt)):''}</span>`:''}
        </div>
        <div class="shipping-card-body">
          <div><b>Tên:</b> ${esc(addr.name)}</div>
          <div><b>Số điện thoại:</b> ${esc(addr.phone)}</div>
          <div><b>Địa chỉ:</b> ${esc([addr.address,addr.ward,addr.province].filter(Boolean).join(', '))}</div>
        </div>
        <div class="shipping-card-actions">
          <button type="button" class="btn-mini-outline" data-ship-edit="${esc(addr.id)}">✏️ Sửa</button>
          ${!addr.isDefault?`<button type="button" class="btn-mini-ghost" data-ship-default="${esc(addr.id)}">📍 Đặt làm mặc định</button>`:''}
          ${list.length>1?`<button type="button" class="btn-mini-danger" data-ship-del="${esc(addr.id)}">Xóa</button>`:''}
        </div>
      </article>`).join('');
  }
  function openShippingEditor(addr=null){
    const form=$('shippingEditorForm');
    form.hidden=false;
    $('shipEditId').value=addr?.id||'';
    $('shipEditorTitle').textContent=addr?'Chỉnh sửa thông tin giao hàng':'Thêm địa chỉ giao hàng mới';
    $('shipEditName').value=addr?.name||profile?.name||'';
    $('shipEditPhone').value=addr?.phone||profile?.phone||'';
    $('shipEditProvince').value=addr?.provinceCode||'';
    fillWards('shipEditProvince','shipEditWard',addr?.wardCode||'');
    $('shipEditAddress').value=addr?.address||'';
    $('shipEditDefault').checked=addr?Boolean(addr.isDefault):(!getShippingList().length);
    form.scrollIntoView({behavior:'smooth',block:'nearest'});
  }

  async function hydrateProfileViews(){
    if(!profile)return;
    renderProfileSummaryHeader();
    populateBusinessTab();
    renderInvoiceTab(false);
    populateAccountTab();
    renderShippingTab();
    $('shippingEditorForm').hidden=true;
  }

  async function view(name,tab=null){
    dialog.scrollTop=0;
    const signed=name==='profile'&&profile;
    const isReset=name==='reset'&&!signed;
    dialog.classList.toggle('is-wide',Boolean(signed||name==='register'));
    $('accountTitle').textContent=signed?'Hồ sơ doanh nghiệp & tài khoản':isReset?'Quên mật khẩu':name==='register'?'Đăng ký tài khoản doanh nghiệp':'Đăng nhập';
    $('accountTabs').hidden=Boolean(signed||isReset);
    $('loginForm').hidden=name!=='login'||signed;
    $('registerForm').hidden=name!=='register'||signed;
    $('resetView').hidden=!isReset;
    $('profileView').hidden=!signed;
    document.querySelectorAll('.account-tabs button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.accountView===name)));
    report('');
    if(name==='register'&&!signed){
      mountTurnstile('registerTurnstile','register');
      applyReferralToRegisterForm();
    }
    if(isReset){
      mountTurnstile('resetTurnstile','reset_request');
      const typed=$('loginPhone').value.trim();
      if(typed&&!$('resetIdentifier').value.trim())$('resetIdentifier').value=typed;
    }
    if(name==='register'||signed){
      try{
        await locations();
        if(signed&&profile){
          await hydrateProfileViews();
          showProfileTab(tab||activeProfileTab||'business');
        }
      }catch(error){report(error.message,true);}
    }
  }
  function open(name,tab=null){
    document.querySelector('.filter-toggle[aria-expanded="true"]')?.click();
    view(profile?'profile':(name||'login'),tab);
    if(!dialog.open)dialog.showModal();
  }
  function wipePasswords(){
    dialog.querySelectorAll('input[autocomplete="current-password"],input[autocomplete="new-password"]').forEach(input=>{input.value='';input.type='password';});
    dialog.querySelectorAll('[data-show-password]').forEach(input=>input.checked=false);
  }
  async function run(task){
    if(busy)return;
    busy=true;report('Đang xử lý…');
    const disabled=[...dialog.querySelectorAll('input,select,textarea,button')].map(el=>[el,el.disabled]);
    disabled.forEach(([el])=>el.disabled=true);
    try{await task();}catch(error){report(error.status?error.message:(error?.message||'Không kết nối được máy chủ. Vui lòng thử lại.'),true);}
    finally{
      busy=false;
      disabled.forEach(([el,previous])=>el.disabled=previous);
      for(const [provId,wardId] of LOC_PAIRS){
        if($(provId)&&$(wardId))$(wardId).disabled=!$(provId).value;
      }
    }
  }
  const values=form=>Object.fromEntries(new FormData(form));
  function checkConfirmation(form){
    const password=form.elements.namedItem('password'),confirm=form.elements.namedItem('confirmPassword');
    if(password&&confirm&&password.value!==confirm.value){confirm.setCustomValidity('Mật khẩu nhập lại chưa trùng khớp.');confirm.reportValidity();return false;}
    return true;
  }
  for(const form of ['registerForm','passwordForm','resetConfirmForm'])for(const name of ['password','confirmPassword'])$(form).elements.namedItem(name).addEventListener('input',()=>$(form).elements.namedItem('confirmPassword').setCustomValidity(''));

  /* Form submit handlers */
  $('loginForm').addEventListener('submit',event=>{
    event.preventDefault();const body=values(event.target);
    run(async()=>{accept(await request('login',body));wipePasswords();dialog.close();});
  });

  $('registerForm').addEventListener('submit',event=>{
    event.preventDefault();
    syncRegInvoiceFromBiz();
    syncRegShippingFromBiz();
    if(!checkConfirmation(event.target))return;
    const business=buildBusinessPayload('reg',{});
    const invoice={
      buyerFullName:$('regInvBuyer').value.trim(),
      companyName:$('regInvCompany').value.trim(),
      taxCode:$('regInvTax').value.trim(),
      companyAddress:$('regInvAddress').value.trim(),
      email:$('regInvEmail').value.trim(),
    };
    const shippingAddresses=[{
      id:'default',
      name:$('regShipName').value.trim(),
      phone:$('regShipPhone').value.trim(),
      provinceCode:$('registerProvince').value,
      wardCode:$('registerWard').value,
      address:$('registerAddress').value.trim(),
      isDefault:true,
    }];
    const storedRef=readStoredReferral();
    const referInput=$('registerReferCode');
    const inputReferCode=(referInput?.value||'').trim().toUpperCase();
    const finalReferCode=referInput?inputReferCode:(storedRef?.referCode||'');
    const sameAsStored=Boolean(storedRef?.referCode&&finalReferCode===storedRef.referCode.toUpperCase());
    const referral=finalReferCode?{
      referCode:finalReferCode,
      utmSource:sameAsStored?(storedRef.utmSource||''):'',
      utmMedium:sameAsStored?(storedRef.utmMedium||''):'',
      utmCampaign:sameAsStored?(storedRef.utmCampaign||''):'',
      utmTerm:sameAsStored?(storedRef.utmTerm||''):'',
    }:undefined;
    const body={
      name:$('registerName').value.trim(),
      phone:$('registerPhone').value.trim(),
      email:$('registerEmail').value.trim(),
      birthDate:$('registerBirthDate').value,
      provinceCode:$('registerProvince').value,
      wardCode:$('registerWard').value,
      address:$('registerAddress').value.trim(),
      password:$('registerPassword').value,
      confirmPassword:$('registerConfirm').value,
      consent:event.target.elements.namedItem('consent').checked,
      ...(referral?{referral}:{}),
      business,
      invoice,
      shippingAddresses,
    };
    if(turnstileSitekey()){
      const tsToken=getTurnstileToken('registerTurnstile');
      if(!tsToken){mountTurnstile('registerTurnstile','register');report('Vui lòng chờ hoặc hoàn tất xác minh bảo mật phía trên rồi bấm Đăng ký lại.',true);return;}
      body['cf-turnstile-response']=tsToken;
    }
    run(async()=>{
      try{
        const regRes=await request('register',body);
        clearStoredReferral();
        accept(regRes);
        const queuedSlots=DOC_SLOTS.filter(s=>regDocs[s].length>0);
        if(queuedSlots.length){
          const uploadedMap=Object.fromEntries(DOC_SLOTS.map(s=>[s,[]]));
          let uploadFailed=0;
          for(const slot of queuedSlots){
            for(const pending of regDocs[slot]){
              try{
                const up=await request('doc/upload',{slot,filename:pending.name,dataBase64:pending.dataBase64});
                uploadedMap[slot].push({id:up.doc.id,name:up.doc.name,kind:up.doc.kind,size:up.doc.size});
              }catch{uploadFailed++;}
            }
          }
          const bizWithFiles={
            ...business,
            licenses:{
              businessReg:{...business.licenses.businessReg,files:uploadedMap.businessReg},
              pharmaEligibility:{...business.licenses.pharmaEligibility,files:uploadedMap.pharmaEligibility},
              gpp:{...business.licenses.gpp,files:uploadedMap.gpp},
            },
            idCardFiles:uploadedMap.idCard,
            pharmacyPhotoFiles:uploadedMap.pharmacyPhotos,
          };
          const savedBiz=await request('profile',{section:'business',business:bizWithFiles});
          accept(savedBiz);
          if(uploadFailed){
            report(`Đã tạo tài khoản thành công, nhưng ${uploadFailed} tệp hồ sơ chưa tải lên được. Bạn có thể bổ sung lại trong mục Thông tin doanh nghiệp.`,true);
          }
        }
        event.target.reset();
        referralFieldTouched=false;
        updateReferralBanner();
        $('regSameInvoice').checked=true;
        $('regSameShipping').checked=true;
        for(const slot of DOC_SLOTS){regDocs[slot]=[];renderDocList('reg',slot);}
        fillWards('regBizProvince','regBizWard');
        fillWards('registerProvince','registerWard');
        wipePasswords();
        dialog.close();
      }finally{
        resetTurnstile('registerTurnstile');
      }
    });
  });

  $('resetRequestForm').addEventListener('submit',event=>{
    event.preventDefault();const body=values(event.target);
    if(turnstileSitekey()){
      const tsToken=getTurnstileToken('resetTurnstile');
      if(!tsToken){mountTurnstile('resetTurnstile','reset_request');report('Vui lòng chờ hoặc hoàn tất xác minh bảo mật phía trên rồi bấm gửi lại.',true);return;}
      body['cf-turnstile-response']=tsToken;
    }
    run(async()=>{
      try{const res=await request('reset/request',body);report(res.message||'Đã gửi yêu cầu mã xác nhận.');$('resetCode').focus();}
      finally{resetTurnstile('resetTurnstile');}
    });
  });

  $('resetConfirmForm').addEventListener('submit',event=>{
    event.preventDefault();if(!checkConfirmation(event.target))return;
    const identifier=$('resetIdentifier').value.trim();
    if(!identifier){report('Vui lòng nhập số điện thoại hoặc email ở ô phía trên.',true);$('resetIdentifier').focus();return;}
    const body={identifier,...values(event.target)};
    run(async()=>{accept(await request('reset/confirm',body));$('resetRequestForm').reset();event.target.reset();wipePasswords();dialog.close();});
  });

  $('businessForm').addEventListener('submit',event=>{
    event.preventDefault();
    const business=buildBusinessPayload('prof',profDocs);
    run(async()=>{
      accept(await request('profile',{section:'business',business}));
      renderProfileSummaryHeader();
      populateBusinessTab();
      report('Đã cập nhật thông tin & hồ sơ doanh nghiệp.');
    });
  });

  $('invoiceForm').addEventListener('submit',event=>{
    event.preventDefault();
    const invoice={
      buyerFullName:$('profInvBuyer').value.trim(),
      companyName:$('profInvCompany').value.trim(),
      taxCode:$('profInvTax').value.trim(),
      companyAddress:$('profInvAddress').value.trim(),
      email:$('profInvEmail').value.trim(),
    };
    run(async()=>{
      accept(await request('profile',{section:'invoice',invoice}));
      renderInvoiceTab(false);
      report('Đã lưu thông tin xuất hoá đơn VAT.');
    });
  });

  $('profileForm').addEventListener('submit',event=>{
    event.preventDefault();
    const body={
      section:'account',
      name:$('profileName').value.trim(),
      email:$('profileEmail').value.trim(),
      birthDate:$('profileBirthDate').value,
    };
    run(async()=>{
      accept(await request('profile',body));
      renderProfileSummaryHeader();
      populateAccountTab();
      report('Đã cập nhật thông tin tài khoản.');
    });
  });

  $('shippingEditorForm').addEventListener('submit',event=>{
    event.preventDefault();
    const editId=$('shipEditId').value.trim();
    const entry={
      id:editId||('addr-'+Date.now().toString(36)),
      name:$('shipEditName').value.trim(),
      phone:$('shipEditPhone').value.trim(),
      provinceCode:$('shipEditProvince').value,
      wardCode:$('shipEditWard').value,
      address:$('shipEditAddress').value.trim(),
      isDefault:$('shipEditDefault').checked,
    };
    const list=getShippingList().map(a=>({...a}));
    const idx=editId?list.findIndex(a=>a.id===editId):-1;
    if(entry.isDefault)list.forEach(a=>{a.isDefault=false;});
    if(idx>=0)list[idx]=entry;
    else list.push(entry);
    run(async()=>{
      accept(await request('profile',{section:'shipping',shippingAddresses:list}));
      renderShippingTab();
      $('shippingEditorForm').hidden=true;
      report('Đã lưu địa chỉ giao hàng.');
    });
  });

  $('passwordForm').addEventListener('submit',event=>{
    event.preventDefault();if(!checkConfirmation(event.target))return;const body=values(event.target);
    run(async()=>{accept(await request('password',body));wipePasswords();report('Đã đổi mật khẩu và đăng xuất các phiên đăng nhập khác.');});
  });

  $('deleteAccountForm').addEventListener('submit',event=>{
    event.preventDefault();const body=values(event.target);
    run(async()=>{const removedId=profile?.id;await request('delete',body);clear();try{localStorage.removeItem('antin-cart-account:'+removedId);}catch{}wipePasswords();event.target.reset();await view('login');report('Đã xóa tài khoản.');});
  });

  /* UI & Delegation Listeners */
  $('logoutAccount').addEventListener('click',()=>run(async()=>{await request('logout');clear();wipePasswords();dialog.close();}));
  $('accountToggle').addEventListener('click',()=>open());
  $('closeAccount').addEventListener('click',()=>{if(!busy)dialog.close();});
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{wipePasswords();dialog.querySelectorAll('details').forEach(details=>details.open=false);});
  document.querySelectorAll('[data-account-view]').forEach(button=>button.addEventListener('click',()=>view(profile?'profile':button.dataset.accountView)));
  document.querySelectorAll('.profile-tabs [data-profile-tab]').forEach(btn=>btn.addEventListener('click',()=>showProfileTab(btn.dataset.profileTab)));

  for(const [provId,wardId] of LOC_PAIRS){
    $(provId)?.addEventListener('change',()=>{
      fillWards(provId,wardId);
      if(provId==='regBizProvince'){syncRegInvoiceFromBiz();syncRegShippingFromBiz();}
    });
  }
  $('regBizWard')?.addEventListener('change',()=>{syncRegInvoiceFromBiz();syncRegShippingFromBiz();});
  for(const id of ['regBizName','regTaxCode','regLegalRep','regBizAddress']){
    $(id)?.addEventListener('input',()=>{syncRegInvoiceFromBiz();syncRegShippingFromBiz();});
  }
  for(const id of ['registerName','registerPhone']){
    $(id)?.addEventListener('input',()=>syncRegShippingFromBiz());
  }
  $('regSameInvoice')?.addEventListener('change',()=>{if($('regSameInvoice').checked)syncRegInvoiceFromBiz();});
  $('regSameShipping')?.addEventListener('change',()=>{if($('regSameShipping').checked)syncRegShippingFromBiz();});
  $('registerReferCode')?.addEventListener('input',()=>{referralFieldTouched=true;updateReferralBanner();});

  $('editInvoiceBtn')?.addEventListener('click',()=>renderInvoiceTab(true));
  $('cancelInvoiceEditBtn')?.addEventListener('click',()=>renderInvoiceTab(false));
  $('copyBizToInvoiceBtn')?.addEventListener('click',()=>{
    const biz=profile?.business;
    if(!biz?.businessName){report('Bạn chưa nhập Thông tin doanh nghiệp ở Tab 1.',true);return;}
    $('profInvBuyer').value=biz.legalRep||profile?.name||'';
    $('profInvCompany').value=biz.businessName||'';
    $('profInvTax').value=biz.taxCode||'';
    $('profInvAddress').value=[biz.address,biz.ward,biz.province].filter(Boolean).join(', ');
    if(profile?.email&&!$('profInvEmail').value.trim())$('profInvEmail').value=profile.email;
    report('Đã điền từ Thông tin doanh nghiệp. Bấm "Lưu thông tin xuất hoá đơn" để xác nhận.');
  });

  $('addShippingBtn')?.addEventListener('click',()=>openShippingEditor(null));
  $('cancelShippingEditBtn')?.addEventListener('click',()=>{$('shippingEditorForm').hidden=true;});

  /* Dropzones & Document Preview / Remove */
  dialog.querySelectorAll('.doc-dropzone').forEach(zone=>{
    const scope=zone.dataset.docScope,slot=zone.dataset.docSlot;
    const input=zone.querySelector('input[type="file"]');
    zone.addEventListener('click',e=>{
      if(e.target.closest('.doc-chip'))return;
      input?.click();
    });
    input?.addEventListener('change',()=>{
      void handleDocFiles(scope,slot,input.files);
      input.value='';
    });
    zone.addEventListener('dragover',e=>{e.preventDefault();zone.classList.add('is-dragover');});
    zone.addEventListener('dragleave',()=>zone.classList.remove('is-dragover'));
    zone.addEventListener('drop',e=>{
      e.preventDefault();zone.classList.remove('is-dragover');
      void handleDocFiles(scope,slot,e.dataTransfer?.files);
    });
  });

  dialog.addEventListener('click',e=>{
    const stepLink=e.target.closest('.b2b-step-pills a[href^="#"]');
    if(stepLink){
      e.preventDefault();
      const targetId=stepLink.getAttribute('href').slice(1);
      const targetEl=targetId?document.getElementById(targetId):null;
      if(targetEl)targetEl.scrollIntoView({behavior:'smooth',block:'start'});
      return;
    }
    const prevBtn=e.target.closest('[data-doc-preview]');
    if(prevBtn){
      const [scope,slot,idxStr]=prevBtn.dataset.docPreview.split(':');
      const doc=(scope==='reg'?regDocs:profDocs)[slot]?.[Number(idxStr)];
      if(!doc)return;
      if(doc.dataBase64){
        const w=window.open('','_blank','noopener,noreferrer');
        if(w){w.document.write(doc.kind==='PDF'?`<iframe src="${doc.dataBase64}" style="width:100%;height:100vh;border:0"></iframe>`:`<img src="${doc.dataBase64}" style="max-width:100%;display:block;margin:auto">`);w.document.close();}
        return;
      }
      if(doc.id){
        run(async()=>{
          const res=await request('doc/get',{id:doc.id});
          const dataUrl=res.doc?.dataUrl;
          if(!dataUrl)return;
          const w=window.open('','_blank','noopener,noreferrer');
          if(w){
            w.document.title=res.doc.name||'Hồ sơ';
            w.document.write(res.doc.kind==='PDF'?`<iframe src="${dataUrl}" style="width:100%;height:100vh;border:0"></iframe>`:`<img src="${dataUrl}" style="max-width:100%;display:block;margin:auto">`);
            w.document.close();
          }
          report('');
        });
      }
      return;
    }
    const delBtn=e.target.closest('[data-doc-remove]');
    if(delBtn){
      const [scope,slot,idxStr]=delBtn.dataset.docRemove.split(':');
      const idx=Number(idxStr);
      const list=(scope==='reg'?regDocs:profDocs)[slot];
      const item=list?.[idx];
      if(!item)return;
      if(scope==='reg'||!item.id){
        list.splice(idx,1);
        renderDocList(scope,slot);
        return;
      }
      run(async()=>{
        const res=await request('doc/delete',{id:item.id});
        list.splice(idx,1);
        if(res.profile)accept(res);
        renderDocList('prof',slot);
        report('Đã xóa tệp hồ sơ.');
      });
      return;
    }
    const shipEdit=e.target.closest('[data-ship-edit]');
    if(shipEdit){
      const found=getShippingList().find(a=>a.id===shipEdit.dataset.shipEdit);
      if(found)openShippingEditor(found);
      return;
    }
    const shipDef=e.target.closest('[data-ship-default]');
    if(shipDef){
      const targetId=shipDef.dataset.shipDefault;
      const list=getShippingList().map(a=>({...a,isDefault:a.id===targetId}));
      run(async()=>{
        accept(await request('profile',{section:'shipping',shippingAddresses:list}));
        renderShippingTab();
        report('Đã đổi địa chỉ giao hàng mặc định.');
      });
      return;
    }
    const shipDel=e.target.closest('[data-ship-del]');
    if(shipDel){
      const targetId=shipDel.dataset.shipDel;
      const list=getShippingList().filter(a=>a.id!==targetId);
      if(!list.length){report('Cần giữ lại ít nhất 1 địa chỉ giao hàng.',true);return;}
      run(async()=>{
        accept(await request('profile',{section:'shipping',shippingAddresses:list}));
        renderShippingTab();
        report('Đã xóa địa chỉ giao hàng.');
      });
      return;
    }
  });

  document.querySelectorAll('[data-show-password]').forEach(input=>input.addEventListener('change',()=>{
    $(input.dataset.showPassword).querySelectorAll('input[autocomplete="current-password"],input[autocomplete="new-password"]').forEach(field=>field.type=input.checked?'text':'password');
  }));
  document.querySelectorAll('.forgot-password,.zalo-support-link').forEach(link=>{link.href=window.ANTIN_CONFIG.ZALO_URL;});

  window.addEventListener('storage',event=>{
    if(cookieMode){
      if(event.key!==hintKey)return;
      if(event.newValue!=='1'){if(cookieSigned||profile)clear();return;}
      if(!profile){
        cookieSigned=true;
        request('me').then(data=>{if(cookieSigned)accept(data);}).catch(()=>{});
      }
      return;
    }
    if(event.key!==legacyKey)return;
    const nextToken=event.newValue||'';
    if(!nextToken){if(token||profile)clear();return;}
    if(nextToken!==token){
      token=nextToken;
      request('me').then(data=>{if(token===nextToken)accept(data);}).catch(()=>{});
    }
  });

  const initialHasSession=Boolean(token||cookieSigned);
  const initialToken=token;
  async function restoreSession(){
    if(!initialHasSession)return;
    for(let attempt=0;attempt<2;attempt++){
      try{
        const data=await request('me');
        if(cookieMode?cookieSigned:(token===initialToken))accept(data);
        return;
      }catch(error){
        if(attempt===0&&(cookieMode?cookieSigned:(token===initialToken))&&(!error?.status||error.status>=500)){
          await new Promise(r=>setTimeout(r,700));
          continue;
        }
        return;
      }
    }
  }
  const ready=restoreSession();
  if(openedViaReferralLink){
    ready.finally(()=>{
      if(!profile&&!dialog.open)open('register');
    });
  }
  window.AntinAccount={
    open,ready,
    get profile(){return profile;},
    hasToken:()=>Boolean(token||cookieSigned),
    credentials:()=>cookieMode?'include':'omit',
    headers:()=>token?{Authorization:'Bearer '+token}:{},
    expire:clear
  };
})();
