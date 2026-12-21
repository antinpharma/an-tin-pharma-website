/* Customer profiles stay on the server. On antinpharma.vn, sessions use HttpOnly Secure SameSite=Lax cookies on api.antinpharma.vn; cross-site mirrors fall back to Bearer tokens. */
(()=>{
  const legacyKey='antin-account-session-v1',hintKey='antin-account-hint-v2',dialog=document.getElementById('accountDialog');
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

  let token='',cookieSigned=false,profile=null,busy=false,locationData=null,locationPromise=null;
  function readStoredToken(){
    if(cookieMode){
      // Never persist bearer tokens in browser storage when HttpOnly cookies are active.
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
  const $=id=>document.getElementById(id);
  const report=(message,error=false)=>{feedback.textContent=message;feedback.dataset.error=String(error);if(message&&dialog.open)feedback.scrollIntoView({block:'nearest'});};
  function emit(){
    const name=profile?.name?.trim()||'';
    $('accountLabel').textContent=name||'Đăng nhập';
    $('accountToggle').title=name?'Tài khoản của '+name:'Đăng nhập hoặc đăng ký';
    $('accountToggle').setAttribute('aria-label',name?'Tài khoản: '+name:'Tài khoản khách hàng');
    window.dispatchEvent(new CustomEvent('antin-account-changed',{detail:profile}));
  }
  function clear(){
    token='';cookieSigned=false;profile=null;clearStoredSession();
    dialog.querySelectorAll('form').forEach(form=>form.reset());$('accountWelcome').textContent='';
    dialog.querySelectorAll('details').forEach(details=>details.open=false);emit();
  }
  function accept(data){
    if(data.authMode==='cookie'||cookieMode)saveSessionState('');
    else if(data.token)saveSessionState(data.token);
    if(data.profile)profile=data.profile;
    emit();
  }
  async function request(action,body={}){
    const sessionToken=token,wasCookie=cookieSigned,controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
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
  function addOptions(select,rows,placeholder){
    select.replaceChildren(new Option(placeholder,''),...rows.map(row=>new Option(row.name,row.code)));
  }
  function wards(prefix,code=''){
    const province=locationData?.provinces.find(p=>p.code===$(prefix+'Province').value);
    addOptions($(prefix+'Ward'),province?.wards||[],province?'Chọn xã/phường':'Chọn tỉnh/thành phố trước');
    $(prefix+'Ward').disabled=!province;$(prefix+'Ward').value=code;
  }
  async function locations(){
    if(locationData)return locationData;
    if(!locationPromise){
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
      locationPromise=fetch('data/locations.json?v=20260923',{signal:controller.signal})
      .then(async response=>{if(!response.ok)throw new Error();return response.json();})
      .then(data=>{locationData=data;for(const prefix of ['register','profile'])addOptions($(prefix+'Province'),data.provinces,'Chọn tỉnh/thành phố');return data;})
      .catch(()=>{locationPromise=null;throw new Error('Chưa tải được tỉnh/thành phố. Vui lòng đóng và mở lại cửa sổ tài khoản.');})
      .finally(()=>clearTimeout(timeout));
    }
    return locationPromise;
  }
  async function view(name){
    dialog.scrollTop=0;
    const signed=name==='profile'&&profile;
    const isReset=name==='reset'&&!signed;
    $('accountTitle').textContent=signed?'Tài khoản của bạn':isReset?'Quên mật khẩu':name==='register'?'Đăng ký tài khoản':'Đăng nhập';
    $('accountTabs').hidden=Boolean(signed||isReset);
    $('loginForm').hidden=name!=='login'||signed;
    $('registerForm').hidden=name!=='register'||signed;
    $('resetView').hidden=!isReset;
    $('profileView').hidden=!signed;
    document.querySelectorAll('.account-tabs button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.accountView===name)));
    report('');
    if(name==='register'&&!signed)mountTurnstile('registerTurnstile','register');
    if(isReset){
      mountTurnstile('resetTurnstile','reset_request');
      const typed=$('loginPhone').value.trim();
      if(typed&&!$('resetIdentifier').value.trim())$('resetIdentifier').value=typed;
    }
    if(name==='register'||signed){
      try{
        await locations();
        if(signed&&profile){
          $('accountWelcome').textContent='Xin chào '+profile.name+'. Thông tin này sẽ được dùng khi gửi đơn.';
          $('profileName').value=profile.name;$('profilePhone').value=profile.phone;$('profileEmail').value=profile.email||'';$('profileAddress').value=profile.address;
          $('profileProvince').value=profile.provinceCode;wards('profile',profile.wardCode);
        }
      }catch(error){report(error.message,true);}
    }
  }
  function open(name){
    document.querySelector('.filter-toggle[aria-expanded="true"]')?.click();
    view(profile?'profile':(name||'login'));
    if(!dialog.open)dialog.showModal();
  }
  function wipePasswords(){
    dialog.querySelectorAll('input[autocomplete="current-password"],input[autocomplete="new-password"]').forEach(input=>{input.value='';input.type='password';});
    dialog.querySelectorAll('[data-show-password]').forEach(input=>input.checked=false);
  }
  async function run(task){
    if(busy)return;
    busy=true;report('Đang xử lý…');
    const disabled=[...dialog.querySelectorAll('input,select,button')].map(el=>[el,el.disabled]);
    disabled.forEach(([el])=>el.disabled=true);
    try{await task();}catch(error){report(error.status?error.message:'Không kết nối được máy chủ. Vui lòng thử lại.',true);}
    finally{busy=false;disabled.forEach(([el,previous])=>el.disabled=previous);for(const prefix of ['register','profile'])$(prefix+'Ward').disabled=!$(prefix+'Province').value;}
  }
  const values=form=>Object.fromEntries(new FormData(form));
  function checkConfirmation(form){
    const password=form.elements.namedItem('password'),confirm=form.elements.namedItem('confirmPassword');
    if(password&&confirm&&password.value!==confirm.value){confirm.setCustomValidity('Mật khẩu nhập lại chưa trùng khớp.');confirm.reportValidity();return false;}
    return true;
  }
  for(const form of ['registerForm','passwordForm','resetConfirmForm'])for(const name of ['password','confirmPassword'])$(form).elements.namedItem(name).addEventListener('input',()=>$(form).elements.namedItem('confirmPassword').setCustomValidity(''));
  $('loginForm').addEventListener('submit',event=>{
    event.preventDefault();const body=values(event.target);
    run(async()=>{accept(await request('login',body));wipePasswords();dialog.close();});
  });
  $('registerForm').addEventListener('submit',event=>{
    event.preventDefault();if(!checkConfirmation(event.target))return;
    const body=values(event.target);body.consent=event.target.elements.namedItem('consent').checked;
    if(turnstileSitekey()){
      const tsToken=getTurnstileToken('registerTurnstile');
      if(!tsToken){mountTurnstile('registerTurnstile','register');report('Vui lòng chờ hoặc hoàn tất xác minh bảo mật phía trên rồi bấm Đăng ký lại.',true);return;}
      body['cf-turnstile-response']=tsToken;
    }
    run(async()=>{
      try{accept(await request('register',body));event.target.reset();wards('register');wipePasswords();dialog.close();}
      finally{resetTurnstile('registerTurnstile');}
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
  $('profileForm').addEventListener('submit',event=>{
    event.preventDefault();const body=values(event.target);
    run(async()=>{accept(await request('profile',body));report('Đã lưu thông tin nhận hàng.');});
  });
  $('passwordForm').addEventListener('submit',event=>{
    event.preventDefault();if(!checkConfirmation(event.target))return;const body=values(event.target);
    run(async()=>{accept(await request('password',body));wipePasswords();report('Đã đổi mật khẩu và đăng xuất các phiên đăng nhập khác.');});
  });
  $('deleteAccountForm').addEventListener('submit',event=>{
    event.preventDefault();const body=values(event.target);
    run(async()=>{const removedId=profile?.id;await request('delete',body);clear();try{localStorage.removeItem('antin-cart-account:'+removedId);}catch{}wipePasswords();event.target.reset();await view('login');report('Đã xóa tài khoản.');});
  });
  $('logoutAccount').addEventListener('click',()=>run(async()=>{await request('logout');clear();wipePasswords();dialog.close();}));
  $('accountToggle').addEventListener('click',()=>open());
  $('closeAccount').addEventListener('click',()=>{if(!busy)dialog.close();});
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{wipePasswords();dialog.querySelectorAll('details').forEach(details=>details.open=false);});
  document.querySelectorAll('[data-account-view]').forEach(button=>button.addEventListener('click',()=>view(profile?'profile':button.dataset.accountView)));
  for(const prefix of ['register','profile'])$(prefix+'Province').addEventListener('change',()=>wards(prefix));
  document.querySelectorAll('[data-show-password]').forEach(input=>input.addEventListener('change',()=>{
    $(input.dataset.showPassword).querySelectorAll('input[autocomplete="current-password"],input[autocomplete="new-password"]').forEach(field=>field.type=input.checked?'text':'password');
  }));
  document.querySelector('.forgot-password').href=window.ANTIN_CONFIG.ZALO_URL;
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
  window.AntinAccount={
    open,ready,
    get profile(){return profile;},
    hasToken:()=>Boolean(token||cookieSigned),
    credentials:()=>cookieMode?'include':'omit',
    headers:()=>token?{Authorization:'Bearer '+token}:{},
    expire:clear
  };
})();
