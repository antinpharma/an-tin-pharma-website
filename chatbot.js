/* An Tin Pharma — Product Consultation Chatbot UI Widget
 * Strict CSP-compliant (zero inline event handlers), accessible, and responsive.
 * Grounded exclusively in window.ANTIN_CHATBOT_ENGINE and live window.AntinStore data.
 */
(() => {
  const engine = window.ANTIN_CHATBOT_ENGINE;
  if (!engine) return;

  const launcher = document.getElementById('chatbotLauncher');
  const panel = document.getElementById('chatbotPanel');
  const messagesEl = document.getElementById('chatbotMessages');
  const formEl = document.getElementById('chatbotForm');
  const inputEl = document.getElementById('chatbotInput');
  const closeBtn = document.getElementById('chatbotClose');
  const resetBtn = document.getElementById('chatbotReset');
  const subtitleEl = document.getElementById('chatbotSubtitle');
  if (!launcher || !panel || !messagesEl || !formEl || !inputEl) return;

  const CONFIG = window.ANTIN_CONFIG || {};
  const MOBILE_MQ = window.matchMedia('(max-width: 640px)');

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));

  function getStore() {
    return window.AntinStore || null;
  }

  function getLiveProducts() {
    const store = getStore();
    if (store && typeof store.getProducts === 'function') {
      return store.getProducts();
    }
    return Array.isArray(window.ANTIN_PRODUCTS)
      ? window.ANTIN_PRODUCTS.filter(p => p && p.visible !== false)
      : [];
  }

  function keyFor(p) {
    const store = getStore();
    if (store && typeof store.productKey === 'function') return store.productKey(p);
    return p.productId ? `id:${p.productId}` : `item:${JSON.stringify([p.name, p.spec, p.brand])}`;
  }

  function safeImg(raw) {
    const store = getStore();
    if (store && typeof store.safeImageUrl === 'function') return store.safeImageUrl(raw);
    const v = String(raw || '').trim();
    if (/^images\/[A-Za-z0-9._/-]+$/.test(v) && !v.includes('..')) return v;
    return '';
  }

  function categoryKindOf(cat) {
    const store = getStore();
    if (store && typeof store.categoryKind === 'function') return store.categoryKind(cat);
    return 'other';
  }

  function truncate(text, maxLen = 115) {
    const s = String(text || '').trim();
    if (!s || s === 'Đang cập nhật') return '';
    return s.length > maxLen ? `${s.slice(0, maxLen - 1).trimEnd()}…` : s;
  }

  const session = engine.createSession({
    getProducts: getLiveProducts,
    groupsApi: window.ANTIN_GROUPS,
    deptsApi: window.ANTIN_DEPARTMENTS,
  });

  let isOpen = false;
  let initialized = false;
  let filterRegistry = new Map();
  let filterSeq = 0;

  function updateSubtitle() {
    if (!subtitleEl) return;
    const count = getLiveProducts().length;
    subtitleEl.textContent = count > 0
      ? `Tra cứu ${count.toLocaleString('vi-VN')} sản phẩm · Miễn phí`
      : 'Tra cứu danh mục sản phẩm · Miễn phí';
  }

  function renderPriceSlot(p) {
    const store = getStore();
    const info = store?.getPriceInfo?.(p) || {
      privatePrices: CONFIG.PRIVATE_PRICES === true,
      signedIn: false,
      state: 'locked',
      text: CONFIG.PRIVATE_PRICES === true ? null : (p.price || 'Liên hệ'),
    };
    if (info.text !== null) {
      return `<span class="chat-card-price">${esc(info.text)}</span>`;
    }
    if (info.signedIn && info.state === 'loading') {
      return '<span class="chat-card-price-status">Đang tải giá…</span>';
    }
    if (info.signedIn && info.state === 'error') {
      return '<button type="button" class="chat-card-price-lock" data-chat-price-action="retry">Lỗi tải giá · Thử lại</button>';
    }
    return '<button type="button" class="chat-card-price-lock" data-chat-price-action="login"><svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><use href="#ic-lock"/></svg><span>Đăng nhập xem giá</span></button>';
  }

  function syncChatPrices() {
    const store = getStore();
    messagesEl.querySelectorAll('[data-chat-price-key]').forEach(slot => {
      const p = store?.findProduct?.(slot.dataset.chatPriceKey);
      if (p) slot.innerHTML = renderPriceSlot(p);
    });
  }

  function renderProductCard(p) {
    const key = keyFor(p);
    const out = p.availability === 'out_of_stock';
    const thumbSrc = safeImg(p.imageThumb);
    const fullSrc = safeImg(p.image);
    const thumb = thumbSrc || fullSrc;
    const fullAttr = fullSrc && thumb !== fullSrc ? ` data-full-src="${esc(fullSrc)}"` : '';
    const activeSnippet = truncate(p.active, 85);
    const indSnippet = truncate(p.indication, 110);
    const catKind = categoryKindOf(p.category);

    let warehouseText = out ? 'Hết hàng' : 'Còn hàng';
    if (!out && p.warehouses && typeof p.warehouses === 'object') {
      const wh = [];
      if (p.warehouses.dn === 'in_stock') wh.push('ĐN');
      if (p.warehouses.bd === 'in_stock') wh.push('BD');
      if (wh.length) warehouseText = `Còn hàng (${wh.join(' · ')})`;
    }

    const zaloHref = CONFIG.ZALO_URL || '';

    return `
      <article class="chat-product-card ${out ? 'is-out' : ''}">
        <div class="chat-card-top">
          <button type="button" class="chat-card-thumb" data-chat-detail="${esc(key)}" aria-label="Xem chi tiết ${esc(p.name)}">
            ${thumb
              ? `<img src="${esc(thumb)}"${fullAttr} alt="${esc(p.name)}" loading="lazy" decoding="async">`
              : '<span class="chat-thumb-fallback" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20"><use href="#ic-pill"/></svg></span>'}
          </button>
          <div class="chat-card-main">
            <div class="chat-card-badges">
              ${p.category ? `<span class="product-category-badge" data-category-kind="${esc(catKind)}">${esc(p.category)}</span>` : ''}
              <span class="chat-stock-pill ${out ? 'is-out' : 'is-in'}"><span class="chat-stock-dot" aria-hidden="true"></span>${esc(warehouseText)}</span>
            </div>
            <button type="button" class="chat-card-title" data-chat-detail="${esc(key)}">${esc(p.name)}</button>
            ${p.brand ? `<div class="chat-card-brand">${esc(p.brand)}${p.productId ? ` · Mã ${esc(p.productId)}` : ''}</div>` : ''}
          </div>
        </div>
        ${activeSnippet ? `<p class="chat-card-meta"><strong>Hoạt chất:</strong> ${esc(activeSnippet)}</p>` : ''}
        ${indSnippet ? `<p class="chat-card-meta chat-card-ind"><strong>Chỉ định:</strong> ${esc(indSnippet)}</p>` : ''}
        <div class="chat-card-foot">
          <div class="chat-price-slot" data-chat-price-key="${esc(key)}">${renderPriceSlot(p)}</div>
          <div class="chat-card-actions">
            <button type="button" class="chat-card-btn" data-chat-detail="${esc(key)}">Xem chi tiết</button>
            ${out && zaloHref ? `<a class="chat-card-zalo" href="${esc(zaloHref)}" target="_blank" rel="noopener noreferrer">Hỏi Zalo</a>` : ''}
          </div>
        </div>
      </article>
    `;
  }

  function scrollToBottom() {
    requestAnimationFrame(() => {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    });
  }

  function appendUserMessage(text) {
    const row = document.createElement('div');
    row.className = 'chat-msg chat-msg-user';
    row.innerHTML = `<div class="chat-bubble chat-bubble-user">${esc(text)}</div>`;
    messagesEl.appendChild(row);
    scrollToBottom();
  }

  function appendBotReply(reply) {
    const row = document.createElement('div');
    row.className = 'chat-msg chat-msg-bot';

    const productsHtml = Array.isArray(reply.products) && reply.products.length
      ? `<div class="chat-product-list">${reply.products.map(renderProductCard).join('')}</div>`
      : '';

    let filterBtnHtml = '';
    if (reply.appliedFilter && reply.totalMatches > 1) {
      const fid = String(++filterSeq);
      filterRegistry.set(fid, reply.appliedFilter);
      const btnLabel = reply.appliedFilter.exactCount
        ? `Xem tất cả ${reply.totalMatches.toLocaleString('vi-VN')} sản phẩm trên danh mục`
        : 'Mở bộ lọc tương ứng trên danh mục';
      filterBtnHtml = `
        <button type="button" class="chat-apply-filter-btn" data-chat-filter-id="${esc(fid)}">
          <span>${esc(btnLabel)}</span>
          <span aria-hidden="true">→</span>
        </button>
      `;
    }

    const noticeHtml = reply.notice
      ? `<div class="chat-notice" role="note">${esc(reply.notice)}</div>`
      : '';

    const zaloHref = CONFIG.ZALO_URL || '';
    const zaloHtml = reply.showZaloCta && zaloHref
      ? `<a class="chat-zalo-cta" href="${esc(zaloHref)}" target="_blank" rel="noopener noreferrer">Nhắn dược sĩ qua Zalo OA An Tín Pharma →</a>`
      : '';

    const chipsHtml = Array.isArray(reply.suggestions) && reply.suggestions.length
      ? `<div class="chat-chips" role="group" aria-label="Gợi ý câu hỏi nhanh">${reply.suggestions
          .map(chip => `<button type="button" class="chat-chip" data-chat-query="${esc(chip.query)}">${esc(chip.label)}</button>`)
          .join('')}</div>`
      : '';

    row.innerHTML = `
      <div class="chat-bot-avatar" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 2a4 4 0 0 1 4 4v2h2a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3h2V6a4 4 0 0 1 4-4Z"/>
          <circle cx="9.5" cy="13.5" r="1" fill="currentColor"/>
          <circle cx="14.5" cy="13.5" r="1" fill="currentColor"/>
        </svg>
      </div>
      <div class="chat-bot-stack">
        <div class="chat-bubble chat-bubble-bot">${esc(reply.message)}</div>
        ${productsHtml}
        ${filterBtnHtml}
        ${noticeHtml}
        ${zaloHtml}
        ${chipsHtml}
      </div>
    `;
    messagesEl.appendChild(row);
    scrollToBottom();
  }

  function resetConversation() {
    session.reset();
    filterRegistry.clear();
    messagesEl.replaceChildren();
    updateSubtitle();
    appendBotReply(session.getWelcome());
  }

  function handleQuery(rawText) {
    const query = String(rawText || '').trim();
    if (!query) return;
    appendUserMessage(query);
    const reply = session.answer(query);
    appendBotReply(reply);
  }

  function openPanel() {
    if (!initialized) {
      initialized = true;
      resetConversation();
    } else {
      updateSubtitle();
      syncChatPrices();
    }
    isOpen = true;
    panel.hidden = false;
    launcher.setAttribute('aria-expanded', 'true');
    document.body.classList.add('chatbot-open');
    requestAnimationFrame(() => {
      panel.classList.add('is-open');
      if (!MOBILE_MQ.matches) inputEl.focus();
    });
  }

  function closePanel({ restoreFocus = false } = {}) {
    isOpen = false;
    panel.classList.remove('is-open');
    panel.hidden = true;
    launcher.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('chatbot-open');
    if (restoreFocus) launcher.focus();
  }

  launcher.addEventListener('click', () => {
    if (isOpen) closePanel();
    else openPanel();
  });

  closeBtn?.addEventListener('click', () => closePanel({ restoreFocus: true }));

  resetBtn?.addEventListener('click', () => {
    resetConversation();
    inputEl.focus();
  });

  formEl.addEventListener('submit', event => {
    event.preventDefault();
    const val = inputEl.value.trim();
    if (!val) return;
    inputEl.value = '';
    handleQuery(val);
    if (!MOBILE_MQ.matches) inputEl.focus();
  });

  // Delegated clicks inside chat panel (chips, product detail, login for price, filter storefront)
  messagesEl.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target) return;

    if (target.dataset.chatQuery) {
      handleQuery(target.dataset.chatQuery);
      return;
    }

    if (target.dataset.chatDetail) {
      const key = target.dataset.chatDetail;
      if (MOBILE_MQ.matches) closePanel();
      getStore()?.openProductDetail?.(key);
      return;
    }

    if (target.dataset.chatPriceAction === 'login') {
      if (MOBILE_MQ.matches) closePanel();
      window.AntinAccount?.open?.('login');
      return;
    }

    if (target.dataset.chatPriceAction === 'retry') {
      getStore()?.retryPrices?.();
      return;
    }

    if (target.dataset.chatFilterId) {
      const filter = filterRegistry.get(target.dataset.chatFilterId);
      if (filter) {
        if (MOBILE_MQ.matches) closePanel();
        getStore()?.applyFilter?.(filter);
      }
    }
  });

  // Graceful image error fallback inside chat without inline onerror attributes
  messagesEl.addEventListener('error', event => {
    if (event.target && event.target.tagName === 'IMG') {
      const full = event.target.dataset.fullSrc;
      if (full) {
        delete event.target.dataset.fullSrc;
        event.target.src = full;
        return;
      }
      const fallback = document.createElement('span');
      fallback.className = 'chat-thumb-fallback';
      fallback.setAttribute('aria-hidden', 'true');
      fallback.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20"><use href="#ic-pill"/></svg>';
      event.target.replaceWith(fallback);
    }
  }, true);

  // Global triggers (e.g. mobile nav drawer button)
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-open-chatbot]');
    if (!trigger) return;
    document.getElementById('closeMobileNav')?.click();
    openPanel();
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && isOpen) {
      // Do not steal Escape if a top-layer <dialog> (detail, account, cart) is currently open
      if (document.querySelector('dialog[open]')) return;
      closePanel({ restoreFocus: true });
    }
  });

  window.addEventListener('antin-catalog-updated', () => {
    updateSubtitle();
  });

  window.addEventListener('antin-prices-updated', syncChatPrices);
  window.addEventListener('antin-account-changed', syncChatPrices);

  updateSubtitle();

  window.AntinChatbot = {
    open: openPanel,
    close: closePanel,
    ask(query) {
      openPanel();
      handleQuery(query);
    },
    reset: resetConversation,
  };
})();
